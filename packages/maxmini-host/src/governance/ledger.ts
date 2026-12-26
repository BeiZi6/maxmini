import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { WorkingStateEntry, WorkingStateKind } from "../../../../protocol/types.js";
import { inTransaction } from "../db/bunny-schema.js";
import { renderWorkingStateHeader, renderGlobalConstraintExcerpt } from "./ledger-render.js";

type Source = { sessionId?: string; messageId: string; atMs: number };
type Actor = "user" | "front" | "compactor";
type Reason = "done" | "answered" | "withdrawn" | "expired";
export interface Metadata {
  scope?: string; source?: Source; author?: Actor; inferred?: boolean; replaces?: string; expiresAtMs?: number;
}
export type Entry = WorkingStateEntry & Metadata & {
  scope: string; author: Actor; updatedBy: Actor | "system"; supersedes?: string; replacedBy?: string;
  closeReason?: Reason; closeNote?: string; closedAtMs?: number; handoffAtMs?: number; inferred: boolean;
};
export interface Delta {
  batchId: string; sessionId: string; coveredMessageIds: Iterable<string>; baseRevision: number;
  operations: readonly ({ sourceMessageId: string } & (
    { op: "add"; kind: WorkingStateKind; text: string; scope?: string; supersedes?: string; replaces?: string; expiresAtMs?: number }
    | { op: "close"; entryId: string; reason: Reason; note?: string }
  ))[];
}
export interface Result { revision: number; written: number; replayed: number; entryIds: string[] }
const day = 86400000;
export class Ledger {
  constructor(private db: DatabaseSync, private now: () => number,
    private messageTime: (session: string, id: string) => number | undefined) {}
  private entries(): Entry[] {
    return this.db.prepare("SELECT * FROM local_runtime_working_state_entries ORDER BY updated_at_ms DESC,rowid DESC").all().map(row => ({
      scope: "global", author: "front", inferred: false, updatedBy: "front", ...JSON.parse(String(row.metadata_json)),
      id: String(row.id), kind: row.kind, status: row.status, content: String(row.content),
      createdAtMs: Number(row.created_at_ms), updatedAtMs: Number(row.updated_at_ms),
    }));
  }
  private event(e: Entry, action: string, extra: object = {}) {
    this.db.prepare(`INSERT INTO local_runtime_working_state_events(entry_id,action,payload_json,created_at_ms) VALUES(?,?,?,?)`)
      .run(e.id, action, JSON.stringify({ ...e, ...extra }), e.updatedAtMs);
  }
  private save(e: Entry, action: string, extra?: object) {
    const { id, kind, status, content, createdAtMs, updatedAtMs, ...meta } = e;
    if (action === "add") {
      this.db.prepare(`INSERT INTO local_runtime_working_state_entries(id,kind,content,status,created_at_ms,updated_at_ms,metadata_json) VALUES(?,?,?,?,?,?,?)`)
        .run(id, kind, content, status, createdAtMs, updatedAtMs, JSON.stringify(meta));
    } else {
      this.db.prepare(`UPDATE local_runtime_working_state_entries SET status=?,updated_at_ms=?,metadata_json=? WHERE id=?`)
        .run(status, updatedAtMs, JSON.stringify(meta), id);
    }
    this.event(e, action, extra);
    return e;
  }
  private insert(kind: WorkingStateKind, text: string, id: string, meta: Metadata, supersedes?: string) {
    if (!text.trim() || !["correction", "constraint", "open_question", "context_gap"].includes(kind)) throw new Error("invalid_working_state");
    const scope = meta.scope ?? "global";
    if (scope !== "global" && !/^space:.+/.test(scope)) throw new Error("invalid_scope");
    const author = meta.author ?? "front";
    const now = this.now();
    if (meta.expiresAtMs !== undefined && (!Number.isFinite(meta.expiresAtMs) || meta.expiresAtMs <= now)) throw new Error("invalid_expiry");
    return this.save({ id, kind, content: text.trim(), status: "active", scope, source: meta.source, expiresAtMs: meta.expiresAtMs,
      author, inferred: meta.inferred ?? author === "compactor", updatedBy: author, replaces: meta.replaces, supersedes,
      createdAtMs: now, updatedAtMs: now }, "add");
  }
  add(kind: WorkingStateKind, text: string, idOrMeta: string | Metadata = randomUUID(), meta: Metadata = {}) {
    return inTransaction(this.db, () => this.insert(kind, text, typeof idOrMeta === "string" ? idOrMeta : randomUUID(), typeof idOrMeta === "string" ? meta : idOrMeta));
  }
  private finish(e: Entry, reason: Reason, note?: string, actor: Actor | "system" = "user", source?: Source) {
    if (!["done", "answered", "withdrawn", "expired"].includes(reason)) throw new Error("invalid_close_reason");
    if (reason === "answered" && (e.kind !== "open_question" || !note?.trim())) throw new Error("invalid_question_answer");
    const now = this.now();
    const action = { done: "close", answered: "answer", withdrawn: "withdraw", expired: "expire" }[reason];
    this.save({ ...e, status: reason === "expired" ? "expired" : "closed", closeReason: reason,
      closeNote: note, updatedAtMs: now, closedAtMs: now, updatedBy: actor }, action, { reason, closeSource: source });
  }
  private expire(now: number) {
    for (const e of this.entries()) if (e.status === "active" && e.expiresAtMs !== undefined && e.expiresAtMs <= now) this.finish(e, "expired", undefined, "system");
  }
  private active(id: string) { return this.entries().find(e => e.id === id && e.status === "active"); }
  private change<T>(fn: () => T) {
    return inTransaction(this.db, () => { this.expire(this.now()); return fn(); });
  }
  list(status: "active" | "all" = "active") {
    return this.change(() => this.entries().filter(e => status === "all" || e.status === "active"));
  }
  recent(windowMs = 7 * day, now = this.now()) {
    return this.list("all").filter(e => (e.status === "closed" || e.status === "expired") && e.updatedAtMs > now - windowMs && e.updatedAtMs <= now);
  }
  close(id: string, reason: Reason = "done", note?: string, source?: Source) {
    return this.change(() => {
      const e = this.active(id);
      if (!e) return false;
      this.finish(e, reason, note, "user", source);
      return true;
    });
  }
  confirm(id: string) {
    return this.change(() => {
      const e = this.active(id);
      if (!e?.inferred) return false;
      this.save({ ...e, inferred: false, updatedBy: "user", updatedAtMs: this.now() }, "confirm");
      return true;
    });
  }
  handoff(ids: string[]) {
    return this.change(() => {
      for (const e of this.entries()) if (ids.includes(e.id) && e.handoffAtMs == null) this.save({ ...e, handoffAtMs: this.now() }, "handoff");
    });
  }
  private replace(old: Entry, text: string, kind: WorkingStateKind, meta: Metadata, action = "supersede") {
    const replacement = this.insert(kind, text, randomUUID(), { scope: old.scope, source: old.source, expiresAtMs: old.expiresAtMs,
      replaces: old.replaces, author: "user", ...meta }, old.id);
    this.save({ ...old, status: "superseded", replacedBy: replacement.id, updatedBy: replacement.author,
      updatedAtMs: this.now() }, action, { newContent: text });
    return replacement;
  }
  supersede(id: string, text: string, kind?: WorkingStateKind, meta: Metadata = {}) {
    return this.change(() => {
      const e = this.active(id);
      if (!e) return null;
      return this.replace(e, text, kind ?? e.kind, meta);
    });
  }
  rollback(id: string) {
    return this.change(() => {
      const e = this.active(id);
      const prev = this.entries().find(p => p.id === e?.supersedes && p.replacedBy === id);
      if (!e || !prev) return null;
      return this.replace(e, prev.content, prev.kind, { scope: prev.scope, source: prev.source, expiresAtMs: prev.expiresAtMs,
        inferred: prev.inferred, replaces: prev.replaces }, "rollback");
    });
  }
  revision() { return this.change(() => this.currentRevision()); }
  private currentRevision() { return Number(this.db.prepare("SELECT coalesce(max(id),0) AS n FROM local_runtime_working_state_events").get()!.n); }
  apply(input: Delta): Result {
    const covered = new Set(input.coveredMessageIds);
    const key = JSON.stringify({ ...input, coveredMessageIds: [...covered].sort() });
    return this.change(() => {
      const row = this.db.prepare("SELECT * FROM sunny_working_batches WHERE batch_id=?").get(input.batchId);
      if (row) {
        if (row.input_json !== key) throw new Error("working_batch_conflict");
        const previous: Result = JSON.parse(String(row.result_json));
        return { ...previous, replayed: previous.written, written: 0 };
      }
      if (!input.batchId.trim() || input.baseRevision !== this.currentRevision()) throw new Error("stale_working_revision");
      const entryIds: string[] = [];
      for (const op of input.operations) {
        const atMs = this.messageTime(input.sessionId, op.sourceMessageId);
        if (!covered.has(op.sourceMessageId) || atMs === undefined) throw new Error("source_out_of_range");
        const source = { sessionId: input.sessionId, messageId: op.sourceMessageId, atMs };
        if (op.op === "close") {
          const old = this.active(op.entryId);
          if (!old) throw new Error("target_not_active");
          this.finish(old, op.reason, op.note, "compactor", source);
          entryIds.push(old.id);
        } else if (op.op === "add") {
          const old = op.supersedes ? this.active(op.supersedes) : null;
          if (op.supersedes && !old) throw new Error("target_not_active");
          const meta: Metadata = { author: "compactor", source, scope: op.scope ?? old?.scope, replaces: op.replaces, expiresAtMs: op.expiresAtMs };
          const e = old ? this.replace(old, op.text, op.kind, meta) : this.insert(op.kind, op.text, randomUUID(), meta);
          entryIds.push(e.id);
        } else throw new Error("invalid_operation");
      }
      const result = { revision: this.currentRevision(), written: entryIds.length, replayed: 0, entryIds };
      this.db.prepare("INSERT INTO sunny_working_batches VALUES(?,?,?)").run(input.batchId, key, JSON.stringify(result));
      return result;
    });
  }
  header(budgetTokens = 2500) { return renderWorkingStateHeader(this.list("all"), { nowMs: this.now(), budgetTokens }); }
  constraints(maxTokens = 500) { return renderGlobalConstraintExcerpt(this.list(), maxTokens); }
}
