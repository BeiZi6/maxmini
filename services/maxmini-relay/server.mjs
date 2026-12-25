/**
 * Maxmini Plain-Direct + E2E-Compatible Relay Server (Node >= 22 / Docker).
 * Implements Layer-1 token admission, per-IP rate limiting, dynamic host token sync/revocation,
 * and exact per-clientId bidirectional JSON frame routing.
 *
 * Endpoints:
 *   GET  /healthz
 *   GET  /status/:hostDeviceId
 *   WS   /ws/host/:hostDeviceId    (and /host/:hostDeviceId)
 *   WS   /ws/client/:hostDeviceId  (and /client/:hostDeviceId; query: clientId, token, mode=plain|e2e)
 */

import http from "node:http";
import crypto from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function hashRelayToken(rawToken) {
  return crypto.createHash("sha256").update(String(rawToken), "utf8").digest("hex");
}

function normalizeTokenHash(candidate) {
  if (typeof candidate !== "string") return null;
  const trimmed = candidate.trim().toLowerCase();
  return SHA256_HEX_RE.test(trimmed) ? trimmed : null;
}

function safeHasTokenHash(allowedSet, candidateHex) {
  if (!allowedSet || allowedSet.size === 0 || !candidateHex) return false;
  const candBuf = Buffer.from(candidateHex, "utf8");
  let matched = false;
  for (const allowedHex of allowedSet) {
    const allowBuf = Buffer.from(allowedHex, "utf8");
    if (allowBuf.length === candBuf.length && crypto.timingSafeEqual(allowBuf, candBuf)) {
      matched = true;
    }
  }
  return matched;
}

function extractRemoteIp(req) {
  const raw = req.socket?.remoteAddress || "unknown";
  return raw.startsWith("::ffff:") ? raw.slice(7) : raw;
}

class SlidingWindowLimiter {
  constructor(windowMs, maxEvents) {
    this.windowMs = windowMs;
    this.maxEvents = maxEvents;
    /** @type {Map<string, number[]>} */
    this.buckets = new Map();
  }

  checkAndRecord(key, now = Date.now()) {
    if (this.maxEvents <= 0) return true;
    const cutoff = now - this.windowMs;
    let stamps = this.buckets.get(key);
    if (!stamps) {
      stamps = [];
      this.buckets.set(key, stamps);
    }
    while (stamps.length > 0 && stamps[0] <= cutoff) {
      stamps.shift();
    }
    if (stamps.length >= this.maxEvents) {
      return false;
    }
    stamps.push(now);
    return true;
  }

  count(key, now = Date.now()) {
    const cutoff = now - this.windowMs;
    const stamps = this.buckets.get(key);
    if (!stamps) return 0;
    while (stamps.length > 0 && stamps[0] <= cutoff) {
      stamps.shift();
    }
    if (stamps.length === 0) {
      this.buckets.delete(key);
      return 0;
    }
    return stamps.length;
  }

  prune(now = Date.now()) {
    const cutoff = now - this.windowMs;
    for (const [key, stamps] of this.buckets.entries()) {
      while (stamps.length > 0 && stamps[0] <= cutoff) {
        stamps.shift();
      }
      if (stamps.length === 0) {
        this.buckets.delete(key);
      }
    }
  }
}

export function createMaxminiRelayServer(options = {}) {
  const hostBind = options.host ?? process.env.MAXMINI_RELAY_HOST ?? "127.0.0.1";
  const portBind = Number(options.port ?? process.env.MAXMINI_RELAY_PORT ?? 18787);
  const relayRole = options.role ?? process.env.MAXMINI_RELAY_ROLE ?? "primary";
  const requireToken =
    options.requireToken !== undefined
      ? Boolean(options.requireToken)
      : process.env.MAXMINI_RELAY_REQUIRE_TOKEN !== "0";
  const rateLimitWindowMs = Number(options.rateLimitWindowMs ?? 60_000);
  const maxConnectionsPerWindow = Number(
    options.maxConnectionsPerWindow ?? process.env.MAXMINI_RELAY_RATE_LIMIT_PER_MIN ?? 90
  );
  const maxAuthFailuresPerWindow = Number(
    options.maxAuthFailuresPerWindow ?? process.env.MAXMINI_RELAY_AUTH_FAIL_LIMIT_PER_MIN ?? 20
  );

  const connLimiter = new SlidingWindowLimiter(rateLimitWindowMs, maxConnectionsPerWindow);
  const authFailLimiter = new SlidingWindowLimiter(rateLimitWindowMs, maxAuthFailuresPerWindow);

  const pruneTimer = setInterval(() => {
    const now = Date.now();
    connLimiter.prune(now);
    authFailLimiter.prune(now);
  }, 60_000);
  pruneTimer.unref?.();

  /**
   * @type {Map<string, {
   *   hostWs: WebSocket | null,
   *   hostConnectedAt: number | null,
   *   allowedTokenHashes: Set<string>,
   *   clients: Map<string, { ws: WebSocket, clientId: string, mode: string, tokenHash: string | null }>
   * }>}
   */
  const rooms = new Map();

  function getOrCreateRoom(deviceId) {
    let room = rooms.get(deviceId);
    if (!room) {
      room = {
        hostWs: null,
        hostConnectedAt: null,
        allowedTokenHashes: new Set(),
        clients: new Map(),
      };
      rooms.set(deviceId, room);
    }
    return room;
  }

  function cleanupRoom(deviceId) {
    const room = rooms.get(deviceId);
    if (room && !room.hostWs && room.clients.size === 0) {
      rooms.delete(deviceId);
    }
  }

  function safeSend(ws, data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    }
  }

  function rejectClientSocket(ws, reason, closeCode = 4401) {
    safeSend(ws, JSON.stringify({ relay: "token_rejected", reason }));
    try {
      ws.close(closeCode, reason);
    } catch {
      // ignore
    }
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          service: "maxmini-relay",
          role: relayRole,
          mode: "plain+e2e",
          requireToken,
          rooms: rooms.size,
        })
      );
      return;
    }
    const statusMatch = /^\/status\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
    if (req.method === "GET" && statusMatch) {
      const deviceId = statusMatch[1];
      const room = rooms.get(deviceId);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          deviceId,
          hostOnline: Boolean(room?.hostWs && room.hostWs.readyState === WebSocket.OPEN),
          clientCount: room?.clients.size ?? 0,
          tokenGateActive: requireToken,
          role: relayRole,
        })
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const hostMatch = /^\/(?:ws\/)?host\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
    const clientMatch = /^\/(?:ws\/)?client\/([A-Za-z0-9._-]+)$/.exec(url.pathname);

    if (!hostMatch && !clientMatch) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    const remoteIp = extractRemoteIp(req);

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (hostMatch) {
        handleHostConnection(hostMatch[1], url, ws);
      } else if (clientMatch) {
        const clientId = url.searchParams.get("clientId") || crypto.randomUUID();
        const mode = (url.searchParams.get("mode") || "plain").toLowerCase();
        const token =
          url.searchParams.get("token") ||
          url.searchParams.get("authToken") ||
          (typeof req.headers["x-maxmini-token"] === "string" ? req.headers["x-maxmini-token"] : "") ||
          "";
        handleClientConnection(clientMatch[1], clientId, mode, token, remoteIp, ws);
      }
    });
  });

  function applyHostTokenSync(room, msg) {
    const nextHashes = new Set();
    if (Array.isArray(msg.tokenHashes)) {
      for (const h of msg.tokenHashes) {
        const norm = normalizeTokenHash(h);
        if (norm) nextHashes.add(norm);
      }
    }
    if (Array.isArray(msg.tokens)) {
      for (const raw of msg.tokens) {
        if (typeof raw === "string" && raw.trim().length > 0) {
          nextHashes.add(hashRelayToken(raw.trim()));
        }
      }
    }
    room.allowedTokenHashes = nextHashes;
    if (requireToken) {
      for (const [cid, entry] of [...room.clients.entries()]) {
        if (!entry.tokenHash || !safeHasTokenHash(room.allowedTokenHashes, entry.tokenHash)) {
          room.clients.delete(cid);
          rejectClientSocket(entry.ws, "token_revoked", 4401);
        }
      }
    }
  }

  function handleHostConnection(deviceId, url, ws) {
    const room = getOrCreateRoom(deviceId);
    if (room.hostWs && room.hostWs !== ws) {
      try {
        room.hostWs.close(4001, "replaced_by_new_host");
      } catch {
        // ignore
      }
    }
    room.hostWs = ws;
    room.hostConnectedAt = Date.now();

    // Optional initial token seeding via query params
    const seedHashes = new Set();
    const qToken = url.searchParams.get("token") || url.searchParams.get("pairingSecret");
    if (qToken && qToken.trim().length > 0) {
      seedHashes.add(hashRelayToken(qToken.trim()));
    }
    const qTokenHash = normalizeTokenHash(url.searchParams.get("tokenHash"));
    if (qTokenHash) {
      seedHashes.add(qTokenHash);
    }
    const qTokenHashes = url.searchParams.get("tokenHashes");
    if (qTokenHashes) {
      for (const part of qTokenHashes.split(",")) {
        const norm = normalizeTokenHash(part);
        if (norm) seedHashes.add(norm);
      }
    }
    if (seedHashes.size > 0) {
      for (const h of seedHashes) {
        room.allowedTokenHashes.add(h);
      }
    }

    safeSend(
      ws,
      JSON.stringify({
        relay: "registered",
        role: relayRole,
        deviceId,
        clients: room.clients.size,
        tokenCount: room.allowedTokenHashes.size,
      })
    );

    for (const entry of room.clients.values()) {
      safeSend(entry.ws, JSON.stringify({ relay: "host_online", deviceId }));
    }

    ws.on("message", (raw) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      let envelope;
      try {
        envelope = JSON.parse(text);
      } catch {
        return;
      }
      if (!envelope || typeof envelope !== "object") return;

      // Host Layer-1 token admission control frames
      if (envelope.relay === "sync_tokens") {
        applyHostTokenSync(room, envelope);
        safeSend(ws, JSON.stringify({ relay: "tokens_synced", count: room.allowedTokenHashes.size }));
        return;
      }
      if (envelope.relay === "add_token") {
        const h = normalizeTokenHash(envelope.tokenHash) || (typeof envelope.token === "string" && envelope.token.trim() ? hashRelayToken(envelope.token.trim()) : null);
        if (h) {
          room.allowedTokenHashes.add(h);
        }
        safeSend(ws, JSON.stringify({ relay: "tokens_synced", count: room.allowedTokenHashes.size }));
        return;
      }
      if (envelope.relay === "revoke_token") {
        const h = normalizeTokenHash(envelope.tokenHash) || (typeof envelope.token === "string" && envelope.token.trim() ? hashRelayToken(envelope.token.trim()) : null);
        if (h) {
          room.allowedTokenHashes.delete(h);
        }
        const targetCid = typeof envelope.clientId === "string" ? envelope.clientId : null;
        if (targetCid) {
          const target = room.clients.get(targetCid);
          if (target) {
            room.clients.delete(targetCid);
            rejectClientSocket(target.ws, "device_revoked", 4401);
          }
        }
        if (h) {
          for (const [cid, entry] of [...room.clients.entries()]) {
            if (entry.tokenHash === h) {
              room.clients.delete(cid);
              rejectClientSocket(entry.ws, "device_revoked", 4401);
            }
          }
        }
        safeSend(ws, JSON.stringify({ relay: "tokens_synced", count: room.allowedTokenHashes.size }));
        return;
      }

      // Strict per-clientId routing (never crosses rooms or leaks to other clients)
      if (typeof envelope.to === "string" && envelope.payload !== undefined) {
        const target = room.clients.get(envelope.to);
        if (target) {
          const out = typeof envelope.payload === "string" ? envelope.payload : JSON.stringify(envelope.payload);
          safeSend(target.ws, out);
        }
        return;
      }

      // Legacy single-client fallback only if `to` omitted and exactly 1 client present
      if (room.clients.size === 1) {
        const onlyClient = room.clients.values().next().value;
        safeSend(onlyClient.ws, text);
      }
    });

    ws.on("close", () => {
      if (room.hostWs === ws) {
        room.hostWs = null;
        room.hostConnectedAt = null;
        for (const entry of room.clients.values()) {
          safeSend(entry.ws, JSON.stringify({ relay: "host_offline", deviceId }));
        }
        cleanupRoom(deviceId);
      }
    });
  }

  function handleClientConnection(deviceId, clientId, mode, token, remoteIp, ws) {
    const now = Date.now();
    if (!connLimiter.checkAndRecord(remoteIp, now)) {
      rejectClientSocket(ws, "rate_limited", 4429);
      return;
    }
    if (maxAuthFailuresPerWindow > 0 && authFailLimiter.count(remoteIp, now) >= maxAuthFailuresPerWindow) {
      rejectClientSocket(ws, "rate_limited", 4429);
      return;
    }

    const existingRoom = rooms.get(deviceId);
    const hostOnline = Boolean(existingRoom?.hostWs && existingRoom.hostWs.readyState === WebSocket.OPEN);
    const tokenTrimmed = typeof token === "string" ? token.trim() : "";
    const tokenHash = tokenTrimmed.length > 0 ? hashRelayToken(tokenTrimmed) : null;

    if (requireToken) {
      if (!tokenHash) {
        authFailLimiter.checkAndRecord(remoteIp, now);
        rejectClientSocket(ws, "missing_token", 4401);
        return;
      }
      if (!existingRoom || !hostOnline) {
        safeSend(ws, JSON.stringify({ relay: "host_offline", reason: "host_not_connected", deviceId }));
        try {
          ws.close(4404, "host_not_connected");
        } catch {
          // ignore
        }
        return;
      }
      if (existingRoom.allowedTokenHashes.size === 0) {
        authFailLimiter.checkAndRecord(remoteIp, now);
        rejectClientSocket(ws, "host_tokens_not_initialized", 4401);
        return;
      }
      if (!safeHasTokenHash(existingRoom.allowedTokenHashes, tokenHash)) {
        authFailLimiter.checkAndRecord(remoteIp, now);
        rejectClientSocket(ws, "invalid_token", 4401);
        return;
      }
    }

    const room = getOrCreateRoom(deviceId);
    const prev = room.clients.get(clientId);
    if (prev && prev.ws !== ws) {
      try {
        prev.ws.close(4002, "replaced_client");
      } catch {
        // ignore
      }
    }
    const entry = { ws, clientId, mode, tokenHash };
    room.clients.set(clientId, entry);

    safeSend(
      ws,
      JSON.stringify({
        relay: "ready",
        role: relayRole,
        deviceId,
        clientId,
        mode,
        hostOnline,
      })
    );

    if (hostOnline && room.hostWs) {
      safeSend(room.hostWs, JSON.stringify({ relay: "client_connected", clientId, mode }));
    }

    ws.on("message", (raw) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      if (!room.hostWs || room.hostWs.readyState !== WebSocket.OPEN) {
        safeSend(ws, JSON.stringify({ relay: "error", code: "host_offline", deviceId }));
        return;
      }
      safeSend(room.hostWs, JSON.stringify({ from: clientId, mode, payload: text }));
    });

    ws.on("close", () => {
      if (room.clients.get(clientId)?.ws === ws) {
        room.clients.delete(clientId);
        if (room.hostWs && room.hostWs.readyState === WebSocket.OPEN) {
          safeSend(room.hostWs, JSON.stringify({ relay: "client_disconnected", clientId }));
        }
        cleanupRoom(deviceId);
      }
    });
  }

  return {
    server,
    wss,
    rooms,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(portBind, hostBind, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : portBind;
      return {
        host: hostBind,
        port: actualPort,
        origin: `http://${hostBind}:${actualPort}`,
        wsOrigin: `ws://${hostBind}:${actualPort}`,
      };
    },
    async close() {
      clearInterval(pruneTimer);
      for (const ws of wss.clients) {
        try {
          ws.close(1001, "server_shutdown");
        } catch {
          // ignore
        }
      }
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isMain) {
  const relay = createMaxminiRelayServer();
  const info = await relay.listen();
  console.log(
    `[maxmini-relay] listening on ${info.origin} (role=${process.env.MAXMINI_RELAY_ROLE ?? "primary"}, requireToken=${process.env.MAXMINI_RELAY_REQUIRE_TOKEN !== "0"})`
  );
  const shutdown = async () => {
    await relay.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
