/**
 * Authoritative 15-table bunny.sqlite schema contract mirroring MiniMax-AI/minimax-code v0.8.5.
 * Used strictly against isolated data directories during development and tests.
 * NEVER opens or mutates a running user's active ~/.minimax protected databases.
 */

import { DatabaseSync } from "node:sqlite";

export const BUNNY_SQLITE_TABLES = [
  "local_runtime_task_spaces",
  "local_runtime_task_space_sessions",
  "local_runtime_assignment_tasks",
  "local_runtime_assignment_task_events",
  "local_runtime_working_state_entries",
  "local_runtime_working_state_events",
  "local_runtime_bunny_delivery_baseline",
  "local_runtime_artifact_library",
  "local_runtime_bunny_media_descriptions",
  "local_runtime_bunny_memory_cursors",
  "bunny_settings",
  "local_runtime_bunny_schedule_origins",
  "local_runtime_bunny_message_reactions",
  "local_runtime_bunny_read_states",
  "local_runtime_bunny_task_telemetry",
] as const;

export function initBunnySchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS local_runtime_task_spaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT,
      objective TEXT NOT NULL DEFAULT '',
      context_json TEXT NOT NULL DEFAULT '[]',
      projects_json TEXT NOT NULL DEFAULT '[]',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_runtime_task_space_sessions (
      space_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, session_id)
    );

    CREATE TABLE IF NOT EXISTS local_runtime_assignment_tasks (
      session_id TEXT PRIMARY KEY,
      assigner_session_id TEXT NOT NULL,
      space_id TEXT,
      title TEXT NOT NULL,
      state TEXT NOT NULL,
      model TEXT,
      workspace_dir TEXT,
      verdict TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_runtime_assignment_task_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_runtime_working_state_entries (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_runtime_working_state_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id TEXT NOT NULL,
      action TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at_ms INTEGER NOT NULL
    );

    -- Upstream LLM prompt delta baseline (spec 9.4). NEVER write outbound IM/iOS delivery keys here.
    CREATE TABLE IF NOT EXISTS local_runtime_bunny_delivery_baseline (
      session_id TEXT PRIMARY KEY,
      baseline_json TEXT NOT NULL DEFAULT '{}',
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_runtime_artifact_library (
      id TEXT PRIMARY KEY,
      space_id TEXT,
      session_id TEXT NOT NULL,
      turn_id TEXT,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'deliverable',
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size INTEGER NOT NULL DEFAULT 0,
      delivered_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sunny_artifact_grants (
      grant_id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, snapshot_version TEXT NOT NULL,
      expires_at_ms INTEGER NOT NULL, revoked_at_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS sunny_grants_artifact ON sunny_artifact_grants(artifact_id);
    CREATE TABLE IF NOT EXISTS sunny_artifact_access (
      artifact_id TEXT PRIMARY KEY,
      version TEXT, revoked_at_ms INTEGER, read_version TEXT,
      revision INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS local_runtime_bunny_media_descriptions (
      media_hash TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_runtime_bunny_memory_cursors (
      cursor_key TEXT PRIMARY KEY,
      cursor_value TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bunny_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_runtime_bunny_schedule_origins (
      schedule_id TEXT PRIMARY KEY,
      space_id TEXT,
      session_id TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_runtime_bunny_message_reactions (
      message_id TEXT NOT NULL,
      reaction TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (message_id, reaction)
    );

    CREATE TABLE IF NOT EXISTS local_runtime_bunny_read_states (
      session_id TEXT PRIMARY KEY,
      last_read_seq INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_runtime_bunny_task_telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      metric_name TEXT NOT NULL,
      metric_value REAL NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL
    );

    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS sunny_interactions (
      kind TEXT NOT NULL, request_id TEXT NOT NULL, session_id TEXT NOT NULL, space_id TEXT,
      owner TEXT NOT NULL, status TEXT NOT NULL, expires_at INTEGER,
      request_json TEXT NOT NULL, receipt_json TEXT, PRIMARY KEY(kind, request_id)
    );
    CREATE INDEX IF NOT EXISTS sunny_pending ON sunny_interactions(kind,status);
    CREATE TABLE IF NOT EXISTS sunny_space_governance (
      operation_id TEXT PRIMARY KEY, input_json TEXT NOT NULL, result_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sunny_space_files (
      space_id TEXT NOT NULL, filename TEXT NOT NULL, previous_hash TEXT, content TEXT NOT NULL,
      PRIMARY KEY(space_id,filename)
    );
    CREATE TABLE IF NOT EXISTS sunny_working_batches (
      batch_id TEXT PRIMARY KEY, input_json TEXT NOT NULL, result_json TEXT NOT NULL
    );
  `);
  inTransaction(db, () => {
    const migrateArtifacts = !db.prepare('PRAGMA table_info(sunny_artifact_access)').all().some(c => c.name === 'superseded');
    for (const [table, columns] of Object.entries({
      sunny_artifact_access: ["superseded INTEGER NOT NULL DEFAULT 0"],
      local_runtime_task_spaces: ["archived_at_ms INTEGER", "merged_into TEXT", "revision INTEGER NOT NULL DEFAULT 1", "directory TEXT"],
      local_runtime_working_state_entries: ["metadata_json TEXT NOT NULL DEFAULT '{}'"],
    })) {
      const existing = db.prepare(`PRAGMA table_info(${table})`).all().map(r => r.name);
      for (const column of columns) {
        if (!existing.includes(column.split(" ")[0]!)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`);
      }
    }
    // Old builds accumulated links on moves. Prefer the task's authoritative space;
    // for sessions without a task keep the newest link, deterministically.
    db.exec(`
      -- Older hosts demoted replaced files to evidence without retaining a replacement ID.
      -- A later same-name delivery in the same scope closes the earlier record on upgrade.
      CREATE INDEX IF NOT EXISTS sunny_artifact_scope ON local_runtime_artifact_library(session_id,space_id,name,role);
      INSERT INTO sunny_artifact_access(artifact_id,revoked_at_ms,superseded)
        SELECT old.id,unixepoch()*1000,1 FROM local_runtime_artifact_library old
        WHERE old.role='evidence' AND EXISTS (SELECT 1 FROM local_runtime_artifact_library cur
          WHERE cur.session_id=old.session_id AND cur.space_id IS old.space_id AND cur.name=old.name
          AND cur.role='deliverable' AND cur.rowid>old.rowid)
        AND NOT EXISTS (SELECT 1 FROM sunny_artifact_access a WHERE a.artifact_id=old.id AND a.superseded=1)
        AND ${migrateArtifacts ? 1 : 0}
        ON CONFLICT(artifact_id) DO UPDATE SET superseded=1,revoked_at_ms=COALESCE(revoked_at_ms,excluded.revoked_at_ms),revision=revision+1;
      DELETE FROM local_runtime_task_space_sessions AS l WHERE EXISTS (
        SELECT 1 FROM local_runtime_assignment_tasks t WHERE t.session_id=l.session_id AND t.space_id IS NOT l.space_id
      );
      DELETE FROM local_runtime_task_space_sessions WHERE rowid IN (
        SELECT rowid FROM (SELECT rowid,row_number() OVER (PARTITION BY session_id ORDER BY created_at_ms DESC,rowid DESC) AS n
          FROM local_runtime_task_space_sessions) WHERE n>1
      );
      CREATE UNIQUE INDEX IF NOT EXISTS sunny_unique_space_session ON local_runtime_task_space_sessions(session_id);
      INSERT OR IGNORE INTO local_runtime_task_space_sessions(space_id,session_id,created_at_ms)
        SELECT space_id,session_id,created_at_ms FROM local_runtime_assignment_tasks WHERE space_id IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS sunny_frozen_space_insert BEFORE INSERT ON local_runtime_assignment_tasks
        WHEN EXISTS (SELECT 1 FROM local_runtime_task_spaces WHERE id=NEW.space_id AND archived_at_ms IS NOT NULL)
        BEGIN SELECT RAISE(ABORT,'space_archived'); END;
      CREATE TRIGGER IF NOT EXISTS sunny_frozen_space_update BEFORE UPDATE ON local_runtime_assignment_tasks
        WHEN EXISTS (SELECT 1 FROM local_runtime_task_spaces WHERE id IN (OLD.space_id,NEW.space_id) AND archived_at_ms IS NOT NULL)
        BEGIN SELECT RAISE(ABORT,'space_archived'); END;
    `);
  });
}

export function inTransaction<T>(db: DatabaseSync, body: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = body();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
