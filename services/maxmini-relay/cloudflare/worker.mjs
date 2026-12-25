/**
 * Maxmini Backup Zero-Knowledge E2E Relay for Cloudflare Workers + SQLite Durable Objects.
 * Uses WebSocket Hibernation API so idle relay rooms incur zero compute usage.
 * Derived in MIT spirit from yetone/alma-relay Protocol v3.
 */

export class MaxminiRelayRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const hostMatch = /^\/ws\/host\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
    const clientMatch = /^\/ws\/client\/([A-Za-z0-9._-]+)$/.exec(url.pathname);

    if (url.pathname.startsWith("/status/")) {
      const hosts = this.ctx.getWebSockets("host");
      const clients = this.ctx.getWebSockets("client");
      return Response.json({
        hostOnline: hosts.length > 0,
        clientCount: clients.length,
        role: "backup",
      });
    }

    if (request.headers.get("Upgrade") !== "websocket" || (!hostMatch && !clientMatch)) {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    if (hostMatch) {
      for (const existing of this.ctx.getWebSockets("host")) {
        try {
          existing.close(4001, "replaced_by_new_host");
        } catch {
          // ignore
        }
      }
      this.ctx.acceptWebSocket(server, ["host"]);
      server.serializeAttachment({ kind: "host", deviceId: hostMatch[1] });
      server.send(JSON.stringify({ relay: "registered", role: "backup", deviceId: hostMatch[1] }));
      for (const peer of this.ctx.getWebSockets("client")) {
        peer.send(JSON.stringify({ relay: "host_online", deviceId: hostMatch[1] }));
      }
    } else if (clientMatch) {
      const clientId = url.searchParams.get("clientId") || crypto.randomUUID();
      this.ctx.acceptWebSocket(server, ["client", `client:${clientId}`]);
      server.serializeAttachment({ kind: "client", deviceId: clientMatch[1], clientId });
      const hosts = this.ctx.getWebSockets("host");
      server.send(
        JSON.stringify({
          relay: "ready",
          role: "backup",
          deviceId: clientMatch[1],
          clientId,
          hostOnline: hosts.length > 0,
        })
      );
      if (hosts[0]) {
        hosts[0].send(JSON.stringify({ relay: "client_connected", clientId }));
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const meta = ws.deserializeAttachment();
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    if (!meta) return;

    if (meta.kind === "host") {
      let envelope;
      try {
        envelope = JSON.parse(text);
      } catch {
        return;
      }
      if (envelope && typeof envelope.to === "string" && envelope.payload !== undefined) {
        const targets = this.ctx.getWebSockets(`client:${envelope.to}`);
        const out = typeof envelope.payload === "string" ? envelope.payload : JSON.stringify(envelope.payload);
        for (const t of targets) t.send(out);
      }
      return;
    }

    if (meta.kind === "client") {
      const hosts = this.ctx.getWebSockets("host");
      if (!hosts[0]) {
        ws.send(JSON.stringify({ relay: "error", code: "host_offline", deviceId: meta.deviceId }));
        return;
      }
      hosts[0].send(JSON.stringify({ from: meta.clientId, payload: text }));
    }
  }

  async webSocketClose(ws) {
    const meta = ws.deserializeAttachment();
    if (!meta) return;
    if (meta.kind === "host") {
      for (const peer of this.ctx.getWebSockets("client")) {
        peer.send(JSON.stringify({ relay: "host_offline", deviceId: meta.deviceId }));
      }
    } else if (meta.kind === "client") {
      for (const host of this.ctx.getWebSockets("host")) {
        host.send(JSON.stringify({ relay: "client_disconnected", clientId: meta.clientId }));
      }
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") {
      return Response.json({ ok: true, service: "maxmini-relay", role: "backup", runtime: "cloudflare-workers" });
    }
    const match = /^\/(?:ws\/(?:host|client)|status)\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
    if (!match) {
      return new Response("Not Found", { status: 404 });
    }
    const id = env.MAXMINI_RELAY_ROOM.idFromName(match[1]);
    const stub = env.MAXMINI_RELAY_ROOM.get(id);
    return stub.fetch(request);
  },
};
