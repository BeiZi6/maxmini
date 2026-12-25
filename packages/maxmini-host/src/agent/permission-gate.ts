/**
 * Real async permission approval gate connecting vendored pi-agent beforeToolCall
 * with LocalBunnyRuntimeBridge (permission.ask -> /api/v1/bunny/permissions/reply -> resume).
 * Mirrors upstream minimax-code request-contracts.ts fingerprint coalescing.
 */

import crypto from "node:crypto";
import type { PermissionDecision } from "../../../../protocol/types.js";
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";
import type { BeforeToolCallContext, BeforeToolCallResult } from "../vendor-upstream/minimax-code/index.js";

export interface PermissionGateContext {
  sessionId: string;
  spaceId: string | null;
  permissionMode: "default" | "strict" | "auto-read";
  assignmentSessionId?: string;
}

interface PendingWaiter {
  requestId: string;
  fingerprint: string;
  resolve: (decision: PermissionDecision) => void;
}

export class AgentPermissionGate {
  private readonly bridge: LocalBunnyRuntimeBridge;
  private readonly allowAlwaysFingerprints = new Set<string>();
  private readonly waiters = new Map<string, PendingWaiter>();
  private readonly onResolved: (evt: { resolvedIds: string[]; decision: PermissionDecision }) => void;

  constructor(bridge: LocalBunnyRuntimeBridge) {
    this.bridge = bridge;
    this.onResolved = (evt) => {
      for (const id of evt.resolvedIds) {
        const waiter = this.waiters.get(id);
        if (waiter) {
          this.waiters.delete(id);
          if (evt.decision === "allowAlways") {
            this.allowAlwaysFingerprints.add(waiter.fingerprint);
          }
          waiter.resolve(evt.decision);
        }
      }
    };
    this.bridge.on("permission.resolved", this.onResolved);
  }

  computeFingerprint(toolName: string, args: Record<string, unknown>): string {
    const keyPart =
      toolName === "run_command"
        ? String(args.command ?? "").trim().split(/\s+/)[0] || "cmd"
        : toolName === "write_file"
          ? String(args.path ?? "file")
          : toolName;
    const digest = crypto.createHash("sha256").update(`${toolName}::${keyPart}`).digest("hex").slice(0, 12);
    return `fp_${toolName}_${digest}`;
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

    const fingerprint = this.computeFingerprint(tool.name, hookCtx.args);
    if (this.allowAlwaysFingerprints.has(fingerprint)) {
      return undefined;
    }

    const requestId = `perm_${crypto.randomUUID().slice(0, 10)}`;
    const commandLine = tool.name === "run_command" ? String(hookCtx.args.command ?? "") : undefined;
    const summary =
      tool.name === "run_command"
        ? `Execute command: ${commandLine || "(empty)"}`
        : tool.name === "write_file"
          ? `Write file: ${String(hookCtx.args.path ?? "")}`
          : `Execute tool ${tool.name}`;

    const assignmentId = gateCtx.assignmentSessionId;
    const existingAssignment = assignmentId ? this.bridge.getAssignment(assignmentId) : null;
    if (existingAssignment && existingAssignment.state === "running") {
      this.bridge.upsertAssignment({
        ...existingAssignment,
        state: "waiting_approval",
        updatedAtMs: Date.now(),
      });
    }

    const decisionPromise = new Promise<PermissionDecision>((resolve) => {
      const onAbort = () => {
        this.waiters.delete(requestId);
        resolve("deny");
      };
      if (signal?.aborted) {
        resolve("deny");
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.set(requestId, {
        requestId,
        fingerprint,
        resolve: (dec) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(dec);
        },
      });
    });

    this.bridge.askPermission({
      requestId,
      sessionId: gateCtx.sessionId,
      spaceId: gateCtx.spaceId,
      fingerprint,
      toolName: tool.name,
      summary,
      riskLevel: tool.riskLevel ?? (tool.name === "run_command" ? "high" : "medium"),
    });

    const decision = await decisionPromise;

    if (existingAssignment) {
      const latest = this.bridge.getAssignment(existingAssignment.sessionId);
      if (latest && latest.state === "waiting_approval") {
        this.bridge.upsertAssignment({
          ...latest,
          state: signal?.aborted ? "stopped" : "running",
          updatedAtMs: Date.now(),
        });
      }
    }

    if (decision === "deny") {
      return {
        block: true,
        reason: signal?.aborted
          ? `Tool '${tool.name}' cancelled because the turn was aborted.`
          : `User denied permission for tool '${tool.name}' (${summary}).`,
      };
    }
    return undefined;
  }

  dispose(): void {
    this.bridge.off("permission.resolved", this.onResolved);
    for (const waiter of this.waiters.values()) {
      waiter.resolve("deny");
    }
    this.waiters.clear();
  }
}
