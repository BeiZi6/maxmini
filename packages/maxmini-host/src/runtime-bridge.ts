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
  type SpaceContextDocument,
  type SpaceRecord,
  type WorkingStateEntry,
  type WorkingStateKind,
} from "../../../protocol/types.js";
import { initBunnySchema } from "./db/bunny-schema.js";

export class SpaceContextConflictError extends Error {
  readonly statusCode = 409;
  readonly expectedRevision: number;
  readonly actualRevision: number;

  constructor(spaceId: string, expectedRevision: number, actualRevision: number) {
    super(`Space context conflict for ${spaceId}: expected revision ${expectedRevision}, got ${actualRevision}`);
    this.name = "SpaceContextConflictError";
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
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
}

export function parseSpaceContextSections(markdown: string): Record<string, string> {
  const sections: Record<string, string> = {};
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let currentHeading: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (currentHeading !== null) {
      sections[currentHeading] = buffer.join("\n").trim();
    }
  };

  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      flush();
      currentHeading = match[1]!;
      buffer = [];
    } else if (currentHeading !== null) {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

export function spaceContextSection(sections: Record<string, string>, heading: string): string {
  return (sections[heading] ?? "").trim();
}

export function sanitizeSpaceDirSegment(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, "-").trim().replace(/\s+/g, "-") || "space";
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

  private readonly contextRevisions = new Map<string, number>();
  private readonly messagesBySession = new Map<string, ChatMessageRecord[]>();
  private readonly pendingPermissions = new Map<string, PendingPermissionRequest>();
  private readonly pendingQuestionnaires = new Map<string, PendingQuestionnaire>();
  private readonly questionnaireAnswers = new Map<string, { answers: AskQuestionnaireReplyAnswer[]; submittedAt: number }>();

  constructor(options: RuntimeBridgeOptions) {
    super();
    this.bunnyDataDir = path.resolve(options.bunnyDataDir);
    const dbDir = path.join(this.bunnyDataDir, "bunny", "data");
    fs.mkdirSync(dbDir, { recursive: true });
    fs.mkdirSync(path.join(this.bunnyDataDir, "bunny", "spaces"), { recursive: true });

    this.bunnyDbPath = path.join(dbDir, "bunny.sqlite");
    this.bunnyDb = new DatabaseSync(this.bunnyDbPath);
    initBunnySchema(this.bunnyDb);

    this.mainSessionId = options.mainSessionId ?? "mvs_sunny_root";
    this.permissionMode = options.permissionMode ?? "default";
    this.activeModels = options.activeModels ?? [];

    this.bunnyDb
      .prepare(`INSERT OR IGNORE INTO bunny_settings (key, value_json, updated_at_ms) VALUES (?, ?, ?)`)
      .run("bunny.permissionMode", JSON.stringify(this.permissionMode), Date.now());
  }

  getSpaceDir(spaceId: string, spaceName?: string): string {
    const spacesRoot = path.join(this.bunnyDataDir, "bunny", "spaces");
    if (fs.existsSync(spacesRoot)) {
      for (const entry of fs.readdirSync(spacesRoot)) {
        if (entry.endsWith(`-${spaceId}`)) {
          return path.join(spacesRoot, entry);
        }
      }
    }
    const safeName = sanitizeSpaceDirSegment(spaceName ?? spaceId);
    return path.join(spacesRoot, `${safeName}-${spaceId}`);
  }

  getSpaceContextPath(spaceId: string, spaceName?: string): string {
    return path.join(this.getSpaceDir(spaceId, spaceName), "context.md");
  }

  listSpaces(): SpaceRecord[] {
    const rows = this.bunnyDb
      .prepare(
        `SELECT id, name, color, objective, context_json, projects_json, created_at_ms, updated_at_ms
         FROM local_runtime_task_spaces ORDER BY updated_at_ms DESC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      uiColor: r.color == null ? null : String(r.color),
      goal: String(r.objective),
      context: JSON.parse(String(r.context_json)) as string[],
      projects: JSON.parse(String(r.projects_json)) as string[],
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  createSpace(input: {
    id?: string;
    name: string;
    goal?: string;
    uiColor?: string | null;
    projects?: string[];
    context?: string[];
    initialContextMd?: string;
    nowMs?: number;
  }): SpaceRecord {
    const now = input.nowMs ?? Date.now();
    const id = input.id ?? crypto.randomUUID();
    const goal = input.goal ?? "";
    const projects = input.projects ?? [];
    const context = input.context ?? [];
    this.bunnyDb
      .prepare(
        `INSERT INTO local_runtime_task_spaces
         (id, name, color, objective, context_json, projects_json, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.name, input.uiColor ?? null, goal, JSON.stringify(context), JSON.stringify(projects), now, now);

    const dir = this.getSpaceDir(id, input.name);
    fs.mkdirSync(path.join(dir, "artifacts"), { recursive: true });
    const initialMd =
      input.initialContextMd ??
      `# ${input.name}\n\n## Latest Progress\nInitialized space.\n\n## Suggested Next Steps\n`;
    fs.writeFileSync(path.join(dir, "context.md"), initialMd, "utf8");
    fs.writeFileSync(
      path.join(dir, "meta.json"),
      JSON.stringify({ id, name: input.name, goal, createdAtMs: now, updatedAtMs: now }, null, 2),
      "utf8"
    );
    this.contextRevisions.set(id, 1);

    const record: SpaceRecord = {
      id,
      name: input.name,
      goal,
      uiColor: input.uiColor ?? null,
      projects,
      context,
      createdAtMs: now,
      updatedAtMs: now,
    };
    this.emit("workline.updated", { spaceId: id });
    return record;
  }

  updateSpace(spaceId: string, patch: { name?: string; goal?: string; uiColor?: string | null; projects?: string[] }): SpaceRecord | null {
    const current = this.listSpaces().find((s) => s.id === spaceId);
    if (!current) return null;
    const now = Date.now();
    const nextName = patch.name ?? current.name;
    const nextGoal = patch.goal ?? current.goal;
    const nextColor = patch.uiColor !== undefined ? patch.uiColor : (current.uiColor ?? null);
    const nextProjects = patch.projects ?? current.projects;
    this.bunnyDb
      .prepare(
        `UPDATE local_runtime_task_spaces SET name = ?, objective = ?, color = ?, projects_json = ?, updated_at_ms = ? WHERE id = ?`
      )
      .run(nextName, nextGoal, nextColor, JSON.stringify(nextProjects), now, spaceId);
    this.emit("workline.updated", { spaceId });
    return {
      ...current,
      name: nextName,
      goal: nextGoal,
      uiColor: nextColor,
      projects: nextProjects,
      updatedAtMs: now,
    };
  }

  readSpaceContext(spaceId: string): SpaceContextDocument {
    const space = this.listSpaces().find((s) => s.id === spaceId);
    const ctxPath = this.getSpaceContextPath(spaceId, space?.name);
    const content = fs.existsSync(ctxPath) ? fs.readFileSync(ctxPath, "utf8") : "";
    const revision = this.contextRevisions.get(spaceId) ?? (fs.existsSync(ctxPath) ? 1 : 0);
    return {
      spaceId,
      content,
      revision,
      sections: parseSpaceContextSections(content),
    };
  }

  writeSpaceContext(spaceId: string, content: string, expectedRevision: number): SpaceContextDocument {
    const current = this.readSpaceContext(spaceId);
    if (current.revision !== expectedRevision) {
      throw new SpaceContextConflictError(spaceId, expectedRevision, current.revision);
    }
    const space = this.listSpaces().find((s) => s.id === spaceId);
    const ctxPath = this.getSpaceContextPath(spaceId, space?.name);
    fs.mkdirSync(path.dirname(ctxPath), { recursive: true });
    const tmpPath = `${ctxPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, ctxPath);
    const nextRevision = current.revision + 1;
    this.contextRevisions.set(spaceId, nextRevision);
    this.bunnyDb
      .prepare(`UPDATE local_runtime_task_spaces SET updated_at_ms = ? WHERE id = ?`)
      .run(Date.now(), spaceId);
    this.emit("workline.updated", { spaceId });
    return {
      spaceId,
      content,
      revision: nextRevision,
      sections: parseSpaceContextSections(content),
    };
  }

  listWorkingState(): WorkingStateEntry[] {
    const rows = this.bunnyDb
      .prepare(
        `SELECT id, kind, content, status, created_at_ms, updated_at_ms
         FROM local_runtime_working_state_entries WHERE status = 'active' ORDER BY updated_at_ms DESC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      kind: r.kind as WorkingStateKind,
      content: String(r.content),
      status: r.status as WorkingStateEntry["status"],
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  addWorkingState(kind: WorkingStateKind, content: string, id = crypto.randomUUID()): WorkingStateEntry {
    const now = Date.now();
    this.bunnyDb
      .prepare(
        `INSERT INTO local_runtime_working_state_entries (id, kind, content, status, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, 'active', ?, ?)`
      )
      .run(id, kind, content, now, now);
    this.bunnyDb
      .prepare(
        `INSERT INTO local_runtime_working_state_events (entry_id, action, payload_json, created_at_ms)
         VALUES (?, 'add', ?, ?)`
      )
      .run(id, JSON.stringify({ kind, content }), now);
    return { id, kind, content, status: "active", createdAtMs: now, updatedAtMs: now };
  }

  closeWorkingState(entryId: string): boolean {
    const now = Date.now();
    const info = this.bunnyDb
      .prepare(`UPDATE local_runtime_working_state_entries SET status = 'closed', updated_at_ms = ? WHERE id = ?`)
      .run(now, entryId);
    if (info.changes > 0) {
      this.bunnyDb
        .prepare(
          `INSERT INTO local_runtime_working_state_events (entry_id, action, payload_json, created_at_ms)
           VALUES (?, 'close', '{}', ?)`
        )
        .run(entryId, now);
      return true;
    }
    return false;
  }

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
    const existing = this.getAssignment(input.sessionId);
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
          `INSERT OR IGNORE INTO local_runtime_task_space_sessions (space_id, session_id, created_at_ms) VALUES (?, ?, ?)`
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
    const id = input.id ?? crypto.randomUUID();
    this.bunnyDb
      .prepare(
        `INSERT OR REPLACE INTO local_runtime_artifact_library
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
    const artifact: ArtifactRecord = { ...input, id };
    this.emit("artifact.recorded", artifact);
    return artifact;
  }

  listArtifacts(filter?: { spaceId?: string; sessionId?: string; role?: "deliverable" | "evidence"; limit?: number }): ArtifactRecord[] {
    const conditions: string[] = [];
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
         FROM local_runtime_artifact_library ${where} ORDER BY delivered_at_ms DESC ${limitClause}`
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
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

  askPermission(req: Omit<PendingPermissionRequest, "createdAtMs"> & { createdAtMs?: number }): PendingPermissionRequest {
    const full: PendingPermissionRequest = { ...req, createdAtMs: req.createdAtMs ?? Date.now() };
    this.pendingPermissions.set(full.requestId, full);
    this.emit("permission.ask", full);
    return full;
  }

  listPendingPermissions(): PendingPermissionRequest[] {
    return [...this.pendingPermissions.values()];
  }

  replyPermissions(requestIds: string[], decision: PermissionDecision): { resolvedIds: string[]; decision: PermissionDecision } {
    const resolvedIds: string[] = [];
    const fingerprints = new Set<string>();
    for (const id of requestIds) {
      const found = this.pendingPermissions.get(id);
      if (found) {
        fingerprints.add(found.fingerprint);
      }
    }
    // Fingerprint coalescing matches upstream minimax-code request-contracts.ts
    for (const [id, req] of this.pendingPermissions.entries()) {
      if (requestIds.includes(id) || fingerprints.has(req.fingerprint)) {
        this.pendingPermissions.delete(id);
        resolvedIds.push(id);
      }
    }
    this.emit("permission.resolved", { resolvedIds, decision });
    return { resolvedIds, decision };
  }

  askQuestionnaire(q: Omit<PendingQuestionnaire, "createdAtMs"> & { createdAtMs?: number }): PendingQuestionnaire {
    const full: PendingQuestionnaire = { ...q, createdAtMs: q.createdAtMs ?? Date.now() };
    this.pendingQuestionnaires.set(full.requestId, full);
    this.emit("questionnaire.ask", full);
    return full;
  }

  listPendingQuestionnaires(): PendingQuestionnaire[] {
    return [...this.pendingQuestionnaires.values()];
  }

  replyQuestionnaire(requestId: string, answers: AskQuestionnaireReplyAnswer[], submittedAt = Date.now()): boolean {
    const q = this.pendingQuestionnaires.get(requestId);
    if (!q) return false;
    this.pendingQuestionnaires.delete(requestId);
    this.questionnaireAnswers.set(requestId, { answers, submittedAt });
    this.emit("questionnaire.state", { requestId, status: "answered", answers, submittedAt });
    return true;
  }

  dismissQuestionnaire(requestId: string): boolean {
    const existed = this.pendingQuestionnaires.delete(requestId);
    if (existed) {
      this.emit("questionnaire.state", { requestId, status: "dismissed" });
    }
    return existed;
  }

  getQuestionnaireAnswer(requestId: string): { answers: AskQuestionnaireReplyAnswer[]; submittedAt: number } | null {
    return this.questionnaireAnswers.get(requestId) ?? null;
  }

  close(): void {
    this.bunnyDb.close();
  }
}
