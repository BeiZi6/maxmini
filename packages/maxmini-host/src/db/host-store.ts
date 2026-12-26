/**
 * Sidecar SQLite store `<maxminiDataDir>/maxmini-host.sqlite`.
 * Completely isolated from upstream `bunny.sqlite` so minimax-code schema migrations never collide.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  DeliveryLedgerStatus,
  QuotaPoolSummary,
  UsageEventRecord,
  UsageModelBreakdown,
  UsageSummaryResponse,
  UsageWindowAggregate,
  UtilityModelConfig,
} from "../../../../protocol/types.js";
import type {
  CronJobRecord,
  CronRunRecord,
  ExtendedUsageWindowAggregate,
  FullUsageDashboardResponse,
  MemoryEntryRecord,
  ModelCapabilityOverride,
  ModelProviderRecord,
  ModelRoutingGroup,
  QueuedTurnMessage,
  UsageDailyPoint,
  UsageProviderBreakdown,
  UsageSourceBreakdown,
} from "../../../../protocol/types.js";

export interface DeliveryLedgerRow {
  deliveryKey: string;
  channelId: string;
  sessionId: string;
  turnId: string;
  toolCallId: string;
  segmentIndex: number;
  status: DeliveryLedgerStatus;
  attemptCount: number;
  payloadJson: string;
  lastError: string | null;
  updatedAtMs: number;
}

export interface ClientPairedDeviceRow {
  clientDeviceId: string;
  clientName: string;
  clientTokenHash: string;
  createdAtMs: number;
  lastSeenAtMs: number;
  revokedAtMs: number | null;
}

export function hashClientToken(rawToken: string): string {
  return crypto.createHash("sha256").update(String(rawToken), "utf8").digest("hex");
}

export function timingSafeTokenEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.byteLength !== bb.byteLength) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export interface PairedDeviceRow {
  deviceId: string;
  label: string;
  pairingSecretB64Url: string;
  createdAtMs: number;
  lastSeenAtMs: number;
}

export class MaxminiHostStore {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(maxminiDataDir: string) {
    fs.mkdirSync(maxminiDataDir, { recursive: true });
    this.dbPath = path.join(maxminiDataDir, "maxmini-host.sqlite");
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -4000;

      CREATE TABLE IF NOT EXISTS maxmini_outlet_deliveries (
        delivery_key TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        tool_call_id TEXT NOT NULL,
        segment_index INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
        attempt_count INTEGER NOT NULL DEFAULT 1,
        payload_json TEXT NOT NULL,
        last_error TEXT,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_outlet_turn_channel
        ON maxmini_outlet_deliveries (session_id, turn_id, channel_id);

      CREATE TABLE IF NOT EXISTS maxmini_client_msg_idempotency (
        client_msg_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_paired_devices (
        device_id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        pairing_secret_b64url TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        last_seen_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_space_ui_ext (
        space_id TEXT PRIMARY KEY,
        ui_color TEXT,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_utility_model_config (
        id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_host_config (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_pairing_codes (
        code TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        host_name TEXT NOT NULL,
        pairing_uri TEXT NOT NULL,
        pairing_secret_b64url TEXT NOT NULL,
        primary_relay TEXT NOT NULL,
        backup_relay TEXT,
        lan_address TEXT,
        expires_at_ms INTEGER NOT NULL,
        redeemed_at_ms INTEGER,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paired_devices (
        client_device_id TEXT PRIMARY KEY,
        client_name TEXT NOT NULL,
        client_token_hash TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        last_seen_at_ms INTEGER NOT NULL,
        revoked_at_ms INTEGER
      );

      CREATE TABLE IF NOT EXISTS maxmini_dynamic_module_state (
        module_id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS usage_events (
        event_id TEXT PRIMARY KEY,
        ts_ms INTEGER NOT NULL,
        day_key TEXT NOT NULL,
        session_id TEXT NOT NULL,
        space_id TEXT,
        turn_id TEXT,
        source_kind TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        unattributed_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        context_fill_tokens INTEGER NOT NULL DEFAULT 0,
        context_window_limit INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        estimated INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_usage_events_ts ON usage_events(ts_ms);
      CREATE INDEX IF NOT EXISTS idx_usage_events_day ON usage_events(day_key);
      CREATE INDEX IF NOT EXISTS idx_usage_events_session ON usage_events(session_id);

      CREATE TABLE IF NOT EXISTS maxmini_attachments (
        attachment_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        local_path TEXT NOT NULL,
        is_image INTEGER NOT NULL DEFAULT 0,
        uploaded_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_chat_sessions (
        session_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        space_id TEXT,
        is_primary INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS model_providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        preset TEXT NOT NULL DEFAULT 'custom',
        icon_key TEXT NOT NULL DEFAULT 'relay',
        protocol TEXT NOT NULL DEFAULT 'openai-chat',
        base_url TEXT NOT NULL,
        endpoints_json TEXT NOT NULL DEFAULT '{}',
        auth_mode TEXT NOT NULL DEFAULT 'env',
        api_key_env_var TEXT,
        vault_key_ref TEXT,
        masked_tail TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        builtin INTEGER NOT NULL DEFAULT 0,
        price_rate REAL NOT NULL DEFAULT 1.0,
        fallback_refs_json TEXT NOT NULL DEFAULT '[]',
        enabled_models_json TEXT NOT NULL DEFAULT '[]',
        picked_from_json TEXT NOT NULL DEFAULT '[]',
        delisted_models_json TEXT NOT NULL DEFAULT '[]',
        last_latency_ms INTEGER,
        last_tested_at_ms INTEGER,
        last_test_error TEXT,
        sort_order INTEGER NOT NULL DEFAULT 100,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS model_overrides (
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        display_name TEXT,
        context_window INTEGER,
        max_output_tokens INTEGER,
        modalities_json TEXT,
        reasoning INTEGER,
        supported_efforts_json TEXT,
        note TEXT,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (provider_id, model_id)
      );

      CREATE TABLE IF NOT EXISTS model_routing_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'local',
        members_json TEXT NOT NULL DEFAULT '[]',
        disabled_members_json TEXT NOT NULL DEFAULT '[]',
        routing TEXT NOT NULL DEFAULT 'order',
        manual_pick TEXT,
        affinity TEXT NOT NULL DEFAULT 'auto',
        sink_on_rate_limit INTEGER NOT NULL DEFAULT 1,
        default_effort TEXT NOT NULL DEFAULT 'auto',
        note TEXT,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_persisted_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        role TEXT NOT NULL,
        steward_name TEXT,
        markdown TEXT NOT NULL,
        attachments_json TEXT,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_persisted_messages_session ON maxmini_persisted_messages(session_id, created_at_ms);

      CREATE TABLE IF NOT EXISTS maxmini_history_turns (
        session_id TEXT NOT NULL, turn_id TEXT NOT NULL, rows_json TEXT NOT NULL,
        PRIMARY KEY(session_id,turn_id)
      );
      CREATE TABLE IF NOT EXISTS maxmini_session_history (
        session_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, messages_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS maxmini_turn_queue (
        message_id TEXT PRIMARY KEY,
        client_msg_id TEXT UNIQUE NOT NULL,
        session_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        mode TEXT NOT NULL,
        text TEXT NOT NULL,
        space_id TEXT,
        effort TEXT,
        attachments_json TEXT,
        seq INTEGER NOT NULL,
        generation INTEGER NOT NULL DEFAULT 1,
        claimed_by TEXT,
        consumed_at_ms INTEGER,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_turn_queue_session ON maxmini_turn_queue(session_id, consumed_at_ms, seq);

      CREATE TABLE IF NOT EXISTS maxmini_cron_jobs (
        job_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cron_expression TEXT,
        run_at_ms INTEGER,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        session_id TEXT NOT NULL,
        space_id TEXT,
        prompt TEXT NOT NULL,
        origin_channel TEXT NOT NULL DEFAULT 'local',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at_ms INTEGER,
        next_run_at_ms INTEGER,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_cron_runs (
        run_id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        scheduled_for_ms INTEGER NOT NULL,
        started_at_ms INTEGER NOT NULL,
        finished_at_ms INTEGER,
        status TEXT NOT NULL,
        error TEXT,
        UNIQUE(job_id, scheduled_for_ms)
      );

      CREATE TABLE IF NOT EXISTS sunny_memory_policy (
        singleton INTEGER PRIMARY KEY CHECK (singleton=1), enabled INTEGER NOT NULL, revision INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO sunny_memory_policy VALUES (1,1,0);
      -- Keep proposals outside the searchable table, including on downgrade.
      CREATE TABLE IF NOT EXISTS sunny_memory_proposals (id TEXT PRIMARY KEY, entry_json TEXT NOT NULL);

      CREATE TABLE IF NOT EXISTS maxmini_memory_entries (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        space_id TEXT,
        session_id TEXT,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source_session_id TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_governance_ops (
        operation_id TEXT PRIMARY KEY,
        op_kind TEXT NOT NULL,
        source_space_id TEXT NOT NULL,
        target_space_id TEXT,
        status TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS maxmini_turn_audits (
        audit_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        role TEXT NOT NULL,
        requested_ref TEXT NOT NULL,
        resolved_ref TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        base_url TEXT,
        api_format TEXT NOT NULL,
        requested_effort TEXT NOT NULL,
        resolved_effort TEXT,
        config_version INTEGER NOT NULL DEFAULT 1,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_turn_audits_session ON maxmini_turn_audits(session_id, created_at_ms DESC);

      CREATE TABLE IF NOT EXISTS maxmini_pending_questionnaires (
        request_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
    `);
    const queueCols = this.db.prepare("PRAGMA table_info(maxmini_turn_queue)").all();
    if (!queueCols.some(c => c.name === "turn_id")) this.db.exec("ALTER TABLE maxmini_turn_queue ADD COLUMN turn_id TEXT");
    const usageCols = this.db.prepare("PRAGMA table_info(usage_events)").all() as Array<{ name: string }>;
    if (!usageCols.some(c => c.name === 'unattributed_tokens')) {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN unattributed_tokens INTEGER NOT NULL DEFAULT 0');
    }
    if (!usageCols.some((c) => c.name === "reasoning_tokens")) {
      this.db.exec("ALTER TABLE usage_events ADD COLUMN reasoning_tokens INTEGER NOT NULL DEFAULT 0;");
    }
  }

  getDelivery(deliveryKey: string): DeliveryLedgerRow | null {
    const row = this.db
      .prepare(
        `SELECT delivery_key, channel_id, session_id, turn_id, tool_call_id, segment_index,
                status, attempt_count, payload_json, last_error, updated_at_ms
         FROM maxmini_outlet_deliveries WHERE delivery_key = ?`
      )
      .get(deliveryKey) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      deliveryKey: String(row.delivery_key),
      channelId: String(row.channel_id),
      sessionId: String(row.session_id),
      turnId: String(row.turn_id),
      toolCallId: String(row.tool_call_id),
      segmentIndex: Number(row.segment_index),
      status: row.status as DeliveryLedgerStatus,
      attemptCount: Number(row.attempt_count),
      payloadJson: String(row.payload_json),
      lastError: row.last_error == null ? null : String(row.last_error),
      updatedAtMs: Number(row.updated_at_ms),
    };
  }

  markDeliveryPending(input: {
    deliveryKey: string;
    channelId: string;
    sessionId: string;
    turnId: string;
    toolCallId: string;
    segmentIndex: number;
    payloadJson: string;
    nowMs?: number;
  }): DeliveryLedgerRow {
    const now = input.nowMs ?? Date.now();
    const existing = this.getDelivery(input.deliveryKey);
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO maxmini_outlet_deliveries (
             delivery_key, channel_id, session_id, turn_id, tool_call_id, segment_index,
             status, attempt_count, payload_json, last_error, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 1, ?, NULL, ?)`
        )
        .run(
          input.deliveryKey,
          input.channelId,
          input.sessionId,
          input.turnId,
          input.toolCallId,
          input.segmentIndex,
          input.payloadJson,
          now
        );
    } else {
      this.db
        .prepare(
          `UPDATE maxmini_outlet_deliveries
           SET status = 'pending', attempt_count = attempt_count + 1, payload_json = ?, last_error = NULL, updated_at_ms = ?
           WHERE delivery_key = ?`
        )
        .run(input.payloadJson, now, input.deliveryKey);
    }
    return this.getDelivery(input.deliveryKey)!;
  }

  markDeliverySent(deliveryKey: string, nowMs = Date.now()): void {
    this.db
      .prepare(
        `UPDATE maxmini_outlet_deliveries SET status = 'sent', last_error = NULL, updated_at_ms = ? WHERE delivery_key = ?`
      )
      .run(nowMs, deliveryKey);
  }

  markDeliveryFailed(deliveryKey: string, errorMessage: string, nowMs = Date.now()): void {
    this.db
      .prepare(
        `UPDATE maxmini_outlet_deliveries SET status = 'failed', last_error = ?, updated_at_ms = ? WHERE delivery_key = ?`
      )
      .run(errorMessage, nowMs, deliveryKey);
  }

  listDeliveriesForTurn(sessionId: string, turnId: string, channelId?: string): DeliveryLedgerRow[] {
    const sql = channelId
      ? `SELECT delivery_key, channel_id, session_id, turn_id, tool_call_id, segment_index,
                status, attempt_count, payload_json, last_error, updated_at_ms
         FROM maxmini_outlet_deliveries WHERE session_id = ? AND turn_id = ? AND channel_id = ? ORDER BY updated_at_ms ASC`
      : `SELECT delivery_key, channel_id, session_id, turn_id, tool_call_id, segment_index,
                status, attempt_count, payload_json, last_error, updated_at_ms
         FROM maxmini_outlet_deliveries WHERE session_id = ? AND turn_id = ? ORDER BY updated_at_ms ASC`;
    const rows = (channelId ? this.db.prepare(sql).all(sessionId, turnId, channelId) : this.db.prepare(sql).all(sessionId, turnId)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      deliveryKey: String(row.delivery_key),
      channelId: String(row.channel_id),
      sessionId: String(row.session_id),
      turnId: String(row.turn_id),
      toolCallId: String(row.tool_call_id),
      segmentIndex: Number(row.segment_index),
      status: row.status as DeliveryLedgerStatus,
      attemptCount: Number(row.attempt_count),
      payloadJson: String(row.payload_json),
      lastError: row.last_error == null ? null : String(row.last_error),
      updatedAtMs: Number(row.updated_at_ms),
    }));
  }

  getClientMessageIdempotency(clientMsgId: string, maxAgeMs = 24 * 60 * 60 * 1000): Record<string, unknown> | null {
    const row = this.db
      .prepare(`SELECT response_json, created_at_ms FROM maxmini_client_msg_idempotency WHERE client_msg_id = ?`)
      .get(clientMsgId) as { response_json: string; created_at_ms: number } | undefined;
    if (!row) return null;
    if (Date.now() - Number(row.created_at_ms) > maxAgeMs) {
      this.db.prepare(`DELETE FROM maxmini_client_msg_idempotency WHERE client_msg_id = ?`).run(clientMsgId);
      return null;
    }
    return JSON.parse(String(row.response_json)) as Record<string, unknown>;
  }

  saveClientMessageIdempotency(clientMsgId: string, sessionId: string, responseObj: Record<string, unknown>, nowMs = Date.now()): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maxmini_client_msg_idempotency (client_msg_id, session_id, response_json, created_at_ms)
         VALUES (?, ?, ?, ?)`
      )
      .run(clientMsgId, sessionId, JSON.stringify(responseObj), nowMs);
  }

  upsertPairedDevice(device: PairedDeviceRow): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maxmini_paired_devices
         (device_id, label, pairing_secret_b64url, created_at_ms, last_seen_at_ms)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(device.deviceId, device.label, device.pairingSecretB64Url, device.createdAtMs, device.lastSeenAtMs);
  }

  getPairedDevice(deviceId: string): PairedDeviceRow | null {
    const row = this.db
      .prepare(`SELECT device_id, label, pairing_secret_b64url, created_at_ms, last_seen_at_ms FROM maxmini_paired_devices WHERE device_id = ?`)
      .get(deviceId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      deviceId: String(row.device_id),
      label: String(row.label),
      pairingSecretB64Url: String(row.pairing_secret_b64url),
      createdAtMs: Number(row.created_at_ms),
      lastSeenAtMs: Number(row.last_seen_at_ms),
    };
  }

  setSpaceUiColor(spaceId: string, uiColor: string | null, nowMs = Date.now()): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO maxmini_space_ui_ext (space_id, ui_color, updated_at_ms) VALUES (?, ?, ?)`)
      .run(spaceId, uiColor, nowMs);
  }

  getSpaceUiColor(spaceId: string): string | null {
    const row = this.db
      .prepare(`SELECT ui_color FROM maxmini_space_ui_ext WHERE space_id = ?`)
      .get(spaceId) as { ui_color: string | null } | undefined;
    return row?.ui_color ?? null;
  }

  getUtilityModelConfig(): UtilityModelConfig | null {
    const row = this.db
      .prepare(`SELECT config_json FROM maxmini_utility_model_config WHERE id = 'default'`)
      .get() as { config_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(String(row.config_json)) as UtilityModelConfig;
  }

  saveUtilityModelConfig(config: UtilityModelConfig): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maxmini_utility_model_config (id, config_json, updated_at_ms)
         VALUES ('default', ?, ?)`
      )
      .run(JSON.stringify(config), config.updatedAtMs);
  }

  listPairedDevices(): PairedDeviceRow[] {
    const rows = this.db
      .prepare(`SELECT device_id, label, pairing_secret_b64url, created_at_ms, last_seen_at_ms FROM maxmini_paired_devices ORDER BY created_at_ms ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      deviceId: String(row.device_id),
      label: String(row.label),
      pairingSecretB64Url: String(row.pairing_secret_b64url),
      createdAtMs: Number(row.created_at_ms),
      lastSeenAtMs: Number(row.last_seen_at_ms),
    }));
  }

  getHostConfigValue<T = unknown>(key: string): T | null {
    const row = this.db
      .prepare(`SELECT value_json FROM maxmini_host_config WHERE key = ?`)
      .get(key) as { value_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(String(row.value_json)) as T;
  }

  setHostConfigValue(key: string, value: unknown, nowMs = Date.now()): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO maxmini_host_config (key, value_json, updated_at_ms) VALUES (?, ?, ?)`)
      .run(key, JSON.stringify(value), nowMs);
  }

  getAllHostConfig(): Record<string, unknown> {
    const rows = this.db
      .prepare(`SELECT key, value_json FROM maxmini_host_config ORDER BY key ASC`)
      .all() as Array<{ key: string; value_json: string }>;
    const out: Record<string, unknown> = {};
    for (const row of rows) {
      out[String(row.key)] = JSON.parse(String(row.value_json));
    }
    return out;
  }

  savePairingCode(entry: {
    code: string;
    deviceId: string;
    hostName: string;
    pairingUri: string;
    pairingSecretB64Url: string;
    primaryRelay: string;
    backupRelay?: string | null;
    lanAddress?: string | null;
    expiresAtMs: number;
    createdAtMs?: number;
  }): void {
    const now = entry.createdAtMs ?? Date.now();
    this.db.prepare(`DELETE FROM maxmini_pairing_codes WHERE expires_at_ms < ?`).run(now);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maxmini_pairing_codes
         (code, device_id, host_name, pairing_uri, pairing_secret_b64url, primary_relay, backup_relay, lan_address, expires_at_ms, redeemed_at_ms, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(
        entry.code,
        entry.deviceId,
        entry.hostName,
        entry.pairingUri,
        entry.pairingSecretB64Url,
        entry.primaryRelay,
        entry.backupRelay ?? null,
        entry.lanAddress ?? null,
        entry.expiresAtMs,
        now
      );
  }

  redeemPairingCode(code: string, nowMs = Date.now()): {
    code: string;
    deviceId: string;
    hostName: string;
    pairingUri: string;
    pairingSecretB64Url: string;
    primaryRelay: string;
    backupRelay: string | null;
    lanAddress: string | null;
    expiresAtMs: number;
  } | null {
    const row = this.db
      .prepare(
        `SELECT code, device_id, host_name, pairing_uri, pairing_secret_b64url, primary_relay, backup_relay, lan_address, expires_at_ms, redeemed_at_ms
         FROM maxmini_pairing_codes WHERE code = ?`
      )
      .get(code) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (row.redeemed_at_ms != null) return null;
    if (Number(row.expires_at_ms) < nowMs) {
      this.db.prepare(`DELETE FROM maxmini_pairing_codes WHERE code = ?`).run(code);
      return null;
    }
    this.db.prepare(`UPDATE maxmini_pairing_codes SET redeemed_at_ms = ? WHERE code = ?`).run(nowMs, code);
    return {
      code: String(row.code),
      deviceId: String(row.device_id),
      hostName: String(row.host_name),
      pairingUri: String(row.pairing_uri),
      pairingSecretB64Url: String(row.pairing_secret_b64url),
      primaryRelay: String(row.primary_relay),
      backupRelay: row.backup_relay == null ? null : String(row.backup_relay),
      lanAddress: row.lan_address == null ? null : String(row.lan_address),
      expiresAtMs: Number(row.expires_at_ms),
    };
  }

  hasActivePairingCode(nowMs = Date.now()): boolean {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM maxmini_pairing_codes WHERE redeemed_at_ms IS NULL AND expires_at_ms >= ?`)
      .get(nowMs) as { cnt: number };
    return Number(row?.cnt ?? 0) > 0;
  }

  getDynamicModuleState(moduleId: string): Record<string, boolean | string | number> | null {
    const row = this.db
      .prepare(`SELECT config_json FROM maxmini_dynamic_module_state WHERE module_id = ?`)
      .get(moduleId) as { config_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(String(row.config_json)) as Record<string, boolean | string | number>;
  }

  saveDynamicModuleState(
    moduleId: string,
    state: Record<string, boolean | string | number>,
    nowMs = Date.now()
  ): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO maxmini_dynamic_module_state (module_id, config_json, updated_at_ms) VALUES (?, ?, ?)`)
      .run(moduleId, JSON.stringify(state), nowMs);
  }

  upsertClientPairedDevice(entry: ClientPairedDeviceRow): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO paired_devices
         (client_device_id, client_name, client_token_hash, created_at_ms, last_seen_at_ms, revoked_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.clientDeviceId,
        entry.clientName,
        entry.clientTokenHash,
        entry.createdAtMs,
        entry.lastSeenAtMs,
        entry.revokedAtMs
      );
  }

  getClientPairedDevice(clientDeviceId: string): ClientPairedDeviceRow | null {
    const row = this.db
      .prepare(
        `SELECT client_device_id, client_name, client_token_hash, created_at_ms, last_seen_at_ms, revoked_at_ms
         FROM paired_devices WHERE client_device_id = ?`
      )
      .get(clientDeviceId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      clientDeviceId: String(row.client_device_id),
      clientName: String(row.client_name),
      clientTokenHash: String(row.client_token_hash),
      createdAtMs: Number(row.created_at_ms),
      lastSeenAtMs: Number(row.last_seen_at_ms),
      revokedAtMs: row.revoked_at_ms == null ? null : Number(row.revoked_at_ms),
    };
  }

  listClientPairedDevices(): ClientPairedDeviceRow[] {
    const rows = this.db
      .prepare(
        `SELECT client_device_id, client_name, client_token_hash, created_at_ms, last_seen_at_ms, revoked_at_ms
         FROM paired_devices ORDER BY last_seen_at_ms DESC, created_at_ms DESC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      clientDeviceId: String(row.client_device_id),
      clientName: String(row.client_name),
      clientTokenHash: String(row.client_token_hash),
      createdAtMs: Number(row.created_at_ms),
      lastSeenAtMs: Number(row.last_seen_at_ms),
      revokedAtMs: row.revoked_at_ms == null ? null : Number(row.revoked_at_ms),
    }));
  }

  listActiveClientTokenHashes(): string[] {
    const rows = this.db
      .prepare(`SELECT client_token_hash FROM paired_devices WHERE revoked_at_ms IS NULL`)
      .all() as Array<{ client_token_hash: string }>;
    return rows.map((r) => String(r.client_token_hash));
  }

  touchClientPairedDevice(clientDeviceId: string, clientName?: string, nowMs = Date.now()): void {
    if (clientName && clientName.trim().length > 0) {
      this.db
        .prepare(`UPDATE paired_devices SET last_seen_at_ms = ?, client_name = ? WHERE client_device_id = ?`)
        .run(nowMs, clientName.trim(), clientDeviceId);
    } else {
      this.db
        .prepare(`UPDATE paired_devices SET last_seen_at_ms = ? WHERE client_device_id = ?`)
        .run(nowMs, clientDeviceId);
    }
  }

  revokeClientPairedDevice(clientDeviceId: string, nowMs = Date.now()): ClientPairedDeviceRow | null {
    const existing = this.getClientPairedDevice(clientDeviceId);
    if (!existing) return null;
    const revokedAt = existing.revokedAtMs ?? nowMs;
    this.db
      .prepare(`UPDATE paired_devices SET revoked_at_ms = ? WHERE client_device_id = ?`)
      .run(revokedAt, clientDeviceId);
    return { ...existing, revokedAtMs: revokedAt };
  }

  verifyClientPairedToken(clientDeviceId: string, rawToken: string): boolean {
    const row = this.getClientPairedDevice(clientDeviceId);
    if (!row || row.revokedAtMs !== null) return false;
    return timingSafeTokenEqual(row.clientTokenHash, hashClientToken(rawToken));
  }

  recordUsageEvent(event: UsageEventRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO usage_events (
           event_id, ts_ms, day_key, session_id, space_id, turn_id, source_kind,
           provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, unattributed_tokens,
           estimated_cost_usd, context_fill_tokens, context_window_limit, reasoning_tokens, latency_ms, estimated
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.eventId,
        Math.round(event.tsMs),
        event.dayKey,
        event.sessionId,
        event.spaceId ?? null,
        event.turnId ?? null,
        event.sourceKind,
        event.provider,
        event.model,
        Math.max(0, Math.round(event.inputTokens)),
        Math.max(0, Math.round(event.outputTokens)),
        Math.max(0, Math.round(event.cacheReadTokens)),
        Math.max(0, Math.round(event.cacheWriteTokens)),
        Math.max(0, Math.round(event.unattributedTokens ?? 0)),
        Number.isFinite(event.estimatedCostUsd) ? Math.max(0, event.estimatedCostUsd) : 0,
        Math.max(0, Math.round(event.contextFillTokens)),
        Math.max(0, Math.round(event.contextWindowLimit)),
        Math.max(0, Math.round(event.reasoningTokens ?? 0)),
        Math.max(0, Math.round(event.latencyMs)),
        event.estimated ? 1 : 0
      );
  }

  getLatestSessionContextFill(sessionId: string): { usedTokens: number; limitTokens: number } {
    const row = this.db
      .prepare(
        `SELECT context_fill_tokens, context_window_limit
         FROM usage_events
         WHERE session_id = ? AND source_kind IN ('chat', 'subtask') AND context_fill_tokens > 0
         ORDER BY ts_ms DESC LIMIT 1`
      )
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return { usedTokens: 0, limitTokens: 0 };
    return {
      usedTokens: Number(row.context_fill_tokens ?? 0),
      limitTokens: Number(row.context_window_limit ?? 0),
    };
  }

  private aggregateUsageSince(sinceMs: number): UsageWindowAggregate {
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(input_tokens), 0) AS input_tokens,
           COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
           COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
           COALESCE(SUM(unattributed_tokens), 0) AS unattributed_tokens,
           COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd,
           COUNT(*) AS turns
         FROM usage_events
         WHERE ts_ms >= ?`
      )
      .get(sinceMs) as Record<string, unknown> | undefined;
    const inputTokens = Number(row?.input_tokens ?? 0);
    const outputTokens = Number(row?.output_tokens ?? 0);
    const cacheReadTokens = Number(row?.cache_read_tokens ?? 0);
    const cacheWriteTokens = Number(row?.cache_write_tokens ?? 0);
    const unattributedTokens = Number(row?.unattributed_tokens ?? 0);
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      ...(unattributedTokens ? { unattributedTokens } : {}),
      totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + unattributedTokens,
      estimatedCostUsd: Number(Number(row?.estimated_cost_usd ?? 0).toFixed(4)),
      turns: Number(row?.turns ?? 0),
    };
  }

  getUsageSummary(options: {
    sessionId: string;
    nowMs?: number;
    quotaPools?: QuotaPoolSummary[];
    defaultContextLimit?: number;
  }): UsageSummaryResponse {
    const nowMs = options.nowMs ?? Date.now();
    const nowDate = new Date(nowMs);
    const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
    const startOfWeek = nowMs - 7 * 24 * 60 * 60 * 1000;
    const startOf30d = nowMs - 30 * 24 * 60 * 60 * 1000;

    const today = this.aggregateUsageSince(startOfToday);
    const week = this.aggregateUsageSince(startOfWeek);
    const days30 = this.aggregateUsageSince(startOf30d);

    const modelRows = this.db
      .prepare(
        `SELECT
           model,
           provider,
           COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens + unattributed_tokens), 0) AS total_tokens,
           COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd
         FROM usage_events
         WHERE ts_ms >= ?
         GROUP BY model, provider
         ORDER BY total_tokens DESC
         LIMIT 12`
      )
      .all(startOf30d) as Array<Record<string, unknown>>;

    const grandTotal = modelRows.reduce((acc, r) => acc + Number(r.total_tokens ?? 0), 0);
    const byModel: UsageModelBreakdown[] = modelRows.map((r) => {
      const totalTokens = Number(r.total_tokens ?? 0);
      return {
        model: String(r.model ?? ""),
        provider: String(r.provider ?? ""),
        totalTokens,
        estimatedCostUsd: Number(Number(r.estimated_cost_usd ?? 0).toFixed(4)),
        sharePercent: grandTotal > 0 ? Number(((totalTokens / grandTotal) * 100).toFixed(1)) : 0,
      };
    });

    const ctxFill = this.getLatestSessionContextFill(options.sessionId);
    const limitTokens = ctxFill.limitTokens > 0 ? ctxFill.limitTokens : Math.max(0, options.defaultContextLimit ?? 0);
    const fillPercent =
      limitTokens > 0 ? Number(Math.min(100, (ctxFill.usedTokens / limitTokens) * 100).toFixed(1)) : 0;

    return {
      sessionContext: {
        sessionId: options.sessionId,
        usedTokens: ctxFill.usedTokens,
        limitTokens,
        fillPercent,
      },
      quotaPools: options.quotaPools ?? [],
      windows: { today, week, days30 },
      byModel,
      updatedAtMs: nowMs,
    };
  }

  close(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // ignore if already closed or readonly
    }
    this.db.close();
  }

  saveAttachment(record: {
    attachmentId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    localPath: string;
    isImage: boolean;
    uploadedAtMs: number;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maxmini_attachments
         (attachment_id, name, mime_type, size_bytes, local_path, is_image, uploaded_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.attachmentId,
        record.name,
        record.mimeType,
        record.sizeBytes,
        record.localPath,
        record.isImage ? 1 : 0,
        record.uploadedAtMs
      );
  }

  getAttachment(attachmentId: string): {
    attachmentId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    localPath: string;
    isImage: boolean;
    uploadedAtMs: number;
  } | null {
    const r = this.db
      .prepare(
        `SELECT attachment_id, name, mime_type, size_bytes, local_path, is_image, uploaded_at_ms
         FROM maxmini_attachments WHERE attachment_id = ?`
      )
      .get(attachmentId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      attachmentId: String(r.attachment_id),
      name: String(r.name),
      mimeType: String(r.mime_type),
      sizeBytes: Number(r.size_bytes),
      localPath: String(r.local_path),
      isImage: Number(r.is_image) === 1,
      uploadedAtMs: Number(r.uploaded_at_ms),
    };
  }

  upsertChatSession(entry: {
    sessionId: string;
    title: string;
    spaceId: string | null;
    isPrimary: boolean;
    createdAtMs?: number;
    updatedAtMs?: number;
  }): {
    sessionId: string;
    title: string;
    spaceId: string | null;
    isPrimary: boolean;
    createdAtMs: number;
    updatedAtMs: number;
  } {
    const now = entry.updatedAtMs ?? Date.now();
    const existing = this.db
      .prepare(`SELECT created_at_ms FROM maxmini_chat_sessions WHERE session_id = ?`)
      .get(entry.sessionId) as { created_at_ms: number } | undefined;
    const createdAtMs = existing ? Number(existing.created_at_ms) : (entry.createdAtMs ?? now);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maxmini_chat_sessions
         (session_id, title, space_id, is_primary, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(entry.sessionId, entry.title, entry.spaceId, entry.isPrimary ? 1 : 0, createdAtMs, now);
    return {
      sessionId: entry.sessionId,
      title: entry.title,
      spaceId: entry.spaceId,
      isPrimary: entry.isPrimary,
      createdAtMs,
      updatedAtMs: now,
    };
  }

  listChatSessions(): Array<{
    sessionId: string;
    title: string;
    spaceId: string | null;
    isPrimary: boolean;
    createdAtMs: number;
    updatedAtMs: number;
  }> {
    const rows = this.db
      .prepare(
        `SELECT session_id, title, space_id, is_primary, created_at_ms, updated_at_ms
         FROM maxmini_chat_sessions ORDER BY is_primary DESC, created_at_ms ASC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      sessionId: String(r.session_id),
      title: String(r.title),
      spaceId: r.space_id == null ? null : String(r.space_id),
      isPrimary: Number(r.is_primary) === 1,
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  deleteChatSession(sessionId: string): boolean {
    const res = this.db
      .prepare(`DELETE FROM maxmini_chat_sessions WHERE session_id = ? AND is_primary = 0`)
      .run(sessionId);
    return Number(res.changes ?? 0) > 0;
  }

  private aggregateExtendedUsageSince(sinceMs: number): ExtendedUsageWindowAggregate {
    const base = this.aggregateUsageSince(sinceMs);
    const extra = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
           COALESCE(SUM(CASE WHEN source_kind = 'decision' THEN input_tokens + output_tokens + cache_read_tokens + cache_write_tokens + unattributed_tokens ELSE 0 END), 0) AS decision_tokens
         FROM usage_events
         WHERE ts_ms >= ?`
      )
      .get(sinceMs) as Record<string, unknown> | undefined;
    const reasoningTokens = Number(extra?.reasoning_tokens ?? 0);
    const decisionTokens = Number(extra?.decision_tokens ?? 0);
    const denom = Math.max(1, base.inputTokens + base.cacheReadTokens);
    const cacheHitRatePercent = base.cacheReadTokens > 0 ? Number(((base.cacheReadTokens / denom) * 100).toFixed(1)) : 0;
    return { ...base, reasoningTokens, decisionTokens, cacheHitRatePercent };
  }

  getFullUsageDashboard(options: {
    sessionId: string;
    days?: number;
    nowMs?: number;
    quotaPools?: QuotaPoolSummary[];
    defaultContextLimit?: number;
  }): FullUsageDashboardResponse {
    const nowMs = options.nowMs ?? Date.now();
    const base = this.getUsageSummary(options);
    const nowDate = new Date(nowMs);
    const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
    const startOfWeek = nowMs - 7 * 24 * 60 * 60 * 1000;
    const startOf30d = nowMs - 30 * 24 * 60 * 60 * 1000;
    const today = this.aggregateExtendedUsageSince(startOfToday);
    const week = this.aggregateExtendedUsageSince(startOfWeek);
    const days30 = this.aggregateExtendedUsageSince(startOf30d);
    const seriesDays = Math.min(30, Math.max(7, options.days ?? 14));
    const sinceSeries = nowMs - seriesDays * 24 * 60 * 60 * 1000;
    const dailyRows = this.db
      .prepare(
        `SELECT day_key, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens, COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
           COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens + unattributed_tokens), 0) AS total_tokens
         FROM usage_events WHERE ts_ms >= ? GROUP BY day_key ORDER BY day_key ASC`
      )
      .all(sinceSeries) as Array<Record<string, unknown>>;
    const byDay = new Map<string, UsageDailyPoint>();
    for (const r of dailyRows) {
      const dayKey = String(r.day_key);
      byDay.set(dayKey, {
        dayKey,
        inputTokens: Number(r.input_tokens ?? 0),
        outputTokens: Number(r.output_tokens ?? 0),
        cacheReadTokens: Number(r.cache_read_tokens ?? 0),
        reasoningTokens: Number(r.reasoning_tokens ?? 0),
        totalTokens: Number(r.total_tokens ?? 0),
      });
    }
    const dailySeries: UsageDailyPoint[] = [];
    for (let i = seriesDays - 1; i >= 0; i -= 1) {
      const d = new Date(nowMs - i * 86_400_000);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      dailySeries.push(byDay.get(key) ?? { dayKey: key, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, reasoningTokens: 0, totalTokens: 0 });
    }
    const provRows = this.db
      .prepare(
        `SELECT provider, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
           COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens + unattributed_tokens), 0) AS total_tokens
         FROM usage_events WHERE ts_ms >= ? GROUP BY provider ORDER BY total_tokens DESC`
      )
      .all(startOf30d) as Array<Record<string, unknown>>;
    const provTotal = provRows.reduce((acc, r) => acc + Number(r.total_tokens ?? 0), 0);
    const byProvider: UsageProviderBreakdown[] = provRows.map((r) => {
      const totalTokens = Number(r.total_tokens ?? 0);
      const inTok = Number(r.input_tokens ?? 0);
      const cacheTok = Number(r.cache_read_tokens ?? 0);
      const providerId = String(r.provider ?? "unknown");
      return {
        providerId,
        providerName: providerId === "local-proxy" ? "本机 Magpie 网关" : providerId,
        totalTokens,
        cacheHitRatePercent: cacheTok > 0 ? Number(((cacheTok / Math.max(1, inTok + cacheTok)) * 100).toFixed(1)) : 0,
        sharePercent: provTotal > 0 ? Number(((totalTokens / provTotal) * 100).toFixed(1)) : 0,
      };
    });
    const srcRows = this.db
      .prepare(
        `SELECT source_kind, COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens + unattributed_tokens), 0) AS total_tokens, COUNT(*) AS turns
         FROM usage_events WHERE ts_ms >= ? GROUP BY source_kind ORDER BY total_tokens DESC`
      )
      .all(startOf30d) as Array<Record<string, unknown>>;
    const srcTotal = srcRows.reduce((acc, r) => acc + Number(r.total_tokens ?? 0), 0);
    const labelMap: Record<string, string> = { chat: "主对话 (Chat)", subtask: "子任务 (Subtask)", utility: "轻量工具 (Utility)", decision: "思考判档 (Decision)" };
    const bySource: UsageSourceBreakdown[] = srcRows.map((r) => {
      const sourceKind = String(r.source_kind ?? "chat") as UsageSourceBreakdown["sourceKind"];
      const totalTokens = Number(r.total_tokens ?? 0);
      return { sourceKind, label: labelMap[sourceKind] ?? sourceKind, totalTokens, turns: Number(r.turns ?? 0), sharePercent: srcTotal > 0 ? Number(((totalTokens / srcTotal) * 100).toFixed(1)) : 0 };
    });
    return { ...base, windows: { today, week, days30 }, dailySeries, byProvider, bySource };
  }

  upsertModelProviderRow(row: {
    id: string; name: string; preset: string; iconKey: string; protocol: string; baseUrl: string; endpointsJson: string;
    authMode: string; apiKeyEnvVar: string | null; vaultKeyRef: string | null; maskedTail: string | null;
    enabled: boolean; builtin: boolean; priceRate: number; fallbackRefsJson: string; enabledModelsJson: string;
    pickedFromJson: string; delistedModelsJson: string; lastLatencyMs: number | null; lastTestedAtMs: number | null;
    lastTestError: string | null; sortOrder: number; updatedAtMs: number;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO model_providers (
          id, name, preset, icon_key, protocol, base_url, endpoints_json, auth_mode,
          api_key_env_var, vault_key_ref, masked_tail, enabled, builtin, price_rate,
          fallback_refs_json, enabled_models_json, picked_from_json, delisted_models_json,
          last_latency_ms, last_tested_at_ms, last_test_error, sort_order, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id, row.name, row.preset, row.iconKey, row.protocol, row.baseUrl, row.endpointsJson, row.authMode,
        row.apiKeyEnvVar, row.vaultKeyRef, row.maskedTail, row.enabled ? 1 : 0, row.builtin ? 1 : 0, row.priceRate,
        row.fallbackRefsJson, row.enabledModelsJson, row.pickedFromJson, row.delistedModelsJson,
        row.lastLatencyMs, row.lastTestedAtMs, row.lastTestError, row.sortOrder, row.updatedAtMs
      );
  }

  listModelProviderRows(): Array<Record<string, unknown>> {
    return this.db.prepare(`SELECT * FROM model_providers ORDER BY builtin DESC, sort_order ASC, id ASC`).all() as Array<Record<string, unknown>>;
  }

  getModelProviderRow(id: string): Record<string, unknown> | null {
    const r = this.db.prepare(`SELECT * FROM model_providers WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ?? null;
  }

  deleteModelProviderRow(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM model_providers WHERE id = ? AND builtin = 0`).run(id);
    return Number(res.changes ?? 0) > 0;
  }

  upsertModelOverride(ov: ModelCapabilityOverride): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO model_overrides (
          provider_id, model_id, display_name, context_window, max_output_tokens,
          modalities_json, reasoning, supported_efforts_json, note, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ov.providerId, ov.modelId, ov.displayName ?? null, ov.contextWindow ?? null, ov.maxOutputTokens ?? null,
        ov.modalities ? JSON.stringify(ov.modalities) : null, ov.reasoning == null ? null : ov.reasoning ? 1 : 0,
        ov.supportedEfforts ? JSON.stringify(ov.supportedEfforts) : null, ov.note ?? null, ov.updatedAtMs
      );
  }

  listModelOverrides(providerId?: string): ModelCapabilityOverride[] {
    const rows = (providerId
      ? this.db.prepare(`SELECT * FROM model_overrides WHERE provider_id = ?`).all(providerId)
      : this.db.prepare(`SELECT * FROM model_overrides`).all()) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      providerId: String(r.provider_id),
      modelId: String(r.model_id),
      displayName: r.display_name == null ? null : String(r.display_name),
      contextWindow: r.context_window == null ? null : Number(r.context_window),
      maxOutputTokens: r.max_output_tokens == null ? null : Number(r.max_output_tokens),
      modalities: r.modalities_json ? JSON.parse(String(r.modalities_json)) : null,
      reasoning: r.reasoning == null ? null : Number(r.reasoning) === 1,
      supportedEfforts: r.supported_efforts_json ? JSON.parse(String(r.supported_efforts_json)) : null,
      note: r.note == null ? null : String(r.note),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  deleteModelOverride(providerId: string, modelId: string): boolean {
    const res = this.db.prepare(`DELETE FROM model_overrides WHERE provider_id = ? AND model_id = ?`).run(providerId, modelId);
    return Number(res.changes ?? 0) > 0;
  }

  upsertModelRoutingGroup(group: ModelRoutingGroup): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO model_routing_groups (
          id, name, source, members_json, disabled_members_json, routing, manual_pick,
          affinity, sink_on_rate_limit, default_effort, note, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        group.id, group.name, group.source, JSON.stringify(group.members), JSON.stringify(group.disabledMembers),
        group.routing, group.manualPick ?? null, group.affinity, group.sinkOnRateLimit ? 1 : 0,
        group.defaultEffort, group.note ?? null, group.updatedAtMs
      );
  }

  listModelRoutingGroups(): ModelRoutingGroup[] {
    const rows = this.db.prepare(`SELECT * FROM model_routing_groups ORDER BY source ASC, id ASC`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      ref: `group/${String(r.id)}`,
      name: String(r.name),
      source: String(r.source) === "magpie" ? "magpie" : "local",
      members: JSON.parse(String(r.members_json || "[]")),
      disabledMembers: JSON.parse(String(r.disabled_members_json || "[]")),
      routing: String(r.routing || "order") as ModelRoutingGroup["routing"],
      manualPick: r.manual_pick == null ? null : String(r.manual_pick),
      affinity: String(r.affinity || "auto") as ModelRoutingGroup["affinity"],
      sinkOnRateLimit: Number(r.sink_on_rate_limit ?? 1) === 1,
      defaultEffort: String(r.default_effort || "auto") as ModelRoutingGroup["defaultEffort"],
      note: r.note == null ? null : String(r.note),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  deleteModelRoutingGroup(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM model_routing_groups WHERE id = ?`).run(id);
    return Number(res.changes ?? 0) > 0;
  }

  savePersistedMessage(msg: { id: string; sessionId: string; turnId: string; role: "user" | "assistant"; stewardName?: string; markdown: string; attachments?: unknown; createdAtMs: number }): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO maxmini_persisted_messages (id, session_id, turn_id, role, steward_name, markdown, attachments_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(msg.id, msg.sessionId, msg.turnId, msg.role, msg.stewardName ?? null, msg.markdown, msg.attachments ? JSON.stringify(msg.attachments) : null, msg.createdAtMs);
  }

  listPersistedMessages(sessionId: string): Array<{ id: string; sessionId: string; turnId: string; role: "user" | "assistant"; stewardName?: string; markdown: string; attachments?: Array<{ attachmentId?: string; name: string; localPath?: string; path?: string; mimeType?: string; sizeBytes?: number; isImage?: boolean }>; createdAtMs: number }> {
    const rows = this.db.prepare(`SELECT * FROM maxmini_persisted_messages WHERE session_id = ? ORDER BY created_at_ms ASC, rowid ASC`).all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      turnId: String(r.turn_id),
      role: String(r.role) === "user" ? "user" : "assistant",
      stewardName: r.steward_name == null ? undefined : String(r.steward_name),
      markdown: String(r.markdown),
      attachments: r.attachments_json ? JSON.parse(String(r.attachments_json)) : undefined,
      createdAtMs: Number(r.created_at_ms),
    }));
  }

  reportReceiptState(sessionId: string, clientMsgId: string) {
    const row = this.db.prepare(`SELECT consumed_at_ms FROM maxmini_turn_queue WHERE session_id=? AND client_msg_id=? AND origin='task_report'`).get(sessionId, clientMsgId);
    if (!row || row.consumed_at_ms === 0) return 'retry';
    return row.consumed_at_ms == null ? 'pending' : 'received';
  }

  prepareReportReceipt(sessionId: string, clientMsgId: string): boolean {
    const row = this.db.prepare(`SELECT consumed_at_ms FROM maxmini_turn_queue WHERE session_id=? AND client_msg_id=? AND origin='task_report'`).get(sessionId, clientMsgId);
    if (row?.consumed_at_ms === 0) {
      // A failed, side-effect-free attempt waits here until the report sweep grants another try.
      this.db.prepare(`UPDATE maxmini_turn_queue SET consumed_at_ms=NULL, claimed_by=NULL WHERE session_id=? AND client_msg_id=? AND origin='task_report' AND consumed_at_ms=0`).run(sessionId, clientMsgId);
    }
    return Number(row?.consumed_at_ms) > 0;
  }

  hasBackgroundReceipt(sessionId: string, clientMsgId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM maxmini_turn_queue WHERE session_id=? AND client_msg_id=? AND origin='background_task'")
      .get(sessionId, clientMsgId);
  }

  pendingQueueSessions(): string[] {
    return this.db.prepare("SELECT DISTINCT session_id FROM maxmini_turn_queue WHERE consumed_at_ms IS NULL").all().map(r => String(r.session_id));
  }

  readSessionHistory<T>(sessionId: string): T[] | undefined {
    const row = this.db.prepare("SELECT messages_json FROM maxmini_session_history WHERE session_id = ?").get(sessionId);
    if (row) return JSON.parse(String(row.messages_json)) as T[];
  }

  messageTime(sessionId: string, id: string): number | undefined {
    const row = this.db.prepare("SELECT created_at_ms FROM maxmini_persisted_messages WHERE session_id=? AND id=?").get(sessionId, id);
    return row ? Number(row.created_at_ms) : undefined;
  }

  commitSessionHistory(sessionId: string, turnId: string, messages: unknown[], queueMessageId?: string,
    turn?: { rows: unknown[]; queueIds?: string[]; answer?: { id: string; markdown: string } },
    checkpoint?: import("../runtime/history-compaction.js").CompactionRecord): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`INSERT OR REPLACE INTO maxmini_session_history(session_id,turn_id,messages_json) VALUES(?,?,?)`)
        .run(sessionId, turnId, JSON.stringify(messages));
      if (checkpoint) {
        const first = messages[0] as { historyCompaction?: { batchId?: string }; content?: unknown } | undefined;
        if (checkpoint.sessionId !== sessionId || first?.historyCompaction?.batchId !== checkpoint.batchId || first.content !== checkpoint.summary) {
          throw new Error("invalid_history_checkpoint");
        }
        this.setHostConfigValue(`compaction.latest.${sessionId}`, checkpoint);
      }
      if (turn?.answer) this.savePersistedMessage({ ...turn.answer, sessionId, turnId, role: "assistant", stewardName: "Sunny", createdAtMs: Date.now() });
      if (turn) this.db.prepare("INSERT OR REPLACE INTO maxmini_history_turns VALUES(?,?,?)").run(sessionId, turnId, JSON.stringify(turn.rows));
      if (queueMessageId) this.markTurnQueueConsumed(queueMessageId);
      for (const id of turn?.queueIds ?? []) this.markTurnQueueConsumed(id);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  enqueueDurableTurnMessage(item: Omit<QueuedTurnMessage, "seq">): QueuedTurnMessage {
    const existing = this.db.prepare(`SELECT * FROM maxmini_turn_queue WHERE client_msg_id = ?`).get(item.clientMsgId) as Record<string, unknown> | undefined;
    if (existing) {
      if (existing.session_id !== item.sessionId) throw new Error("client_message_session_conflict");
      return this.mapQueuedTurnRow(existing);
    }
    const maxRow = this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM maxmini_turn_queue WHERE session_id = ?`).get(item.sessionId) as { max_seq: number };
    const seq = Number(maxRow?.max_seq ?? 0) + 1;
    this.db
      .prepare(`INSERT INTO maxmini_turn_queue (message_id, turn_id, client_msg_id, session_id, origin, mode, text, space_id, effort, attachments_json, seq, generation, claimed_by, consumed_at_ms, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(item.messageId, item.turnId ?? null, item.clientMsgId, item.sessionId, item.origin, item.mode, item.text, item.spaceId, item.effort ?? null, item.attachments ? JSON.stringify(item.attachments) : null, seq, item.generation, item.claimedBy, item.consumedAtMs, item.createdAtMs);
    return { ...item, seq };
  }

  listPendingTurnQueue(sessionId: string): QueuedTurnMessage[] {
    const rows = this.db.prepare(`SELECT * FROM maxmini_turn_queue WHERE session_id = ? AND consumed_at_ms IS NULL ORDER BY seq ASC`).all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapQueuedTurnRow(r));
  }

  claimNextQueuedTurnMessage(sessionId: string, claimerId: string, deferred: string[] = []): QueuedTurnMessage | null {
    const row = this.db.prepare(`SELECT * FROM maxmini_turn_queue WHERE session_id = ? AND consumed_at_ms IS NULL AND claimed_by IS NULL
      AND message_id NOT IN (SELECT value FROM json_each(?)) ORDER BY seq ASC LIMIT 1`).get(sessionId, JSON.stringify(deferred)) as Record<string, unknown> | undefined;
    if (!row) return null;
    const msgId = String(row.message_id);
    this.db.prepare(`UPDATE maxmini_turn_queue SET claimed_by = ? WHERE message_id = ?`).run(claimerId, msgId);
    return { ...this.mapQueuedTurnRow(row), claimedBy: claimerId };
  }

  claimTurnMember(id: string, sessionId: string, lease: string): boolean {
    return this.db.prepare(`UPDATE maxmini_turn_queue SET claimed_by=? WHERE message_id=? AND session_id=? AND claimed_by IS NULL AND consumed_at_ms IS NULL`).run(lease, id, sessionId).changes === 1;
  }

  releaseTurnQueueClaim(messageId: string): void {
    this.db.prepare(`UPDATE maxmini_turn_queue SET claimed_by = NULL WHERE message_id = ? AND consumed_at_ms IS NULL`).run(messageId);
  }

  markTurnQueueConsumed(messageId: string, nowMs = Date.now()): void {
    this.db.prepare(`UPDATE maxmini_turn_queue SET consumed_at_ms = ? WHERE message_id = ?`).run(nowMs, messageId);
  }

  cancelQueuedTurnMessage(messageId: string): boolean {
    const res = this.db.prepare(`UPDATE maxmini_turn_queue SET consumed_at_ms = 0 WHERE message_id = ? AND consumed_at_ms IS NULL AND claimed_by IS NULL`).run(messageId);
    return Number(res.changes ?? 0) > 0;
  }

  private mapQueuedTurnRow(r: Record<string, unknown>): QueuedTurnMessage {
    return {
      messageId: String(r.message_id),
      turnId: r.turn_id == null ? undefined : String(r.turn_id),
      clientMsgId: String(r.client_msg_id),
      sessionId: String(r.session_id),
      origin: String(r.origin) as QueuedTurnMessage["origin"],
      mode: String(r.mode) as QueuedTurnMessage["mode"],
      text: String(r.text),
      spaceId: r.space_id == null ? null : String(r.space_id),
      effort: r.effort == null ? null : (String(r.effort) as QueuedTurnMessage["effort"]),
      attachments: r.attachments_json ? JSON.parse(String(r.attachments_json)) : undefined,
      seq: Number(r.seq),
      generation: Number(r.generation),
      claimedBy: r.claimed_by == null ? null : String(r.claimed_by),
      consumedAtMs: r.consumed_at_ms == null ? null : Number(r.consumed_at_ms),
      createdAtMs: Number(r.created_at_ms),
    };
  }

  upsertCronJob(job: CronJobRecord): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO maxmini_cron_jobs (job_id, name, cron_expression, run_at_ms, timezone, session_id, space_id, prompt, origin_channel, enabled, last_run_at_ms, next_run_at_ms, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(job.jobId, job.name, job.cronExpression, job.runAtMs, job.timezone, job.sessionId, job.spaceId, job.prompt, job.originChannel, job.enabled ? 1 : 0, job.lastRunAtMs, job.nextRunAtMs, job.createdAtMs, job.updatedAtMs);
  }

  listCronJobs(): CronJobRecord[] {
    const rows = this.db.prepare(`SELECT * FROM maxmini_cron_jobs ORDER BY created_at_ms DESC`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      jobId: String(r.job_id), name: String(r.name), cronExpression: r.cron_expression == null ? null : String(r.cron_expression),
      runAtMs: r.run_at_ms == null ? null : Number(r.run_at_ms), timezone: String(r.timezone), sessionId: String(r.session_id),
      spaceId: r.space_id == null ? null : String(r.space_id), prompt: String(r.prompt), originChannel: String(r.origin_channel),
      enabled: Number(r.enabled) === 1, lastRunAtMs: r.last_run_at_ms == null ? null : Number(r.last_run_at_ms),
      nextRunAtMs: r.next_run_at_ms == null ? null : Number(r.next_run_at_ms), createdAtMs: Number(r.created_at_ms), updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  deleteCronJob(jobId: string): boolean {
    const res = this.db.prepare(`DELETE FROM maxmini_cron_jobs WHERE job_id = ?`).run(jobId);
    return Number(res.changes ?? 0) > 0;
  }

  recordCronRun(run: CronRunRecord): boolean {
    const res = this.db.prepare(`INSERT OR IGNORE INTO maxmini_cron_runs (run_id, job_id, scheduled_for_ms, started_at_ms, finished_at_ms, status, error) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(run.runId, run.jobId, run.scheduledForMs, run.startedAtMs, run.finishedAtMs, run.status, run.error);
    return Number(res.changes ?? 0) > 0;
  }

  finishCronRun(runId: string, status: CronRunRecord["status"], error: string | null = null, finishedAtMs = Date.now()): void {
    this.db.prepare(`UPDATE maxmini_cron_runs SET status = ?, error = ?, finished_at_ms = ? WHERE run_id = ?`).run(status, error, finishedAtMs, runId);
  }

  listCronRuns(jobId?: string): CronRunRecord[] {
    const rows = (jobId
      ? this.db.prepare(`SELECT * FROM maxmini_cron_runs WHERE job_id = ? ORDER BY started_at_ms DESC LIMIT 50`).all(jobId)
      : this.db.prepare(`SELECT * FROM maxmini_cron_runs ORDER BY started_at_ms DESC LIMIT 100`).all()) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      runId: String(r.run_id), jobId: String(r.job_id), scheduledForMs: Number(r.scheduled_for_ms),
      startedAtMs: Number(r.started_at_ms), finishedAtMs: r.finished_at_ms == null ? null : Number(r.finished_at_ms),
      status: String(r.status) as CronRunRecord["status"], error: r.error == null ? null : String(r.error),
    }));
  }

  memoryPolicy(): { enabled: boolean; revision: number } {
    const row = this.db.prepare('SELECT enabled, revision FROM sunny_memory_policy WHERE singleton=1').get()!;
    return { enabled: !!row.enabled, revision: Number(row.revision) };
  }

  memoryReview() {
    const pending = this.db.prepare('SELECT entry_json FROM sunny_memory_proposals ORDER BY rowid DESC').all()
      .map(row => JSON.parse(String(row.entry_json)) as MemoryEntryRecord);
    // Explicit user management only. The agent always uses searchMemoryEntries.
    const approved = this.db.prepare(`SELECT id, scope, space_id AS spaceId, session_id AS sessionId,
      title, content, source_session_id AS sourceSessionId, created_at_ms AS createdAtMs,
      updated_at_ms AS updatedAtMs FROM maxmini_memory_entries ORDER BY updated_at_ms DESC`).all();
    return { ...this.memoryPolicy(), pending, approved };
  }

  proposeMemory(entry: MemoryEntryRecord): void {
    if (!this.memoryPolicy().enabled) throw new Error('memory_disabled');
    if (!['session','space','global'].includes(entry.scope) || !entry.content.trim() || entry.content.length > 16384
      || entry.title.length > 256 || (entry.scope === 'session' && !entry.sessionId)
      || (entry.scope === 'space' && !entry.spaceId)) throw new Error('invalid_memory');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO sunny_memory_proposals VALUES (?,?)').run(entry.id, JSON.stringify(entry));
      this.db.exec('UPDATE sunny_memory_policy SET revision=revision+1; COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  reviewMemory(action: string, id: string, revision: number): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const policy = this.memoryPolicy();
      if (revision !== policy.revision || (action === 'approve' && !policy.enabled)) {
        this.db.exec('ROLLBACK'); return false;
      }
      if (action === 'enable' || action === 'disable') {
        this.db.prepare('UPDATE sunny_memory_policy SET enabled=?').run(Number(action === 'enable'));
      } else if (action === 'revoke') {
        if (!this.db.prepare('DELETE FROM maxmini_memory_entries WHERE id=?').run(id).changes) {
          this.db.exec('ROLLBACK'); return false;
        }
      } else if (action === 'approve' || action === 'reject') {
        const row = this.db.prepare('DELETE FROM sunny_memory_proposals WHERE id=? RETURNING entry_json').get(id);
        if (!row) { this.db.exec('ROLLBACK'); return false; }
        if (action === 'approve') this.upsertMemoryEntry(JSON.parse(String(row.entry_json)) as MemoryEntryRecord);
      } else { this.db.exec('ROLLBACK'); return false; }
      this.db.exec('UPDATE sunny_memory_policy SET revision=revision+1; COMMIT');
      return true;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  upsertMemoryEntry(entry: MemoryEntryRecord): void {
    if (!this.memoryPolicy().enabled) throw new Error("memory_disabled");
    this.db.prepare(`INSERT OR REPLACE INTO maxmini_memory_entries (id, scope, space_id, session_id, title, content, source_session_id, tags_json, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(entry.id, entry.scope, entry.spaceId, entry.sessionId, entry.title, entry.content, entry.sourceSessionId, JSON.stringify(entry.tags), entry.createdAtMs, entry.updatedAtMs);
  }

  searchMemoryEntries(query: string, spaceId?: string | null, sessionId?: string | null): MemoryEntryRecord[] {
    if (!this.memoryPolicy().enabled) return [];
    const q = query.trim().toLowerCase();
    const rows = this.db.prepare(`SELECT * FROM maxmini_memory_entries
      WHERE scope = 'global' OR (scope = 'space' AND space_id = ?)
        OR (scope = 'session' AND session_id = ? AND space_id IS ?)
      ORDER BY updated_at_ms DESC LIMIT 100`).all(spaceId || null, sessionId || null, spaceId || null) as Array<Record<string, unknown>>;
    const entries: MemoryEntryRecord[] = rows.map((r) => ({
      id: String(r.id), scope: String(r.scope) as MemoryEntryRecord["scope"], spaceId: r.space_id == null ? null : String(r.space_id),
      sessionId: r.session_id == null ? null : String(r.session_id), title: String(r.title), content: String(r.content),
      sourceSessionId: r.source_session_id == null ? null : String(r.source_session_id), tags: JSON.parse(String(r.tags_json || "[]")),
      createdAtMs: Number(r.created_at_ms), updatedAtMs: Number(r.updated_at_ms),
    }));
    if (!q) return entries;
    return entries.filter((e) => e.title.toLowerCase().includes(q) || e.content.toLowerCase().includes(q) || e.tags.some((t) => t.toLowerCase().includes(q)));
  }

  getGovernanceOp<T = Record<string, unknown>>(operationId: string): { status: string; result: T } | null {
    const r = this.db.prepare(`SELECT status, result_json FROM maxmini_governance_ops WHERE operation_id = ?`).get(operationId) as { status: string; result_json: string } | undefined;
    if (!r) return null;
    return { status: String(r.status), result: JSON.parse(String(r.result_json)) as T };
  }

  saveGovernanceOp(operationId: string, opKind: string, sourceSpaceId: string, targetSpaceId: string | null, status: string, result: unknown, nowMs = Date.now()): void {
    this.db.prepare(`INSERT OR REPLACE INTO maxmini_governance_ops (operation_id, op_kind, source_space_id, target_space_id, status, result_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(operationId, opKind, sourceSpaceId, targetSpaceId, status, JSON.stringify(result), nowMs);
  }

  recordTurnModelAudit(audit: {
    auditId: string;
    sessionId: string;
    turnId: string;
    role: string;
    requestedRef: string;
    resolvedRef: string;
    provider: string;
    model: string;
    baseUrl: string | null;
    apiFormat: string;
    requestedEffort: string;
    resolvedEffort: string | null;
    configVersion: number;
    createdAtMs?: number;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maxmini_turn_audits
         (audit_id, session_id, turn_id, role, requested_ref, resolved_ref, provider, model, base_url, api_format, requested_effort, resolved_effort, config_version, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        audit.auditId,
        audit.sessionId,
        audit.turnId,
        audit.role,
        audit.requestedRef,
        audit.resolvedRef,
        audit.provider,
        audit.model,
        audit.baseUrl,
        audit.apiFormat,
        audit.requestedEffort,
        audit.resolvedEffort,
        audit.configVersion,
        audit.createdAtMs ?? Date.now()
      );
  }

  listTurnModelAudits(sessionId?: string, limit = 50): Array<{
    auditId: string;
    sessionId: string;
    turnId: string;
    role: string;
    requestedRef: string;
    resolvedRef: string;
    provider: string;
    model: string;
    baseUrl: string | null;
    apiFormat: string;
    requestedEffort: string;
    resolvedEffort: string | null;
    configVersion: number;
    createdAtMs: number;
  }> {
    const lim = Math.max(1, Math.min(200, limit));
    const rows = (sessionId
      ? this.db.prepare(`SELECT * FROM maxmini_turn_audits WHERE session_id = ? ORDER BY created_at_ms DESC LIMIT ?`).all(sessionId, lim)
      : this.db.prepare(`SELECT * FROM maxmini_turn_audits ORDER BY created_at_ms DESC LIMIT ?`).all(lim)) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      auditId: String(r.audit_id),
      sessionId: String(r.session_id),
      turnId: String(r.turn_id),
      role: String(r.role),
      requestedRef: String(r.requested_ref),
      resolvedRef: String(r.resolved_ref),
      provider: String(r.provider),
      model: String(r.model),
      baseUrl: r.base_url == null ? null : String(r.base_url),
      apiFormat: String(r.api_format),
      requestedEffort: String(r.requested_effort),
      resolvedEffort: r.resolved_effort == null ? null : String(r.resolved_effort),
      configVersion: Number(r.config_version ?? 1),
      createdAtMs: Number(r.created_at_ms),
    }));
  }

  savePendingQuestionnaire(requestId: string, sessionId: string, payload: unknown, createdAtMs = Date.now()): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO maxmini_pending_questionnaires (request_id, session_id, payload_json, created_at_ms) VALUES (?, ?, ?, ?)`)
      .run(requestId, sessionId, JSON.stringify(payload), createdAtMs);
  }

  deletePendingQuestionnaire(requestId: string): void {
    this.db.prepare(`DELETE FROM maxmini_pending_questionnaires WHERE request_id = ?`).run(requestId);
  }

  listPersistedPendingQuestionnaires<T = Record<string, unknown>>(): T[] {
    const rows = this.db
      .prepare(`SELECT payload_json FROM maxmini_pending_questionnaires ORDER BY created_at_ms ASC`)
      .all() as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(String(r.payload_json)) as T);
  }

  updateQueuedTurnMessage(messageId: string, patch: { text?: string; mode?: "preempt" | "next_turn" }): boolean {
    const row = this.db
      .prepare(`SELECT text, mode, claimed_by, consumed_at_ms FROM maxmini_turn_queue WHERE message_id = ?`)
      .get(messageId) as Record<string, unknown> | undefined;
    if (!row || row.claimed_by != null || row.consumed_at_ms != null) return false;
    const nextText = patch.text !== undefined ? patch.text : String(row.text);
    const nextMode = patch.mode !== undefined ? patch.mode : String(row.mode);
    const res = this.db
      .prepare(`UPDATE maxmini_turn_queue SET text = ?, mode = ? WHERE message_id = ? AND claimed_by IS NULL AND consumed_at_ms IS NULL`)
      .run(nextText, nextMode, messageId);
    return Number(res.changes ?? 0) > 0;
  }

  releaseAllStaleQueueClaims(): number {
    const res = this.db
      .prepare(`UPDATE maxmini_turn_queue SET claimed_by = NULL WHERE consumed_at_ms IS NULL AND claimed_by IS NOT NULL`)
      .run();
    return Number(res.changes ?? 0);
  }

  forkSessionMessages(sourceSessionId: string, newSessionId: string, upToMessageId?: string): number {
    const msgs = this.listPersistedMessages(sourceSessionId);
    const end = upToMessageId === undefined ? msgs.length : msgs.findIndex(m => m.id === upToMessageId) + 1;
    if (upToMessageId !== undefined && !end) throw new Error("invalid_fork_boundary");
    const slice = msgs.slice(0, end);
    const ids = new Map(slice.map(m => [m.id, `fork_${newSessionId}_${m.id}`]));
    type Row = { role: string; messageId?: string; historyCompaction?: unknown };
    const history: Row[] = [];
    const archived = this.db.prepare("SELECT rows_json FROM maxmini_history_turns WHERE session_id=? AND turn_id=?");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const m of slice) {
        const id = ids.get(m.id)!;
        this.savePersistedMessage({ ...m, id, sessionId: newSessionId });
        const record = archived.get(sourceSessionId, m.turnId);
        const rows: Row[] = record ? JSON.parse(String(record.rows_json)) : [];
        const match = rows.find(row => row.messageId === m.id && row.role === m.role);
        if (!match) continue;
        // Only the visible user prompt crosses a user boundary. A completed answer
        // also admits its tool rounds; never copy a parent checkpoint or internal wake.
        const part = m.role === "user" ? [match] : rows.filter(row => row.role !== "user" && !row.historyCompaction);
        history.push(...part.map(row => ({ ...row, messageId: row.messageId ? ids.get(row.messageId) : undefined })));
      }
      // Legacy displays lack reliable links. Let the runtime rebuild the whole prefix
      // from its own display and attachment records instead of guessing by timestamp.
      if (slice.length && new Set(history.map(r => r.messageId).filter(Boolean)).size === slice.length) {
        this.db.prepare("INSERT INTO maxmini_session_history VALUES(?,?,?)").run(newSessionId, slice.at(-1)!.turnId, JSON.stringify(history));
        for (const turnId of new Set(slice.map(m => m.turnId))) {
          const row = archived.get(sourceSessionId, turnId);
          if (!row) continue;
          const full: Row[] = JSON.parse(String(row.rows_json));
          const hasAnswer = slice.some(m => m.turnId === turnId && m.role === "assistant");
          const copy = full.filter(m => m.role === "user" ? m.messageId && ids.has(m.messageId) : hasAnswer)
            .map(m => ({ ...m, messageId: m.messageId ? ids.get(m.messageId) : undefined }));
          this.db.prepare("INSERT INTO maxmini_history_turns VALUES(?,?,?)").run(newSessionId, turnId, JSON.stringify(copy));
        }
      }
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    return slice.length;
  }
}
