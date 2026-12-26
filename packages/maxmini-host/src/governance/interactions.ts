import { randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { DatabaseSync } from "node:sqlite";
import type { AskQuestionnaireReplyAnswer as Answer, PendingPermissionRequest as Permission,
  PendingQuestionnaire, PermissionDecision, QuestionnaireStep } from "../../../../protocol/types.js";
import { inTransaction } from "../db/bunny-schema.js";

export type Questionnaire = Omit<PendingQuestionnaire, "steps"> & {
  steps: (QuestionnaireStep & { allowFreeText?: boolean })[];
  expiresAtMs?: number | null;
};
export interface ReplyOwner { sessionId?: string; spaceId?: string | null; originTaskId?: string | null; version?: number }
type Kind = "permission" | "questionnaire";
type Receipt = { decision: PermissionDecision; resolvedAtMs: number; decidedBy?: string };
type AnswerReceipt = { answers: Answer[]; submittedAt: number };
export interface DecisionResult {
  resolvedIds: string[]; decision: PermissionDecision; conflict?: boolean; rejectedReason?: string;
  authoritativeDecision?: PermissionDecision; deduplicated?: boolean; receipts?: Record<string, Receipt>;
}
export interface ReplyResult { ok: boolean; statusCode: number; error?: string; alreadyAnswered?: boolean; submittedAt?: number }
const owners = new Map<string, EventEmitter>();

function validIds(items: { id: string }[]) {
  return items.every(i => typeof i.id === "string" && i.id.trim() === i.id && i.id.length > 0)
    && new Set(items.map(i => i.id)).size === items.length;
}
function matches(q: ReplyOwner, owner: ReplyOwner) {
  return (owner.sessionId === undefined || owner.sessionId === q.sessionId)
    && (owner.spaceId === undefined || owner.spaceId === q.spaceId)
    && (owner.originTaskId === undefined || owner.originTaskId === (q.originTaskId ?? null))
    && (owner.version === undefined || owner.version === q.version);
}
function validatedAnswers(q: Questionnaire, answers: Answer[]): Answer[] | string {
  if (!Array.isArray(answers) || !answers.length) return "answers_required";
  const byId = new Map<string, Answer>();
  for (const a of answers) {
    const step = q.steps.find(s => s.id === a?.stepId);
    if (!step) return "unknown_step";
    if (byId.has(step.id)) return "duplicate_step";
    const ids = a.selectedOptionIds;
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => !step.options.some(o => o.id === id))) return "invalid_option";
    if (step.selectionMode === "single" && ids.length > 1) return "single_select_violation";
    if (a.freeText !== undefined && typeof a.freeText !== "string") return "invalid_free_text";
    const freeText = a.freeText?.trim();
    if (freeText && (step.allowFreeText === false || (step.allowFreeText !== true && !ids.length && step.options.length))) return "free_text_not_allowed";
    if (!ids.length && !freeText) return "empty_answer";
    byId.set(step.id, { stepId: step.id, selectedOptionIds: [...ids].sort(), ...(freeText ? { freeText } : {}) });
  }
  if (byId.size !== q.steps.length) return "missing_step";
  return q.steps.map(s => byId.get(s.id)!);
}

export class Interactions {
  private readonly owner = randomUUID();
  constructor(private db: DatabaseSync, private events: EventEmitter, private now: () => number) {
    // Only a live tool waiter may receive an approval. Questionnaires survive restarts.
    inTransaction(db, () => {
      for (const row of db.prepare("SELECT DISTINCT owner FROM sunny_interactions WHERE status='pending' AND kind='permission'").all()) {
        if (!owners.has(String(row.owner))) this.expireOwner(String(row.owner));
      }
    });
    owners.set(this.owner, events);
  }
  private expireOwner(owner: string) {
    this.db.prepare("UPDATE sunny_interactions SET status='expired' WHERE kind='permission' AND owner=? AND status='pending'").run(owner);
  }
  close() {
    this.expireOwner(this.owner);
    owners.delete(this.owner);
  }
  private notify(owner: string, event: string, payload: object) {
    (owners.get(owner) ?? this.events).emit(event, payload);
  }
  expire() {
    const rows = this.db.prepare(`UPDATE sunny_interactions SET status='expired' WHERE status='pending' AND expires_at<=?
      RETURNING kind,request_id,owner`).all(this.now());
    for (const row of rows) {
      if (row.kind === "permission") this.notify(String(row.owner), "permission.resolved", { resolvedIds: [row.request_id], decision: "deny", status: "expired" });
      else this.notify(String(row.owner), "questionnaire.state", { requestId: row.request_id, status: "expired" });
    }
  }
  private get(kind: Kind, id: string) {
    return this.db.prepare("SELECT * FROM sunny_interactions WHERE kind=? AND request_id=?").get(kind, id);
  }
  private put(kind: Kind, req: Permission | Questionnaire, restore = false) {
    if (!req.requestId.trim() || !req.sessionId.trim() || !Number.isSafeInteger(req.version) || req.version! < 1) throw new Error("invalid_request");
    const inserted = inTransaction(this.db, () => {
      if (restore && this.get(kind, req.requestId)) return false;
      if (req.spaceId && this.db.prepare("SELECT 1 FROM local_runtime_task_spaces WHERE id=? AND archived_at_ms IS NOT NULL").get(req.spaceId)) throw new Error("space_archived");
      this.db.prepare(`INSERT INTO sunny_interactions(kind,request_id,session_id,space_id,owner,status,expires_at,request_json)
        VALUES(?,?,?,?,?,'pending',?,?)`).run(kind, req.requestId, req.sessionId, req.spaceId, this.owner, req.expiresAtMs ?? null, JSON.stringify(req));
      return true;
    });
    if (inserted && !restore) this.events.emit(`${kind}.ask`, req);
    this.expire();
  }
  permission(req: Omit<Permission, "createdAtMs"> & { createdAtMs?: number }): Permission {
    const full: Permission = { ...req, version: req.version ?? 1, status: "pending", createdAtMs: req.createdAtMs ?? this.now(),
      allowAlwaysSupported: req.riskLevel !== "high" && req.allowAlwaysSupported !== false };
    this.put("permission", full);
    return full;
  }
  questionnaire(q: Omit<Questionnaire, "createdAtMs"> & { createdAtMs?: number }, restore = false): Questionnaire {
    if (!q.steps.length || !validIds(q.steps) || q.steps.some(s => !validIds(s.options) || !["single", "multiple"].includes(s.selectionMode))) throw new Error("invalid_steps");
    const full: Questionnaire = { ...q, version: q.version ?? 1, status: "pending", createdAtMs: q.createdAtMs ?? this.now() };
    if (!restore || !q.status || q.status === "pending") this.put("questionnaire", full, restore);
    return full;
  }
  pending(kind: "permission"): Permission[];
  pending(kind: "questionnaire"): Questionnaire[];
  pending(kind: Kind) {
    this.expire();
    return this.db.prepare("SELECT request_json FROM sunny_interactions WHERE kind=? AND status='pending' ORDER BY rowid").all(kind)
      .map(r => JSON.parse(String(r.request_json)));
  }
  decide(ids: string[], decision: PermissionDecision, actor?: string, version?: number | Record<string, number>, owner: ReplyOwner = {}): DecisionResult {
    this.expire();
    const notify = new Map<string, string[]>();
    const result = inTransaction(this.db, (): DecisionResult => {
      const reject = (reason: string, authoritativeDecision?: PermissionDecision): DecisionResult => ({
        resolvedIds: [], decision: authoritativeDecision ?? decision, conflict: true, rejectedReason: reason, authoritativeDecision,
      });
      if (!ids.length || !["allowOnce", "allowAlways", "deny"].includes(decision)) return reject("invalid_permission_reply");
      const receipts: Record<string, Receipt> = Object.create(null);
      const pending: string[] = [];
      const { version: ownerVersion, ...ownerScope } = owner;
      let scope = ownerScope;
      let actionScope: string | undefined;
      for (const id of new Set(ids)) {
        const row = this.get("permission", id);
        if (!row || row.status === "expired") return reject(row ? "permission_expired" : "permission_not_found");
        const req: Permission = JSON.parse(String(row.request_json));
        if (!matches(req, scope)) return reject("permission_owner_mismatch");
        // Even a legacy reply without explicit owner fields may not span sessions or spaces.
        scope = { sessionId: req.sessionId, spaceId: req.spaceId, originTaskId: req.originTaskId ?? null };
        const keyForAction = JSON.stringify([req.toolName, req.fingerprint, req.canonicalScope, req.commandLine, req.riskLevel]);
        if (decision !== 'deny' && actionScope !== undefined && (actionScope !== keyForAction || req.riskLevel === 'high')) {
          return reject('permission_scope_mismatch');
        }
        actionScope = keyForAction;
        const expectedVersion = typeof version === "object" ? version[id] : version ?? ownerVersion;
        if ((version !== undefined || ownerVersion !== undefined) && req.version !== expectedVersion) return reject("stale_permission_version");
        if (row.status !== "pending") {
          const receipt: Receipt = JSON.parse(String(row.receipt_json));
          if (receipt.decision !== decision) return reject("permission_conflict", receipt.decision);
          receipts[id] = receipt;
          continue;
        }
        if (decision === "allowAlways" && (!req.allowAlwaysSupported || req.riskLevel === "high")) return reject("allow_always_not_supported_for_high_risk");
        pending.push(id);
        const key = String(row.owner);
        if (!notify.has(key)) notify.set(key, []);
        notify.get(key)!.push(id);
      }
      if (decision === "allowAlways" && pending.length) {
        const rows = this.db.prepare("SELECT owner,request_json FROM sunny_interactions WHERE kind='permission' AND status='pending'").all();
        const scopeKey = (req: Permission) => JSON.stringify([req.sessionId, req.spaceId, req.originTaskId, req.toolName, req.fingerprint, req.canonicalScope, req.commandLine, req.riskLevel]);
        const requests = rows.map(row => ({ req: JSON.parse(String(row.request_json)) as Permission, owner: String(row.owner) }));
        const allowed = new Set(requests.filter(({ req }) => pending.includes(req.requestId) && req.canonicalScope).map(({ req }) => scopeKey(req)));
        for (const { req, owner } of requests) {
          if (pending.includes(req.requestId) || !req.allowAlwaysSupported || req.riskLevel === "high" || !req.canonicalScope || !allowed.has(scopeKey(req))) continue;
          pending.push(req.requestId);
          if (!notify.has(owner)) notify.set(owner, []);
          notify.get(owner)!.push(req.requestId);
        }
      }
      const receipt = { decision, resolvedAtMs: this.now(), decidedBy: actor };
      for (const id of pending) {
        this.db.prepare(`UPDATE sunny_interactions SET status=?,receipt_json=? WHERE kind='permission' AND request_id=? AND status='pending'`)
          .run(decision === "deny" ? "denied" : "approved", JSON.stringify(receipt), id);
        receipts[id] = receipt;
      }
      return { resolvedIds: pending, decision, receipts, ...(!pending.length ? { deduplicated: true, authoritativeDecision: decision } : {}) };
    });
    if (result.resolvedIds.length) for (const [key, resolvedIds] of notify) this.notify(key, "permission.resolved", { resolvedIds, decision });
    return result;
  }
  reply(requestId: string, answers: Answer[], submittedAt = this.now(), owner: ReplyOwner = {}): ReplyResult {
    this.expire();
    let event: { owner: string; payload: object } | undefined;
    const result = inTransaction(this.db, (): ReplyResult => {
      const fail = (statusCode: number, error: string) => ({ ok: false, statusCode, error });
      const row = this.get("questionnaire", requestId);
      if (!row) return fail(404, "questionnaire_not_found");
      const q: Questionnaire = JSON.parse(String(row.request_json));
      if (!matches(q, owner)) return fail(409, "questionnaire_owner_or_version_mismatch");
      if (row.status === "expired" || row.status === "dismissed") return fail(410, `questionnaire_${row.status}`);
      const normalized = validatedAnswers(q, answers);
      if (typeof normalized === "string") return fail(400, normalized);
      const previous = this.answer(requestId);
      if (previous) return JSON.stringify(previous.answers) === JSON.stringify(normalized)
        ? { ok: true, alreadyAnswered: true, statusCode: 200, submittedAt: previous.submittedAt }
        : { ...fail(409, "questionnaire_already_answered"), alreadyAnswered: true };
      const receipt = { answers: normalized, submittedAt };
      this.db.prepare(`UPDATE sunny_interactions SET status='answered',receipt_json=? WHERE kind='questionnaire' AND request_id=? AND status='pending'`)
        .run(JSON.stringify(receipt), requestId);
      const payload = { requestId, sessionId: q.sessionId, originTaskId: q.originTaskId, async: q.async, status: "answered", ...receipt };
      this.db.prepare(`INSERT INTO local_runtime_assignment_task_events(session_id,event_type,payload_json,created_at_ms) VALUES(?,'user_answer',?,?)`)
        .run(q.sessionId, JSON.stringify(payload), this.now());
      event = { owner: String(row.owner), payload };
      return { ok: true, statusCode: 200, submittedAt };
    });
    if (event) this.notify(event.owner, "questionnaire.state", event.payload);
    return result;
  }
  dismiss(requestId: string, owner: ReplyOwner = {}): ReplyResult {
    this.expire();
    const row = this.get("questionnaire", requestId);
    if (!row) return { ok: false, statusCode: 404, error: "questionnaire_not_found" };
    if (!matches(JSON.parse(String(row.request_json)), owner)) return { ok: false, statusCode: 409, error: "questionnaire_owner_or_version_mismatch" };
    if (row.status === "expired") return { ok: false, statusCode: 410, error: "questionnaire_expired" };
    if (row.status === "dismissed") return { ok: true, statusCode: 200 };
    const result = this.db.prepare(`UPDATE sunny_interactions SET status='dismissed' WHERE kind='questionnaire' AND request_id=? AND status='pending'`).run(requestId);
    if (!result.changes) return { ok: false, statusCode: 409, error: "questionnaire_already_answered" };
    this.notify(String(row.owner), "questionnaire.state", { requestId, status: "dismissed" });
    return { ok: true, statusCode: 200 };
  }
  answer(id: string): AnswerReceipt | null {
    const row = this.get("questionnaire", id);
    return row?.receipt_json ? JSON.parse(String(row.receipt_json)) : null;
  }
}
