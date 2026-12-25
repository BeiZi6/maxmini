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
  `);
}
