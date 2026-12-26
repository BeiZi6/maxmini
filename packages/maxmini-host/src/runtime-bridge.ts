/**
 * Runtime bridge to MiniMax-AI/minimax-code local-runtime-v2 & Bunny coordinator.
 * Strictly respects bunny.sqlite 15-table contract, space context.md optimistic concurrency,
 * direct Sunny messaging, permission approvals, ask_user questionnaires, and deliverables.
 */

import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  INTERNAL_BUNNY_AGENT_NAME,
  MAXMINI_STEWARD_NAME,
  type ArtifactRecord,
  type AskQuestionnaireReplyAnswer,
  type AssignmentRecord,
  type AssignmentState,
  type PendingPermissionRequest,
  type PendingQuestionnaire,
  type PermissionDecision,
  type WorkingStateKind,
} from "../../../protocol/types.js";
import { initBunnySchema, inTransaction } from "./db/bunny-schema.js";
import { Interactions, type Questionnaire, type ReplyOwner } from "./governance/interactions.js";
import { Ledger, type Delta, type Metadata } from "./governance/ledger.js";
import { Spaces, type ContextPatch, type CreateSpace, type Fault, type GovernanceInput } from "./governance/spaces.js";
import { parseSpaceContext, spaceContextRevision } from "./governance/space-context.js";
export { SpaceContextConflictError } from "./governance/space-context.js";
export { parseSpaceContextSections, sanitizeSpaceDirSegment } from "./governance/spaces.js";

export function computeSpaceContextRevision(content: string): string {
  return spaceContextRevision(parseSpaceContext(content));
}

export interface ChatMessageRecord {
  id: string;
  sessionId: string;
  turnId: string;
  role: "user" | "assistant";
  stewardName?: string;
  markdown: string;
  createdAtMs: number;
  attachments?: Array<{
    attachmentId?: string;
    name: string;
    path?: string;
    localPath?: string;
    mimeType?: string;
    sizeBytes?: number;
    isImage?: boolean;
  }>;
}

export interface SendMessageInput {
  sessionId: string;
  clientMsgId: string;
  text: string;
  spaceId?: string;
  attachments?: Array<{
    attachmentId?: string;
    name: string;
    path?: string;
    localPath?: string;
    mimeType?: string;
    sizeBytes?: number;
    isImage?: boolean;
  }>;
}

export interface RuntimeBridgeOptions {
  /** Isolated Bunny data directory (e.g. temp dir or custom Maxmini data dir). Never use active ~/.minimax! */
  bunnyDataDir: string;
  mainSessionId?: string;
  permissionMode?: string;
  activeModels?: string[];
  nowMs?: () => number;
  governanceFault?: Fault;
}

export function spaceContextSection(sections: Record<string, string>, heading: string): string {
  return (sections[heading] ?? "").trim();
}

export class LocalBunnyRuntimeBridge extends EventEmitter {
  readonly bunnyDataDir: string;
  readonly bunnyDbPath: string;
  readonly bunnyDb: DatabaseSync;
  readonly mainSessionId: string;
  readonly internalAgentName = INTERNAL_BUNNY_AGENT_NAME;
  readonly stewardName = MAXMINI_STEWARD_NAME;
  permissionMode: string;
  activeModels: string[];

  private readonly messagesBySession = new Map<string, ChatMessageRecord[]>();
  private readonly spaces: Spaces;
  private readonly ledger: Ledger;
  private sourceStore?: import("./db/host-store.js").MaxminiHostStore;
  bindMessageSource(store: import("./db/host-store.js").MaxminiHostStore) { this.sourceStore = store; }
  private readonly interactions: Interactions;

  constructor(options: RuntimeBridgeOptions) {
    super();
    this.bunnyDataDir = path.resolve(options.bunnyDataDir);
    const dbDir = path.join(this.bunnyDataDir, "bunny", "data");
    fs.mkdirSync(dbDir, { recursive: true });
    fs.mkdirSync(path.join(this.bunnyDataDir, "bunny", "spaces"), { recursive: true });

    this.bunnyDbPath = path.join(dbDir, "bunny.sqlite");
    this.bunnyDb = new DatabaseSync(this.bunnyDbPath);
    try {
      initBunnySchema(this.bunnyDb);
      const now = options.nowMs ?? Date.now;
      this.spaces = new Spaces(this.bunnyDb, path.join(this.bunnyDataDir, "bunny", "spaces"), now, options.governanceFault);
      this.ledger = new Ledger(this.bunnyDb, now, (session, id) => this.sourceStore ? this.sourceStore.messageTime(session, id) : this.listMessages(session).find(m => m.id === id)?.createdAtMs);
      this.interactions = new Interactions(this.bunnyDb, this, now);
    } catch (error) {
      this.bunnyDb.close();
      throw error;
    }

    this.mainSessionId = options.mainSessionId ?? "mvs_sunny_root";
    this.permissionMode = options.permissionMode ?? "default";
    this.activeModels = options.activeModels ?? [];

    this.bunnyDb
      .prepare(`INSERT OR IGNORE INTO bunny_settings (key, value_json, updated_at_ms) VALUES (?, ?, ?)`)
      .run("bunny.permissionMode", JSON.stringify(this.permissionMode), Date.now());
  }

  getSpaceDir(spaceId: string, spaceName?: string) { return this.spaces.dir(spaceId, spaceName); }
  getSpaceContextPath(spaceId: string, spaceName?: string) { return path.join(this.getSpaceDir(spaceId, spaceName), "context.md"); }
  listSpaces(options: { includeArchived?: boolean } = {}) { return this.spaces.list(options.includeArchived); }
  createSpace(input: CreateSpace) {
    const record = this.spaces.create(input);
    this.emit("workline.updated", { spaceId: record.id });
    return record;
  }
  updateSpace(spaceId: string, patch: Parameters<Spaces["update"]>[1]) {
    const record = this.spaces.update(spaceId, patch);
    if (record) this.emit("workline.updated", { spaceId });
    return record;
  }
  governSpace(input: GovernanceInput) {
    if (!input.preview) this.interactions.expire();
    const result = this.spaces.govern(input);
    if (result.ok && !result.deduplicated && !result.preview) {
      this.emit("workline.updated", { spaceId: input.sourceSpaceId });
      if (result.targetSpaceId) this.emit("workline.updated", { spaceId: result.targetSpaceId });
    }
    return result;
  }
  readSpaceContext(spaceId: string) { return this.spaces.read(spaceId); }
  writeSpaceContext(spaceId: string, patch: ContextPatch, expectedRevision: string | number, actorSessionId = this.mainSessionId) {
    if (actorSessionId !== this.mainSessionId) throw new Error("space_context_read_only");
    const doc = this.spaces.write(spaceId, patch, expectedRevision);
    this.emit("workline.updated", { spaceId });
    return doc;
  }
  tidySpaceContext(spaceId: string, summary: string, expectedRevision: string | number) {
    return this.writeSpaceContext(spaceId, { summary, tidy: true }, expectedRevision);
  }
  listWorkingState(status: "active" | "all" = "active") { return this.ledger.list(status); }
  addWorkingState(kind: WorkingStateKind, content: string, idOrMeta?: string | Metadata, meta?: Metadata) {
    return this.ledger.add(kind, content, idOrMeta, meta);
  }
  closeWorkingState(entryId: string) { return this.ledger.close(entryId); }
  confirmWorkingState(entryId: string) { return this.ledger.confirm(entryId); }
  answerWorkingState(entryId: string, note: string, source?: Metadata["source"]) { return this.ledger.close(entryId, "answered", note, source); }
  rollbackWorkingState(entryId: string) { return this.ledger.rollback(entryId); }
  markWorkingStateHandoff(ids: string[]) { this.ledger.handoff(ids); }
  workingStateRevision() { return this.ledger.revision(); }
  applyWorkingStateDelta(input: Delta) {
    if (input.sessionId !== this.mainSessionId) throw new Error("wrong_ledger_session");
    if (!this.sourceStore) return this.ledger.apply(input);
    const batch = this.sourceStore.getHostConfigValue<import("./runtime/history-compaction.js").CompactionRecord>(`compaction.latest.${input.sessionId}`);
    if (!batch || batch.sessionId !== input.sessionId || batch.batchId !== input.batchId || !batch.coveredMessageIds ||
        batch.baseRevision !== input.baseRevision) throw new Error("stale_working_revision");
    const supplied = new Set(input.coveredMessageIds);
    if (supplied.size !== batch.coveredMessageIds.length || batch.coveredMessageIds.some(id => !supplied.has(id))) throw new Error("source_out_of_range");
    return this.ledger.apply({ ...input, coveredMessageIds: batch.coveredMessageIds });
  }
  renderWorkingStateHeader(budget?: number) { return this.ledger.header(budget); }
  renderGlobalConstraintExcerpt(budget?: number) { return this.ledger.constraints(budget); }

  upsertAssignment(input: {
    sessionId: string;
    assignerSessionId?: string;
    spaceId: string | null;
    title: string;
    state: AssignmentState;
    model?: string | null;
    workspaceDir?: string | null;
    verdict?: string | null;
    updatedAtMs?: number;
  }): AssignmentRecord {
    const now = input.updatedAtMs ?? Date.now();
    const assigner = input.assignerSessionId ?? this.mainSessionId;
    const record = inTransaction(this.bunnyDb, () => {
      const existing = this.getAssignment(input.sessionId);
      if (existing && existing.spaceId !== input.spaceId) throw new Error("space_migration_required");
      const link = this.bunnyDb.prepare("SELECT space_id FROM local_runtime_task_space_sessions WHERE session_id=?").get(input.sessionId);
      if (link && link.space_id !== input.spaceId) throw new Error("stale_space_link");
      const createdAtMs = existing?.createdAtMs ?? now;
      this.bunnyDb
        .prepare(
          `INSERT OR REPLACE INTO local_runtime_assignment_tasks
           (session_id, assigner_session_id, space_id, title, state, model, workspace_dir, verdict, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.sessionId,
          assigner,
          input.spaceId,
          input.title,
          input.state,
          input.model ?? null,
          input.workspaceDir ?? null,
          input.verdict ?? null,
          createdAtMs,
          now
        );
      if (input.spaceId) {
        this.bunnyDb
          .prepare(
            `INSERT INTO local_runtime_task_space_sessions (space_id, session_id, created_at_ms) VALUES (?, ?, ?) ON CONFLICT(session_id) DO NOTHING`
          )
          .run(input.spaceId, input.sessionId, now);
      }
      this.bunnyDb
        .prepare(
          `INSERT INTO local_runtime_assignment_task_events (session_id, event_type, payload_json, created_at_ms)
           VALUES (?, ?, ?, ?)`
        )
        .run(input.sessionId, `state:${input.state}`, JSON.stringify({ state: input.state, verdict: input.verdict ?? null }), now);

      const record: AssignmentRecord = {
        sessionId: input.sessionId,
        assignerSessionId: assigner,
        spaceId: input.spaceId,
        title: input.title,
        state: input.state,
        model: input.model ?? null,
        workspaceDir: input.workspaceDir ?? null,
        verdict: input.verdict ?? null,
        createdAtMs,
        updatedAtMs: now,
      };
      return record;
    });
    this.emit("assignment.updated", record);
    return record;
  }

  getAssignment(sessionId: string): AssignmentRecord | null {
    const r = this.bunnyDb
      .prepare(
        `SELECT session_id, assigner_session_id, space_id, title, state, model, workspace_dir, verdict, created_at_ms, updated_at_ms
         FROM local_runtime_assignment_tasks WHERE session_id = ?`
      )
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      sessionId: String(r.session_id),
      assignerSessionId: String(r.assigner_session_id),
      spaceId: r.space_id == null ? null : String(r.space_id),
      title: String(r.title),
      state: r.state as AssignmentState,
      model: r.model == null ? null : String(r.model),
      workspaceDir: r.workspace_dir == null ? null : String(r.workspace_dir),
      verdict: r.verdict == null ? null : String(r.verdict),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    };
  }

  listAssignments(filter?: { spaceId?: string; state?: AssignmentState }): AssignmentRecord[] {
    const conditions: string[] = [];
    const params: string[] = [];
    if (filter?.spaceId) {
      conditions.push("space_id = ?");
      params.push(filter.spaceId);
    }
    if (filter?.state) {
      conditions.push("state = ?");
      params.push(filter.state);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.bunnyDb
      .prepare(
        `SELECT session_id, assigner_session_id, space_id, title, state, model, workspace_dir, verdict, created_at_ms, updated_at_ms
         FROM local_runtime_assignment_tasks ${where} ORDER BY updated_at_ms DESC`
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      sessionId: String(r.session_id),
      assignerSessionId: String(r.assigner_session_id),
      spaceId: r.space_id == null ? null : String(r.space_id),
      title: String(r.title),
      state: r.state as AssignmentState,
      model: r.model == null ? null : String(r.model),
      workspaceDir: r.workspace_dir == null ? null : String(r.workspace_dir),
      verdict: r.verdict == null ? null : String(r.verdict),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  stopAssignment(sessionId: string): AssignmentRecord | null {
    const existing = this.getAssignment(sessionId);
    if (!existing) return null;
    return this.upsertAssignment({ ...existing, state: "stopped", updatedAtMs: Date.now() });
  }

  recordArtifact(input: Omit<ArtifactRecord, "id"> & { id?: string }): ArtifactRecord {
    return this.insertArtifact(input);
  }

  private insertArtifact(input: Omit<ArtifactRecord, "id"> & { id?: string }, version?: string): ArtifactRecord {
    const current = this.getAssignment(input.sessionId);
    if (current && current.spaceId !== input.spaceId) throw new Error("stale_space_link");
    if (input.spaceId && this.bunnyDb.prepare("SELECT 1 FROM local_runtime_task_spaces WHERE id=? AND archived_at_ms IS NOT NULL").get(input.spaceId)) throw new Error("space_archived");
    const id = input.id ?? crypto.randomUUID();
    inTransaction(this.bunnyDb, () => {
      if (input.role === "deliverable") {
        this.bunnyDb.prepare(`INSERT INTO sunny_artifact_access(artifact_id,revoked_at_ms,superseded)
          SELECT id,?,1 FROM local_runtime_artifact_library
          WHERE session_id=? AND space_id IS ? AND name=? AND role='deliverable'
          ON CONFLICT(artifact_id) DO UPDATE SET superseded=1,
            revoked_at_ms=COALESCE(revoked_at_ms,excluded.revoked_at_ms),revision=revision+1`)
          .run(Date.now(), input.sessionId, input.spaceId, input.name);
        this.bunnyDb.prepare(`UPDATE local_runtime_artifact_library SET role='evidence'
          WHERE session_id=? AND space_id IS ? AND name=? AND role='deliverable'`)
          .run(input.sessionId, input.spaceId, input.name);
      }
      this.bunnyDb
      .prepare(
        `INSERT INTO local_runtime_artifact_library
         (id, space_id, session_id, turn_id, name, path, role, mime_type, size, delivered_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.spaceId,
        input.sessionId,
        input.turnId ?? null,
        input.name,
        input.path,
        input.role,
        input.mimeType,
        input.size,
        input.deliveredAtMs
      );
      this.bunnyDb.prepare("INSERT INTO sunny_artifact_access(artifact_id,version) VALUES (?,?)").run(id, version ?? null);
    });
    const artifact: ArtifactRecord = { ...input, id, ...this.artifactAccess(id) };
    this.emit("artifact.recorded", artifact);
    return artifact;
  }

  createArtifactGrant(artifactId: string, version: string, ttlMs: number) {
    const id = crypto.randomUUID();
    const expiresAtMs = Date.now() + ttlMs;
    const inserted = this.bunnyDb.prepare(`INSERT INTO sunny_artifact_grants(grant_id,artifact_id,snapshot_version,expires_at_ms)
      SELECT ?,artifact_id,version,? FROM sunny_artifact_access WHERE artifact_id=? AND version=? AND revoked_at_ms IS NULL`)
      .run(id,expiresAtMs,artifactId,version);
    if (!inserted.changes) return null;
    this.emit("artifact.changed", artifactId);
    return {id,expiresAtMs,version,path:`/api/v1/bunny/artifact-links/${id}`};
  }

  revokeArtifactGrant(artifactId: string, id: string) {
    const changed = this.bunnyDb.prepare(`UPDATE sunny_artifact_grants SET revoked_at_ms=COALESCE(revoked_at_ms,?) WHERE artifact_id=? AND grant_id=?`)
      .run(Date.now(),artifactId,id).changes > 0;
    if (changed) this.emit("artifact.changed", artifactId);
    return changed;
  }

  resolveArtifactGrant(id: string) {
    const row = this.bunnyDb.prepare(`SELECT g.artifact_id,g.snapshot_version FROM sunny_artifact_grants g
      JOIN sunny_artifact_access a ON a.artifact_id=g.artifact_id AND a.version=g.snapshot_version
      WHERE g.grant_id=? AND g.expires_at_ms>? AND g.revoked_at_ms IS NULL AND a.revoked_at_ms IS NULL`).get(id,Date.now());
    return row && {id:String(row.artifact_id),version:String(row.snapshot_version)};
  }

  artifactAccess(id: string) {
    const row = this.bunnyDb.prepare("SELECT * FROM sunny_artifact_access WHERE artifact_id=?").get(id);
    const revoked = row?.revoked_at_ms != null;
    const links = this.bunnyDb.prepare(`SELECT grant_id, expires_at_ms, revoked_at_ms FROM sunny_artifact_grants
      WHERE artifact_id=? AND snapshot_version=? ORDER BY rowid DESC`).all(id,row?.version ?? null);
    const now = Date.now();
    const grants = revoked ? [] : links.filter(g => g.revoked_at_ms == null && Number(g.expires_at_ms)>now)
      .map(g=>({id:String(g.grant_id),expiresAtMs:Number(g.expires_at_ms)}));
    const grantState: ArtifactRecord['grantState'] = revoked ? 'revoked' : grants.length ? 'active'
      : !links.length ? 'none' : links[0]?.revoked_at_ms != null ? 'revoked' : 'expired';
    return { revision: Number(row?.revision ?? 0), revoked, superseded: Boolean(row?.superseded), grants, grantState,
      version: row?.version == null ? null : String(row.version), readVersion: row?.read_version == null ? null : String(row.read_version) };
  }

  captureArtifact(input: Omit<ArtifactRecord, "id">): ArtifactRecord {
    const id = crypto.randomUUID();
    const bytes = fs.readFileSync(input.path);
    const version = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const dir = path.join(this.bunnyDataDir, "bunny", "artifacts");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, id);
    fs.writeFileSync(file, bytes, { flag: "wx" });
    try { return this.insertArtifact({ ...input, id, size: bytes.length }, version); }
    catch (error) {
      if (!this.getArtifact(id)) fs.rmSync(file, { force: true });
      throw error;
    }
  }

  artifactSnapshot(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("invalid_snapshot_id");
    return path.join(this.bunnyDataDir, "bunny", "artifacts", id);
  }

  revokeArtifact(id: string) {
    this.bunnyDb.prepare(`INSERT INTO sunny_artifact_access(artifact_id,revoked_at_ms) VALUES (?,?)
      ON CONFLICT(artifact_id) DO UPDATE SET revoked_at_ms=excluded.revoked_at_ms, revision=revision+1 WHERE revoked_at_ms IS NULL`).run(id, Date.now());
    this.emit("artifact.changed", id);
  }

  markArtifactRead(id: string, version: string, revision: number) {
    this.bunnyDb.prepare("INSERT OR IGNORE INTO sunny_artifact_access(artifact_id) VALUES (?)").run(id);
    const changed = this.bunnyDb.prepare(`UPDATE sunny_artifact_access SET read_version=?,revision=revision+1
      WHERE artifact_id=? AND revoked_at_ms IS NULL AND revision=?`).run(version, id, revision).changes === 1;
    if (changed) this.emit("artifact.changed", id);
    return changed;
  }

  listArtifacts(filter?: { includeRevoked?: boolean; spaceId?: string; sessionId?: string; role?: "deliverable" | "evidence"; limit?: number }): ArtifactRecord[] {
    const conditions: string[] = filter?.includeRevoked ? [] : ["NOT EXISTS (SELECT 1 FROM sunny_artifact_access a WHERE a.artifact_id=local_runtime_artifact_library.id AND a.revoked_at_ms IS NOT NULL)"];
    const params: Array<string | number> = [];
    if (filter?.spaceId) {
      conditions.push("space_id = ?");
      params.push(filter.spaceId);
    }
    if (filter?.sessionId) {
      conditions.push("session_id = ?");
      params.push(filter.sessionId);
    }
    if (filter?.role) {
      conditions.push("role = ?");
      params.push(filter.role);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limitClause = filter?.limit ? `LIMIT ${Math.max(1, Math.min(200, filter.limit))}` : "";
    const rows = this.bunnyDb
      .prepare(
        `SELECT id, space_id, session_id, turn_id, name, path, role, mime_type, size, delivered_at_ms
         FROM local_runtime_artifact_library ${where} ORDER BY delivered_at_ms DESC,rowid DESC ${limitClause}`
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      ...this.artifactAccess(String(r.id)),
      id: String(r.id),
      spaceId: r.space_id == null ? null : String(r.space_id),
      sessionId: String(r.session_id),
      turnId: r.turn_id == null ? null : String(r.turn_id),
      name: String(r.name),
      path: String(r.path),
      role: r.role as "deliverable" | "evidence",
      mimeType: String(r.mime_type),
      size: Number(r.size),
      deliveredAtMs: Number(r.delivered_at_ms),
    }));
  }

  getArtifact(id: string): ArtifactRecord | null {
    const r = this.bunnyDb
      .prepare(
        `SELECT id, space_id, session_id, turn_id, name, path, role, mime_type, size, delivered_at_ms
         FROM local_runtime_artifact_library WHERE id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      spaceId: r.space_id == null ? null : String(r.space_id),
      sessionId: String(r.session_id),
      turnId: r.turn_id == null ? null : String(r.turn_id),
      name: String(r.name),
      path: String(r.path),
      role: r.role as "deliverable" | "evidence",
      mimeType: String(r.mime_type),
      size: Number(r.size),
      deliveredAtMs: Number(r.delivered_at_ms),
    };
  }

  listMessages(sessionId: string): ChatMessageRecord[] {
    return [...(this.messagesBySession.get(sessionId) ?? [])];
  }

  appendMessage(msg: ChatMessageRecord): ChatMessageRecord {
    const list = this.messagesBySession.get(msg.sessionId) ?? [];
    list.push(msg);
    this.messagesBySession.set(msg.sessionId, list);
    return msg;
  }

  enqueueUserMessage(input: SendMessageInput): { turnId: string; userMessage: ChatMessageRecord } {
    const turnId = `turn_${crypto.randomUUID().slice(0, 8)}`;
    const userMessage: ChatMessageRecord = {
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      sessionId: input.sessionId,
      turnId,
      role: "user",
      markdown: input.text,
      createdAtMs: Date.now(),
      attachments: input.attachments,
    };
    this.appendMessage(userMessage);
    this.emit("user.message.received", { input, turnId, userMessage });
    return { turnId, userMessage };
  }

  private readonly settledPermissions = new Map<string, { decision: PermissionDecision; resolvedAtMs: number; decidedBy?: string }>();

  listRecentlyClosedWorkingState(windowMs?: number, nowMs?: number) { return this.ledger.recent(windowMs, nowMs); }
  restorePendingQuestionnaire(q: PendingQuestionnaire): void { this.interactions.questionnaire(q, true); }

  hydrateMessages(sessionId: string, messages: ChatMessageRecord[]): void {
    const existing = this.messagesBySession.get(sessionId);
    if (!existing || existing.length === 0) {
      this.messagesBySession.set(sessionId, [...messages]);
    }
  }

  listWorkingStateHistory(limit = 50): Array<{ id: string; entryId: string; action: string; payload: Record<string, unknown>; createdAtMs: number }> {
    const rows = this.bunnyDb
      .prepare(
        `SELECT id, entry_id, action, payload_json, created_at_ms
         FROM local_runtime_working_state_events ORDER BY id DESC LIMIT ?`
      )
      .all(Math.max(1, Math.min(200, limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      entryId: String(r.entry_id),
      action: String(r.action),
      payload: JSON.parse(String(r.payload_json || "{}")) as Record<string, unknown>,
      createdAtMs: Number(r.created_at_ms),
    }));
  }

  supersedeWorkingState(oldEntryId: string, newContent: string, kind?: WorkingStateKind, meta?: Metadata) {
    return this.ledger.supersede(oldEntryId, newContent, kind, meta);
  }
  withdrawWorkingState(entryId: string, reason = "withdrawn") { return this.ledger.close(entryId, "withdrawn", reason); }
  askPermission(req: Omit<PendingPermissionRequest, "createdAtMs"> & { createdAtMs?: number }) { return this.interactions.permission(req); }
  listPendingPermissions() { return this.interactions.pending("permission"); }
  replyPermissions(requestIds: string[], decision: PermissionDecision, actorDeviceId?: string, version?: number | Record<string, number>, owner?: ReplyOwner) {
    return this.interactions.decide(requestIds, decision, actorDeviceId, version, owner);
  }
  askQuestionnaire(q: Omit<Questionnaire, "createdAtMs"> & { createdAtMs?: number }) { return this.interactions.questionnaire(q); }
  listPendingQuestionnaires() { return this.interactions.pending("questionnaire"); }
  validateAndReplyQuestionnaire(requestId: string, answers: AskQuestionnaireReplyAnswer[], submittedAt?: number, owner?: ReplyOwner) {
    return this.interactions.reply(requestId, answers, submittedAt, owner);
  }
  replyQuestionnaire(requestId: string, answers: AskQuestionnaireReplyAnswer[], submittedAt?: number): boolean {
    return this.validateAndReplyQuestionnaire(requestId, answers, submittedAt).ok;
  }
  dismissQuestionnaireResult(requestId: string, owner?: ReplyOwner) { return this.interactions.dismiss(requestId, owner); }
  dismissQuestionnaire(requestId: string, owner?: ReplyOwner) { return this.dismissQuestionnaireResult(requestId, owner).ok; }
  getQuestionnaireAnswer(requestId: string) { return this.interactions.answer(requestId); }

  close(): void {
    this.interactions.close();
    this.bunnyDb.close();
  }
}
