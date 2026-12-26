import type { AssignmentRecord, AssignmentState } from "../../../../protocol/types.js";
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";

export interface AssignmentSpec {
  goalOwner?:string;
  requestId?: string;
  assignerSessionId: string;
  spaceId: string | null;
  title: string;
  objective: string;
  userWords?: string;
  goal?: string;
  depth?: number;
  turnSource?: string;
  model?: string | null;
  workspaceDir?: string | null;
  agentType?: string;
  worktree?: boolean;
  modelRef?: string;
  originChannel?: string;
  via?: string;
  reportBack?: boolean;
  verdictGate?: boolean;
  doneWhen?: string[];
  attachments?: string[];
}

export interface AssignmentRunOutcome {
  finalText: string;
  // Child-supplied claims are inputs to independent review only.
  hasStructuredVerification?: boolean;
  verificationPassed?: boolean;
  verificationNotes?: string;
  evidencePaths?: string[];
  turnId?: string;
  fileVersions?: Record<string, string>;
  checks?: Array<{ criterion: string; passed: boolean; detail: string }>;
  error?: string;
  userStopped?: boolean;
}

export interface AssignmentDispatchReceipt {
  taskId: string;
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
  generation: number;
  summary: string;
  attempts: number;
  delivered: boolean;
  lastAttemptMs: number;
  createdAtMs: number;
  lastError?: string;
  reportKey?: string;
}

export interface AssignmentVerdict {
  revision: number;
  verdict: "pass" | "fail" | "partial";
  source: "runtime" | "bunny" | "verifier";
  evidence: string[];
  notes?: string;
  risks?: string[];
  unchecked?: string[];
  reviewerSessionId?: string;
}

export interface ReviewIdentity {
  taskId?: string;
  assignedAt?: number;
  assignerSessionId?: string;
  generation: number;
  reportKey: string;
}

export interface AssignmentAppend {
  requestId?: string;
  reason: "rework" | "supplement" | "decision" | "next_turn";
  text: string;
  attachments?: string[];
  mode?: "next_turn" | "preempt";
  turnSource?: string;
  startedAt?: number;
  via?: string;
}

export interface AssignmentCompletion {
  state: "completed" | "taken_over" | "cancelled";
  reason: "review_passed" | "user_marked" | "user_round" | "taken_over" | "cancelled" | "stalled";
  by: "user" | "assigner";
  atMs: number;
  automatic?: boolean;
  reReviewed?: boolean;
}

export interface AssignmentFacts {
  sessionId: string;
  taskId: string;
  spec: AssignmentSpec;
  generation: number;
  revision: number;
  assignedAt: number;
  updatedAtMs: number;
  receipt: AssignmentDispatchReceipt;
  predecessorSessionId?: string;
  successorSessionId?: string;
  state: AssignmentState;
  pendingStart: boolean;
  queuedAt?: number;
  queueSeq?: number;
  started: boolean;
  pendingAppend?: AssignmentAppend;
  appendReceipts: Array<{ requestId: string; generation: number }>;
  lastProgressAtMs: number;
  stallReason?: "no_progress" | "repeated_error" | "hung_work";
  lastReportedKey?: string;
  verdictGateReleased?: boolean;
  reReviewed?: boolean;
  toolCount: number;
  backgroundCount: number;
  identicalErrorCount: number;
  lastErrorSignature?: string;
  error?: string;
  stopResult?: string;
  outcome?: AssignmentRunOutcome;
  reportKey: string;
  report?: ReportQueueItem;
  review: "none" | "reviewing" | "verdictReviewing" | "awaitingConclusion" | "failed" | "stopped" | "finished";
  reviewAttempts: number;
  reviewError?: string;
  verdict?: AssignmentVerdict;
  verdictClaim?: number;
  completion?: AssignmentCompletion;
}

/** The task projection, transition journal and current outbox entry share one SQLite commit. */
export class AssignmentStore {
  private readonly bridge: LocalBunnyRuntimeBridge;
  private readonly now: () => number;

  constructor(bridge: LocalBunnyRuntimeBridge, now: () => number) {
    this.bridge = bridge;
    this.now = now;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sunny_assignment_facts (
        session_id TEXT PRIMARY KEY, task_id TEXT UNIQUE NOT NULL, revision INTEGER NOT NULL,
        assigner TEXT NOT NULL, request_id TEXT, queue_seq INTEGER, occupied INTEGER NOT NULL,
        pending_report INTEGER NOT NULL, facts_json TEXT NOT NULL, UNIQUE(assigner, request_id)
      );
      CREATE INDEX IF NOT EXISTS sunny_assignment_fifo ON sunny_assignment_facts(queue_seq);
      CREATE INDEX IF NOT EXISTS sunny_assignment_running ON sunny_assignment_facts(occupied);
      CREATE INDEX IF NOT EXISTS sunny_assignment_outbox ON sunny_assignment_facts(pending_report);
    `);
  }

  private get db() { return this.bridge.bunnyDb; }

  get(id: string): AssignmentFacts | undefined {
    const row = this.db.prepare(`SELECT facts_json, space_id FROM sunny_assignment_facts
      JOIN local_runtime_assignment_tasks USING(session_id) WHERE session_id=?`).get(id);
    if (!row) return;
    const task: AssignmentFacts = JSON.parse(String(row.facts_json));
    task.spec.spaceId = row.space_id == null ? null : String(row.space_id);
    return task;
  }

  request(owner: string, requestId?: string): AssignmentFacts | undefined {
    if (!requestId) return;
    const row = this.db.prepare("SELECT session_id FROM sunny_assignment_facts WHERE assigner=? AND request_id=?").get(owner, requestId);
    return row && this.get(String(row.session_id));
  }

  count(kind: "running" | "queued"): number {
    const filter = kind === "running" ? "occupied=1" : "queue_seq IS NOT NULL";
    return Number(this.db.prepare(`SELECT COUNT(*) AS n FROM sunny_assignment_facts WHERE ${filter}`).get()!.n);
  }

  ids(filter: "all" | "first" | "running" | "reports"): string[] {
    const query = { all: "", first: "WHERE queue_seq IS NOT NULL ORDER BY queue_seq LIMIT 1",
      running: "WHERE occupied=1", reports: "WHERE pending_report=1" }[filter];
    return this.db.prepare(`SELECT session_id FROM sunny_assignment_facts ${query}`).all().map(row => String(row.session_id));
  }

  save(task: AssignmentFacts, event: string, predecessor?: AssignmentFacts): void {
    const changed: AssignmentRecord[] = [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      changed.push(this.write(task, event));
      if (predecessor) changed.push(this.write(predecessor, "taken_over"));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    for (const record of changed) {
      // A failed observer cannot undo a committed admission or block its runner.
      try { this.bridge.emit("assignment.updated", record); } catch { /* recover via snapshot */ }
    }
  }

  private write(t: AssignmentFacts, event: string): AssignmentRecord {
    const { sessionId, spec } = t;
    const previous = this.bridge.getAssignment(sessionId);
    const now = t.updatedAtMs = this.now();
    const revision = t.revision + 1;
    const payload = { taskId: t.taskId, generation: t.generation, assignedAt: t.assignedAt, revision, state: t.state,
      reportKey: t.reportKey, review: t.review, completion: t.completion, error: t.error ?? t.reviewError,
      verdict: t.verdict, verdictClaim: t.verdictClaim, successorSessionId: t.successorSessionId,
      predecessorSessionId: t.predecessorSessionId, append: t.pendingAppend, report: t.report,
      outcome: event === "result" || event === "user_round" ? t.outcome : undefined,
      lastProgressAtMs: t.lastProgressAtMs, stallReason: t.stallReason, stopResult: t.stopResult,
      reviewAttempts: t.reviewAttempts, verdictGateReleased: t.verdictGateReleased };
    const log = this.db.prepare(`INSERT INTO local_runtime_assignment_task_events
      (session_id,event_type,payload_json,created_at_ms) VALUES(?,?,?,?)`).run(sessionId, event, JSON.stringify(payload), now);
    if (t.pendingStart) t.queueSeq ??= Number(log.lastInsertRowid);
    else { delete t.queueSeq; delete t.queuedAt; }
    const occupied = !t.completion && (t.state === "running" || t.state === "stalled");
    const result = this.db.prepare(`INSERT INTO sunny_assignment_facts
      (session_id,task_id,revision,assigner,request_id,queue_seq,occupied,pending_report,facts_json)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision,
      queue_seq=excluded.queue_seq,occupied=excluded.occupied,pending_report=excluded.pending_report,
      facts_json=excluded.facts_json WHERE revision=? AND task_id=?`)
      .run(sessionId, t.taskId, revision, spec.assignerSessionId, spec.requestId ?? null, t.queueSeq ?? null,
        Number(occupied), Number(Boolean(t.report && !t.report.delivered)), JSON.stringify({ ...t, revision }), t.revision, t.taskId);
    if (!result.changes) throw new Error("stale_assignment_revision");
    t.revision = revision;
    const record: AssignmentRecord = {
      sessionId, assignerSessionId: spec.assignerSessionId, spaceId: spec.spaceId, title: spec.title,
      model: spec.model ?? null, workspaceDir: spec.workspaceDir ?? null, state: t.state,
      verdict: t.completion?.reason === "stalled" ? "异常停滞，已释放；执行进程可能仍在运行" :
        t.error ?? t.reviewError ?? t.verdict?.notes ?? t.completion?.reason ?? null,
      createdAtMs: previous?.createdAtMs ?? now, updatedAtMs: now,
    };
    this.db.prepare(`INSERT INTO local_runtime_assignment_tasks
      (session_id,assigner_session_id,space_id,title,state,model,workspace_dir,verdict,created_at_ms,updated_at_ms)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET state=excluded.state,
      verdict=excluded.verdict,updated_at_ms=excluded.updated_at_ms`)
      .run(sessionId, record.assignerSessionId, record.spaceId, record.title, record.state,
        record.model, record.workspaceDir, record.verdict, record.createdAtMs, now);
    if (!previous && spec.spaceId) {
      this.db.prepare(`INSERT INTO local_runtime_task_space_sessions(space_id,session_id,created_at_ms) VALUES(?,?,?)`)
        .run(spec.spaceId, sessionId, now);
    }
    return record;
  }
}
