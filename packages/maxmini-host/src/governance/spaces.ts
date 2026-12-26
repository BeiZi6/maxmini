import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { SpaceRecord } from "../../../../protocol/types.js";
import { inTransaction } from "../db/bunny-schema.js";
import * as context from "./space-context.js";

export type Space = SpaceRecord & { revision: number; archivedAtMs: number | null; mergedInto: string | null };
export interface CreateSpace {
  id?: string; name: string; goal?: string; uiColor?: string | null; projects?: string[];
  context?: string[]; initialContextMd?: string; nowMs?: number;
}
export type ContextPatch = string | { content?: string; summary?: string; sections?: Record<string, string> | readonly { heading: string; content: string }[]; tidy?: boolean };
export interface GovernanceInput {
  operationId: string; opKind: "archive" | "restore" | "migrate" | "merge" | "split"; sourceSpaceId: string;
  targetSpaceId?: string | null; sourceRevision?: number; targetRevision?: number;
  sessionIds?: readonly string[]; force?: boolean; preview?: boolean; targetName?: string; targetSummary?: string;
  sourceContextRevision?: string; targetContextRevision?: string;
}
export interface GovernanceImpact {
  sessionIds: string[]; active: string[]; pending: string[]; schedules: string[]; reports: string[];
  artifacts: string[]; dependencies: string[]; sourceContextRevision: string; targetContextRevision?: string;
}
export interface GovernanceResult {
  ok: boolean; operationId: string; sourceSpaceId: string; targetSpaceId?: string | null; error?: string;
  sourceRevision?: number; targetRevision?: number; impact?: GovernanceImpact; deduplicated?: boolean; preview?: boolean;
}
export type Fault = (phase: "after-stage" | "after-commit") => void;
export function sanitizeSpaceDirSegment(name: string) {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").trim().replace(/\s+/g, "-").slice(0, 90) || "space";
}
function validId(id: string) {
  if (!id || id === "." || id === ".." || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(id)) throw new Error("invalid_space_id");
}
function digest(text: string) { return createHash("sha256").update(text).digest("hex"); }
function hashFile(file: string) { return fs.existsSync(file) ? digest(fs.readFileSync(file, "utf8")) : null; }
function rejectLink(file: string) {
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("space_link_not_allowed");
}
export function parseSpaceContextSections(markdown: string) {
  return Object.fromEntries(context.spaceContextSections(context.parseSpaceContext(markdown)).filter(s => s.heading).map(s => [s.heading, s.body]));
}
function contextInput(patch: ContextPatch): context.SpaceContextWrite {
  if (typeof patch === "string") return { summary: patch };
  const summary = patch.summary ?? patch.content;
  if (typeof summary === "string" && !patch.sections) return { summary };
  if (summary !== undefined || !patch.sections) throw new Error("invalid_context_patch");
  const updates = Array.isArray(patch.sections) ? patch.sections : Object.entries(patch.sections).map(([heading, content]) => ({ heading, content }));
  const seen = new Set<string>();
  const sections = updates.map(({ heading, content }) => {
    if (typeof heading !== "string" || !heading.trim() || /[\n\r]/.test(heading) || typeof content !== "string") throw new Error("invalid_section");
    const key = /^#{1,6} +\S/.test(heading.trim()) ? heading.trim() : `## ${heading.trim()}`;
    if (seen.has(key)) throw new Error("duplicate_section");
    seen.add(key);
    return { heading: key, content };
  });
  return { sections };
}

export class Spaces {
  constructor(private db: DatabaseSync, private root: string, private now: () => number, private fault?: Fault) {
    rejectLink(root);
    inTransaction(db, () => {
      for (const row of db.prepare("SELECT id,name FROM local_runtime_task_spaces WHERE directory IS NULL").all()) {
        const id = String(row.id);
        validId(id);
        const candidate = `${sanitizeSpaceDirSegment(String(row.name))}-${id}`;
        const matches = fs.readdirSync(root).filter(name => name.endsWith(`-${id}`));
        const directory = matches.includes(candidate) || !matches.length ? candidate : matches.find(name => {
          const dir = path.join(root, name);
          const meta = path.join(dir, "meta.json");
          rejectLink(dir); rejectLink(meta);
          return fs.existsSync(meta) && JSON.parse(fs.readFileSync(meta, "utf8")).id === id;
        });
        if (!directory) throw new Error("ambiguous_space_directory");
        db.prepare("UPDATE local_runtime_task_spaces SET directory=? WHERE id=?").run(directory, id);
      }
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS sunny_space_directory ON local_runtime_task_spaces(directory COLLATE NOCASE)");
      this.flush();
    });
  }
  dir(id: string, name?: string) {
    validId(id);
    const row = this.db.prepare("SELECT directory FROM local_runtime_task_spaces WHERE id=?").get(id);
    const segment = String(row?.directory ?? `${sanitizeSpaceDirSegment(name ?? id)}-${id}`);
    if (path.basename(segment) !== segment || !segment.endsWith(`-${id}`)) throw new Error("invalid_space_directory");
    const dir = path.join(this.root, segment);
    rejectLink(this.root); rejectLink(dir); rejectLink(path.join(dir, "context.md"));
    return dir;
  }
  list(includeArchived = false): Space[] {
    return this.db.prepare(`SELECT * FROM local_runtime_task_spaces WHERE ? OR archived_at_ms IS NULL ORDER BY updated_at_ms DESC`)
      .all(Number(includeArchived)).map(r => ({ id: String(r.id), name: String(r.name), goal: String(r.objective),
        uiColor: r.color == null ? null : String(r.color), projects: JSON.parse(String(r.projects_json)), context: JSON.parse(String(r.context_json)),
        createdAtMs: Number(r.created_at_ms), updatedAtMs: Number(r.updated_at_ms), revision: Number(r.revision),
        archivedAtMs: r.archived_at_ms == null ? null : Number(r.archived_at_ms), mergedInto: r.merged_into == null ? null : String(r.merged_into) }));
  }
  private get(id: string) { return this.list(true).find(s => s.id === id); }
  private stage(id: string, filename: string, content: string) {
    const file = path.join(this.dir(id), filename);
    rejectLink(file);
    this.db.prepare(`INSERT INTO sunny_space_files(space_id,filename,previous_hash,content) VALUES(?,?,?,?)
      ON CONFLICT(space_id,filename) DO UPDATE SET content=excluded.content`).run(id, filename, hashFile(file), content);
  }
  private mirror(id: string) { this.stage(id, "meta.json", JSON.stringify(this.get(id), null, 2)); }
  // SQLite is the staging area and recovery journal. A committed image is either already
  // installed, safe to install over its exact predecessor, or superseded by a manual edit.
  private flush() {
    for (const row of this.db.prepare("SELECT * FROM sunny_space_files ORDER BY rowid").all()) {
      const dir = this.dir(String(row.space_id));
      const name = String(row.filename);
      if (!["context.md", "context-archive.md", "meta.json"].includes(name)) throw new Error("invalid_space_file");
      const file = path.join(dir, name);
      rejectLink(file);
      const data = String(row.content);
      const hash = hashFile(file);
      if (hash !== digest(data) && (hash === row.previous_hash || name === "meta.json")) {
        fs.mkdirSync(path.join(dir, "artifacts"), { recursive: true });
        const temp = `${file}.${randomUUID()}.tmp`;
        try {
          fs.writeFileSync(temp, data, { encoding: "utf8", flag: "wx", flush: true });
          if (hashFile(file) !== hash) throw new Error("space_file_changed_during_install");
          fs.renameSync(temp, file);
        } finally { fs.rmSync(temp, { force: true }); }
      } else if (hash !== digest(data) && name === "context-archive.md") {
        throw new Error("space_archive_changed_during_recovery");
      }
      this.db.prepare("DELETE FROM sunny_space_files WHERE space_id=? AND filename=?").run(row.space_id!, name);
    }
  }
  private transact<T>(fn: () => T): T {
    const result = inTransaction(this.db, () => {
      this.flush();
      const out = fn();
      if (this.db.prepare("SELECT 1 FROM sunny_space_files LIMIT 1").get()) this.fault?.("after-stage");
      return out;
    });
    if (this.db.prepare("SELECT 1 FROM sunny_space_files LIMIT 1").get()) {
      this.fault?.("after-commit");
      inTransaction(this.db, () => this.flush());
    }
    return result;
  }
  private insert(input: CreateSpace) {
    const id = input.id ?? randomUUID();
    const now = input.nowMs ?? this.now();
    const dir = this.dir(id, input.name);
    if (fs.existsSync(dir)) throw new Error("space_directory_exists");
    const goal = input.goal ?? "";
    const summary = context.validateSpaceContextSummary(input.initialContextMd === undefined ? context.spaceContextSkeleton() : context.parseSpaceContext(input.initialContextMd));
    this.db.prepare(`INSERT INTO local_runtime_task_spaces(id,name,color,objective,context_json,projects_json,created_at_ms,updated_at_ms,directory)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, input.name, input.uiColor ?? null, goal, JSON.stringify(input.context ?? []), JSON.stringify(input.projects ?? []), now, now, path.basename(dir));
    this.stage(id, "context.md", context.renderSpaceContext(goal, summary));
    this.mirror(id);
    return this.get(id)!;
  }
  create(input: CreateSpace) { return this.transact(() => this.insert(input)); }
  update(id: string, patch: Partial<Pick<Space, "name" | "goal" | "uiColor" | "projects">> & { expectedRevision?: number }) {
    return this.transact(() => {
      const current = this.get(id);
      if (!current || current.archivedAtMs !== null) return null;
      if (patch.expectedRevision !== undefined && patch.expectedRevision !== current.revision) throw new Error("stale_space_revision");
      const next = { ...current, ...patch };
      this.db.prepare(`UPDATE local_runtime_task_spaces SET name=?, objective=?, color=?, projects_json=?, updated_at_ms=?,revision=revision+1 WHERE id=?`)
        .run(next.name ?? current.name, next.goal ?? current.goal, patch.uiColor === undefined ? current.uiColor ?? null : patch.uiColor, JSON.stringify(next.projects ?? current.projects), this.now(), id);
      if (patch.goal !== undefined) {
        const before = context.readSpaceContext(this.dir(id));
        if (before.source !== "empty") this.stage(id, "context.md", context.renderSpaceContext(patch.goal, before.summary));
      }
      this.mirror(id);
      return this.get(id)!;
    });
  }
  read(id: string) {
    if (this.db.prepare("SELECT 1 FROM sunny_space_files WHERE space_id=?").get(id)) inTransaction(this.db, () => this.flush());
    return this.readCurrent(id);
  }
  private readCurrent(id: string) {
    const { summary, revision, source } = context.readSpaceContext(this.dir(id));
    return { spaceId: id, revision, revisionHash: revision, summary, content: summary, source,
      needsTidy: summary.length >= context.SPACE_CONTEXT_SUMMARY_SOFT_LIMIT, sections: parseSpaceContextSections(summary) };
  }
  write(id: string, patch: ContextPatch, expectedRevision: string | number) {
    this.transact(() => {
      const space = this.get(id);
      if (!space || space.archivedAtMs !== null) throw new Error(space ? "space_archived" : "space_not_found");
      const dir = this.dir(id);
      const input = contextInput(patch);
      const revision = String(expectedRevision ?? "");
      const current = context.currentSpaceContext(dir, { ...input, revision });
      if (typeof expectedRevision !== "string") throw new context.SpaceContextConflictError({ providedRevision: revision, current });
      const summary = context.nextSpaceContextSummary(current.summary, input);
      if (typeof patch !== "string" && patch.tidy) {
        context.checkTidiedSpaceContext(current.summary, summary);
        for (const heading of ["Latest Progress", "Suggested Next Steps", "Conventions", "Open Questions"]) {
          if (context.spaceContextLockedSection(current.summary, heading) !== context.spaceContextLockedSection(summary, heading)) throw new Error(`Locked section changed: ${heading}`);
        }
        const file = path.join(dir, context.SPACE_CONTEXT_ARCHIVE_FILE);
        rejectLink(file);
        const previous = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trimEnd() : "";
        const block = `## ${new Date(this.now()).toISOString()}（${current.summary.length} 字符）\n\n${current.summary}\n`;
        this.stage(id, context.SPACE_CONTEXT_ARCHIVE_FILE, previous ? `${previous}\n\n${block}` : block);
      }
      const rendered = context.renderSpaceContext(space.goal, summary);
      if (context.parseSpaceContext(rendered) !== summary) throw new Error("invalid_summary_markup");
      this.stage(id, "context.md", rendered);
      context.currentSpaceContext(dir, { ...input, revision });
      this.touch(id);
    });
    return this.read(id);
  }
  private touch(id: string) {
    this.db.prepare("UPDATE local_runtime_task_spaces SET revision=revision+1,updated_at_ms=? WHERE id=?").run(this.now(), id);
    this.mirror(id);
  }
  govern(input: GovernanceInput): GovernanceResult {
    return this.transact(() => {
      const { operationId, opKind, sourceSpaceId: id } = input;
      const split = opKind === "split";
      const merging = opKind === "merge";
      const moving = split || merging || opKind === "migrate";
      const target = input.targetSpaceId ?? (split ? `split-${digest(operationId).slice(0, 24)}` : null);
      const out: GovernanceResult = { ok: true, operationId, sourceSpaceId: id, targetSpaceId: target };
      const fail = (error: string): GovernanceResult => ({ ...out, ok: false, error });
      if (!operationId.trim() || (!moving && !["archive", "restore"].includes(opKind))) return fail("invalid_operation");
      const key = JSON.stringify(input, Object.keys(input).filter(k => k !== "preview").sort());
      const prior = this.db.prepare("SELECT * FROM sunny_space_governance WHERE operation_id=?").get(operationId);
      if (prior) return prior.input_json === key
        ? { ...JSON.parse(String(prior.result_json)), deduplicated: true, preview: input.preview } : fail("operation_id_conflict");
      const source = this.get(id);
      const dest = target && moving ? this.get(target) : undefined;
      if (!source) return fail("space_not_found");
      if (source.mergedInto || (source.archivedAtMs !== null) !== (opKind === "restore")) return fail("invalid_space_state");
      if (moving && (!target || target === id || (split ? !!dest : !dest || dest.archivedAtMs !== null))) return fail("invalid_target");
      const all = this.db.prepare(`SELECT l.session_id,t.state FROM local_runtime_task_space_sessions l LEFT JOIN local_runtime_assignment_tasks t USING(session_id) WHERE l.space_id=? ORDER BY l.session_id`).all(id);
      const ids = all.map(t => String(t.session_id));
      const selected = moving && !merging && input.sessionIds ? [...new Set(input.sessionIds)] : ids;
      if ((split && !input.sessionIds?.length) || selected.some(s => !ids.includes(s)) || (merging && input.sessionIds && ids.some(s => !input.sessionIds!.includes(s)))) return fail("invalid_session_selection");
      const set = new Set(selected);
      const affected = (rows: Record<string, unknown>[]) => rows.filter(r => set.has(String(r.session_id)) || ((!moving || merging) && r.space_id === id));
      const hasFacts = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sunny_assignment_facts'").get();
      const facts = hasFacts ? affected(this.db.prepare("SELECT * FROM sunny_assignment_facts").all()) : [];
      const dependencies = new Set<string>();
      for (const row of facts) {
        const data = JSON.parse(String(row.facts_json));
        for (const other of [data.predecessorSessionId, data.successorSessionId]) if (other && !set.has(other)) dependencies.add(other);
      }
      const sourceDoc = this.readCurrent(id);
      const destDoc = dest ? this.readCurrent(dest.id) : undefined;
      const impact: GovernanceImpact = {
        sessionIds: selected, sourceContextRevision: sourceDoc.revision, targetContextRevision: destDoc?.revision,
        active: affected(all).filter(t => t.state && !["completed", "cancelled", "taken_over", "stopped"].includes(String(t.state))).map(t => String(t.session_id)),
        pending: affected(this.db.prepare("SELECT * FROM sunny_interactions WHERE status='pending' AND (expires_at IS NULL OR expires_at>?)").all(this.now())).map(t => String(t.request_id)),
        schedules: affected(this.db.prepare("SELECT * FROM local_runtime_bunny_schedule_origins").all()).map(t => String(t.schedule_id)),
        artifacts: affected(this.db.prepare("SELECT id,session_id,space_id FROM local_runtime_artifact_library").all()).map(t => String(t.id)),
        reports: facts.filter(t => t.pending_report).map(t => String(t.session_id)), dependencies: [...dependencies],
      };
      out.impact = impact;
      out.sourceRevision = source.revision; out.targetRevision = dest?.revision;
      if ((input.sourceRevision !== undefined && input.sourceRevision !== source.revision) || (input.targetRevision !== undefined && input.targetRevision !== dest?.revision)
        || (input.sourceContextRevision !== undefined && input.sourceContextRevision !== sourceDoc.revision)
        || (input.targetContextRevision !== undefined && input.targetContextRevision !== destDoc?.revision)) return fail("stale_space_revision");
      if (input.preview) return { ...out, preview: true };
      if (moving && (input.sourceRevision === undefined || (!split && input.targetRevision === undefined)) && input.sessionIds?.length === 0) return fail("invalid_session_selection");
      if (opKind !== "restore") {
        if (impact.pending.length || impact.schedules.length || impact.reports.length || (moving && impact.dependencies.length)) return fail("space_has_dependencies");
        if (impact.active.length && (moving || !input.force || facts.some(f => impact.active.includes(String(f.session_id))))) return fail("space_has_active_tasks");
      }
      if (moving && target) {
        if (split) this.insert({ id: target, name: input.targetName ?? `${source.name} (split)`, initialContextMd: input.targetSummary ?? "" });
        if (merging && dest && destDoc) {
          const different = sourceDoc.summary && sourceDoc.summary !== destDoc.summary;
          if ((different || source.goal !== dest.goal) && input.targetSummary === undefined) return fail("merge_resolution_required");
          if (input.targetSummary !== undefined) {
            if (!input.sourceContextRevision || !input.targetContextRevision) return fail("merge_context_revisions_required");
            const summary = context.validateSpaceContextSummary(input.targetSummary);
            this.stage(target, "context.md", context.renderSpaceContext(dest.goal, summary));
            context.currentSpaceContext(this.dir(target), { revision: destDoc.revision, summary });
            context.currentSpaceContext(this.dir(id), { revision: sourceDoc.revision, summary });
          }
        }
        for (const session of selected) {
          for (const table of ["local_runtime_task_space_sessions", "local_runtime_assignment_tasks", "local_runtime_artifact_library"]) {
            this.db.prepare(`UPDATE ${table} SET space_id=? WHERE session_id=? AND space_id=?`).run(target, session, id);
          }
          this.db.prepare("INSERT INTO local_runtime_assignment_task_events(session_id,event_type,payload_json,created_at_ms) VALUES(?,'space_moved',?,?)")
            .run(session, JSON.stringify({ operationId, from: id, to: target }), this.now());
        }
        if (merging) this.db.prepare("UPDATE local_runtime_task_spaces SET archived_at_ms=?, merged_into=? WHERE id=?").run(this.now(), target, id);
        this.touch(target);
        out.targetRevision = this.get(target)!.revision;
      } else {
        // Only legacy projection rows without a live runner may be stopped by force.
        if (opKind === "archive") for (const session of impact.active) {
          this.db.prepare("UPDATE local_runtime_assignment_tasks SET state='stopped',updated_at_ms=? WHERE session_id=?").run(this.now(), session);
          this.db.prepare("INSERT INTO local_runtime_assignment_task_events(session_id,event_type,payload_json,created_at_ms) VALUES(?,'state:stopped',?,?)")
            .run(session, JSON.stringify({ operationId }), this.now());
        }
        this.db.prepare("UPDATE local_runtime_task_spaces SET archived_at_ms=? WHERE id=?").run(opKind === "archive" ? this.now() : null, id);
      }
      this.touch(id);
      out.sourceRevision = this.get(id)!.revision;
      this.db.prepare("INSERT INTO sunny_space_governance VALUES(?,?,?,?)").run(operationId, key, JSON.stringify(out), this.now());
      return out;
    });
  }
}
