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
import type { ExtensionRegistry } from "../extensions/extension-registry.js";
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
  writePreview?:string;
  commandShell?:string;
}

interface PendingWaiter {
  sessionId: string;
  assignmentId?: string;
  resolve: (decision: PermissionDecision) => void;
  cancel: () => void;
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
  private extensionRegistry?: ExtensionRegistry;
  /** Session-scoped grants: sessionId -> Set<canonicalScope>. Never crosses sessions! */
  private readonly sessionAllowGrants = new Map<string, Set<string>>();
  private readonly waiters = new Map<string, PendingWaiter>();
  private readonly executedCallIds = new Set<string>();
  private unsubscribe?: () => void;
  private disposed = false;
  private readonly onResolved = (evt: { resolvedIds: string[]; decision: PermissionDecision; sessionId?: string }) => {
    for (const id of evt.resolvedIds) {
      const waiter = this.waiters.get(id);
      if (waiter && (!evt.sessionId || evt.sessionId === waiter.sessionId)) waiter.resolve(evt.decision);
    }
  };

  setExtensionRegistry(registry?: ExtensionRegistry): void {
    this.unsubscribe?.();
    this.revokeAllGrants();
    this.extensionRegistry = registry;
    this.unsubscribe = registry?.onPolicyChange(() => this.revokeAllGrants());
  }

  clearSessionGrants(sessionId: string): void {
    this.revokeSessionGrants(sessionId);
  }

  constructor(bridge: LocalBunnyRuntimeBridge) {
    this.bridge = bridge;
    this.bridge.on("permission.resolved", this.onResolved);
  }

  revokeSessionGrants(sessionId: string): void {
    this.sessionAllowGrants.delete(sessionId);
    for (const waiter of [...this.waiters.values()]) {
      if (waiter.sessionId === sessionId) waiter.cancel();
    }
  }

  revokeAllGrants(): void {
    this.sessionAllowGrants.clear();
    for (const waiter of [...this.waiters.values()]) waiter.cancel();
  }

  isHighRiskAction(toolName: string, args: Record<string, unknown>, toolRiskLevel?: string): boolean {
    if (toolRiskLevel === "high" || (toolName==='manage_assignment' && args.action==='takeover') ||
        (toolName==='schedule_cron' && args.action!=='list')) return true;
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
    ctx?: { sessionId?: string; workspaceRoot?: string; commandShell?: string }
  ): string {
    const root = canonicalizeFilePath(ctx?.workspaceRoot ?? process.cwd());
    const normalized = { ...args };
    if (toolName === "run_command") {
      normalized.cwd = canonicalizeFilePath(String(args.cwd ?? "."), root);
      if (ctx?.commandShell) normalized.shellBinding = ctx.commandShell;
    } else if (toolName === "write_file" || toolName === "read_file") {
      normalized.path = canonicalizeFilePath(String(args.path ?? ""), root);
    }
    const digest = crypto.createHash("sha256")
      .update(stableStringify([ctx?.sessionId, root, toolName, normalized]))
      .digest("hex");
    return `scope_${toolName}_${digest}`;
  }

  computeFingerprint(toolName: string, args: Record<string, unknown>, sessionId?: string, workspaceRoot?: string): string {
    return this.computeCanonicalScope(toolName, args, { sessionId, workspaceRoot });
  }

  needsApproval(toolName: string, requiresApprovalFlag: boolean, mode: PermissionGateContext["permissionMode"]): boolean {
    if (requiresApprovalFlag || toolName.startsWith("mcp__")) return true;
    if (toolName === "send_to_user" || toolName === "ask_user") return false;
    if (mode === "strict") {
      return toolName !== "read_file" && toolName !== "search_files";
    }
    return toolName === "run_command" || toolName === "write_file";
  }

  async checkToolCall(
    hookCtx: BeforeToolCallContext,
    gateCtx: PermissionGateContext,
    signal?: AbortSignal
  ): Promise<BeforeToolCallResult | undefined> {
    const tool = hookCtx.context.tools.find((t) => t.name === hookCtx.toolCall.name);
    const { sessionId, turnId } = gateCtx;
    const { name, id } = hookCtx.toolCall;
    const stale = { block: true, reason: `Tool call '${id}' was cancelled or changed.` };
    if (!tool || this.disposed || signal?.aborted || !id || !sessionId) return stale;
    const highRisk = !!gateCtx.writePreview || this.isHighRiskAction(name, hookCtx.args, tool.riskLevel);
    if (!highRisk && !this.needsApproval(name, Boolean(tool.requiresApproval), gateCtx.permissionMode)) return undefined;

    // Reserve before the first await, including the cached-grant path.
    const callKey = JSON.stringify([sessionId, turnId, id]);
    if (this.executedCallIds.has(callKey)) {
      return { block: true, reason: `Tool call '${id}' was already submitted.` };
    }
    this.executedCallIds.add(callKey);
    const allowAlwaysSupported = !highRisk && gateCtx.permissionMode !== "strict";
    const canonicalScope = this.computeCanonicalScope(name, hookCtx.args, gateCtx);
    const grants = this.sessionAllowGrants.get(sessionId) ?? new Set<string>();
    this.sessionAllowGrants.set(sessionId, grants);
    const stillValid = () => !signal?.aborted && !this.disposed && this.sessionAllowGrants.get(sessionId) === grants &&
      gateCtx.turnId === turnId && hookCtx.toolCall.id === id && hookCtx.toolCall.name === name &&
      this.computeCanonicalScope(name, hookCtx.args, gateCtx) === canonicalScope;
    const requestId = `perm_${crypto.randomUUID()}`;
    if (this.extensionRegistry) {
      const hookOutcome = await this.extensionRegistry.runHooks(
        "PermissionRequest",
        {
          session_id: gateCtx.sessionId,
          cwd: gateCtx.workspaceRoot ?? process.cwd(),
          turn_id: gateCtx.turnId,
          permission_mode: gateCtx.permissionMode,
          tool_name: tool.name,
          tool_input: hookCtx.args,
          tool_use_id: hookCtx.toolCall.id,
        },
        signal
      );
      if (!stillValid()) return stale;
      if (hookOutcome.blocked || hookOutcome.permissionDecision === "deny") {
        return {
          block: true,
          reason: hookOutcome.permissionDecisionReason ?? hookOutcome.blockReason ?? `Tool '${tool.name}' denied by PermissionRequest hook.`,
        };
      }
    }
    if (allowAlwaysSupported && grants.has(canonicalScope)) return undefined;
    const commandLine = tool.name === "run_command" ? String(hookCtx.args.command ?? "") : undefined;
    const summary =
      tool.name === "run_command"
        ? gateCtx.commandShell ? `执行命令 · ${gateCtx.commandShell.split('|')[0]}` : `Execute command: ${commandLine || "(empty)"}`
        : tool.name === "write_file"
          ? gateCtx.writePreview??`Write file: ${canonicalizeFilePath(String(hookCtx.args.path ?? ""), gateCtx.workspaceRoot)}`
          : tool.name === 'manage_assignment' && hookCtx.args.action==='takeover'
            ? `接管任务 ${String(hookCtx.args.assignment_id)} · 原任务将关闭\n${String(hookCtx.args.title??'')}\n${String(hookCtx.args.text??'沿用原标题')}`
            : tool.name==='schedule_cron'
              ? hookCtx.args.action==='delete'?`删除定时任务 ${String(hookCtx.args.job_id)}`:
                `创建定时任务 ${String(hookCtx.args.name??'')} · ${String(hookCtx.args.cron_expression??hookCtx.args.run_at_ms)} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}\n${String(hookCtx.args.prompt??'')}`
              : /^(browser|computer|connector)_use_/.test(tool.name)?`${tool.label} · ${String(hookCtx.args.operation)}\n${String(hookCtx.args.input)}`:`Execute tool ${tool.name}`;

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

    if (!stillValid()) return stale;
    const decision = await new Promise<PermissionDecision>((resolve, reject) => {
      const finish = (value: PermissionDecision) => {
        if (!this.waiters.delete(requestId)) return;
        signal?.removeEventListener("abort", cancel);
        resolve(value);
      };
      const cancel = () => {
        finish("deny");
        this.bridge.replyPermissions([requestId], "deny");
      };
      this.waiters.set(requestId, { sessionId, assignmentId, resolve: finish, cancel });
      signal?.addEventListener("abort", cancel, { once: true });
      try {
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
      } catch (err) {
        this.waiters.delete(requestId);
        signal?.removeEventListener("abort", cancel);
        reject(err);
      }
    });

    if (priorAssignment && !signal?.aborted && ![...this.waiters.values()].some(w => w.assignmentId === assignmentId)) {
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

    if (!stillValid()) return stale;
    if (decision === "allowAlways" && allowAlwaysSupported) grants.add(canonicalScope);
    else if (decision !== "allowOnce" && decision !== "deny") return stale;
    if (decision === "deny") {
      return {
        block: true,
        reason: `User denied permission for tool '${tool.name}'.`,
      };
    }
    return undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe?.();
    this.bridge.off("permission.resolved", this.onResolved);
    this.revokeAllGrants();
    this.executedCallIds.clear();
  }
}
