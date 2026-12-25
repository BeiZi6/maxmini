import assert from "node:assert/strict";
import { test } from "node:test";
import WebSocket from "ws";
import { createMaxminiRelayServer } from "../server.mjs";

function nextJson(ws) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), 3000);
    ws.once("message", (raw) => {
      clearTimeout(t);
      resolve(JSON.parse(raw.toString("utf8")));
    });
  });
}

test("maxmini-relay forwards opaque frames between host and client and reports status", async () => {
  const relay = createMaxminiRelayServer({ host: "127.0.0.1", port: 0, role: "primary" });
  const addr = await relay.listen();
  let hostWs;
  let clientWs;
  try {
    const health = await fetch(`${addr.origin}/healthz`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.role, "primary");

    hostWs = new WebSocket(`${addr.wsOrigin}/ws/host/dev-1`);
    const reg = await nextJson(hostWs);
    assert.equal(reg.relay, "registered");

    const status = await fetch(`${addr.origin}/status/dev-1`).then((r) => r.json());
    assert.equal(status.hostOnline, true);

    clientWs = new WebSocket(`${addr.wsOrigin}/ws/client/dev-1?clientId=c1`);
    const [ready, hostNotified] = await Promise.all([nextJson(clientWs), nextJson(hostWs)]);
    assert.equal(ready.relay, "ready");
    assert.equal(ready.hostOnline, true);
    assert.equal(hostNotified.relay, "client_connected");

    // Opaque client -> host forwarding
    const pHostRecv = nextJson(hostWs);
    clientWs.send(JSON.stringify({ opaque: "ciphertext-1" }));
    const forwarded = await pHostRecv;
    assert.equal(forwarded.from, "c1");
    assert.equal(JSON.parse(forwarded.payload).opaque, "ciphertext-1");

    // Opaque host -> client forwarding
    const pClientRecv = nextJson(clientWs);
    hostWs.send(JSON.stringify({ to: "c1", payload: JSON.stringify({ opaque: "reply-1" }) }));
    const reply = await pClientRecv;
    assert.equal(reply.opaque, "reply-1");
  } finally {
    hostWs?.close();
    clientWs?.close();
    await relay.close();
  }
});
