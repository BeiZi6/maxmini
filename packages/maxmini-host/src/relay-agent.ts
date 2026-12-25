/**
 * Host-side dual-relay registration, automatic reconnect, pairing deep-link builder,
 * and __maxmini_e2e__ tunnel termination into the local maxmini-host HTTP/WS router.
 */

import os from "node:os";
import WebSocket from "ws";
import {
  MAXMINI_E2E_MARKER,
  type E2EEncryptedEnvelope,
  type E2EInitiatorHi,
  type E2EInitiatorOk,
} from "../../../protocol/types.js";
import { MaxminiE2EChannel, MaxminiE2EHostHandshake } from "./e2e-crypto.js";

export interface PairingDeepLinkParams {
  primaryRelayOrigin: string;
  backupRelayOrigin?: string;
  hostDeviceId: string;
  pairingSecretB64Url: string;
  lanAddress?: string;
  tailscaleAddress?: string;
  shortCode?: string;
}

export function buildPairingDeepLink(params: PairingDeepLinkParams): string {
  const query = new URLSearchParams();
  query.set("u", params.primaryRelayOrigin);
  if (params.backupRelayOrigin) query.set("u2", params.backupRelayOrigin);
  query.set("id", params.hostDeviceId);
  query.set("k", params.pairingSecretB64Url);
  if (params.lanAddress) query.set("lan", params.lanAddress);
  if (params.tailscaleAddress) query.set("ts", params.tailscaleAddress);
  if (params.shortCode) query.set("code", params.shortCode);
  query.set("v", "1");
  return `maxmini://connect?${query.toString()}`;
}

export interface RelayEndpointConfig {
  name: "primary" | "backup";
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
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

interface PeerSession {
  handshake: MaxminiE2EHostHandshake;
  channel: MaxminiE2EChannel | null;
}

export class MaxminiRelayAgent {
  private readonly hostDeviceId: string;
  private readonly hostName: string;
  private readonly pairingSecretB64Url: string;
  private readonly relays: RelayEndpointConfig[];
  private readonly localHttpOrigin: string;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;

  private stopped = false;
  private readonly sockets = new Map<string, WebSocket>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly statusByRelay = new Map<string, "disconnected" | "connecting" | "registered">();
  private readonly peerSessions = new Map<string, PeerSession>();

  constructor(options: RelayAgentOptions) {
    this.hostDeviceId = options.hostDeviceId;
    this.hostName = options.hostName ?? os.hostname();
    this.pairingSecretB64Url = options.pairingSecretB64Url;
    this.relays = options.relays;
    this.localHttpOrigin = options.localHttpOrigin.replace(/\/$/, "");
    this.reconnectBaseMs = options.reconnectBaseMs ?? 300;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 5000;
  }

  getRelayStatuses(): Record<string, "disconnected" | "connecting" | "registered"> {
    return Object.fromEntries(this.statusByRelay.entries());
  }

  async start(): Promise<void> {
    this.stopped = false;
    await Promise.all(this.relays.map((ep) => this.connectRelay(ep, 0)));
  }

  private connectRelay(ep: RelayEndpointConfig, attempt: number): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.statusByRelay.set(ep.name, "connecting");
    const url = `${ep.wsOrigin.replace(/\/$/, "")}/ws/host/${encodeURIComponent(this.hostDeviceId)}`;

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
            this.peerSessions.delete(key);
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
      onRegistered();
      return;
    }
    if (outer.relay === "client_disconnected" && typeof outer.clientId === "string") {
      this.peerSessions.delete(`${relayName}:${outer.clientId}`);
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

    if (frame.marker !== MAXMINI_E2E_MARKER) return;

    const sendToClient = (payloadObj: unknown) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ to: clientId, payload: JSON.stringify(payloadObj) }));
      }
    };

    try {
      if (frame.type === "hi") {
        const handshake = new MaxminiE2EHostHandshake(this.pairingSecretB64Url, this.hostName);
        const responderHi = handshake.acceptInitiatorHi(frame as unknown as E2EInitiatorHi);
        this.peerSessions.set(peerKey, { handshake, channel: null });
        sendToClient(responderHi);
        return;
      }

      if (frame.type === "ok") {
        const peer = this.peerSessions.get(peerKey);
        if (!peer) return;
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
  }

  private async dispatchLocalHttp(req: TunneledHttpRequest): Promise<TunneledHttpResponse> {
    const targetPath = req.path.startsWith("/") ? req.path : `/${req.path}`;
    const resp = await fetch(`${this.localHttpOrigin}${targetPath}`, {
      method: req.method || "GET",
      headers: {
        "content-type": "application/json",
        ...(req.headers ?? {}),
      },
      body: req.body !== undefined && req.method !== "GET" && req.method !== "HEAD" ? JSON.stringify(req.body) : undefined,
    });
    const text = await resp.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // keep raw text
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
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const ws of this.sockets.values()) {
      try {
        ws.close(1000, "host_shutdown");
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    this.peerSessions.clear();
  }
}
