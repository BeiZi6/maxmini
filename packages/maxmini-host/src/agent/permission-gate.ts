/**
 * Hardened P1 Permission Gate (aligned with MiniMax Code request-contracts & Bunny permission origin).
 * Security invariants:
 *   1. Command first-word and raw path string NEVER define approval scope.
 *   2. Canonical scope hashes (sessionId + workspaceRoot + toolName + normalized args / realpath).
 *   3. allowOnce and deny ONLY consume the specific requestId(s) — zero cross-session coalescing.
 *   4. allowAlways is rejected for high-risk tools / allowAlwaysSupported === false and strictly scoped to sessionId.
 *   5. Atomic CAS on decision prevents concurrent dual-client approvals from executing the tool twice.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PermissionDecision } from "../../../../protocol/types.js";
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";
import type { BeforeToolCallContext, BeforeToolCallResult } from "../vendor-upstream/minimax-code/index.js";

export interface PermissionGateContext {
  sessionId: string;
  spaceId: string | null;
  permissionMode: "default" | "strict" | "auto-read";
  workspaceRoot?: string;
  turnId?: string;
  toolCallId?: string;
  assignmentSessionId?: string;
}

interface PendingWaiter {
  requestId: string;
  sessionId: string;
  canonicalScope: string;
  allowAlwaysSupported: boolean;
  settled: boolean;
  resolve: (decision: PermissionDecision) => void;
}

const HIGH_RISK_COMMAND_RE =
  /(?:\brm\s+-rf\b|\bdel\s+\/[fsq]|\bformat\b|\bshutdown\b|\bmkfs\b|\bdd\s+if=|\bchmod\s+777\b|\bcurl\b.*\|\s*(?:sh|bash)|\bgit\s+push\s+--force\b|\bdrop\s+table\b)/i;

function canonicalizeFilePath(rawPath: string, workspaceRoot?: string): string {
  const base = workspaceRoot ? path.resolve(workspaceRoot) : process.cwd();
  const resolved = path.resolve(base, rawPath || ".");
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function stableStringify(val: unknown): string {
  if (val === null || val === undefined) return "null";
  if (typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return "[" + val.map((v) => stableStringify(v)).join(",") + "]";
  const keys = Object.keys(val as Record<string, unknown>).sort();
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${stableStringify((val as Record<string, unknown>)[k])}`).join(",") + "}";
}

export class AgentPermissionGate {
  private readonly bridge: LocalBunnyRuntimeBridge;
  /** Session-scoped grants: sessionId -> Set<canonicalScope>. Never crosses sessions! */
  private readonly sessionAllowGrants = new Map<string, Set<string>>();
  private readonly waiters = new Map<string, PendingWaiter>();
  private readonly executedCallIds = new Set<string>();
  private readonly onResolved: (evt: { resolvedIds: string[]; decision: PermissionDecision; sessionId?: string }) => void;

  constructor(bridge: LocalBunnyRuntimeBridge) {
    this.bridge = bridge;
    this.onResolved = (evt) => {
      for (const id of evt.resolvedIds) {
        const waiter = this.waiters.get(id);
        if (!waiter || waiter.settled) continue;
        waiter.settled = true;
        this.waiters.delete(id);
        const effectiveDecision: PermissionDecision =
          evt.decision === "allowAlways" && !waiter.allowAlwaysSupported ? "deny" : evt.decision;
        if (effectiveDecision === "allowAlways" && waiter.allowAlwaysSupported) {
          let set = this.sessionAllowGrants.get(waiter.sessionId);
          if (!set) {
            set = new Set<string>();
            this.sessionAllowGrants.set(waiter.sessionId, set);
          }
          set.add(waiter.canonicalScope);
        }
        waiter.resolve(effectiveDecision);
      }
    };
    this.bridge.on("permission.resolved", this.onResolved);
  }

  revokeSessionGrants(sessionId: string): void {
    this.sessionAllowGrants.delete(sessionId);
  }

  revokeAllGrants(): void {
    this.sessionAllowGrants.clear();
  }

  isHighRiskAction(toolName: string, args: Record<string, unknown>, toolRiskLevel?: string): boolean {
    if (toolRiskLevel === "high") return true;
    if (toolName === "run_command") {
      const cmd = String(args.command ?? "").trim();
      return HIGH_RISK_COMMAND_RE.test(cmd);
    }
    return false;
  }

  /**
   * Computes an exact session + workspace + canonical-argument fingerprint.
   * NEVER groups different commands by first word or different sessions by raw path.
   */
  computeCanonicalScope(
    toolName: string,
    args: Record<string, unknown>,
    ctx?: { sessionId?: string; workspaceRoot?: string }
  ): string {
    const sessionPart = ctx?.sessionId ?? "__global__";
    const wsPart = ctx?.workspaceRoot ? path.resolve(ctx.workspaceRoot) : "";
    let actionPart: string;
    if (toolName === "run_command") {
      const exactCmd = String(args.command ?? "").trim().replace(/\s+/g, " ");
      const exactCwd = canonicalizeFilePath(String(args.cwd ?? "."), wsPart || undefined);
      actionPart = `cmd:${exactCwd}::${exactCmd}`;
    } else if (toolName === "write_file" || toolName === "read_file") {
      const realTarget = canonicalizeFilePath(String(args.path ?? ""), wsPart || undefined);
      actionPart = `file:${realTarget}`;
    } else {
      actionPart = `args:${stableStringify(args)}`;
    }
    const digest = crypto
      .createHash("sha256")
      .update(`${sessionPart}::${wsPart}::${toolName}::${actionPart}`)
      .digest("hex")
      .slice(0, 16);
    return `scope_${toolName}_${digest}`;
  }

  computeFingerprint(toolName: string, args: Record<string, unknown>, sessionId?: string, workspaceRoot?: string): string {
    return this.computeCanonicalScope(toolName, args, { sessionId, workspaceRoot });
  }

  needsApproval(toolName: string, requiresApprovalFlag: boolean, mode: PermissionGateContext["permissionMode"]): boolean {
    if (toolName === "send_to_user" || toolName === "ask_user") return false;
    if (mode === "strict") {
      return toolName !== "read_file" && toolName !== "search_files";
    }
    return requiresApprovalFlag || toolName === "run_command" || toolName === "write_file";
  }

  async checkToolCall(
    hookCtx: BeforeToolCallContext,
    gateCtx: PermissionGateContext,
    signal?: AbortSignal
  ): Promise<BeforeToolCallResult | undefined> {
    const tool = hookCtx.context.tools.find((t) => t.name === hookCtx.toolCall.name);
    if (!tool) return undefined;

    if (!this.needsApproval(tool.name, Boolean(tool.requiresApproval), gateCtx.permissionMode)) {
      return undefined;
    }

    if (signal?.aborted) {
      return {
        block: true,
        reason: `Tool '${tool.name}' cancelled because the turn was aborted.`,
      };
    }

    const highRisk = this.isHighRiskAction(tool.name, hookCtx.args, tool.riskLevel);
    const allowAlwaysSupported = !highRisk && gateCtx.permissionMode !== "strict";
    const canonicalScope = this.computeCanonicalScope(tool.name, hookCtx.args, {
      sessionId: gateCtx.sessionId,
      workspaceRoot: gateCtx.workspaceRoot,
    });

    // Only honor session-scoped grants for non-high-risk actions within the EXACT same session
    if (allowAlwaysSupported && this.sessionAllowGrants.get(gateCtx.sessionId)?.has(canonicalScope)) {
      return undefined;
    }

    // Idempotency guard per toolCallId to prevent duplicate execution under concurrent approvals
    const callKey = `${gateCtx.sessionId}:${hookCtx.toolCall.id}`;
    if (this.executedCallIds.has(callKey)) {
      return { block: true, reason: `Tool call '${hookCtx.toolCall.id}' was already settled.` };
    }

    const requestId = `perm_${crypto.randomUUID().slice(0, 10)}`;
    const commandLine = tool.name === "run_command" ? String(hookCtx.args.command ?? "") : undefined;
    const summary =
      tool.name === "run_command"
        ? `Execute command: ${commandLine || "(empty)"}`
        : tool.name === "write_file"
          ? `Write file: ${canonicalizeFilePath(String(hookCtx.args.path ?? ""), gateCtx.workspaceRoot)}`
          : `Execute tool ${tool.name}`;

    const assignmentId = gateCtx.assignmentSessionId;
    const priorAssignment = assignmentId ? this.bridge.getAssignment(assignmentId) : null;
    if (priorAssignment && priorAssignment.state === "running") {
      this.bridge.upsertAssignment({
        sessionId: priorAssignment.sessionId,
        assignerSessionId: priorAssignment.assignerSessionId,
        spaceId: priorAssignment.spaceId,
        title: priorAssignment.title,
        state: "waiting_approval",
        model: priorAssignment.model,
        workspaceDir: priorAssignment.workspaceDir,
        verdict: priorAssignment.verdict,
      });
    }

    this.bridge.askPermission({
      requestId,
      sessionId: gateCtx.sessionId,
      spaceId: gateCtx.spaceId,
      turnId: gateCtx.turnId ?? null,
      toolCallId: hookCtx.toolCall.id,
      fingerprint: canonicalScope,
      canonicalScope,
      allowAlwaysSupported,
      toolName: tool.name,
      summary,
      commandLine,
      riskLevel: highRisk ? "high" : tool.riskLevel === "low" ? "low" : "medium",
      version: 1,
      status: "pending",
    });

    const decision = await new Promise<PermissionDecision>((resolve) => {
      const waiter: PendingWaiter = {
        requestId,
        sessionId: gateCtx.sessionId,
        canonicalScope,
        allowAlwaysSupported,
        settled: false,
        resolve,
      };
      this.waiters.set(requestId, waiter);

      const onAbort = () => {
        if (waiter.settled) return;
        waiter.settled = true;
        this.waiters.delete(requestId);
        this.bridge.replyPermissions([requestId], "deny");
        resolve("deny");
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });

    if (priorAssignment && !signal?.aborted) {
      const latest = this.bridge.getAssignment(priorAssignment.sessionId);
      if (latest && latest.state === "waiting_approval") {
        this.bridge.upsertAssignment({
          sessionId: latest.sessionId,
          assignerSessionId: latest.assignerSessionId,
          spaceId: latest.spaceId,
          title: latest.title,
          state: "running",
          model: latest.model,
          workspaceDir: latest.workspaceDir,
          verdict: latest.verdict,
        });
      }
    }

    this.executedCallIds.add(callKey);
    if (decision === "deny") {
      return {
        block: true,
        reason: `User denied permission for tool '${tool.name}' (${summary}).`,
      };
    }
    return undefined;
  }

  dispose(): void {
    this.bridge.off("permission.resolved", this.onResolved);
    for (const waiter of this.waiters.values()) {
      if (!waiter.settled) {
        waiter.settled = true;
        waiter.resolve("deny");
      }
    }
    this.waiters.clear();
  }
}
