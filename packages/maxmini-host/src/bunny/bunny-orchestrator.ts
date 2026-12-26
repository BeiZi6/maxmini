// Sunny's local assignment coordinator. The host owns the data-directory lock.
import crypto from "node:crypto";
import type { AssignmentState, QueuedTurnMessage, SteerOutcome, TurnWakeReason, UserSteeringMode } from "../../../../protocol/types.js";
import type { MaxminiHostStore } from "../db/host-store.js";
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";
import {
  AssignmentStore, type AssignmentAppend, type AssignmentCompletion, type AssignmentDispatchReceipt,
  type AssignmentFacts, type AssignmentRunOutcome, type AssignmentSpec, type AssignmentVerdict,
  type ReportQueueItem, type ReviewIdentity,
} from "./assignment-store.js";
export type * from "./assignment-store.js";

export const MAX_CONCURRENT_ASSIGNMENTS = 20;
import { failureKey, reopensOnBackgroundResult, reviewRetry } from "./assignment-rules.js";
export { MAX_VERDICT_RETRIES } from "./assignment-rules.js";
export const MAX_REPORT_DELIVERIES = 6;
export const STALL_TIMEOUT_MS = 10 * 60 * 1000;
export const REPORT_SWEEP_MS = 5 * 60 * 1000;

export interface AssignmentRunContext {
  sessionId: string;
  taskId: string;
  generation: number;
  signal: AbortSignal;
  objective: string;
  attachments: string[];
  waitForSlot: () => Promise<void>;
}
export type AssignmentRunner = (ctx: AssignmentRunContext) => Promise<AssignmentRunOutcome>;
export type AssignmentRunnerFactory = (spec: AssignmentSpec) => AssignmentRunner;
export interface AsyncAssignmentSpec extends AssignmentSpec { runFn: AssignmentRunner }
export type AssignmentReviewer = (task: AssignmentFacts, signal: AbortSignal) => Promise<AssignmentVerdict | void>;
interface CommandResult { ok: boolean; error?: string; generation?: number; state?: AssignmentState; deduplicated?: boolean }
interface Execution {
  generation: number;
  controller: AbortController;
  wake: Array<() => void>;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const refused = (error: string) => ({ ok: false, error });
const userSources = new Set(["api", "conversation-mutation", "miniapp"]);
const interactionEvents = ["permission.ask", "permission.resolved", "questionnaire.ask", "questionnaire.state"];

export class BunnyOrchestrator {
  private readonly bridge: LocalBunnyRuntimeBridge;
  private readonly hostStore: MaxminiHostStore;
  private readonly maxConcurrent: number;
  private readonly onEvent?: (type: string, payload: Record<string, unknown>) => void;
  private readonly nowFn: () => number;
  private readonly store: AssignmentStore;
  private readonly runners = new Map<string, AssignmentRunner>();
  private readonly active = new Map<string, Execution>();
  private readonly reviews = new Map<string, AbortController>();
  private readonly hungLimit: number;
  private readonly gate: boolean;
  private factory?: AssignmentRunnerFactory;
  private reviewer?: AssignmentReviewer;
  private delivery?: (item: ReportQueueItem) => boolean | "pending";
  private readonly delivering = new Set<string>();
  private disposed = false;
  private pumping = false;

  constructor(options: {
    bridge: LocalBunnyRuntimeBridge;
    hostStore: MaxminiHostStore;
    maxConcurrent?: number;
    onEvent?: (type: string, payload: Record<string, unknown>) => void;
    nowFn?: () => number;
    runnerFactory?: AssignmentRunnerFactory;
    reviewer?: AssignmentReviewer;
    verdictGate?: boolean;
    env?: NodeJS.ProcessEnv;
  }) {
    this.bridge = options.bridge;
    this.hostStore = options.hostStore;
    this.maxConcurrent = Math.min(MAX_CONCURRENT_ASSIGNMENTS, options.maxConcurrent ?? MAX_CONCURRENT_ASSIGNMENTS);
    if (!Number.isInteger(this.maxConcurrent) || this.maxConcurrent < 1) throw new Error("invalid_concurrency");
    this.onEvent = options.onEvent;
    this.nowFn = options.nowFn ?? Date.now;
    this.factory = options.runnerFactory;
    this.reviewer = options.reviewer;
    this.gate = options.verdictGate === true;
    const env = options.env ?? process.env;
    const limit = Number(env.MCODE_ASSIGNMENT_HUNG_WORK_LIMIT_MS);
    this.hungLimit = env.MCODE_ASSIGNMENT_HUNG_WORK_CLOSE === "1"
      ? (Number.isFinite(limit) && limit > 0 ? limit : 60 * 60 * 1000) : Infinity;
    this.store = new AssignmentStore(this.bridge, this.nowFn);
    for (const name of interactionEvents) this.bridge.on(name, this.syncWaits);
  }

  getRunningCount(): number { return this.store.count("running"); }
  getQueuedCount(): number { return this.store.count("queued"); }
  getAssignmentFacts(sessionId: string): AssignmentFacts | undefined { return this.store.get(sessionId); }
  private goalReentry?: (task:AssignmentFacts)=>{binding:string;track(id:string):void}|undefined;
  setGoalReentry(port:NonNullable<BunnyOrchestrator['goalReentry']>){this.goalReentry=port;}
  setRunnerFactory(factory: AssignmentRunnerFactory): void { this.factory = factory; }
  setReviewer(reviewer: AssignmentReviewer): void { this.reviewer = reviewer; }

  /** Call once the host owns the lock, after restoring interactions and installing the runner factory. */
  recover(): { interruptedAssignmentsMarked: number; queued: number } {
    let interruptedAssignmentsMarked = 0;
    for (const id of this.store.ids("all")) {
      const task = this.store.get(id);
      if (!task || task.completion || this.active.has(id) || this.reviews.has(id)) continue;
      if (task.started || task.pendingAppend || task.backgroundCount) {
        // No live execution handle: side effects may already have occurred. Never replay automatically.
        this.fail(task, "Interrupted by host restart; result unknown");
        interruptedAssignmentsMarked++;
      } else if (task.review === "reviewing" || task.review === "verdictReviewing") {
        if (this.reviewer) this.runReview(task);
        else if (task.review === "reviewing") this.reviewFailure(task, "reviewer_unavailable");
      } else if (task.outcome && task.review === "none" && !task.pendingStart && !this.blocked(task)) {
        this.finishOutcome(task);
      }
    }
    const queued = this.getQueuedCount();
    if (this.delivery) this.sweepReports(this.delivery);
    this.pump();
    return { interruptedAssignmentsMarked, queued };
  }

  dispose(): void {
    this.disposed = true;
    for (const name of interactionEvents) this.bridge.off(name, this.syncWaits);
    for (const id of this.active.keys()) this.abort(id);
    for (const ctrl of this.reviews.values()) ctrl.abort();
    this.runners.clear();
  }

  dispatchAsync(spec: AssignmentSpec & { runFn?: AssignmentRunner }): AssignmentDispatchReceipt {
    return this.admit(spec);
  }

  private admit(input: AssignmentSpec & { runFn?: AssignmentRunner }, previous?: AssignmentFacts, onSaved?:(id:string)=>void): AssignmentDispatchReceipt {
    if (this.disposed) throw new Error("orchestrator_disposed");
    if (input.assignerSessionId !== this.bridge.mainSessionId || this.bridge.getAssignment(input.assignerSessionId)
        || (input.depth ?? 1) !== 1) throw new Error("nested_assignment");
    if (input.requestId != null && !input.requestId.trim()) throw new Error("invalid_request_id");
    const duplicate = this.store.request(input.assignerSessionId, input.requestId);
    if (duplicate) {
      if (duplicate.predecessorSessionId !== previous?.sessionId) throw new Error("request_id_conflict");
      return { ...duplicate.receipt, deduplicated: true };
    }
    if (!input.objective.trim() || !input.title.trim() || input.attachments?.some(a => !a.trim())) throw new Error("invalid_assignment");
    if (!input.runFn && !this.factory) throw new Error("runner_unavailable");
    if (input.model?.trim() === "" || input.workspaceDir?.trim() === "" || input.modelRef?.trim() === "") throw new Error("invalid_assignment_target");
    const sessionId = `assign_${crypto.randomUUID()}`;
    const taskId = `asg_${crypto.randomUUID()}`;
    const now = this.nowFn();
    const queued = this.getQueuedCount();
    const queuePosition = queued || this.getRunningCount() >= this.maxConcurrent ? queued + 1 : 0;
    const receipt: AssignmentDispatchReceipt = { taskId, sessionId, state: queuePosition ? "queued" : "running", generation: 1, queuePosition };
    // Persist an allowlist, not a runner closure or the parent's model credentials.
    const spec: AssignmentSpec = {
      goalOwner:previous?.spec.goalOwner??input.goalOwner,
      requestId: input.requestId, assignerSessionId: input.assignerSessionId, spaceId: previous ? previous.spec.spaceId : input.spaceId,
      title: input.title, objective: input.objective, model: input.model, modelRef: input.modelRef, agentType: input.agentType,
      workspaceDir: input.workspaceDir, worktree: input.worktree, attachments: input.attachments, doneWhen: input.doneWhen,
      userWords: input.userWords, goal: input.goal ?? input.objective, depth: 1, turnSource: input.turnSource,
      originChannel: previous ? previous.spec.originChannel : input.originChannel, via: previous ? previous.spec.via : input.via,
      reportBack: previous ? previous.spec.reportBack : input.reportBack, verdictGate: this.gate || input.verdictGate === true || previous?.spec.verdictGate === true,
    };
    const task: AssignmentFacts = {
      taskId, sessionId, spec, receipt, generation: 1, revision: 0, assignedAt: now, updatedAtMs: now,
      predecessorSessionId: previous?.sessionId, state: "queued", started: false, pendingStart: true, queuedAt: now,
      lastProgressAtMs: now, toolCount: 0, backgroundCount: 0, identicalErrorCount: 0, appendReceipts: [],
      review: "none", reviewAttempts: 0, reportKey: `${taskId}:1`,
    };
    if (previous) {
      previous.successorSessionId = sessionId;
      this.closeFacts(previous, "taken_over");
    }
    this.store.save(task, "open", previous);
    if (previous) this.release(previous.sessionId);
    onSaved?.(sessionId);
    if (input.runFn) this.runners.set(sessionId, input.runFn);
    this.pump();
    return receipt;
  }

  private pump(): void {
    if (this.pumping || this.disposed) return;
    this.pumping = true;
    try {
      while (this.getRunningCount() < this.maxConcurrent) {
        const id = this.store.ids("first")[0];
        if (!id) break;
        const task = this.store.get(id);
        if (!task || task.completion || !task.pendingStart) break;
        const active = this.active.get(id);
        let run = this.runners.get(id);
        if (!active && !run) {
          if (!this.factory) break;
          try {
            run = this.factory(structuredClone(task.spec));
            if (typeof run !== "function") throw new Error("runner_unavailable");
          } catch (error) {
            this.fail(task, errorText(error));
            continue;
          }
        }
        task.state = "running";
        task.started = true;
        task.pendingStart = false;
        task.lastProgressAtMs = this.nowFn();
        this.store.save(task, active ? "resume" : "start");
        if (active) {
          for (const wake of active.wake.splice(0)) wake();
        } else {
          void this.execute(task, run!).catch(error => this.onEvent?.("bunny.assignment.error", { sessionId: id, error: errorText(error) }));
        }
      }
    } finally { this.pumping = false; }
  }

  private async execute(task: AssignmentFacts, run: AssignmentRunner): Promise<void> {
    const { sessionId: id, generation, taskId, spec } = task;
    const exec: Execution = { generation, controller: new AbortController(), wake: [] };
    this.active.set(id, exec);
    const signal = exec.controller.signal;
    let outcome: AssignmentRunOutcome;
    try {
      outcome = await run({ sessionId: id, taskId, generation, signal, objective: spec.objective, attachments: spec.attachments ?? [],
        waitForSlot: async () => {
          signal.throwIfAborted();
          if (!["running", "stalled"].includes(this.store.get(id)?.state ?? "")) await new Promise<void>(resolve => exec.wake.push(resolve));
          signal.throwIfAborted();
        } });
    } catch (error) { outcome = { finalText: "", error: errorText(error) || "runner_failed" }; }
    if (this.disposed || this.active.get(id) !== exec) return;
    this.active.delete(id);
    try {
      const current = this.store.get(id);
      if (!current || current.taskId !== taskId || current.generation !== generation || current.completion || !current.started) return;
      current.started = false;
      current.pendingStart = false;
      current.toolCount = 0;
      if (current.pendingAppend) {
        this.startAppend(current, current.pendingAppend);
      } else if (outcome.userStopped) {
        current.state = "stopped";
        this.store.save(current, "stopped");
      } else if (outcome.error) {
        this.fail(current, outcome.error);
      } else {
        current.outcome = outcome;
        current.error = undefined;
        this.finishOutcome(current);
      }
    } finally { this.pump(); }
  }

  private blocked(t: AssignmentFacts): AssignmentState | undefined {
    if (this.bridge.listPendingPermissions().some(p => p.sessionId === t.sessionId)) return "waiting_approval";
    if (this.bridge.listPendingQuestionnaires().some(q => !q.async && (q.sessionId === t.sessionId || q.originTaskId === t.taskId))) return "waiting_answer";
    if (t.backgroundCount) return "running";
  }

  private readonly syncWaits = () => {
    if (this.disposed) return;
    for (const id of this.store.ids("all")) {
      const t = this.store.get(id);
      if (!t || t.completion || (!t.started && !t.outcome) || t.review !== "none") continue;
      const wait = this.blocked(t);
      if (wait && wait !== "running" && wait !== t.state) {
        t.state = wait;
        t.pendingStart = false;
        this.store.save(t, "waiting");
      } else if ((!wait || wait === "running") && t.state.startsWith("waiting_")) {
        if (t.outcome) this.finishOutcome(t);
        else this.queue(t, "ready");
      }
    }
    this.pump();
  };

  private queue(t: AssignmentFacts, event: string): void {
    t.pendingStart = true;
    t.queuedAt = this.nowFn();
    t.state = "queued";
    this.store.save(t, event);
  }

  private abort(id: string): void {
    const exec = this.active.get(id);
    exec?.controller.abort();
    for (const wake of exec?.wake.splice(0) ?? []) wake();
  }

  private release(id: string): void {
    this.runners.delete(id);
    this.abort(id);
    this.reviews.get(id)?.abort();
    this.reviews.delete(id);
  }

  private closeFacts(t: AssignmentFacts, reason: AssignmentCompletion["reason"], automatic = false): void {
    const state = reason === "cancelled" || reason === "taken_over" ? reason : "completed";
    t.completion = { state, reason, by: ["user_marked", "user_round", "cancelled"].includes(reason) ? "user" : "assigner",
      atMs: this.nowFn(), automatic, reReviewed: t.reReviewed === true };
    t.state = state;
    t.started = t.pendingStart = false;
    t.pendingAppend = undefined;
    t.review = "finished";
    t.reviewError = undefined;
    if (reason !== "user_round" && reason !== "user_marked" && !t.report?.delivered) t.report = undefined;
  }

  private fail(t: AssignmentFacts, error: string): void {
    t.state = "failed";
    t.started = t.pendingStart = false;
    t.pendingAppend = undefined;
    t.backgroundCount = t.toolCount = 0;
    t.error = error;
    t.review = "none";
    t.outcome = undefined;
    const firstLine = error.split(/\r?\n/, 1)[0]!.slice(0, 200);
    this.report(t, `任务失败：${firstLine}`, failureKey(t, error));
    this.store.save(t, "failed");
  }

  private finishOutcome(t: AssignmentFacts): void {
    const waiting = this.blocked(t);
    t.stallReason = undefined;
    if (waiting) {
      t.state = waiting;
      this.store.save(t, "result");
      return;
    }
    t.state = "completed"; // End of the worker round, not a closure.
    this.report(t, t.outcome!.finalText || t.spec.title, t.reportKey);
    if (userSources.has(t.spec.turnSource ?? t.spec.via ?? "")) {
      this.closeFacts(t, "user_round");
      this.store.save(t, "user_round");
      return;
    }
    t.review = t.spec.verdictGate ? "verdictReviewing" : "reviewing";
    this.store.save(t, "result");
    if (this.reviewer) this.runReview(t);
    else if (!t.spec.verdictGate) this.reviewFailure(t, "reviewer_unavailable");
  }

  private reviewTarget(id: string, expected: ReviewIdentity): AssignmentFacts | undefined {
    const t = this.owned(id, expected.assignerSessionId);
    if (!t || t.generation !== expected.generation || t.reportKey !== expected.reportKey ||
        (expected.taskId !== undefined && expected.taskId !== t.taskId) ||
        (expected.assignedAt !== undefined && expected.assignedAt !== t.assignedAt)) return;
    return t;
  }

  private reviewFailure(t: AssignmentFacts, error: string, stopped = false): void {
    t.state = "review_failed";
    t.review = stopped ? "stopped" : "failed";
    t.reviewError = error;
    t.verdictGateReleased = t.spec.verdictGate;
    this.store.save(t, stopped ? "review_stopped" : "review_failed");
  }

  private runReview(task: AssignmentFacts): void {
    const id = task.sessionId;
    if (!this.reviewer || this.disposed || this.reviews.has(id)) return;
    const reviewer = this.reviewer;
    const controller = new AbortController();
    this.reviews.set(id, controller);
    const review = async () => {
      while (!controller.signal.aborted) {
        const t = this.reviewTarget(id, task);
        if (!t || !["reviewing", "verdictReviewing"].includes(t.review)) return;
        if (!reviewRetry(t)) return this.reviewFailure(t, t.reviewError || "review_interrupted");
        t.reviewAttempts++;
        this.store.save(t, "review_started");
        let verdict: AssignmentVerdict | void;
        try {
          controller.signal.throwIfAborted();
          verdict = await reviewer(structuredClone(t), controller.signal);
          if (controller.signal.aborted) return;
          if (!verdict && t.spec.verdictGate) throw new Error("missing_verdict");
          if (verdict && !this.validVerdict(t, verdict)) throw new Error("invalid_verdict");
        } catch (error) {
          if (controller.signal.aborted) return;
          const current = this.reviewTarget(id, task);
          if (!current || current.review !== t.review) return;
          if (error instanceof Error && error.name === "AbortError") return this.reviewFailure(current, "stopped", true);
          if (!reviewRetry(current)) return this.reviewFailure(current, errorText(error));
          current.reviewError = errorText(error);
          this.store.save(current, "review_retry");
          continue;
        }
        const current = this.reviewTarget(id, task);
        if (!current || current.review !== t.review) return;
        current.reviewError = undefined;
        if (current.spec.verdictGate && verdict) {
          this.recordVerdict(id, task, verdict);
        } else {
          if (verdict) current.verdict = verdict;
          if (verdict && verdict.verdict !== "pass") return this.reviewFailure(current, verdict.notes || verdict.verdict);
          this.closeFacts(current, "review_passed", !verdict);
          this.store.save(current, "review_passed");
        }
        return;
      }
    };
    void review().catch(error => this.onEvent?.("bunny.assignment.error", { sessionId: id, error: errorText(error) }))
      .finally(() => { if (this.reviews.get(id) === controller) this.reviews.delete(id); });
  }

  private validVerdict(t: AssignmentFacts, v: AssignmentVerdict): boolean {
    return Number.isSafeInteger(v.revision) && v.revision > 0 && ["pass", "fail", "partial"].includes(v.verdict)
      && ["runtime", "bunny", "verifier"].includes(v.source) && v.reviewerSessionId !== t.sessionId
      && Array.isArray(v.evidence) && v.evidence.every(e => typeof e === "string");
  }

  recordVerdict(id: string, expected: ReviewIdentity, verdict: AssignmentVerdict): CommandResult {
    const t = this.reviewTarget(id, expected);
    if (!t || !["verdictReviewing", "awaitingConclusion"].includes(t.review) || !this.validVerdict(t, verdict)
        || verdict.revision <= (t.verdict?.revision ?? 0)
        || (t.verdict?.reviewerSessionId && t.verdict.reviewerSessionId !== verdict.reviewerSessionId)) return refused("stale_or_invalid_verdict");
    t.verdict = verdict;
    t.verdictClaim = undefined;
    t.reviewError = undefined;
    t.review = "awaitingConclusion";
    this.store.save(t, "verdict");
    return { ok: true };
  }

  claimVerdict(id: string, expected: ReviewIdentity, revision: number): CommandResult & { verdict?: AssignmentVerdict } {
    const t = this.reviewTarget(id, expected);
    if (!t || t.review !== "awaitingConclusion" || !t.verdict || t.verdict.revision !== revision) return refused("stale_verdict");
    if (t.verdictClaim !== revision) {
      t.verdictClaim = revision;
      this.store.save(t, "claim_verdict");
    }
    return { ok: true, verdict: t.verdict };
  }

  concludeAssignment(id: string, expected: ReviewIdentity, revision: number): CommandResult {
    const t = this.reviewTarget(id, expected);
    if (!t || t.review !== "awaitingConclusion" || !t.verdict || t.verdict.revision !== revision
        || t.verdictClaim !== revision || t.verdict.verdict !== "pass") return refused("unconfirmed_verdict");
    this.closeFacts(t, "review_passed");
    this.store.save(t, "review_passed");
    return { ok: true, state: t.state };
  }

  markCompleted(id: string, owner?: string): CommandResult {
    const t = this.owned(id, owner);
    if (!t || t.pendingStart || t.started || this.blocked(t)) return refused("not_ready");
    this.closeFacts(t, "user_marked");
    this.store.save(t, "user_marked");
    this.release(id);
    return { ok: true, state: t.state };
  }

  private stopReview(id: string, t: AssignmentFacts): CommandResult {
    if (t.review !== "reviewing" && t.review !== "verdictReviewing") return refused("not_reviewing");
    this.reviewFailure(t, "stopped", true);
    this.reviews.get(id)?.abort();
    this.reviews.delete(id);
    return { ok: true, state: t.state };
  }

  retryReview(id: string, expected: ReviewIdentity, userRequested = false): CommandResult {
    const t = this.reviewTarget(id, expected);
    if (!this.reviewer || !t?.outcome || !["stopped", "failed"].includes(t.review) || !userRequested) return refused("review_not_requested");
    const lease=t.spec.goalOwner?this.goalReentry?.(t):undefined;
    if(t.spec.goalOwner&&!lease)return refused('goal_owner_inactive');
    if(lease)t.spec.goalOwner=lease.binding;
    t.review = t.spec.verdictGate ? "verdictReviewing" : "reviewing";
    t.state = "completed";
    t.reviewError = t.verdict = t.verdictClaim = t.verdictGateReleased = undefined;
    t.reReviewed = true;
    t.reviewAttempts = 0;
    this.store.save(t, "resume_review");
    lease?.track(id);
    this.runReview(t);
    return { ok: true };
  }

  reopenOnLateResult(id: string, note: string, generation?: number): { reopened: boolean; reason?: string } {
    const t = this.store.get(id);
    if (!t?.completion || !reopensOnBackgroundResult(t.completion) || (generation !== undefined && generation !== t.generation)) {
      return { reopened: false, reason: "only_auto_passed_tasks_reopen" };
    }
    t.completion = undefined;
    t.generation++;
    t.assignedAt = Math.max(this.nowFn(), t.assignedAt + 1);
    t.reportKey = `${t.taskId}:${t.generation}`;
    t.report = t.verdict = t.verdictClaim = t.reReviewed = undefined;
    t.reviewAttempts = 0;
    t.outcome = { ...t.outcome, finalText: `${t.outcome?.finalText ?? ""}\n${note}` };
    this.finishOutcome(t);
    return { reopened: true };
  }

  private report(t: AssignmentFacts, summary: string, key: string, origin = t.spec.originChannel ?? "root"): ReportQueueItem | undefined {
    if (t.spec.reportBack === false || t.lastReportedKey === key) return;
    if (t.report?.reportKey === key) return t.report;
    t.reportKey = key;
    const report = t.report = {
      reportId: `rep_${t.sessionId}_g${t.generation}`, reportKey: key, assignmentSessionId: t.sessionId,
      assignerSessionId: t.spec.assignerSessionId, originChannel: origin, generation: t.generation,
      summary, attempts: 0, delivered: false, lastAttemptMs: 0, createdAtMs: this.nowFn(),
    };
    if (this.delivery) queueMicrotask(() => {
      if (!this.disposed && this.delivery) this.sweepReports(this.delivery, t.sessionId);
    });
    return report;
  }

  enqueueReport(item: Pick<AssignmentFacts, "sessionId" | "generation">, summary: string, originChannel?: string): ReportQueueItem {
    const t = this.owned(item.sessionId);
    if (!t || t.generation !== item.generation || t.started || t.pendingStart || this.blocked(t)) throw new Error("stale_or_unfinished_assignment");
    if (t.report) return t.report;
    const report = this.report(t, summary, t.reportKey, originChannel);
    if (!report) throw new Error("report_disabled");
    this.store.save(t, "report_pending");
    return report;
  }

  setReportDelivery(deliver: (item: ReportQueueItem) => boolean | "pending"): void { this.delivery = deliver; }

  private reportFor(owner: string, reportId: string) {
    const match = /^rep_(.+)_g(\d+)$/.exec(reportId);
    if (!match) return;
    const t = this.store.get(match[1]!);
    if (!t?.report || t.report.delivered || t.report.reportId !== reportId || t.report.reportKey !== t.reportKey ||
        t.generation !== Number(match[2]) || t.spec.assignerSessionId !== owner || this.archived(t) || t.spec.reportBack === false) return;
    return t;
  }

  canReceiveReport(owner: string, reportId: string) { return !!this.reportFor(owner, reportId); }

  acknowledgeReport(owner: string, reportId: string) {
    const t = this.reportFor(owner, reportId);
    if (!t?.report) return;
    t.report.delivered = true;
    t.report.lastError = undefined;
    t.lastReportedKey = t.reportKey;
    this.store.save(t, "report_delivered");
  }

  private archived(t: AssignmentFacts): boolean {
    return !!t.spec.spaceId && (!!this.bridge.bunnyDb.prepare("SELECT 1 FROM local_runtime_task_spaces WHERE id=? AND archived_at_ms IS NOT NULL").get(t.spec.spaceId)
      || this.hostStore.getHostConfigValue<{ archived?: boolean }>(`space.archived.${t.spec.spaceId}`)?.archived === true);
  }

  sweepReports(deliver: (item: ReportQueueItem) => boolean | "pending", onlyId?: string): { delivered: number; failed: number } {
    let delivered = 0, failed = 0;
    for (const id of onlyId ? [onlyId] : this.store.ids("reports")) {
      const t = this.store.get(id);
      const r = t?.report;
      if (!t || !r || r.delivered || r.generation !== t.generation || r.reportKey !== t.reportKey
          || t.spec.reportBack === false || this.archived(t) || this.blocked(t)
          || this.delivering.has(id) || (t.completion && !["user_round", "user_marked"].includes(t.completion.reason))) continue;
      const receipt = this.hostStore.reportReceiptState(r.assignerSessionId, `report_${r.reportId}`);
      if (receipt === 'pending') continue;
      if (receipt === 'received') {
        this.acknowledgeReport(r.assignerSessionId, r.reportId);
        delivered++;
        continue;
      }
      if (r.attempts >= MAX_REPORT_DELIVERIES) continue;
      this.delivering.add(id);
      try {
        r.attempts++;
        r.lastAttemptMs = this.nowFn();
        r.lastError = "delivery_unconfirmed";
        this.store.save(t, "report_attempt");
        let accepted = false;
        let error = "delivery_rejected";
        try {
          const result = deliver({ ...r });
          if (result === "pending") continue;
          accepted = result === true;
        } catch (e) { error = errorText(e); }
        const current = this.store.get(id);
        if (!current?.report || current.report.reportId !== r.reportId || current.report.reportKey !== r.reportKey) continue;
        if (accepted) {
          current.report.delivered = true;
          current.report.lastError = undefined;
          current.lastReportedKey = current.reportKey;
          delivered++;
        } else {
          current.report.lastError = error;
          failed++;
        }
        this.store.save(current, accepted ? "report_delivered" : "report_failed");
      } finally { this.delivering.delete(id); }
    }
    return { delivered, failed };
  }

  retryReport(id: string, reportId: string): CommandResult {
    const t = this.store.get(id);
    if (!t?.report || t.report.reportId !== reportId || t.report.delivered || this.delivering.has(id)) return refused("report_unavailable");
    if (!this.reportFor(t.spec.assignerSessionId, reportId) || this.blocked(t) || t.report.attempts < MAX_REPORT_DELIVERIES) return refused('report_not_exhausted');
    if (this.hostStore.reportReceiptState(t.spec.assignerSessionId, `report_${reportId}`) !== 'retry') return refused('report_in_flight');
    t.report.attempts = 0;
    this.store.save(t, "manual_resend");
    if (this.delivery) this.sweepReports(this.delivery, id);
    return { ok: true };
  }

  private activity(id: string, generation?: number): AssignmentFacts | undefined {
    if (this.disposed) return;
    const t = this.owned(id);
    if (!t || (!t.started && !t.backgroundCount) || (generation !== undefined && generation !== t.generation)) return;
    t.lastProgressAtMs = this.nowFn();
    if (t.state === "stalled") t.state = "running";
    t.stallReason = undefined;
    return t;
  }

  recordProgress(id: string, generation?: number): void {
    const t = this.activity(id, generation);
    if (t) this.store.save(t, "progress");
  }

  recordToolStart(id: string, generation?: number): void {
    const t = this.activity(id, generation);
    if (!t) return;
    t.toolCount++;
    this.store.save(t, "tool_started");
  }

  recordToolSuccess(id: string, generation?: number): void {
    const t = this.activity(id, generation);
    if (!t) return;
    t.toolCount = Math.max(0, t.toolCount - 1);
    t.identicalErrorCount = 0;
    t.lastErrorSignature = undefined;
    this.store.save(t, "tool_finished");
  }

  recordTaskError(item: string | Pick<AssignmentFacts, "sessionId" | "generation">, message: string, tool = "", generation?: number): AssignmentState {
    const id = typeof item === "string" ? item : item.sessionId;
    const t = this.activity(id, typeof item === "string" ? generation : item.generation);
    if (!t) return "failed";
    t.toolCount = Math.max(0, t.toolCount - 1);
    const signature = JSON.stringify([tool, message.trim()]);
    t.identicalErrorCount = signature === t.lastErrorSignature ? t.identicalErrorCount + 1 : 1;
    t.lastErrorSignature = signature;
    if (t.identicalErrorCount >= 3 && t.state === "running") {
      t.state = "stalled";
      t.stallReason = "repeated_error";
    }
    this.store.save(t, "tool_error");
    return t.state;
  }

  setBackgroundCount(id: string, count: number, generation?: number): void {
    const t = this.activity(id, generation);
    if (!t || !Number.isSafeInteger(count) || count < 0 || t.backgroundCount === count) return;
    t.backgroundCount = count;
    if (!count && !t.started && t.outcome) this.finishOutcome(t);
    else this.store.save(t, "background_changed");
    this.pump();
  }

  sweepStalledTasks(): string[] {
    const stalled: string[] = [];
    for (const id of this.store.ids("running")) {
      const t = this.owned(id);
      if (!t || t.state !== "running" || this.archived(t) || this.bridge.listPendingQuestionnaires()
          .some(q => q.sessionId === id || q.originTaskId === t.taskId)) continue;
      const quiet = this.nowFn() - t.lastProgressAtMs;
      if (t.toolCount || t.backgroundCount) {
        if (quiet < this.hungLimit) continue;
        t.stallReason = "hung_work";
        t.stopResult = this.active.has(id) ? "abort_requested_unconfirmed" : "no_execution_handle";
        this.closeFacts(t, "stalled");
        this.store.save(t, "hung_released");
        this.release(id);
      } else {
        if (quiet < STALL_TIMEOUT_MS) continue;
        t.state = "stalled";
        t.stallReason = "no_progress";
        this.store.save(t, "stalled");
      }
      stalled.push(id);
    }
    this.pump();
    return stalled;
  }

  private owned(id: string, owner?: string): AssignmentFacts | undefined {
    const task = this.store.get(id);
    if (!task || task.completion || (owner !== undefined && task.spec.assignerSessionId !== owner)) return;
    const row = this.bridge.getAssignment(id);
    if (!row || row.assignerSessionId !== task.spec.assignerSessionId || ["cancelled", "taken_over"].includes(row.state)) return;
    return task;
  }

  stopAssignment(id: string, owner?: string): CommandResult {
    const t = this.owned(id, owner);
    if (!t || t.pendingStart && !t.started) return refused("not_running");
    if (t.review !== "none") return this.stopReview(id, t);
    if (!t.started && !t.backgroundCount) return refused("not_running");
    t.pendingStart = t.started = false;
    t.pendingAppend = undefined;
    t.state = "stopped";
    t.stopResult = "abort_requested";
    t.backgroundCount = t.toolCount = 0;
    t.outcome = undefined;
    this.store.save(t, "stop");
    this.abort(id);
    this.pump();
    return { ok: true, state: t.state };
  }

  cancelAssignment(id: string, owner?: string): CommandResult {
    const t = this.owned(id, owner);
    if (!t) return refused("not_open_or_not_owned");
    this.closeFacts(t, "cancelled");
    this.store.save(t, "cancel");
    this.release(id);
    this.pump();
    return { ok: true, state: t.state };
  }

  appendToAssignment(id: string, input: AssignmentAppend & { assignerSessionId?: string; runFn?: AssignmentRunner }): CommandResult {
    const t = this.owned(id, input.assignerSessionId);
    if (!t) return refused("not_open_or_not_owned");
    const prior = t.appendReceipts.find(a => a.requestId === input.requestId);
    if (prior) return { ok: true, deduplicated: true, generation: prior.generation, state: t.state };
    if (t.pendingStart || t.pendingAppend) return refused("assignment_already_queued");
    if (!input.text.trim() || input.attachments?.some(a => !a.trim()) || !["rework", "supplement", "decision", "next_turn"].includes(input.reason)) return refused("invalid_append");
    if (t.backgroundCount || (!t.started && this.active.has(id))) return refused("execution_not_stopped");
    if (!input.runFn && !this.factory && !this.runners.has(id)) return refused("runner_unavailable");
    if (input.attachments?.length) {
      const known = new Set(this.hostStore.listPersistedMessages(t.spec.assignerSessionId).flatMap(m => m.attachments?.map(a => a.attachmentId) ?? []));
      if (input.attachments.some(id => !known.has(id) || !this.hostStore.getAttachment(id))) return refused("assignment_attachment_unavailable");
    }
    const lease=t.spec.goalOwner?this.goalReentry?.(t):undefined;
    if(t.spec.goalOwner&&!lease)return refused('goal_owner_inactive');
    if(lease)t.spec.goalOwner=lease.binding;
    const { runFn, assignerSessionId, ...append } = input;
    const generation = t.generation + 1;
    if (input.requestId) t.appendReceipts.push({ requestId: input.requestId, generation });
    if (t.started) {
      t.pendingAppend = append;
      this.store.save(t, "append");
      lease?.track(id);
      if (runFn) this.runners.set(id, runFn);
      if (input.reason !== "next_turn" && input.mode !== "next_turn") this.abort(id);
    } else {
      this.startAppend(t, append);
      lease?.track(id);
      if (runFn) this.runners.set(id, runFn);
      this.pump();
    }
    return { ok: true, generation, state: this.store.get(id)?.state };
  }

  private startAppend(t: AssignmentFacts, input: AssignmentAppend): void {
    const id = t.sessionId;
    t.generation++;
    t.assignedAt = Math.max(this.nowFn(), t.assignedAt + 1);
    t.spec.objective += `\n\n[${input.reason}] ${input.text}`;
    t.spec.attachments = [...(t.spec.attachments ?? []), ...(input.attachments ?? [])];
    t.spec.via = input.via ?? "send";
    t.spec.turnSource = input.turnSource;
    t.verdictGateReleased = t.reReviewed = t.stallReason = undefined;
    t.pendingAppend = t.report = t.outcome = t.verdict = t.verdictClaim = undefined;
    t.review = "none";
    t.reviewAttempts = t.identicalErrorCount = t.toolCount = 0;
    t.error = t.reviewError = t.lastErrorSignature = t.stopResult = undefined;
    t.reportKey = `${t.taskId}:${t.generation}`;
    this.queue(t, "reassign");
    this.reviews.get(id)?.abort();
    this.reviews.delete(id);
    if (this.factory) this.runners.delete(id);
  }

  takeoverAssignment(id: string, spec: AssignmentSpec & { runFn?: AssignmentRunner; operationId?: string }): {
    ok: boolean; predecessorSessionId?: string; successor?: AssignmentDispatchReceipt; error?: string;
  } {
    const requestId = spec.operationId ?? spec.requestId;
    const prior = this.store.request(spec.assignerSessionId, requestId);
    if (prior) return prior.predecessorSessionId === id
      ? { ok: true, predecessorSessionId: id, successor: { ...prior.receipt, deduplicated: true } } : refused("request_id_conflict");
    const old = this.owned(id, spec.assignerSessionId);
    if (!old || spec.spaceId !== old.spec.spaceId) return refused("not_open_or_not_owned");
    if (this.active.has(id) || old.backgroundCount || old.started) {
      this.abort(id);
      return refused("execution_not_stopped");
    }
    if(!spec.title.trim()||!spec.objective.trim())return refused('invalid_assignment');
    const lease=old.spec.goalOwner?this.goalReentry?.(old):undefined;
    if(old.spec.goalOwner&&!lease)return refused('goal_owner_inactive');
    if(lease)old.spec.goalOwner=lease.binding;
    try {
      const successor = this.admit({ ...spec, requestId, worktree:old.spec.worktree,workspaceDir:old.spec.workspaceDir,
        agentType:old.spec.agentType,modelRef:old.spec.modelRef,attachments:old.spec.attachments }, old,lease?.track);
      return { ok: true, predecessorSessionId: id, successor };
    } catch (error) { return refused(errorText(error)); }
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
      generation: this.store.get(input.sessionId)?.generation ?? 1,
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
    if (input.sessionId !== this.bridge.mainSessionId || input.isRunningTool) {
      return { queued, outcome: "waited" };
    }
    return { queued, outcome: "preempted" };
  }

  governSpace(input: Parameters<LocalBunnyRuntimeBridge["governSpace"]>[0]) {
    return this.bridge.governSpace(input);
  }
}
