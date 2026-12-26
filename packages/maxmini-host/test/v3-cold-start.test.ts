import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createLocalRuntimeHostV2, RuntimeOwnerLockError } from "../src/runtime/local-runtime-host-v2.js";

// Actual setup, SQLite, HTTP, event routing and restart. Only the upstream model uses loopback SSE.
test("03/04/12/18/19: V2 single owner, CLI identity, answer after restart and idempotent wake", async t => {
  const base = path.resolve(".tmp");
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "v3-cold-"));
  const seen: string[] = [];
  const llm = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "Answer received" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => llm.listen(0, "127.0.0.1", resolve));
  const endpoint = llm.address();
  assert.ok(endpoint && typeof endpoint !== "string");
  const config = { dataDir: root, workspaceRoot: root, host: "127.0.0.1", port: 0, env: {},
    minimaxHomeDir: path.join(root, "empty"), compatSkillDirs: [], enableCronLoop: false, enableReportSweepLoop: false };
  let host = await createLocalRuntimeHostV2(config);
  t.after(async () => {
    await host.stop();
    llm.closeAllConnections();
    await new Promise<void>(resolve => llm.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const first = await host.start();
  const device = host.setup.deviceId;
  assert.ok(host.hostStore.listPairedDevices().some(d => d.deviceId === device));
  assert.equal(host.hostStore.dbPath, path.join(root, "host-data", "maxmini-host.sqlite"));
  await assert.rejects(createLocalRuntimeHostV2(config), RuntimeOwnerLockError);
  assert.equal((await fetch(first.origin + "/healthz")).status, 200);
  const sessionId = host.bridge.mainSessionId;
  host.harness.updateConfig({ mode: "live", provider: "local-proxy", apiFormat: "openai-chat", model: "local-check",
    baseUrl: `http://127.0.0.1:${endpoint.port}/v1`, allowKeylessLocalBaseUrl: true });
  const ask = (requestId: string, async: boolean) => host.bridge.askQuestionnaire({ requestId, agentName: host.bridge.internalAgentName,
    sessionId, spaceId: null, title: "Choice", async, steps: [{ id: "step", question: "Pick one", selectionMode: "single",
      options: [{ id: "first", label: "First" }, { id: "second", label: "Second" }] }] });
  ask("restart", false);
  await host.stop();
  assert.ok(!fs.existsSync(host.lockPath));
  host = await createLocalRuntimeHostV2(config);
  const { origin } = await host.start();
  assert.equal(host.setup.deviceId, device);
  assert.equal(host.recovery.restoredPendingQuestionnaires, 1);
  const post = (route: string, body: object) => fetch(origin + "/api/v1/bunny/" + route, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const id of ["restart", "asynchronous"]) {
    if (id === "asynchronous") ask(id, true);
    for (let retry = 0; retry < 2; retry++) {
      const res = await post(`questionnaires/${id}/reply`, { sessionId, agentName: host.bridge.internalAgentName,
        answers: [{ stepId: "step", selectedOptionIds: ["first"] }] });
      assert.equal(res.status, 200, await res.text());
    }
    for (let attempt = 0; attempt < 100 && (host.harness.isSessionBusy(sessionId) || host.hostStore.listPendingTurnQueue(sessionId).length); attempt++) await pause(20);
    const rows = host.hostStore.db.prepare("SELECT origin, consumed_at_ms FROM maxmini_turn_queue WHERE client_msg_id=?").all(`answer_${id}`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.origin, "user_answer");
    assert.ok(rows[0]?.consumed_at_ms);
  }
  assert.equal(seen.length, 2);
  assert.match(seen[0]!, /Questionnaire restart/);
  assert.match(seen[1]!, /Questionnaire asynchronous/);
  assert.equal(host.hostStore.listPersistedPendingQuestionnaires().length, 0);
  assert.equal((await post("cron/jobs", { prompt: "bad", cronExpression: "bad" })).status, 400);
  const good = await post("cron/jobs", { prompt: "daily", cronExpression: "0 9 * * *", timezone: "UTC" });
  assert.equal(good.status, 201);
  const due = (await good.json() as { nextRunAtMs: number }).nextRunAtMs;
  assert.equal(new Date(due).toISOString().slice(11, 16), "09:00");
  await host.stop();
  host = await createLocalRuntimeHostV2(config);
  await host.start();
  assert.equal(host.recovery.restoredPendingQuestionnaires, 0);
  assert.equal(host.hostStore.listPendingTurnQueue(sessionId).length, 0);
  assert.equal(seen.length, 2);
});
