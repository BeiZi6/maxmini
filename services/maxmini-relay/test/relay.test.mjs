import assert from "node:assert/strict";
import { test } from "node:test";
import WebSocket from "ws";
import { createMaxminiRelayServer, hashRelayToken } from "../server.mjs";

function createQueue(ws) {
  const buffer = [];
  const waiters = [];
  ws.on("message", (raw) => {
    const parsed = JSON.parse(raw.toString("utf8"));
    if (waiters.length > 0) {
      const w = waiters.shift();
      w.resolve(parsed);
    } else {
      buffer.push(parsed);
    }
  });
  return {
    next(timeoutMs = 3000) {
      if (buffer.length > 0) return Promise.resolve(buffer.shift());
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("timeout")), timeoutMs);
        waiters.push({
          resolve: (val) => {
            clearTimeout(t);
            resolve(val);
          },
        });
      });
    },
  };
}

function waitClose(ws) {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) return resolve(1000);
    ws.once("close", (code) => resolve(code));
  });
}

test("maxmini-relay Layer-1 rejects unauthorized/missing tokens and supports dynamic token sync, revocation, and exact clientId plain routing", async () => {
  const relay = createMaxminiRelayServer({ host: "127.0.0.1", port: 0, role: "primary" });
  const addr = await relay.listen();
  const open = [];
  try {
    const health = await fetch(`${addr.origin}/healthz`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.role, "primary");
    assert.equal(health.requireToken, true);

    // 1. Unregistered room / scanner without token -> token_rejected
    const scanWs = new WebSocket(`${addr.wsOrigin}/ws/client/dev-1?clientId=scanner`);
    const scanQ = createQueue(scanWs);
    open.push(scanWs);
    const scanResp = await scanQ.next();
    assert.equal(scanResp.relay, "token_rejected");
    assert.equal(scanResp.reason, "missing_token");
    assert.equal(await waitClose(scanWs), 4401);

    // 2. Host connects via alias /host/dev-1 and syncs pairingSecret + issued clientToken
    const pairingSecret = "pair-secret-abc-123";
    const issuedTokenA = "client-token-alpha";
    const issuedTokenB = "client-token-beta";
    const hostWs = new WebSocket(`${addr.wsOrigin}/host/dev-1?tokenHash=${hashRelayToken(pairingSecret)}`);
    const hostQ = createQueue(hostWs);
    open.push(hostWs);
    const reg = await hostQ.next();
    assert.equal(reg.relay, "registered");
    assert.equal(reg.tokenCount, 1);

    hostWs.send(JSON.stringify({ relay: "sync_tokens", tokenHashes: [hashRelayToken(pairingSecret), hashRelayToken(issuedTokenA)] }));
    const syncAck = await hostQ.next();
    assert.equal(syncAck.relay, "tokens_synced");
    assert.equal(syncAck.count, 2);

    // 3. Invalid token -> rejected
    const badWs = new WebSocket(`${addr.wsOrigin}/ws/client/dev-1?clientId=bad&token=wrong-token&mode=plain`);
    const badQ = createQueue(badWs);
    open.push(badWs);
    const badResp = await badQ.next();
    assert.equal(badResp.relay, "token_rejected");
    assert.equal(badResp.reason, "invalid_token");
    assert.equal(await waitClose(badWs), 4401);

    // 4. Add token B dynamically and connect two clients via /ws/client and /client aliases
    hostWs.send(JSON.stringify({ relay: "add_token", tokenHash: hashRelayToken(issuedTokenB) }));
    assert.equal((await hostQ.next()).count, 3);

    const c1 = new WebSocket(`${addr.wsOrigin}/ws/client/dev-1?clientId=ios-a&token=${issuedTokenA}&mode=plain`);
    const c2 = new WebSocket(`${addr.wsOrigin}/client/dev-1?clientId=ios-b&token=${issuedTokenB}&mode=plain`);
    const c1Q = createQueue(c1);
    const c2Q = createQueue(c2);
    open.push(c1, c2);
    const [r1, r2] = await Promise.all([c1Q.next(), c2Q.next()]);
    assert.equal(r1.relay, "ready");
    assert.equal(r1.mode, "plain");
    assert.equal(r2.relay, "ready");

    const n1 = await hostQ.next();
    const n2 = await hostQ.next();
    assert.equal(n1.relay, "client_connected");
    assert.equal(n2.relay, "client_connected");

    // 5. Bidirectional plain JSON routing isolated by clientId
    c1.send(JSON.stringify({ kind: "http", rpcId: "r1", method: "GET", path: "/healthz" }));
    const fwd1 = await hostQ.next();
    assert.equal(fwd1.from, "ios-a");
    assert.equal(fwd1.mode, "plain");
    assert.equal(JSON.parse(fwd1.payload).rpcId, "r1");

    let c2GotLeak = false;
    c2.once("message", () => {
      c2GotLeak = true;
    });
    hostWs.send(JSON.stringify({ to: "ios-a", payload: { kind: "http_response", rpcId: "r1", status: 200, body: { ok: true } } }));
    const reply1 = await c1Q.next();
    assert.equal(reply1.kind, "http_response");
    assert.equal(reply1.rpcId, "r1");
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(c2GotLeak, false, "frame for ios-a must never leak to ios-b");

    // 6. Revoke client A token -> kicks live c1 and blocks reconnect
    const c1ClosedP = waitClose(c1);
    hostWs.send(JSON.stringify({ relay: "revoke_token", tokenHash: hashRelayToken(issuedTokenA), clientId: "ios-a" }));
    const [c1RevMsg, c1Code, revAck] = await Promise.all([c1Q.next(), c1ClosedP, hostQ.next()]);
    assert.equal(c1RevMsg.relay, "token_rejected");
    assert.equal(c1RevMsg.reason, "device_revoked");
    assert.equal(c1Code, 4401);
    assert.equal(revAck.count, 2);

    const c1Retry = new WebSocket(`${addr.wsOrigin}/ws/client/dev-1?clientId=ios-a&token=${issuedTokenA}&mode=plain`);
    const c1RetryQ = createQueue(c1Retry);
    open.push(c1Retry);
    const retryMsg = await c1RetryQ.next();
    assert.equal(retryMsg.relay, "token_rejected");
    assert.equal(retryMsg.reason, "invalid_token");
  } finally {
    for (const ws of open) {
      try { ws.close(); } catch {}
    }
    await relay.close();
  }
});

test("maxmini-relay per-IP rate limiting blocks port-scan bursts", async () => {
  const relay = createMaxminiRelayServer({
    host: "127.0.0.1",
    port: 0,
    role: "primary",
    maxAuthFailuresPerWindow: 2,
    maxConnectionsPerWindow: 10,
  });
  const addr = await relay.listen();
  const open = [];
  try {
    for (let i = 0; i < 2; i++) {
      const ws = new WebSocket(`${addr.wsOrigin}/ws/client/dev-scan?clientId=s${i}`);
      const q = createQueue(ws);
      open.push(ws);
      const msg = await q.next();
      assert.equal(msg.relay, "token_rejected");
      assert.equal(msg.reason, "missing_token");
      await waitClose(ws);
    }
    const blocked = new WebSocket(`${addr.wsOrigin}/ws/client/dev-scan?clientId=s3&token=anything`);
    const bq = createQueue(blocked);
    open.push(blocked);
    const msg = await bq.next();
    assert.equal(msg.relay, "token_rejected");
    assert.equal(msg.reason, "rate_limited");
    assert.equal(await waitClose(blocked), 4429);
  } finally {
    for (const ws of open) {
      try { ws.close(); } catch {}
    }
    await relay.close();
  }
});

test("maxmini-relay reports host_offline without token_rejected or auth-failure rate-limit penalty when host is offline", async () => {
  const relay = createMaxminiRelayServer({
    host: "127.0.0.1",
    port: 0,
    role: "primary",
    maxAuthFailuresPerWindow: 2,
    maxConnectionsPerWindow: 20,
  });
  const addr = await relay.listen();
  const open = [];
  try {
    const pairingSecret = "valid-secret-when-host-offline";
    // Repeat 4 times (> maxAuthFailuresPerWindow=2): must return host_offline and NOT increment authFailLimiter
    for (let i = 0; i < 4; i++) {
      const ws = new WebSocket(
        `${addr.wsOrigin}/ws/client/offline-host?clientId=ios-${i}&token=${encodeURIComponent(pairingSecret)}&mode=plain`
      );
      const q = createQueue(ws);
      open.push(ws);
      const msg = await q.next();
      assert.equal(msg.relay, "host_offline");
      assert.equal(msg.reason, "host_not_connected");
      assert.equal(await waitClose(ws), 4404);
    }

    // Now bring the host online: the same IP must NOT be rate-limited and must connect cleanly
    const hostWs = new WebSocket(`${addr.wsOrigin}/ws/host/offline-host?tokenHash=${hashRelayToken(pairingSecret)}`);
    const hostQ = createQueue(hostWs);
    open.push(hostWs);
    const reg = await hostQ.next();
    assert.equal(reg.relay, "registered");

    const clientWs = new WebSocket(
      `${addr.wsOrigin}/ws/client/offline-host?clientId=ios-online&token=${encodeURIComponent(pairingSecret)}&mode=plain`
    );
    const clientQ = createQueue(clientWs);
    open.push(clientWs);
    const ready = await clientQ.next();
    assert.equal(ready.relay, "ready");
    assert.equal(ready.hostOnline, true);
  } finally {
    for (const ws of open) {
      try { ws.close(); } catch {}
    }
    await relay.close();
  }
});
