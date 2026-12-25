/**
 * Maxmini Zero-Knowledge E2E Relay Server (Node >= 22 / Docker).
 * Derived in MIT spirit from yetone/alma-relay; never inspects or stores E2E keys or plaintext.
 *
 * Endpoints:
 *   GET  /healthz
 *   GET  /status/:deviceId
 *   WS   /ws/host/:deviceId    (maxmini-host connects here)
 *   WS   /ws/client/:deviceId  (iOS / remote client connects here; optional ?clientId=...)
 */

import http from "node:http";
import crypto from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

export function createMaxminiRelayServer(options = {}) {
  const hostBind = options.host ?? process.env.MAXMINI_RELAY_HOST ?? "127.0.0.1";
  const portBind = Number(options.port ?? process.env.MAXMINI_RELAY_PORT ?? 8787);
  const relayRole = options.role ?? process.env.MAXMINI_RELAY_ROLE ?? "primary";

  /** @type {Map<string, { hostWs: WebSocket | null, clients: Map<string, WebSocket>, hostConnectedAt: number | null }>} */
  const rooms = new Map();

  function getOrCreateRoom(deviceId) {
    let room = rooms.get(deviceId);
    if (!room) {
      room = { hostWs: null, clients: new Map(), hostConnectedAt: null };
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

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "maxmini-relay", role: relayRole, rooms: rooms.size }));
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
    const hostMatch = /^\/ws\/host\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
    const clientMatch = /^\/ws\/client\/([A-Za-z0-9._-]+)$/.exec(url.pathname);

    if (!hostMatch && !clientMatch) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (hostMatch) {
        handleHostConnection(hostMatch[1], ws);
      } else if (clientMatch) {
        const clientId = url.searchParams.get("clientId") || crypto.randomUUID();
        handleClientConnection(clientMatch[1], clientId, ws);
      }
    });
  });

  function safeSend(ws, data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    }
  }

  function handleHostConnection(deviceId, ws) {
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
    safeSend(ws, JSON.stringify({ relay: "registered", role: relayRole, deviceId, clients: room.clients.size }));

    for (const clientWs of room.clients.values()) {
      safeSend(clientWs, JSON.stringify({ relay: "host_online", deviceId }));
    }

    ws.on("message", (raw) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      let envelope;
      try {
        envelope = JSON.parse(text);
      } catch {
        return;
      }
      // Zero-knowledge routing: only reads outer `to` routing field; payload stays opaque E2E ciphertext
      if (envelope && typeof envelope.to === "string" && envelope.payload !== undefined) {
        const target = room.clients.get(envelope.to);
        if (target) {
          safeSend(target, typeof envelope.payload === "string" ? envelope.payload : JSON.stringify(envelope.payload));
        }
        return;
      }
      // Fallback single-client direct relay if `to` omitted
      if (room.clients.size === 1) {
        const onlyClient = room.clients.values().next().value;
        safeSend(onlyClient, text);
      }
    });

    ws.on("close", () => {
      if (room.hostWs === ws) {
        room.hostWs = null;
        room.hostConnectedAt = null;
        for (const clientWs of room.clients.values()) {
          safeSend(clientWs, JSON.stringify({ relay: "host_offline", deviceId }));
        }
        cleanupRoom(deviceId);
      }
    });
  }

  function handleClientConnection(deviceId, clientId, ws) {
    const room = getOrCreateRoom(deviceId);
    const prev = room.clients.get(clientId);
    if (prev && prev !== ws) {
      try {
        prev.close(4002, "replaced_client");
      } catch {
        // ignore
      }
    }
    room.clients.set(clientId, ws);
    const hostOnline = Boolean(room.hostWs && room.hostWs.readyState === WebSocket.OPEN);
    safeSend(ws, JSON.stringify({ relay: "ready", role: relayRole, deviceId, clientId, hostOnline }));

    if (hostOnline) {
      safeSend(room.hostWs, JSON.stringify({ relay: "client_connected", clientId }));
    }

    ws.on("message", (raw) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      if (!room.hostWs || room.hostWs.readyState !== WebSocket.OPEN) {
        safeSend(ws, JSON.stringify({ relay: "error", code: "host_offline", deviceId }));
        return;
      }
      // Wrap with `from` clientId so host can multiplex multiple iOS devices cleanly
      safeSend(room.hostWs, JSON.stringify({ from: clientId, payload: text }));
    });

    ws.on("close", () => {
      if (room.clients.get(clientId) === ws) {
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
      return { host: hostBind, port: actualPort, origin: `http://${hostBind}:${actualPort}`, wsOrigin: `ws://${hostBind}:${actualPort}` };
    },
    async close() {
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
  console.log(`[maxmini-relay] listening on ${info.origin} (role=${process.env.MAXMINI_RELAY_ROLE ?? "primary"})`);
  const shutdown = async () => {
    await relay.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
