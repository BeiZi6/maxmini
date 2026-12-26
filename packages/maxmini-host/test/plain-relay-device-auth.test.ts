import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import { createMaxminiRelayServer } from "@maxmini/relay";
import { runCli } from "../src/cli.js";
import { runDevicesList, runDeviceRevoke, runPair } from "../src/cli-commands.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { generatePairingSecretB64Url } from "../src/e2e-crypto.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { MaxminiRelayAgent } from "../src/relay-agent.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";

function createWsQueue(ws: WebSocket) {
  const buffer: Record<string, unknown>[] = [];
  const waiters: Array<{ predicate?: (m: Record<string, unknown>) => boolean; resolve: (v: Record<string, unknown>) => void }> = [];
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    const idx = waiters.findIndex((w) => !w.predicate || w.predicate(msg));
    if (idx >= 0) {
      const [w] = waiters.splice(idx, 1);
      w!.resolve(msg);
    } else {
      buffer.push(msg);
    }
  });
  return {
    next(predicate?: (m: Record<string, unknown>) => boolean, timeoutMs = 4000): Promise<Record<string, unknown>> {
      const existingIdx = buffer.findIndex((m) => !predicate || predicate(m));
      if (existingIdx >= 0) {
        return Promise.resolve(buffer.splice(existingIdx, 1)[0]!);
      }
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("WS frame timeout")), timeoutMs);
        waiters.push({
          predicate,
          resolve: (val) => {
            clearTimeout(t);
            resolve(val);
          },
        });
      });
    },
  };
}

test("Two-layer plain-direct relay: Layer-1 admission, Layer-2 device_auth, HTTP/WS/Screen tunnel, and live revocation", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-plain-relay-"));
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(tmpDir, "bunny-data") });
  const hostStore = new MaxminiHostStore(path.join(tmpDir, "host-data"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const hostServer = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    bridge,
    hostStore,
    projector,
    outlet,
    runtimeMode: "contract",
    workspaceRoot: tmpDir,
  });
  const relay = createMaxminiRelayServer({ host: "127.0.0.1", port: 0, role: "primary" });

  const openSockets: WebSocket[] = [];
  let relayAgent: MaxminiRelayAgent | null = null;

  try {
    const [hostAddr, relayAddr] = await Promise.all([hostServer.listen(), relay.listen()]);
    const hostDeviceId = "host-win11-plain";
    const pairingSecret = generatePairingSecretB64Url();

    relayAgent = new MaxminiRelayAgent({
      hostDeviceId,
      hostName: "Maxmini-Win11",
      pairingSecretB64Url: pairingSecret,
      relays: [{ name: "primary", wsOrigin: relayAddr.wsOrigin }],
      localHttpOrigin: hostAddr.origin,
      hostStore,
    });
    hostServer.setRelayAgent(relayAgent);
    await relayAgent.start();

    // 1. Unauthorized scanner without token is rejected at Layer-1
    const unauthWs = new WebSocket(`${relayAddr.wsOrigin}/ws/client/${hostDeviceId}?clientId=scanner&mode=plain`);
    openSockets.push(unauthWs);
    const unauthQ = createWsQueue(unauthWs);
    const rejectFrame = await unauthQ.next();
    assert.equal(rejectFrame.relay, "token_rejected");
    assert.equal(rejectFrame.reason, "missing_token");

    // 2. First-time iOS client connects with pairingSecret -> Layer-2 device_auth issues clientToken
    const clientDeviceId = "ios-iphone17-pro";
    const ws1 = new WebSocket(
      `${relayAddr.wsOrigin}/ws/client/${hostDeviceId}?clientId=${clientDeviceId}&token=${encodeURIComponent(pairingSecret)}&mode=plain`
    );
    openSockets.push(ws1);
    const q1 = createWsQueue(ws1);
    const ready1 = await q1.next((m) => m.relay === "ready");
    assert.equal(ready1.mode, "plain");

    // Unauthenticated HTTP frame before device_auth must be rejected by Layer-2
    ws1.send(JSON.stringify({ kind: "http", rpcId: "early-1", method: "GET", path: "/api/v1/devices" }));
    const earlyErr = await q1.next((m) => m.type === "device_auth_error");
    assert.equal(earlyErr.reason, "unauthenticated");

    // Perform Layer-2 device_auth
    ws1.send(
      JSON.stringify({
        type: "device_auth",
        hostDeviceId,
        clientDeviceId,
        clientName: "Sunny's iPhone",
        authToken: pairingSecret,
        pairingSecret,
      })
    );
    const authOk = await q1.next((m) => m.type === "device_auth_ok");
    const issuedClientToken = String(authOk.issuedClientToken ?? "");
    assert.ok(issuedClientToken.length >= 32, "issuedClientToken must be high-entropy");

    // Verify persisted in host.sqlite and exposed via GET /api/v1/devices
    ws1.send(JSON.stringify({ kind: "http", rpcId: "rpc-dev", method: "GET", path: "/api/v1/devices" }));
    const devResp = await q1.next((m) => m.kind === "http_response" && m.rpcId === "rpc-dev");
    assert.equal(devResp.status, 200);
    const devBody = devResp.body as { devices: Array<{ clientDeviceId: string; clientName: string; status: string }>; activeCount: number };
    assert.equal(devBody.activeCount, 1);
    assert.equal(devBody.devices[0]?.clientDeviceId, clientDeviceId);
    assert.equal(devBody.devices[0]?.clientName, "Sunny's iPhone");

    // Business RPC over the real relay server and host agent, not a JSON-only HTTP fixture.
    let seq = 0;
    const rpc = async (route: string, body?: object, status = 200) => {
      const rpcId = `business-${++seq}`;
      ws1.send(JSON.stringify({kind:'http',rpcId,method:body?'POST':'GET',path:`/api/v1/bunny/${route}`,body}));
      const msg = await q1.next(m=>m.kind==='http_response' && m.rpcId===rpcId);
      assert.equal(msg.status,status,route);
      return msg.body as Record<string,any>;
    };
    const sessionId = bridge.mainSessionId;
    const memory = await rpc('memory',{sessionId,content:'relay note'},201);
    const review = await rpc('memory/review');
    const accepted = await rpc('memory/review',{action:'approve',id:memory.id,baseRevision:review.revision});
    assert.equal((await rpc('memory?sessionId='+sessionId)).entries[0].content,'relay note');
    await rpc('memory/review',{action:'revoke',id:memory.id,baseRevision:accepted.revision});
    assert.deepEqual((await rpc('memory?sessionId='+sessionId)).entries,[]);
    const bytes = Buffer.alloc(220000,0xfe);
    const file = path.join(tmpDir,'payload.bin'); fs.writeFileSync(file,bytes);
    const art = bridge.captureArtifact({sessionId,spaceId:null,name:'payload.bin',path:file,role:'deliverable',size:bytes.length,mimeType:'application/octet-stream',deliveredAtMs:2});
    const item = (await rpc('artifacts?includeRevoked=1')).artifacts[0];
    assert.equal(item.version,art.version);
    const scope = {sessionId,version:art.version};
    const grant = await rpc(`artifacts/${art.id}/grant`,scope,201);
    const link = `artifact-links/${grant.id}?format=chunk&expectedVersion=${art.version}&offset=`;
    const first = Buffer.from((await rpc(link+'0')).data,'base64');
    assert.equal(first.length,192*1024);
    assert.deepEqual(Buffer.concat([first,Buffer.from((await rpc(link+first.length)).data,'base64')]),bytes);
    await rpc(`artifacts/${art.id}/revoke-link`,{...scope,grantId:grant.id});
    await rpc(link+'0',undefined,410);
    await rpc(`artifacts/${art.id}/revoke`,scope);
    await rpc(`artifacts/${art.id}/content?expectedVersion=${art.version}&format=chunk`,undefined,410);
    assert.equal((await rpc('artifacts?includeRevoked=1')).artifacts[0].revoked,true);
    assert.deepEqual((await rpc('artifacts')).artifacts,[]);

    // 3. Plaintext ws_subscribe -> ws_event live forwarding
    ws1.send(JSON.stringify({ kind: "ws_subscribe", stream: "bunny", afterSeq: 0 }));
    await new Promise((r) => setTimeout(r, 60));
    ws1.send(
      JSON.stringify({
        kind: "http",
        rpcId: "rpc-msg",
        method: "POST",
        path: "/api/v1/bunny/sessions/sess-plain/messages",
        headers: { "content-type": "application/json" },
        body: { clientMsgId: "cmsg-plain-1", text: "Hello via plain relay" },
      })
    );
    const msgResp = await q1.next((m) => m.kind === "http_response" && m.rpcId === "rpc-msg");
    assert.equal(msgResp.status, 202);
    const liveEvt = await q1.next((m) => m.kind === "ws_event" && m.stream === "bunny");
    assert.ok(liveEvt.event && typeof liveEvt.event === "object");

    // 4. Plaintext Remote Desktop tunnel: screen_open -> screen_status -> screen_input -> screen_ack -> screen_close
    ws1.send(JSON.stringify({ kind: "screen_open", hostDeviceId, clientDeviceId }));
    const screenStatus = await q1.next((m) => m.kind === "screen_status");
    const statusPayload = screenStatus.payload as { type: string; epochId: number };
    assert.equal(statusPayload.type, "status");
    assert.ok(statusPayload.epochId >= 1);

    ws1.send(
      JSON.stringify({
        kind: "screen_input",
        payload: {
          type: "pointer",
          seq: 1,
          epochId: statusPayload.epochId,
          action: "click",
          x: 0.5,
          y: 0.5,
        },
      })
    );
    const screenAck = await q1.next((m) => m.kind === "screen_ack");
    assert.equal((screenAck.payload as { type: string }).type, "input_ack");
    ws1.send(JSON.stringify({ kind: "screen_close" }));

    // 5. Reconnect with issuedClientToken (no pairingSecret as URL token)
    ws1.close();
    await new Promise((r) => setTimeout(r, 60));

    const ws2 = new WebSocket(
      `${relayAddr.wsOrigin}/ws/client/${hostDeviceId}?clientId=${clientDeviceId}&token=${encodeURIComponent(issuedClientToken)}&mode=plain`
    );
    openSockets.push(ws2);
    const q2 = createWsQueue(ws2);
    await q2.next((m) => m.relay === "ready");
    ws2.send(
      JSON.stringify({
        type: "device_auth",
        hostDeviceId,
        clientDeviceId,
        clientName: "Sunny's iPhone",
        authToken: issuedClientToken,
        pairingSecret,
      })
    );
    const authOk2 = await q2.next((m) => m.type === "device_auth_ok");
    assert.equal(authOk2.issuedClientToken, issuedClientToken);

    // 6. Revoke device via REST POST /api/v1/devices/:id/revoke -> kicks live ws2 & blocks reconnect even with pairingSecret
    const revokeRes = await fetch(`${hostAddr.origin}/api/v1/devices/${encodeURIComponent(clientDeviceId)}/revoke`, {
      method: "POST",
    }).then((r) => r.json()) as { ok: boolean; device: { status: string } };
    assert.equal(revokeRes.ok, true);
    assert.equal(revokeRes.device.status, "revoked");

    const kicked = await q2.next((m) => m.type === "device_auth_error" || m.relay === "token_rejected");
    assert.equal(kicked.reason, "device_revoked");

    // Layer-1 rejects old issuedClientToken
    const ws3 = new WebSocket(
      `${relayAddr.wsOrigin}/ws/client/${hostDeviceId}?clientId=${clientDeviceId}&token=${encodeURIComponent(issuedClientToken)}&mode=plain`
    );
    openSockets.push(ws3);
    const q3 = createWsQueue(ws3);
    const rej3 = await q3.next();
    assert.equal(rej3.relay, "token_rejected");
    assert.equal(rej3.reason, "invalid_token");

    // Even if revoked device passes Layer-1 using pairingSecret, Layer-2 MUST reject device_revoked
    const ws4 = new WebSocket(
      `${relayAddr.wsOrigin}/ws/client/${hostDeviceId}?clientId=${clientDeviceId}&token=${encodeURIComponent(pairingSecret)}&mode=plain`
    );
    openSockets.push(ws4);
    const q4 = createWsQueue(ws4);
    await q4.next((m) => m.relay === "ready");
    ws4.send(
      JSON.stringify({
        type: "device_auth",
        hostDeviceId,
        clientDeviceId,
        clientName: "Sunny's iPhone",
        authToken: pairingSecret,
        pairingSecret,
      })
    );
    const rej4 = await q4.next((m) => m.type === "device_auth_error");
    assert.equal(rej4.reason, "device_revoked");

    // 7. CLI helpers: runDevicesList / runDeviceRevoke and runPair bare-IP deep link (RFC 5737 TEST-NET IP)
    const listCli = runDevicesList({ dataDir: tmpDir });
    assert.equal(listCli.ok, true);
    assert.equal(listCli.revokedCount, 1);
    const pairRes = await runPair({
      dataDir: tmpDir,
      primaryRelayOrigin: "192.0.2.50:18787",
      qr: false,
    });
    assert.equal(pairRes.ok, true);
    const parsedUri = new URL(pairRes.pairingUri.replace("maxmini://", "https://maxmini.local/"));
    assert.equal(parsedUri.searchParams.get("u"), "ws://192.0.2.50:18787");
    assert.equal(parsedUri.searchParams.get("enc"), "0");
    assert.equal(parsedUri.searchParams.get("v"), "1");
    assert.ok(parsedUri.searchParams.get("code"));
    assert.ok(parsedUri.searchParams.get("id"));
    assert.ok(parsedUri.searchParams.get("k"));

    const revMissing = runDeviceRevoke({ dataDir: tmpDir, clientDeviceId: "non-existent" });
    assert.equal(revMissing.ok, false);
  } finally {
    for (const ws of openSockets) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    await relayAgent?.stop();
    await hostServer.close();
    await relay.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI maxmini pair --relay alias populates primaryRelayOrigin and pairingUri", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-cli-relay-"));
  const origWrite = process.stdout.write.bind(process.stdout);
  let captured = "";
  process.stdout.write = ((chunk: string | Uint8Array) => {
    captured += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  try {
    const exitCode = await runCli(["pair", "--relay", "ws://192.0.2.77:18787", "--json", "--data-dir", tmpDir]);
    assert.equal(exitCode, 0);
    const parsed = JSON.parse(captured) as {
      ok: boolean;
      primaryRelayOrigin: string;
      pairingUri: string;
      shortCode: string;
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.primaryRelayOrigin, "ws://192.0.2.77:18787");
    const uri = new URL(parsed.pairingUri.replace("maxmini://", "https://maxmini.local/"));
    assert.equal(uri.searchParams.get("u"), "ws://192.0.2.77:18787");
    assert.equal(uri.searchParams.get("enc"), "0");
    assert.equal(uri.searchParams.get("v"), "1");
    assert.equal(uri.searchParams.get("code"), parsed.shortCode);
  } finally {
    process.stdout.write = origWrite;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
