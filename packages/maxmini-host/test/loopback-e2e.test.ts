import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import { createMaxminiRelayServer } from "@maxmini/relay";
import {
  MAXMINI_E2E_MARKER,
  MAXMINI_STEWARD_NAME,
  type E2EEncryptedEnvelope,
  type E2EResponderHi,
} from "../../../protocol/types.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiE2EClientHandshake, generatePairingSecretB64Url } from "../src/e2e-crypto.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { MaxminiRelayAgent, buildPairingDeepLink } from "../src/relay-agent.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";

function nextWsJson(ws: WebSocket, predicate?: (msg: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("WS message timeout")), 5000);
    const handler = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (!predicate || predicate(parsed)) {
        clearTimeout(timeout);
        ws.off("message", handler);
        resolve(parsed);
      }
    };
    ws.on("message", handler);
  });
}

test("Full Windows 11 loopback E2E: direct Sunny APIs, approvals, ask_user, workbench events, /ws/screen epochId, and dual-relay __maxmini_e2e__ handshake", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-e2e-"));
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(tmpDir, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(tmpDir, "host"));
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

  const primaryRelay = createMaxminiRelayServer({ host: "127.0.0.1", port: 0, role: "primary" });
  const backupRelay = createMaxminiRelayServer({ host: "127.0.0.1", port: 0, role: "backup" });

  const openClients: WebSocket[] = [];
  let relayAgent: MaxminiRelayAgent | null = null;

  try {
    const [hostAddr, primaryAddr, backupAddr] = await Promise.all([
      hostServer.listen(),
      primaryRelay.listen(),
      backupRelay.listen(),
    ]);

    const deviceId = "win11-host-01";
    const pairingSecret = generatePairingSecretB64Url();

    relayAgent = new MaxminiRelayAgent({
      hostDeviceId: deviceId,
      hostName: "Maxmini-Win11",
      pairingSecretB64Url: pairingSecret,
      relays: [
        { name: "primary", wsOrigin: primaryAddr.wsOrigin },
        { name: "backup", wsOrigin: backupAddr.wsOrigin },
      ],
      localHttpOrigin: hostAddr.origin,
      reconnectBaseMs: 50,
      reconnectMaxMs: 200,
    });
    await relayAgent.start();
    assert.deepEqual(relayAgent.getRelayStatuses(), { primary: "registered", backup: "registered" });

    // Verify pairing deep link format
    const deepLink = buildPairingDeepLink({
      primaryRelayOrigin: primaryAddr.origin,
      backupRelayOrigin: backupAddr.origin,
      hostDeviceId: deviceId,
      pairingSecretB64Url: pairingSecret,
      lanAddress: `${hostAddr.host}:${hostAddr.port}`,
    });
    assert.ok(deepLink.startsWith("maxmini://connect?"));
    const parsedLink = new URL(deepLink.replace("maxmini://", "https://maxmini.local/"));
    assert.equal(parsedLink.searchParams.get("id"), deviceId);
    assert.equal(parsedLink.searchParams.get("u"), primaryAddr.origin);
    assert.equal(parsedLink.searchParams.get("u2"), backupAddr.origin);
    assert.equal(parsedLink.searchParams.get("v"), "1");

    // 1. Direct native Sunny APIs: routes, space creation, bilingual workbench, messages with clientMsgId dedup
    const routesResp = await fetch(`${hostAddr.origin}/api/v1/host/routes`).then((r) => r.json()) as Record<string, unknown>;
    assert.equal(routesResp.stewardName, MAXMINI_STEWARD_NAME);
    assert.equal(routesResp.directChannelPrimary, true);

    const createdSpace = await fetch(`${hostAddr.origin}/api/v1/bunny/spaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Maxmini M1",
        goal: "Verify loopback E2E",
        initialContextMd: "# Maxmini M1\n## 最新进展\n本地联调进行中\n## 推进建议\n验证双中继握手",
      }),
    }).then((r) => r.json()) as { id: string };

    // Subscribe to /ws/bunny/events before triggering streaming events
    const eventsWs = new WebSocket(`${hostAddr.wsOrigin}/ws/bunny/events`);
    openClients.push(eventsWs);
    await new Promise<void>((resolve) => eventsWs.once("open", () => resolve()));

    const receivedEvents: Array<Record<string, unknown>> = [];
    eventsWs.on("message", (raw) => receivedEvents.push(JSON.parse(raw.toString("utf8"))));

    // Send user message directly to Sunny (with idempotency retry test)
    const msg1 = await fetch(`${hostAddr.origin}/api/v1/bunny/sessions/${bridge.mainSessionId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientMsgId: "cid-1", text: "Sunny，汇报当前进度", spaceId: createdSpace.id }),
    }).then((r) => r.json()) as { accepted: boolean; deduplicated: boolean; turnId: string };
    assert.equal(msg1.accepted, true);
    assert.equal(msg1.deduplicated, false);

    const msg1Dup = await fetch(`${hostAddr.origin}/api/v1/bunny/sessions/${bridge.mainSessionId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientMsgId: "cid-1", text: "Sunny，汇报当前进度", spaceId: createdSpace.id }),
    }).then((r) => r.json()) as { deduplicated: boolean; turnId: string };
    assert.equal(msg1Dup.deduplicated, true);
    assert.equal(msg1Dup.turnId, msg1.turnId);

    // Stream delta + mid-turn send_to_user + permission approval + ask_user questionnaire
    await outlet.onTurnStarted(bridge.mainSessionId, msg1.turnId);
    hostServer.publishMessageDelta(bridge.mainSessionId, msg1.turnId, "正在整理进度...");
    await outlet.onSendToUserBoundary({
      sessionId: bridge.mainSessionId,
      turnId: msg1.turnId,
      toolCallId: "tc-live-1",
      messages: ["M1 宿主机与双中继已就绪。"],
      endTurn: true,
    });

    // Permission request + fingerprint coalescing reply
    const perm1 = bridge.askPermission({
      requestId: "perm-1",
      sessionId: bridge.mainSessionId,
      spaceId: createdSpace.id,
      fingerprint: "fp-git-status",
      toolName: "bash",
      summary: "Run git status",
      riskLevel: "low",
    });
    bridge.askPermission({
      requestId: "perm-2",
      sessionId: bridge.mainSessionId,
      spaceId: createdSpace.id,
      fingerprint: "fp-git-status",
      toolName: "bash",
      summary: "Run git status",
      riskLevel: "low",
    });
    const permRes = await fetch(`${hostAddr.origin}/api/v1/bunny/permissions/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestIds: [perm1.requestId], decision: "allowOnce", idempotencyKey: "ik-1" }),
    }).then((r) => r.json()) as { resolvedIds: string[]; decision: string };
    // P1 strict rule: allowOnce consumes ONLY perm-1; perm-2 stays pending until explicitly decided
    assert.deepEqual(permRes.resolvedIds, [perm1.requestId]);
    assert.equal(bridge.listPendingPermissions().length, 1);
    const perm2Res = await fetch(`${hostAddr.origin}/api/v1/bunny/permissions/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestIds: ["perm-2"], decision: "allowAlways" }),
    }).then((r) => r.json()) as { resolvedIds: string[]; decision: string };
    assert.deepEqual(perm2Res.resolvedIds, ["perm-2"]);
    assert.equal(bridge.listPendingPermissions().length, 0);

    // Interactive ask_user questionnaire + native reply
    bridge.askQuestionnaire({
      requestId: "ask-1",
      agentName: "bunny",
      sessionId: bridge.mainSessionId,
      spaceId: createdSpace.id,
      title: "Confirm M2 target",
      steps: [
        {
          id: "step-1",
          question: "Start M2 with single App ID SideStore scheme?",
          selectionMode: "single",
          options: [{ id: "yes", label: "Yes", recommended: true }, { id: "no", label: "No" }],
        },
      ],
    });
    const qReply = await fetch(`${hostAddr.origin}/api/v1/bunny/questionnaires/ask-1/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentName: "bunny", answers: [{ stepId: "step-1", selectedOptionIds: ["yes"] }] }),
    }).then((r) => r.json()) as { ok: boolean };
    assert.equal(qReply.ok, true);
    assert.equal(bridge.getQuestionnaireAnswer("ask-1")?.answers[0]?.selectedOptionIds[0], "yes");

    await new Promise((r) => setTimeout(r, 40));
    const eventTypes = new Set(receivedEvents.map((e) => e.type));
    assert.ok(eventTypes.has("bunny.typing"));
    assert.ok(eventTypes.has("bunny.message.delta"));
    assert.ok(eventTypes.has("bunny.message.committed"));
    assert.ok(eventTypes.has("bunny.permission.ask"));
    assert.ok(eventTypes.has("bunny.permission.resolved"));
    assert.ok(eventTypes.has("bunny.questionnaire.ask"));
    assert.ok(eventTypes.has("bunny.questionnaire.state"));

    // Verify reconnect replay via ?afterSeq=
    const replayWs = new WebSocket(`${hostAddr.wsOrigin}/ws/bunny/events?afterSeq=1`);
    openClients.push(replayWs);
    const replayed = await nextWsJson(replayWs);
    assert.ok(Number(replayed.seq) >= 2);

    // 2. Verify /ws/screen epochId geometry guard
    const screenWs = new WebSocket(`${hostAddr.wsOrigin}/ws/screen`);
    openClients.push(screenWs);
    const initialStatus = await nextWsJson(screenWs, (m) => m.type === "status");
    assert.equal(initialStatus.epochId, 1);
    screenWs.send(JSON.stringify({ type: "pointer", seq: 1, epochId: 1, action: "click", x: 0.5, y: 0.5 }));
    const okAck = await nextWsJson(screenWs, (m) => m.type === "input_ack" && m.seq === 1);
    assert.equal(okAck.dropped, undefined);

    // Bump epoch -> stale epochId=1 click MUST be dropped with epoch_mismatch
    hostServer.bumpScreenEpoch({ target: { kind: "window", id: 4812, appName: "Editor", title: "Maxmini" } });
    await nextWsJson(screenWs, (m) => m.type === "status" && m.epochId === 2);
    screenWs.send(JSON.stringify({ type: "pointer", seq: 2, epochId: 1, action: "click", x: 0.5, y: 0.5 }));
    const dropAck = await nextWsJson(screenWs, (m) => m.type === "input_ack" && m.seq === 2);
    assert.equal(dropAck.dropped, "epoch_mismatch");
    assert.equal(dropAck.currentEpochId, 2);

    // 3. Real __maxmini_e2e__ handshake & encrypted RPC over primary AND backup relays
    async function runE2EOverRelay(relayWsOrigin: string) {
      const clientWs = new WebSocket(`${relayWsOrigin}/ws/client/${deviceId}?clientId=ios-test-1&token=${encodeURIComponent(pairingSecret)}&mode=e2e`);
      openClients.push(clientWs);
      const ready = await nextWsJson(clientWs, (m) => m.relay === "ready");
      assert.equal(ready.hostOnline, true);

      const hs = new MaxminiE2EClientHandshake(deviceId, pairingSecret);
      clientWs.send(JSON.stringify(hs.createInitiatorHi()));
      const respHi = (await nextWsJson(clientWs, (m) => m.marker === MAXMINI_E2E_MARKER && m.type === "hi")) as unknown as E2EResponderHi;
      assert.equal(respHi.stewardName, "Sunny");

      const { okFrame, channel } = hs.acceptResponderHi(respHi);
      clientWs.send(JSON.stringify(okFrame));

      // Send encrypted GET /api/v1/bunny/bootstrap through zero-knowledge relay
      const reqEnv = channel.encrypt(
        JSON.stringify({ rpcId: "rpc-1", kind: "http", method: "GET", path: "/api/v1/bunny/bootstrap" })
      );
      clientWs.send(JSON.stringify(reqEnv));

      const encResp = (await nextWsJson(clientWs, (m) => m.marker === MAXMINI_E2E_MARKER && m.type === "data")) as unknown as E2EEncryptedEnvelope;
      const decrypted = JSON.parse(channel.decrypt(encResp).toString("utf8")) as {
        rpcId: string;
        status: number;
        body: { stewardName: string; workbench: { inProgressSpaces: Array<{ latestProgress: string }> } };
      };
      assert.equal(decrypted.rpcId, "rpc-1");
      assert.equal(decrypted.status, 200);
      assert.equal(decrypted.body.stewardName, "Sunny");
      assert.equal(decrypted.body.workbench.inProgressSpaces[0]?.latestProgress, "本地联调进行中");

      // Replay of same AEAD envelope must be rejected
      assert.throws(() => channel.decrypt(encResp), /Replay or out-of-order nonce rejected/);
      clientWs.close();
    }

    await runE2EOverRelay(primaryAddr.wsOrigin);
    await runE2EOverRelay(backupAddr.wsOrigin);

    // 4. Verify wrong pairing secret is rejected during __maxmini_e2e__ handshake
    const badWs = new WebSocket(`${primaryAddr.wsOrigin}/ws/client/${deviceId}?clientId=ios-bad&token=${encodeURIComponent(pairingSecret)}&mode=e2e`);
    openClients.push(badWs);
    await nextWsJson(badWs, (m) => m.relay === "ready");
    const badHs = new MaxminiE2EClientHandshake(deviceId, generatePairingSecretB64Url());
    badWs.send(JSON.stringify(badHs.createInitiatorHi()));
    const badRespHi = (await nextWsJson(badWs, (m) => m.marker === MAXMINI_E2E_MARKER && m.type === "hi")) as unknown as E2EResponderHi;
    assert.throws(() => badHs.acceptResponderHi(badRespHi), /Responder confirmation MAC mismatch/);
    badWs.close();
  } finally {
    for (const ws of openClients) {
      try { ws.close(); } catch { /* ignore */ }
    }
    await relayAgent?.stop();
    await hostServer.close();
    await primaryRelay.close();
    await backupRelay.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
