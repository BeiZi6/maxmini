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
    `);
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
           provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           estimated_cost_usd, context_fill_tokens, context_window_limit, latency_ms, estimated
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        Number.isFinite(event.estimatedCostUsd) ? Math.max(0, event.estimatedCostUsd) : 0,
        Math.max(0, Math.round(event.contextFillTokens)),
        Math.max(0, Math.round(event.contextWindowLimit)),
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
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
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
           COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens), 0) AS total_tokens,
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
}