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

export function computeSpaceContextRevision(content: string): string {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 12);
}

export class SpaceContextConflictError extends Error {
  readonly statusCode = 409;
  readonly code = "SPACE_CONTEXT_CONFLICT";
  readonly expectedRevision: string | number;
  readonly actualRevision: string;
  readonly currentSummary: string;
  readonly currentSections: Record<string, string>;

  constructor(
    spaceId: string,
    expectedRevision: string | number,
    actualRevision: string,
    currentSummary = "",
    currentSections: Record<string, string> = {}
  ) {
    super(`Space context conflict for ${spaceId}: expected revision ${expectedRevision}, got ${actualRevision}`);
    this.name = "SpaceContextConflictError";
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
    this.currentSummary = currentSummary;
    this.currentSections = currentSections;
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
    const revisionHash = computeSpaceContextRevision(content);
    return {
      spaceId,
      content,
      revision: revisionHash,
      revisionHash,
      sections: parseSpaceContextSections(content),
    };
  }

  writeSpaceContext(
    spaceId: string,
    contentOrSections: string | { content?: string; sections?: Record<string, string> },
    expectedRevision: string | number
  ): SpaceContextDocument {
    const current = this.readSpaceContext(spaceId);
    const currentHash = String(current.revision);
    const providedStr = String(expectedRevision ?? "").trim();
    const emptyLegacyMatch = current.content.trim() === "" && (providedStr === "0" || providedStr === "");
    const numericLegacyMatch =
      /^\d+$/.test(providedStr) &&
      Number(providedStr) === (this.contextRevisions.get(spaceId) ?? (current.content.trim() ? 1 : 0));
    if (providedStr !== currentHash && !emptyLegacyMatch && !numericLegacyMatch) {
      throw new SpaceContextConflictError(
        spaceId,
        expectedRevision,
        currentHash,
        current.content.slice(0, 4000),
        current.sections
      );
    }

    let finalContent: string;
    if (typeof contentOrSections === "string") {
      finalContent = contentOrSections;
    } else if (typeof contentOrSections.content === "string") {
      finalContent = contentOrSections.content;
    } else {
      // Partial section merge: preserve all untouched headings and sections
      const mergedSections: Record<string, string> = { ...current.sections };
      for (const [heading, body] of Object.entries(contentOrSections.sections ?? {})) {
        mergedSections[heading.trim()] = body.trim();
      }
      const space = this.listSpaces().find((s) => s.id === spaceId);
      const title = space?.name || spaceId;
      const parts: string[] = [`# ${title}`];
      for (const [heading, body] of Object.entries(mergedSections)) {
        parts.push(`## ${heading}\n${body}`);
      }
      finalContent = parts.join("\n\n") + "\n";
    }

    const space = this.listSpaces().find((s) => s.id === spaceId);
    const ctxPath = this.getSpaceContextPath(spaceId, space?.name);
    fs.mkdirSync(path.dirname(ctxPath), { recursive: true });
    const tmpPath = `${ctxPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, finalContent, "utf8");
    fs.renameSync(tmpPath, ctxPath);
    const nextNum = (this.contextRevisions.get(spaceId) ?? 0) + 1;
    this.contextRevisions.set(spaceId, nextNum);
    const nextHash = computeSpaceContextRevision(finalContent);
    this.bunnyDb
      .prepare(`UPDATE local_runtime_task_spaces SET updated_at_ms = ? WHERE id = ?`)
      .run(Date.now(), spaceId);
    this.emit("workline.updated", { spaceId });
    return {
      spaceId,
      content: finalContent,
      revision: nextHash,
      revisionHash: nextHash,
      sections: parseSpaceContextSections(finalContent),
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

  private readonly settledPermissions = new Map<string, { decision: PermissionDecision; resolvedAtMs: number; decidedBy?: string }>();

  listWorkingStateHistory(limit = 50): Array<{ id: string; entryId: string; action: string; payload: Record<string, unknown>; createdAtMs: number }> {
    const rows = this.bunnyDb
      .prepare(
        `SELECT id, entry_id, action, payload_json, created_at_ms
         FROM local_runtime_working_state_events ORDER BY created_at_ms DESC LIMIT ?`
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

  supersedeWorkingState(oldEntryId: string, newContent: string, kind?: WorkingStateKind): WorkingStateEntry | null {
    const existing = this.listWorkingState().find((e) => e.id === oldEntryId);
    if (!existing) return null;
    const now = Date.now();
    const replacement = this.addWorkingState(kind ?? existing.kind, newContent);
    this.bunnyDb
      .prepare(`UPDATE local_runtime_working_state_entries SET status = 'superseded', updated_at_ms = ? WHERE id = ?`)
      .run(now, oldEntryId);
    this.bunnyDb
      .prepare(`INSERT INTO local_runtime_working_state_events (entry_id, action, payload_json, created_at_ms) VALUES (?, 'supersede', ?, ?)`)
      .run(oldEntryId, JSON.stringify({ replacedBy: replacement.id, newContent }), now);
    return replacement;
  }

  withdrawWorkingState(entryId: string, reason = "withdrawn"): boolean {
    const now = Date.now();
    const res = this.bunnyDb
      .prepare(`UPDATE local_runtime_working_state_entries SET status = 'closed', updated_at_ms = ? WHERE id = ? AND status = 'active'`)
      .run(now, entryId);
    if (Number(res.changes ?? 0) > 0) {
      this.bunnyDb
        .prepare(`INSERT INTO local_runtime_working_state_events (entry_id, action, payload_json, created_at_ms) VALUES (?, 'withdraw', ?, ?)`)
        .run(entryId, JSON.stringify({ reason }), now);
      return true;
    }
    return false;
  }

  askPermission(req: Omit<PendingPermissionRequest, "createdAtMs"> & { createdAtMs?: number }): PendingPermissionRequest {
    const full: PendingPermissionRequest = {
      ...req,
      version: req.version ?? 1,
      status: "pending",
      allowAlwaysSupported: req.allowAlwaysSupported ?? (req.riskLevel !== "high"),
      createdAtMs: req.createdAtMs ?? Date.now(),
    };
    this.pendingPermissions.set(full.requestId, full);
    this.emit("permission.ask", full);
    return full;
  }

  listPendingPermissions(): PendingPermissionRequest[] {
    return [...this.pendingPermissions.values()];
  }

  replyPermissions(
    requestIds: string[],
    decision: PermissionDecision,
    actorDeviceId?: string
  ): {
    resolvedIds: string[];
    decision: PermissionDecision;
    deduplicated?: boolean;
    conflict?: boolean;
    authoritativeDecision?: PermissionDecision;
    rejectedReason?: string;
  } {
    const resolvedIds: string[] = [];
    const sessionAllowedScopes = new Set<string>();

    // Check if every requested ID was already settled (atomic CAS idempotency / conflict check)
    let anyPending = false;
    let firstSettled: { decision: PermissionDecision; resolvedAtMs: number; decidedBy?: string } | undefined;
    for (const id of requestIds) {
      if (this.pendingPermissions.has(id)) {
        anyPending = true;
      } else if (!firstSettled && this.settledPermissions.has(id)) {
        firstSettled = this.settledPermissions.get(id);
      }
    }
    if (!anyPending && firstSettled) {
      if (firstSettled.decision === decision) {
        return {
          resolvedIds: [],
          decision: firstSettled.decision,
          deduplicated: true,
          authoritativeDecision: firstSettled.decision,
        };
      }
      return {
        resolvedIds: [],
        decision: firstSettled.decision,
        conflict: true,
        authoritativeDecision: firstSettled.decision,
      };
    }

    // Reject allowAlways on any high-risk or unsupported request without consuming it
    if (decision === "allowAlways") {
      for (const id of requestIds) {
        const req = this.pendingPermissions.get(id);
        if (req && (req.allowAlwaysSupported === false || req.riskLevel === "high")) {
          return {
            resolvedIds: [],
            decision,
            rejectedReason: "allow_always_not_supported_for_high_risk",
          };
        }
      }
    }

    const now = Date.now();
    for (const id of requestIds) {
      const req = this.pendingPermissions.get(id);
      if (!req) continue;
      this.pendingPermissions.delete(id);
      this.settledPermissions.set(id, { decision, resolvedAtMs: now, decidedBy: actorDeviceId });
      resolvedIds.push(id);
      if (decision === "allowAlways" && req.allowAlwaysSupported !== false && req.canonicalScope) {
        sessionAllowedScopes.add(`${req.sessionId}::${req.canonicalScope}`);
      }
    }

    // ONLY allowAlways may coalesce identical canonicalScope strictly inside the SAME sessionId!
    // allowOnce and deny NEVER coalesce other requests.
    if (decision === "allowAlways" && sessionAllowedScopes.size > 0) {
      for (const [id, req] of [...this.pendingPermissions.entries()]) {
        if (
          req.allowAlwaysSupported !== false &&
          req.canonicalScope &&
          sessionAllowedScopes.has(`${req.sessionId}::${req.canonicalScope}`)
        ) {
          this.pendingPermissions.delete(id);
          this.settledPermissions.set(id, { decision, resolvedAtMs: now, decidedBy: actorDeviceId });
          resolvedIds.push(id);
        }
      }
    }

    if (resolvedIds.length > 0) {
      this.emit("permission.resolved", { resolvedIds, decision });
    }
    return { resolvedIds, decision };
  }

  askQuestionnaire(q: Omit<PendingQuestionnaire, "createdAtMs"> & { createdAtMs?: number }): PendingQuestionnaire {
    const full: PendingQuestionnaire = {
      ...q,
      version: q.version ?? 1,
      status: "pending",
      createdAtMs: q.createdAtMs ?? Date.now(),
    };
    this.pendingQuestionnaires.set(full.requestId, full);
    this.emit("questionnaire.ask", full);
    return full;
  }

  listPendingQuestionnaires(): PendingQuestionnaire[] {
    return [...this.pendingQuestionnaires.values()];
  }

  validateAndReplyQuestionnaire(
    requestId: string,
    answers: AskQuestionnaireReplyAnswer[],
    submittedAt = Date.now()
  ): { ok: boolean; statusCode: number; error?: string; alreadyAnswered?: boolean } {
    const q = this.pendingQuestionnaires.get(requestId);
    if (!q) {
      if (this.questionnaireAnswers.has(requestId)) {
        return { ok: true, statusCode: 200, alreadyAnswered: true };
      }
      return { ok: false, statusCode: 404, error: "questionnaire_not_found" };
    }

    if (!Array.isArray(answers) || answers.length === 0) {
      return { ok: false, statusCode: 400, error: "answers_required" };
    }

    const stepById = new Map(q.steps.map((s) => [s.id, s]));
    const seenSteps = new Set<string>();

    for (const ans of answers) {
      const stepId = typeof ans?.stepId === "string" ? ans.stepId.trim() : "";
      if (!stepId || !stepById.has(stepId)) {
        return { ok: false, statusCode: 400, error: `unknown_step:${stepId}` };
      }
      if (seenSteps.has(stepId)) {
        return { ok: false, statusCode: 400, error: `duplicate_step:${stepId}` };
      }
      seenSteps.add(stepId);

      const step = stepById.get(stepId)!;
      const validOptionIds = new Set(step.options.map((o) => o.id));
      const selectedIds = Array.isArray(ans.selectedOptionIds)
        ? ans.selectedOptionIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [];
      const freeText = typeof ans.freeText === "string" ? ans.freeText.trim() : "";

      for (const oid of selectedIds) {
        if (!validOptionIds.has(oid)) {
          return { ok: false, statusCode: 400, error: `invalid_option:${stepId}:${oid}` };
        }
      }
      if (selectedIds.length === 0 && !freeText) {
        return { ok: false, statusCode: 400, error: `empty_answer:${stepId}` };
      }
      if (step.selectionMode === "single" && selectedIds.length > 1) {
        return { ok: false, statusCode: 400, error: `single_select_violation:${stepId}` };
      }
    }

    // Every step in the questionnaire MUST be covered
    for (const step of q.steps) {
      if (!seenSteps.has(step.id)) {
        return { ok: false, statusCode: 400, error: `missing_step:${step.id}` };
      }
    }

    this.pendingQuestionnaires.delete(requestId);
    this.questionnaireAnswers.set(requestId, { answers, submittedAt });
    this.emit("questionnaire.state", { requestId, status: "answered", answers, submittedAt });
    return { ok: true, statusCode: 200 };
  }

  replyQuestionnaire(requestId: string, answers: AskQuestionnaireReplyAnswer[], submittedAt = Date.now()): boolean {
    const res = this.validateAndReplyQuestionnaire(requestId, answers, submittedAt);
    return res.ok;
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
