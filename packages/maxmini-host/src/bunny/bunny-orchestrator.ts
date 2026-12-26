/**
 * Bunny Orchestrator: aligns MiniMax Code Bunny coordination semantics in pure TypeScript.
 * Covers:
 *   - B2: Async non-blocking assignment queue (max 20 concurrent, FIFO promotion, detached abort ownership)
 *   - B3: Append (rework / supplement / decision / next_turn), cancel, takeover with terminal-state guards
 *   - B4: Reliable report delivery queue (up to 6 retries, 5-min sweep, channel dedup)
 *   - B5: Structured VerdictGate (retry cap 2, blocks raw last-text-as-verdict, skips user-stop, late reopen only on auto-pass)
 *   - Stall detection (10 min timeout / 3rd identical error / tool-success reset)
 *   - §6: 7-source wakeup & steering preemption queue
 *   - §7.1: Space governance (archive / restore / migrate / merge / split) with operationId idempotency
 */

import crypto from "node:crypto";
import type {
  AssignmentRecord,
  AssignmentState,
  QueuedTurnMessage,
  SteerOutcome,
  TurnWakeReason,
  UserSteeringMode,
} from "../../../../protocol/types.js";
import type { MaxminiHostStore } from "../db/host-store.js";
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";

export const MAX_CONCURRENT_ASSIGNMENTS = 20;
export const MAX_VERDICT_RETRIES = 2;
export const MAX_REPORT_DELIVERIES = 6;
export const STALL_TIMEOUT_MS = 10 * 60 * 1000;

export interface AsyncAssignmentSpec {
  requestId?: string;
  assignerSessionId: string;
  spaceId: string | null;
  title: string;
  objective: string;
  model?: string | null;
  workspaceDir?: string | null;
  runFn: (ctx: { sessionId: string; generation: number; signal: AbortSignal }) => Promise<AssignmentRunOutcome>;
} 

export interface AssignmentRunOutcome {
  finalText: string;
  hasStructuredVerification: boolean;
  verificationPassed?: boolean;
  verificationNotes?: string;
  error?: string;
  userStopped?: boolean;
}

export interface AssignmentDispatchReceipt {
  sessionId: string;
  state: "running" | "queued";
  generation: number;
  queuePosition: number;
  deduplicated?: boolean;
}

export interface ReportQueueItem {
  reportId: string;
  assignmentSessionId: string;
  assignerSessionId: string;
  originChannel: string;
  summary: string;
  attempts: number;
  delivered: boolean;
  lastAttemptMs: number;
  createdAtMs: number;
}

interface ManagedAssignment {
  sessionId: string;
  requestId?: string;
  generation: number;
  spec: AsyncAssignmentSpec;
  controller: AbortController | null;
  retryCount: number;
  identicalErrorCount: number;
  lastErrorSignature: string;
  lastProgressAtMs: number;
  autoPassed: boolean;
  predecessorSessionId?: string;
  successorSessionId?: string;
}

const TERMINAL_NO_REOPEN = new Set<AssignmentState>(["cancelled", "taken_over"]);

export class BunnyOrchestrator {
  private readonly bridge: LocalBunnyRuntimeBridge;
  private readonly hostStore: MaxminiHostStore;
  private readonly maxConcurrent: number;
  private readonly managed = new Map<string, ManagedAssignment>();
  private readonly requestIdToSession = new Map<string, string>();
  private readonly runningIds = new Set<string>();
  private readonly fifoQueue: string[] = [];
  private readonly reports = new Map<string, ReportQueueItem>();
  private readonly onEvent?: (type: string, payload: Record<string, unknown>) => void;
  private readonly nowFn: () => number;

  constructor(options: {
    bridge: LocalBunnyRuntimeBridge;
    hostStore: MaxminiHostStore;
    maxConcurrent?: number;
    onEvent?: (type: string, payload: Record<string, unknown>) => void;
    nowFn?: () => number;
  }) {
    this.bridge = options.bridge;
    this.hostStore = options.hostStore;
    this.maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_ASSIGNMENTS;
    this.onEvent = options.onEvent;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  getRunningCount(): number {
    return this.runningIds.size;
  }

  getQueuedCount(): number {
    return this.fifoQueue.length;
  }

  /**
   * B2: Non-blocking async dispatch. Immediately returns receipt so root Sunny can keep chatting.
   * Enforces maxConcurrent (20); 21st queues FIFO and auto-promotes when a running slot opens.
   */
  dispatchAsync(spec: AsyncAssignmentSpec): AssignmentDispatchReceipt {
    if (spec.requestId && this.requestIdToSession.has(spec.requestId)) {
      const existingId = this.requestIdToSession.get(spec.requestId)!;
      const m = this.managed.get(existingId);
      const qPos = this.fifoQueue.indexOf(existingId);
      return {
        sessionId: existingId,
        state: qPos >= 0 ? "queued" : "running",
        generation: m?.generation ?? 1,
        queuePosition: qPos >= 0 ? qPos + 1 : 0,
        deduplicated: true,
      };
    }

    const sessionId = `assign_${crypto.randomUUID().slice(0, 10)}`;
    const now = this.nowFn();
    const item: ManagedAssignment = {
      sessionId,
      requestId: spec.requestId,
      generation: 1,
      spec,
      controller: null,
      retryCount: 0,
      identicalErrorCount: 0,
      lastErrorSignature: "",
      lastProgressAtMs: now,
      autoPassed: false,
    };
    this.managed.set(sessionId, item);
    if (spec.requestId) this.requestIdToSession.set(spec.requestId, sessionId);

    const canStartNow = this.runningIds.size < this.maxConcurrent;
    const initialState: AssignmentState = canStartNow ? "running" : "queued";
    this.bridge.upsertAssignment({
      sessionId,
      assignerSessionId: spec.assignerSessionId,
      spaceId: spec.spaceId,
      title: spec.title,
      state: initialState,
      model: spec.model ?? null,
      workspaceDir: spec.workspaceDir ?? null,
      verdict: null,
    });

    if (canStartNow) {
      this.startManaged(item);
      return { sessionId, state: "running", generation: item.generation, queuePosition: 0 };
    }
    this.fifoQueue.push(sessionId);
    return { sessionId, state: "queued", generation: item.generation, queuePosition: this.fifoQueue.length };
  }

  private startManaged(item: ManagedAssignment): void {
    const controller = new AbortController();
    item.controller = controller;
    item.lastProgressAtMs = this.nowFn();
    const gen = item.generation;
    this.runningIds.add(item.sessionId);
    const rec = this.bridge.getAssignment(item.sessionId);
    if (rec && rec.state !== "running") {
      this.bridge.upsertAssignment({ ...rec, state: "running" });
    }

    void (async () => {
      try {
        const outcome = await item.spec.runFn({ sessionId: item.sessionId, generation: gen, signal: controller.signal });
        if (item.generation !== gen) return; // stale callback ignored!
        this.settleAssignmentOutcome(item, outcome);
      } catch (err) {
        if (item.generation !== gen) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.recordTaskError(item, msg);
      } finally {
        if (item.generation === gen) {
          this.runningIds.delete(item.sessionId);
          item.controller = null;
          this.promoteNextQueued();
        }
      }
    })();
  }

  private promoteNextQueued(): void {
    while (this.runningIds.size < this.maxConcurrent && this.fifoQueue.length > 0) {
      const nextId = this.fifoQueue.shift()!;
      const item = this.managed.get(nextId);
      if (!item) continue;
      const rec = this.bridge.getAssignment(nextId);
      if (!rec || TERMINAL_NO_REOPEN.has(rec.state)) continue;
      this.startManaged(item);
    }
  }

  /**
   * B5: Structured VerdictGate — never treats raw last assistant text as verdict!
   * Enforces retry cap (2), skips auto-review on user stop.
   */
  private settleAssignmentOutcome(item: ManagedAssignment, outcome: AssignmentRunOutcome): void {
    const rec = this.bridge.getAssignment(item.sessionId);
    if (!rec || TERMINAL_NO_REOPEN.has(rec.state)) return;

    if (outcome.userStopped) {
      this.bridge.upsertAssignment({ ...rec, state: "stopped", verdict: "Stopped by user" });
      return;
    }
    if (outcome.error) {
      this.recordTaskError(item, outcome.error);
      return;
    }

    if (!outcome.hasStructuredVerification) {
      if (item.retryCount < MAX_VERDICT_RETRIES) {
        item.retryCount += 1;
        this.bridge.upsertAssignment({
          ...rec,
          state: "review_failed",
          verdict: `Verification missing (retry ${item.retryCount}/${MAX_VERDICT_RETRIES})`,
        });
      } else {
        this.bridge.upsertAssignment({
          ...rec,
          state: "review_failed",
          verdict: "Verification failed after max retries (raw text cannot substitute verdict)",
        });
      }
      this.enqueueReport(item, `核验未通过：${rec.title}`);
      return;
    }

    if (outcome.verificationPassed === false) {
      this.bridge.upsertAssignment({
        ...rec,
        state: "review_failed",
        verdict: outcome.verificationNotes || "Verification rejected",
      });
      this.enqueueReport(item, `复核驳回：${rec.title}`);
      return;
    }

    item.autoPassed = true;
    this.bridge.upsertAssignment({
      ...rec,
      state: "completed",
      verdict: outcome.verificationNotes || "Verified and completed",
    });
    this.enqueueReport(item, `任务已完成并核验：${rec.title}`);
  }

  recordToolSuccess(sessionId: string): void {
    const item = this.managed.get(sessionId);
    if (!item) return;
    item.identicalErrorCount = 0;
    item.lastErrorSignature = "";
    item.lastProgressAtMs = this.nowFn();
  }

  recordTaskError(itemOrId: ManagedAssignment | string, errMsg: string): AssignmentState {
    const item = typeof itemOrId === "string" ? this.managed.get(itemOrId) : itemOrId;
    if (!item) return "failed";
    const sig = errMsg.trim().slice(0, 120);
    if (sig && sig === item.lastErrorSignature) {
      item.identicalErrorCount += 1;
    } else {
      item.lastErrorSignature = sig;
      item.identicalErrorCount = 1;
    }
    const rec = this.bridge.getAssignment(item.sessionId);
    const nextState: AssignmentState = item.identicalErrorCount >= 3 ? "stalled" : "failed";
    if (rec && !TERMINAL_NO_REOPEN.has(rec.state)) {
      this.bridge.upsertAssignment({ ...rec, state: nextState, verdict: errMsg.slice(0, 240) });
    }
    this.enqueueReport(item, `${nextState === "stalled" ? "任务停滞" : "任务失败"}：${errMsg.slice(0, 100)}`);
    return nextState;
  }

  sweepStalledTasks(): string[] {
    const now = this.nowFn();
    const stalledIds: string[] = [];
    for (const [id, item] of this.managed.entries()) {
      const rec = this.bridge.getAssignment(id);
      if (!rec || rec.state !== "running") continue;
      if (now - item.lastProgressAtMs >= STALL_TIMEOUT_MS) {
        this.bridge.upsertAssignment({ ...rec, state: "stalled", verdict: "No progress for 10+ minutes" });
        stalledIds.push(id);
      }
    }
    return stalledIds;
  }

  /**
   * B3: Append instruction (rework / supplement / decision / next_turn) to an assignment.
   * Rejects cancelled / taken_over tasks.
   */
  appendToAssignment(
    sessionId: string,
    input: { reason: "rework" | "supplement" | "decision" | "next_turn"; text: string; runFn?: AsyncAssignmentSpec["runFn"] }
  ): { ok: boolean; error?: string; generation?: number; state?: AssignmentState } {
    const rec = this.bridge.getAssignment(sessionId);
    if (!rec) return { ok: false, error: "assignment_not_found" };
    if (TERMINAL_NO_REOPEN.has(rec.state)) {
      return { ok: false, error: `cannot_append_to_${rec.state}` };
    }
    const item = this.managed.get(sessionId);
    if (item) {
      item.generation += 1;
      if (input.runFn) item.spec.runFn = input.runFn;
      if (item.controller) item.controller.abort();
      this.runningIds.delete(sessionId);
      this.bridge.upsertAssignment({ ...rec, state: "running", verdict: null });
      this.startManaged(item);
      return { ok: true, generation: item.generation, state: "running" };
    }
    this.bridge.upsertAssignment({ ...rec, state: "queued", verdict: `Appended (${input.reason})` });
    return { ok: true, generation: 1, state: "queued" };
  }

  cancelAssignment(sessionId: string): { ok: boolean; error?: string } {
    const rec = this.bridge.getAssignment(sessionId);
    if (!rec) return { ok: false, error: "assignment_not_found" };
    const item = this.managed.get(sessionId);
    if (item?.controller) item.controller.abort();
    this.runningIds.delete(sessionId);
    const qIdx = this.fifoQueue.indexOf(sessionId);
    if (qIdx >= 0) this.fifoQueue.splice(qIdx, 1);
    this.bridge.upsertAssignment({ ...rec, state: "cancelled", verdict: "Cancelled by user" });
    this.promoteNextQueued();
    return { ok: true };
  }

  takeoverAssignment(
    sessionId: string,
    successorSpec: AsyncAssignmentSpec
  ): { ok: boolean; predecessorSessionId?: string; successor?: AssignmentDispatchReceipt; error?: string } {
    const rec = this.bridge.getAssignment(sessionId);
    if (!rec) return { ok: false, error: "assignment_not_found" };
    if (TERMINAL_NO_REOPEN.has(rec.state)) { return { ok: false, error: `already_${rec.state}` }; }
    const prev = this.managed.get(sessionId);
    if (prev?.controller) prev.controller.abort();
    this.runningIds.delete(sessionId);
    this.bridge.upsertAssignment({ ...rec, state: "taken_over", verdict: "Taken over by successor" });
    const successor = this.dispatchAsync(successorSpec);
    const succItem = this.managed.get(successor.sessionId);
    if (succItem) succItem.predecessorSessionId = sessionId;
    if (prev) prev.successorSessionId = successor.sessionId;
    return { ok: true, predecessorSessionId: sessionId, successor };
  }

  // Late result reopen allowed ONLY when prior state was ordinary auto-pass
  reopenOnLateResult(sessionId: string, note: string): { reopened: boolean; reason?: string } {
    const rec = this.bridge.getAssignment(sessionId);
    const item = this.managed.get(sessionId);
    if (!rec || !item) return { reopened: false, reason: "not_found" };
    if (rec.state !== "completed" || !item.autoPassed) {
      return { reopened: false, reason: "only_auto_passed_tasks_reopen" };
    }
    this.bridge.upsertAssignment({ ...rec, state: "running", verdict: `Reopened on late result: ${note}` });
    return { reopened: true };
  }

  // B4: Reliable report delivery queue (max 6 retries + channel dedup)
  enqueueReport(item: ManagedAssignment, summary: string, originChannel = "root"): ReportQueueItem {
    const reportId = `rep_${item.sessionId}_g${item.generation}`;
    const existing = this.reports.get(reportId);
    if (existing) return existing;
    const rep: ReportQueueItem = {
      reportId,
      assignmentSessionId: item.sessionId,
      assignerSessionId: item.spec.assignerSessionId,
      originChannel,
      summary,
      attempts: 0,
      delivered: false,
      lastAttemptMs: 0,
      createdAtMs: this.nowFn(),
    };
    this.reports.set(reportId, rep);
    return rep;
  }

  sweepReports(deliverFn: (rep: ReportQueueItem) => boolean): { delivered: number; failed: number } {
    let delivered = 0;
    let failed = 0;
    for (const rep of this.reports.values()) {
      if (rep.delivered || rep.attempts >= MAX_REPORT_DELIVERIES) continue;
      rep.attempts += 1;
      rep.lastAttemptMs = this.nowFn();
      if (deliverFn(rep)) {
        rep.delivered = true;
        delivered += 1;
      } else {
        failed += 1;
      }
    }
    return { delivered, failed };
  }

  // §6: Multi-source wakeup & steering preemption queue
  enqueueWakeup(input: {
    clientMsgId: string;
    sessionId: string;
    origin: TurnWakeReason;
    mode: UserSteeringMode;
    text: string;
    spaceId?: string | null;
    isSessionBusy: boolean;
    isRunningTool: boolean;
  }): { queued: QueuedTurnMessage; outcome: SteerOutcome } {
    const queued = this.hostStore.enqueueDurableTurnMessage({
      messageId: `qmsg_${crypto.randomUUID().slice(0, 10)}`,
      clientMsgId: input.clientMsgId,
      sessionId: input.sessionId,
      origin: input.origin,
      mode: input.mode,
      text: input.text,
      spaceId: input.spaceId ?? null,
      generation: 1,
      claimedBy: null,
      consumedAtMs: null,
      createdAtMs: this.nowFn(),
    });

    if (!input.isSessionBusy) {
      return { queued, outcome: "merged" };
    }
    if (input.mode === "next_turn" || input.origin !== "user") {
      return { queued, outcome: "waited" };
    }
    if (input.isRunningTool) {
      return { queued, outcome: "waited" };
    }
    return { queued, outcome: "preempted" };
  }

  // §7.1: Space governance (archive / restore / migrate / merge / split) with operationId idempotency
  governSpace(input: {
    operationId: string;
    opKind: "archive" | "restore" | "migrate" | "merge" | "split";
    sourceSpaceId: string;
    targetSpaceId?: string | null;
    force?: boolean;
  }): { ok: boolean; deduplicated?: boolean; blockedReason?: string; result?: Record<string, unknown> } {
    const cached = this.hostStore.getGovernanceOp(input.operationId);
    if (cached) {
      return { ok: true, deduplicated: true, result: cached.result };
    }
    const tasks = this.bridge.listAssignments({ spaceId: input.sourceSpaceId });
    const openTasks = tasks.filter((t) => ["queued", "running", "waiting_approval", "waiting_answer", "stalled"].includes(t.state));

    if (input.opKind === "archive") {
      if (openTasks.length > 0 && !input.force) {
        return { ok: false, blockedReason: `space_has_${openTasks.length}_open_tasks` };
      }
      this.hostStore.setHostConfigValue(`space.archived.${input.sourceSpaceId}`, { archived: true, archivedAtMs: this.nowFn() });
      const result = { spaceId: input.sourceSpaceId, archived: true };
      this.hostStore.saveGovernanceOp(input.operationId, "archive", input.sourceSpaceId, null, "committed", result);
      return { ok: true, result };
    }

    if (input.opKind === "restore") {
      this.hostStore.setHostConfigValue(`space.archived.${input.sourceSpaceId}`, { archived: false, restoredAtMs: this.nowFn() });
      const result = { spaceId: input.sourceSpaceId, archived: false };
      this.hostStore.saveGovernanceOp(input.operationId, "restore", input.sourceSpaceId, null, "committed", result);
      return { ok: true, result };
    }

    if ((input.opKind === "migrate" || input.opKind === "merge") && input.targetSpaceId) {
      for (const t of tasks) {
        this.bridge.upsertAssignment({ ...t, spaceId: input.targetSpaceId });
      }
      if (input.opKind === "merge") {
        this.hostStore.setHostConfigValue(`space.archived.${input.sourceSpaceId}`, { archived: true, mergedInto: input.targetSpaceId });
      }
      const result = { sourceSpaceId: input.sourceSpaceId, targetSpaceId: input.targetSpaceId, movedTasks: tasks.length };
      this.hostStore.saveGovernanceOp(input.operationId, input.opKind, input.sourceSpaceId, input.targetSpaceId, "committed", result);
      return { ok: true, result };
    }

    if (input.opKind === "split") {
      const created = this.bridge.createSpace({ name: `拆分事项 · ${input.sourceSpaceId.slice(0, 6)}`, goal: "从原事项拆分" });
      const result = { sourceSpaceId: input.sourceSpaceId, newSpaceId: created.id };
      this.hostStore.saveGovernanceOp(input.operationId, "split", input.sourceSpaceId, created.id, "committed", result);
      return { ok: true, result };
    }

    return { ok: false, blockedReason: "invalid_governance_op" };
  }
}
