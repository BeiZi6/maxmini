/**
 * Host-side dual-relay registration, automatic reconnect, pairing deep-link builder,
 * Layer-1 token sync, Layer-2 `device_auth` whitelist enforcement, full plain-direct
 * business tunnel (HTTP + Bunny WS events + Remote Desktop Screen WS), and legacy
 * `__maxmini_e2e__` compatibility.
 */

import crypto from "node:crypto";
import os from "node:os";
import WebSocket from "ws";
import {
  MAXMINI_E2E_MARKER,
  type DeviceAuthRequestFrame,
  type E2EEncryptedEnvelope,
  type E2EInitiatorHi,
  type E2EInitiatorOk,
} from "../../../protocol/types.js";
import {
  type ClientPairedDeviceRow,
  type MaxminiHostStore,
  hashClientToken,
  timingSafeTokenEqual,
} from "./db/host-store.js";
import { MaxminiE2EChannel, MaxminiE2EHostHandshake } from "./e2e-crypto.js";

const MXSF_MAGIC = Buffer.from("MXSF", "ascii");

export interface PairingDeepLinkParams {
  primaryRelayOrigin: string;
  backupRelayOrigin?: string;
  hostDeviceId: string;
  pairingSecretB64Url: string;
  lanAddress?: string;
  tailscaleAddress?: string;
  shortCode?: string;
  /** Defaults to false (plain direct mode `enc=0`). Set true for E2E `enc=1`. */
  encryptionEnabled?: boolean;
  /** Optional pre-issued client token for direct pre-paired deep links. */
  preissuedClientToken?: string;
}

export function normalizeRelayOrigin(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return trimmed;
  if (/^(?:ws|wss|http|https):\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `ws://${trimmed}`;
}

export function buildPairingDeepLink(params: PairingDeepLinkParams): string {
  const query = new URLSearchParams();
  query.set("u", normalizeRelayOrigin(params.primaryRelayOrigin));
  if (params.backupRelayOrigin) query.set("u2", normalizeRelayOrigin(params.backupRelayOrigin));
  query.set("id", params.hostDeviceId);
  query.set("k", params.pairingSecretB64Url);
  if (params.lanAddress) query.set("lan", params.lanAddress);
  if (params.tailscaleAddress) query.set("ts", params.tailscaleAddress);
  if (params.shortCode) query.set("code", params.shortCode);
  if (params.preissuedClientToken) query.set("t", params.preissuedClientToken);
  query.set("enc", params.encryptionEnabled ? "1" : "0");
  query.set("v", "1");
  return `maxmini://connect?${query.toString()}`;
}

export interface RelayEndpointConfig {
  name: "primary" | "backup" | string;
  wsOrigin: string;
}

export interface TunneledHttpRequest {
  rpcId: string;
  kind: "http";
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface TunneledHttpResponse {
  rpcId: string;
  kind: "http_response";
  status: number;
  body: unknown;
}

export interface RelayAgentOptions {
  hostDeviceId: string;
  hostName?: string;
  pairingSecretB64Url: string;
  relays: RelayEndpointConfig[];
  localHttpOrigin: string;
  localWsOrigin?: string;
  hostStore?: MaxminiHostStore;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

interface PeerSession {
  relayName: string;
  relayClientId: string;
  clientDeviceId: string | null;
  authenticated: boolean;
  handshake: MaxminiE2EHostHandshake | null;
  channel: MaxminiE2EChannel | null;
  bunnyWs: WebSocket | null;
  screenWs: WebSocket | null;
}

export class MaxminiRelayAgent {
  private readonly hostDeviceId: string;
  private readonly hostName: string;
  private readonly pairingSecretB64Url: string;
  private readonly relays: RelayEndpointConfig[];
  private readonly localHttpOrigin: string;
  private readonly localWsOrigin: string;
  private readonly hostStore?: MaxminiHostStore;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;

  private stopped = false;
  private readonly sockets = new Map<string, WebSocket>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly statusByRelay = new Map<string, "disconnected" | "connecting" | "registered">();
  private readonly peerSessions = new Map<string, PeerSession>();
  /** Fallback in-memory whitelist when constructed without a persistent hostStore. */
  private readonly memDevices = new Map<string, ClientPairedDeviceRow>();

  constructor(options: RelayAgentOptions) {
    this.hostDeviceId = options.hostDeviceId;
    this.hostName = options.hostName ?? os.hostname();
    this.pairingSecretB64Url = options.pairingSecretB64Url;
    this.relays = options.relays;
    this.localHttpOrigin = options.localHttpOrigin.replace(/\/$/, "");
    this.localWsOrigin = (
      options.localWsOrigin ?? this.localHttpOrigin.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:")
    ).replace(/\/$/, "");
    this.hostStore = options.hostStore;
    this.reconnectBaseMs = options.reconnectBaseMs ?? 300;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 5000;
  }

  getRelayStatuses(): Record<string, "disconnected" | "connecting" | "registered"> {
    return Object.fromEntries(this.statusByRelay.entries());
  }

  private getClientDevice(clientDeviceId: string): ClientPairedDeviceRow | null {
    if (this.hostStore) return this.hostStore.getClientPairedDevice(clientDeviceId);
    return this.memDevices.get(clientDeviceId) ?? null;
  }

  private saveClientDevice(row: ClientPairedDeviceRow): void {
    if (this.hostStore) {
      this.hostStore.upsertClientPairedDevice(row);
    } else {
      this.memDevices.set(row.clientDeviceId, row);
    }
  }

  private touchClientDevice(clientDeviceId: string, clientName?: string): void {
    const now = Date.now();
    if (this.hostStore) {
      this.hostStore.touchClientPairedDevice(clientDeviceId, clientName, now);
    } else {
      const cur = this.memDevices.get(clientDeviceId);
      if (cur) {
        cur.lastSeenAtMs = now;
        if (clientName && clientName.trim()) cur.clientName = clientName.trim();
      }
    }
  }

  private collectAllowedTokenHashes(): string[] {
    const hashes = new Set<string>();
    hashes.add(hashClientToken(this.pairingSecretB64Url));
    if (this.hostStore) {
      for (const h of this.hostStore.listActiveClientTokenHashes()) {
        hashes.add(h);
      }
    } else {
      for (const row of this.memDevices.values()) {
        if (row.revokedAtMs === null) hashes.add(row.clientTokenHash);
      }
    }
    return [...hashes];
  }

  private syncTokensToSocket(ws: WebSocket): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        relay: "sync_tokens",
        tokenHashes: this.collectAllowedTokenHashes(),
      })
    );
  }

  syncAllowedTokens(): void {
    for (const ws of this.sockets.values()) {
      this.syncTokensToSocket(ws);
    }
  }

  private broadcastRelayControl(payload: Record<string, unknown>): void {
    const serialized = JSON.stringify(payload);
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(serialized);
      }
    }
  }

  revokeClientDevice(clientDeviceId: string, reason = "device_revoked"): ClientPairedDeviceRow | null {
    let revokedRow: ClientPairedDeviceRow | null = null;
    if (this.hostStore) {
      revokedRow = this.hostStore.revokeClientPairedDevice(clientDeviceId);
    } else {
      const cur = this.memDevices.get(clientDeviceId);
      if (cur) {
        cur.revokedAtMs = cur.revokedAtMs ?? Date.now();
        revokedRow = { ...cur };
      }
    }

    // Immediately notify & disconnect any active relay sessions belonging to this device
    for (const [peerKey, peer] of [...this.peerSessions.entries()]) {
      if (peer.clientDeviceId === clientDeviceId || peer.relayClientId === clientDeviceId) {
        const relayWs = this.sockets.get(peer.relayName);
        if (relayWs && relayWs.readyState === WebSocket.OPEN) {
          relayWs.send(
            JSON.stringify({
              to: peer.relayClientId,
              payload: JSON.stringify({
                type: "device_auth_error",
                reason,
                message: "Device has been revoked by host.",
              }),
            })
          );
        }
        this.teardownPeerSession(peerKey);
      }
    }

    // Remove revoked token from Layer-1 relay and force-close any lingering socket
    this.broadcastRelayControl({
      relay: "revoke_token",
      tokenHash: revokedRow?.clientTokenHash,
      clientId: clientDeviceId,
    });
    this.syncAllowedTokens();
    return revokedRow;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await Promise.all(this.relays.map((ep) => this.connectRelay(ep, 0)));
  }

  private connectRelay(ep: RelayEndpointConfig, attempt: number): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.statusByRelay.set(ep.name, "connecting");
    const baseWs = normalizeRelayOrigin(ep.wsOrigin)
      .replace(/^https:/i, "wss:")
      .replace(/^http:/i, "ws:")
      .replace(/\/$/, "");
    const tokenHash = hashClientToken(this.pairingSecretB64Url);
    const url = `${baseWs}/ws/host/${encodeURIComponent(this.hostDeviceId)}?tokenHash=${tokenHash}&mode=plain`;

    return new Promise((resolve) => {
      const ws = new WebSocket(url);
      this.sockets.set(ep.name, ws);
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.on("message", (raw) => {
        const text = typeof raw === "string" ? raw : raw.toString("utf8");
        void this.handleRelayMessage(ep.name, ws, text, finish);
      });

      ws.on("close", () => {
        this.statusByRelay.set(ep.name, "disconnected");
        for (const key of [...this.peerSessions.keys()]) {
          if (key.startsWith(`${ep.name}:`)) {
            this.teardownPeerSession(key);
          }
        }
        finish();
        if (!this.stopped) {
          const delay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * Math.pow(2, attempt));
          const t = setTimeout(() => void this.connectRelay(ep, attempt + 1), delay);
          t.unref?.();
          this.timers.set(ep.name, t);
        }
      });

      ws.on("error", () => {
        finish();
      });
    });
  }

  private getOrCreatePeerSession(relayName: string, relayClientId: string): PeerSession {
    const key = `${relayName}:${relayClientId}`;
    let peer = this.peerSessions.get(key);
    if (!peer) {
      peer = {
        relayName,
        relayClientId,
        clientDeviceId: null,
        authenticated: false,
        handshake: null,
        channel: null,
        bunnyWs: null,
        screenWs: null,
      };
      this.peerSessions.set(key, peer);
    }
    return peer;
  }

  private teardownPeerSession(peerKey: string): void {
    const peer = this.peerSessions.get(peerKey);
    if (!peer) return;
    this.peerSessions.delete(peerKey);
    if (peer.bunnyWs) {
      try {
        peer.bunnyWs.close(1000, "peer_closed");
      } catch {
        // ignore
      }
      peer.bunnyWs = null;
    }
    if (peer.screenWs) {
      try {
        peer.screenWs.close(1000, "peer_closed");
      } catch {
        // ignore
      }
      peer.screenWs = null;
    }
  }

  private async handleRelayMessage(
    relayName: string,
    ws: WebSocket,
    rawText: string,
    onRegistered: () => void
  ): Promise<void> {
    let outer: Record<string, unknown>;
    try {
      outer = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return;
    }

    if (outer.relay === "registered") {
      this.statusByRelay.set(relayName, "registered");
      this.syncTokensToSocket(ws);
      onRegistered();
      return;
    }
    if (outer.relay === "tokens_synced" || outer.relay === "client_connected") {
      return;
    }
    if (outer.relay === "client_disconnected" && typeof outer.clientId === "string") {
      this.teardownPeerSession(`${relayName}:${outer.clientId}`);
      return;
    }
    if (typeof outer.from !== "string" || typeof outer.payload !== "string") {
      return;
    }

    const clientId = outer.from;
    const peerKey = `${relayName}:${clientId}`;
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(outer.payload) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!frame || typeof frame !== "object") return;

    const sendToClient = (payloadObj: unknown) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ to: clientId, payload: JSON.stringify(payloadObj) }));
      }
    };

    // ------------------------------------------------------------------------
    // Path A: Legacy __maxmini_e2e__ encrypted frames (full backward compat)
    // ------------------------------------------------------------------------
    if (frame.marker === MAXMINI_E2E_MARKER) {
      try {
        if (frame.type === "hi") {
          const handshake = new MaxminiE2EHostHandshake(this.pairingSecretB64Url, this.hostName);
          const responderHi = handshake.acceptInitiatorHi(frame as unknown as E2EInitiatorHi);
          const peer = this.getOrCreatePeerSession(relayName, clientId);
          peer.handshake = handshake;
          peer.channel = null;
          sendToClient(responderHi);
          return;
        }

        if (frame.type === "ok") {
          const peer = this.peerSessions.get(peerKey);
          if (!peer?.handshake) return;
          peer.channel = peer.handshake.verifyInitiatorOk(frame as unknown as E2EInitiatorOk);
          return;
        }

        if (frame.type === "data") {
          const peer = this.peerSessions.get(peerKey);
          if (!peer?.channel) return;
          const ptBuf = peer.channel.decrypt(frame as unknown as E2EEncryptedEnvelope);
          const req = JSON.parse(ptBuf.toString("utf8")) as TunneledHttpRequest;
          const resp = await this.dispatchLocalHttp(req);
          const encryptedResp = peer.channel.encrypt(JSON.stringify(resp));
          sendToClient(encryptedResp);
        }
      } catch (err) {
        sendToClient({
          marker: MAXMINI_E2E_MARKER,
          type: "error",
          message: err instanceof Error ? err.message : "e2e_error",
        });
      }
      return;
    }

    // ------------------------------------------------------------------------
    // Path B: Layer-2 Device Authentication (`device_auth`)
    // ------------------------------------------------------------------------
    if (frame.type === "device_auth") {
      this.handleDeviceAuth(relayName, clientId, frame as unknown as DeviceAuthRequestFrame, sendToClient);
      return;
    }

    // ------------------------------------------------------------------------
    // Path C: Authenticated Plain-Direct Business Tunnel Frames
    // ------------------------------------------------------------------------
    const kind = typeof frame.kind === "string" ? frame.kind : "";
    if (!kind) return;

    const peer = this.peerSessions.get(peerKey);
    if (!peer || !peer.authenticated || !peer.clientDeviceId) {
      sendToClient({
        type: "device_auth_error",
        reason: "unauthenticated",
        message: "Complete device_auth handshake before sending tunnel requests.",
      });
      return;
    }

    const deviceRow = this.getClientDevice(peer.clientDeviceId);
    if (!deviceRow || deviceRow.revokedAtMs !== null) {
      sendToClient({
        type: "device_auth_error",
        reason: "device_revoked",
        message: "Device has been revoked by host.",
      });
      this.teardownPeerSession(peerKey);
      return;
    }

    if (kind === "http") {
      const rpcId = typeof frame.rpcId === "string" ? frame.rpcId : "";
      const method = typeof frame.method === "string" ? frame.method : "GET";
      const reqPath = typeof frame.path === "string" ? frame.path : "/";
      const headers =
        frame.headers && typeof frame.headers === "object"
          ? (frame.headers as Record<string, string>)
          : undefined;
      try {
        this.touchClientDevice(peer.clientDeviceId);
        const resp = await this.dispatchLocalHttp({
          kind: "http",
          rpcId,
          method,
          path: reqPath,
          headers,
          body: frame.body,
        });
        sendToClient(resp);
      } catch (err) {
        sendToClient({
          kind: "http_response",
          rpcId,
          status: 502,
          body: { error: err instanceof Error ? err.message : "local_http_error" },
        });
      }
      return;
    }

    if (kind === "ws_subscribe") {
      const stream = typeof frame.stream === "string" ? frame.stream : "bunny";
      const afterSeq = typeof frame.afterSeq === "number" && Number.isFinite(frame.afterSeq) ? frame.afterSeq : 0;
      this.openPeerEventsStream(peer, stream, afterSeq, sendToClient);
      return;
    }

    if (kind === "screen_open") {
      this.openPeerScreenStream(peer, sendToClient);
      return;
    }

    if (kind === "screen_input") {
      if (peer.screenWs && peer.screenWs.readyState === WebSocket.OPEN && frame.payload !== undefined) {
        const msg = typeof frame.payload === "string" ? frame.payload : JSON.stringify(frame.payload);
        peer.screenWs.send(msg);
      }
      return;
    }

    if (kind === "screen_close") {
      if (peer.screenWs) {
        const s = peer.screenWs;
        peer.screenWs = null;
        try {
          s.close(1000, "client_closed");
        } catch {
          // ignore
        }
      }
      return;
    }
  }

  private handleDeviceAuth(
    relayName: string,
    relayClientId: string,
    frame: DeviceAuthRequestFrame,
    sendToClient: (payloadObj: unknown) => void
  ): void {
    const targetHostId = typeof frame.hostDeviceId === "string" ? frame.hostDeviceId.trim() : "";
    const clientDeviceId = typeof frame.clientDeviceId === "string" ? frame.clientDeviceId.trim() : "";
    const clientName = typeof frame.clientName === "string" && frame.clientName.trim() ? frame.clientName.trim() : "Maxmini Client";
    const authToken = typeof frame.authToken === "string" ? frame.authToken.trim() : "";
    const pairingSecret = typeof frame.pairingSecret === "string" ? frame.pairingSecret.trim() : "";

    if (!targetHostId || targetHostId !== this.hostDeviceId) {
      sendToClient({
        type: "device_auth_error",
        reason: "host_mismatch",
        message: "Target hostDeviceId does not match this host.",
      });
      return;
    }
    if (!clientDeviceId) {
      sendToClient({
        type: "device_auth_error",
        reason: "missing_client_device_id",
        message: "clientDeviceId is required.",
      });
      return;
    }

    const existing = this.getClientDevice(clientDeviceId);
    const now = Date.now();
    const secretMatches =
      (authToken.length > 0 && timingSafeTokenEqual(authToken, this.pairingSecretB64Url)) ||
      (pairingSecret.length > 0 && timingSafeTokenEqual(pairingSecret, this.pairingSecretB64Url));

    if (existing) {
      if (existing.revokedAtMs !== null) {
        sendToClient({
          type: "device_auth_error",
          reason: "device_revoked",
          message: "This device has been revoked by the host.",
        });
        return;
      }

      const tokenMatches =
        authToken.length > 0 && timingSafeTokenEqual(existing.clientTokenHash, hashClientToken(authToken));

      if (tokenMatches) {
        this.touchClientDevice(clientDeviceId, clientName);
        const peer = this.getOrCreatePeerSession(relayName, relayClientId);
        peer.clientDeviceId = clientDeviceId;
        peer.authenticated = true;
        sendToClient({
          type: "device_auth_ok",
          issuedClientToken: authToken,
          hostDeviceId: this.hostDeviceId,
          clientDeviceId,
        });
        return;
      }

      if (secretMatches) {
        const issuedClientToken = crypto.randomBytes(32).toString("base64url");
        const newHash = hashClientToken(issuedClientToken);
        this.saveClientDevice({
          clientDeviceId,
          clientName,
          clientTokenHash: newHash,
          createdAtMs: existing.createdAtMs,
          lastSeenAtMs: now,
          revokedAtMs: null,
        });
        this.broadcastRelayControl({ relay: "add_token", tokenHash: newHash });
        this.syncAllowedTokens();
        const peer = this.getOrCreatePeerSession(relayName, relayClientId);
        peer.clientDeviceId = clientDeviceId;
        peer.authenticated = true;
        sendToClient({
          type: "device_auth_ok",
          issuedClientToken,
          hostDeviceId: this.hostDeviceId,
          clientDeviceId,
        });
        return;
      }

      sendToClient({
        type: "device_auth_error",
        reason: "invalid_token",
        message: "Invalid client token or pairing secret.",
      });
      return;
    }

    // New device registration requires valid pairingSecret
    if (!secretMatches) {
      sendToClient({
        type: "device_auth_error",
        reason: "invalid_pairing_secret",
        message: "Invalid pairing secret for new device registration.",
      });
      return;
    }

    const issuedClientToken = crypto.randomBytes(32).toString("base64url");
    const newHash = hashClientToken(issuedClientToken);
    this.saveClientDevice({
      clientDeviceId,
      clientName,
      clientTokenHash: newHash,
      createdAtMs: now,
      lastSeenAtMs: now,
      revokedAtMs: null,
    });
    this.broadcastRelayControl({ relay: "add_token", tokenHash: newHash });
    this.syncAllowedTokens();

    const peer = this.getOrCreatePeerSession(relayName, relayClientId);
    peer.clientDeviceId = clientDeviceId;
    peer.authenticated = true;
    sendToClient({
      type: "device_auth_ok",
      issuedClientToken,
      hostDeviceId: this.hostDeviceId,
      clientDeviceId,
    });
  }

  private openPeerEventsStream(
    peer: PeerSession,
    stream: string,
    afterSeq: number,
    sendToClient: (payloadObj: unknown) => void
  ): void {
    if (peer.bunnyWs) {
      try {
        peer.bunnyWs.close(1000, "resubscribe");
      } catch {
        // ignore
      }
      peer.bunnyWs = null;
    }
    const wsUrl = `${this.localWsOrigin}/ws/bunny/events?afterSeq=${encodeURIComponent(String(afterSeq))}`;
    const localWs = new WebSocket(wsUrl);
    peer.bunnyWs = localWs;

    localWs.on("message", (raw) => {
      if (peer.bunnyWs !== localWs) return;
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // pass raw string if non-JSON
      }
      sendToClient({
        kind: "ws_event",
        stream,
        event: parsed,
      });
    });

    localWs.on("close", () => {
      if (peer.bunnyWs === localWs) {
        peer.bunnyWs = null;
      }
    });
    localWs.on("error", () => {
      if (peer.bunnyWs === localWs) {
        peer.bunnyWs = null;
      }
    });
  }

  private openPeerScreenStream(
    peer: PeerSession,
    sendToClient: (payloadObj: unknown) => void
  ): void {
    if (peer.screenWs) {
      try {
        peer.screenWs.close(1000, "reopen");
      } catch {
        // ignore
      }
      peer.screenWs = null;
    }
    const wsUrl = `${this.localWsOrigin}/ws/screen`;
    const localWs = new WebSocket(wsUrl);
    peer.screenWs = localWs;

    localWs.on("message", (raw, isBinary) => {
      if (peer.screenWs !== localWs) return;
      if (isBinary) {
        const buf = Buffer.isBuffer(raw)
          ? raw
          : Array.isArray(raw)
            ? Buffer.concat(raw)
            : Buffer.from(raw);
        const b64 = buf.toString("base64");
        const isMxsf = buf.byteLength >= 4 && buf.subarray(0, 4).equals(MXSF_MAGIC);
        sendToClient(
          isMxsf
            ? { kind: "screen_frame", mxsfBase64: b64 }
            : { kind: "screen_frame", jpegBase64: b64 }
        );
        return;
      }
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      try {
        const obj = JSON.parse(text) as Record<string, unknown>;
        const msgType = typeof obj.type === "string" ? obj.type : "";
        const kind =
          msgType === "status"
            ? "screen_status"
            : msgType === "ack" || msgType === "input_ack"
              ? "screen_ack"
              : "screen_event";
        sendToClient({ kind, payload: obj });
      } catch {
        sendToClient({ kind: "screen_event", payload: { raw: text } });
      }
    });

    localWs.on("close", (code, reasonBuf) => {
      if (peer.screenWs !== localWs) return;
      peer.screenWs = null;
      const reason = reasonBuf?.toString("utf8") || `closed_${code}`;
      sendToClient({ kind: "screen_close", reason });
    });

    localWs.on("error", (err) => {
      if (peer.screenWs !== localWs) return;
      peer.screenWs = null;
      sendToClient({ kind: "screen_close", reason: err.message || "screen_upstream_error" });
    });
  }

  private async dispatchLocalHttp(req: TunneledHttpRequest): Promise<TunneledHttpResponse> {
    const targetPath = req.path.startsWith("/") ? req.path : `/${req.path}`;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(req.headers ?? {}),
    };
    const hasBody =
      req.body !== undefined && req.method.toUpperCase() !== "GET" && req.method.toUpperCase() !== "HEAD";
    const resp = await fetch(`${this.localHttpOrigin}${targetPath}`, {
      method: req.method || "GET",
      headers,
      body: hasBody ? (typeof req.body === "string" ? req.body : JSON.stringify(req.body)) : undefined,
    });
    const rawText = await resp.text();
    let parsed: unknown = rawText;
    try {
      parsed = rawText ? JSON.parse(rawText) : {};
    } catch {
      // keep raw string body
    }
    return {
      rpcId: req.rpcId,
      kind: "http_response",
      status: resp.status,
      body: parsed,
    };
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const key of [...this.peerSessions.keys()]) {
      this.teardownPeerSession(key);
    }
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    const closing: Promise<void>[] = [];
    for (const ws of this.sockets.values()) {
      closing.push(
        new Promise((resolve) => {
          if (ws.readyState === WebSocket.CLOSED) {
            resolve();
            return;
          }
          ws.once("close", () => resolve());
          try {
            ws.close(1000, "host_shutdown");
          } catch {
            resolve();
          }
        })
      );
    }
    await Promise.all(closing);
    this.sockets.clear();
  }
}
