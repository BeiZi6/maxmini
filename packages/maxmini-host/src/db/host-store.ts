/**
 * Sidecar SQLite store `<maxminiDataDir>/maxmini-host.sqlite`.
 * Completely isolated from upstream `bunny.sqlite` so minimax-code schema migrations never collide.
 */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DeliveryLedgerStatus, UtilityModelConfig } from "../../../../protocol/types.js";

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

  close(): void {
    this.db.close();
  }
}
