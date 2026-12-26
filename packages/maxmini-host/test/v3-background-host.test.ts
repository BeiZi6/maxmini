import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createLocalRuntimeHostV2, type LocalRuntimeHostV2 } from "../src/runtime/local-runtime-host-v2.js";

interface Wire {
  model: string;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
}
function reply(res: http.ServerResponse, text: string, tool?: Record<string, unknown>, toolName = 'task_manage') {
  const delta = tool ? { tool_calls: [{ index: 0, id: `call_${text}`, function: { name: toolName, arguments: JSON.stringify(tool) } }] } : { content: text };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: tool ? "tool_calls" : "stop" }], usage: { prompt_tokens: 6, completion_tokens: 3, total_tokens: 9 } })}\n\ndata: [DONE]\n\n`);
}
async function until(predicate: () => boolean, why: string) {
  for (let i = 0; i < 300; ++i) { if (predicate()) return; await delay(15); }
  assert.fail(why);
}
async function fixture(t: TestContext, serve: (body: Wire, res: http.ServerResponse) => void, originReceipts?: import("../src/runtime/local-runtime-host-v2.js").LocalRuntimeHostV2Options["originReceipts"], autoVerify=true, verdictGate=false) {
  const base = path.resolve(".tmp");
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "sub-host-"));
  const llm = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    serve(JSON.parse(raw), res);
  });
  await new Promise<void>(resolve => llm.listen(0, "127.0.0.1", resolve));
  const addr = llm.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;
  const config = { originReceipts, dataDir: root, workspaceRoot: path.join(root, "work"), host: "127.0.0.1", port: 0, env: {...(autoVerify?{SUNNY_GOAL_VERIFICATION:'subagent'}:{}),...(verdictGate?{SUNNY_ASSIGNMENT_VERDICT_GATE:'1'}:{})},
    minimaxHomeDir: path.join(root, "empty"), compatSkillDirs: [], enableCronLoop: false, enableReportSweepLoop: false };
  fs.mkdirSync(config.workspaceRoot);
  let host: LocalRuntimeHostV2;
  async function start() {
    host = await createLocalRuntimeHostV2(config);
    return (await host.start()).origin;
  }
  function configure() {
    host.harness.updateConfig({ mode: "live", provider: "local-proxy", apiFormat: "openai-chat", model: "parent", baseUrl, allowKeylessLocalBaseUrl: true });
  }
  t.after(async () => {
    await host?.stop();
    llm.closeAllConnections();
    await new Promise<void>(resolve => llm.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  return { start, configure, root, baseUrl, get host() { return host; } };
}

for (const mode of ["steer", "tokens", "steps", "stop"] as const) {
  test(`05/12/13: HTTP → task_manage → bounded child → owner wake (${mode})`, async t => {
    const children: Wire[] = [];
    const feedback: string[] = [];
    let held: http.ServerResponse | undefined;
    let parentTurns = 0;
    let closed = false;
    let woke = 0;
    const f = await fixture(t, (body, res) => {
      if (body.model === "busy") { res.writeHead(429); res.end(); return; }
      const last = body.messages.at(-1)!;
      if (body.model === "worker") {
        children.push(body);
        if (mode === "tokens" || children.length > 1) return reply(res, "result");
        held = res;
        res.on("close", () => { closed = true; });
        return;
      }
      if (JSON.stringify(last.content).includes("Background task sub_")) { woke++; return reply(res, "owner acknowledged"); }
      if (parentTurns++ === 0) return reply(res, "start", { action: "spawn", title: "read", objective: "look at the workspace",
        max_steps: mode === "steps" ? 1 : 5, max_tokens: mode === "tokens" ? 4 : 100 });
      const tool = JSON.stringify(last.content);
      feedback.push(tool);
      const id = tool.match(/sub_[a-z0-9]+/)?.[0] ?? f.host.subagentManager.listTasks()[0]?.taskId;
      if (mode === "stop" && parentTurns === 2) {
        void until(() => !!held, "no in-flight request").then(() => reply(res, "cancel", { action: "stop", task_id: id }));
        return;
      }
      if ((mode === "steer" || mode === "steps") && parentTurns < 4) {
        void until(() => !!held, "child did not start").then(() => reply(res, `add${parentTurns}`, {
          action: "append", task_id: id, text: "only-once", request_id: "append-1",
        }));
        return;
      }
      if (held && mode !== "stop") reply(held, "first");
      reply(res, "parent ready");
    });
    const origin = await f.start();
    const host = f.host;
    const owner = host.bridge.mainSessionId;
    host.bridge.addWorkingState("constraint", "owner ledger");
    host.bridge.addWorkingState("open_question", "parent-only question");
    f.configure();
    host.modelCatalog.upsertProvider({ id: "pool", name: "Local", protocol: "openai-chat", baseUrl: f.baseUrl,
      authMode: "loopback-none", enabledModels: ["parent", "worker", "busy"] });
    host.modelCatalog.saveRoutingGroup({ id: "workers", name: "Workers", source: "local", disabledMembers: [], routing: "order",
      affinity: "off", defaultEffort: "auto", sinkOnRateLimit: true, members: ["pool/busy", "pool/worker"] });
    host.modelCatalog.updateRoleBindings({ primary: "pool/parent", subtask: mode === "steer" ? "group/workers" : "pool/worker" });
    const req = await fetch(`${origin}/api/v1/bunny/sessions/${owner}/messages`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientMsgId: "start", text: "run research" }) });
    assert.equal(req.status, 202);
    await until(() => woke > 0 && !host.harness.isSessionBusy(owner), "no completed owner turn");
    assert.equal(woke, 1);
    const tasks = host.subagentManager.listTasks(owner);
    assert.equal(tasks.length, 1);
    const task = tasks[0]!;
    assert.equal(task.status, mode === "steer" ? "completed" : mode === "stop" ? "stopped" : "budget_exceeded", task.error ?? "unexpected state");
    assert.match(JSON.stringify(children[0]?.messages), /owner ledger/);
    assert.doesNotMatch(JSON.stringify(children[0]?.messages), /parent-only question/);
    assert.deepEqual(children[0]?.tools?.map(tool => tool.function.name).sort(), ["read_file", "search_files"]);
    if (mode === "steer") {
      assert.equal(host.modelCatalog.isMemberCoolingDown("pool/busy"), true);
      assert.deepEqual(children[1]?.messages.filter(m => m.content === "only-once").map(m => m.role), ["user"]);
      assert.match(feedback[1]!, /steered/);
      assert.match(feedback[2]!, /duplicate/);
      assert.equal(task.outputChunks.join(""), "firstresult");
      assert.equal(task.tokensUsed, 18);
      assert.equal(host.subagentManager.appendToTask(task.taskId, owner, "retry", "append-1").status, "duplicate");
    } else assert.equal(children.length, 1);
    if (mode === "tokens") assert.equal(task.tokensUsed, 9);
    if (mode === "stop") await until(() => closed, "stop failed to cancel child transport");
    assert.equal(host.hostStore.hasBackgroundReceipt(owner, `background_${task.taskId}`), true);
    assert.equal(host.hostStore.listPendingTurnQueue(owner).length, 0);
  });
}

test("12/13/19: exit after durable finish, before notification; start unconfigured, deliver both results once after binding", async t => {
  const wakes: string[] = [];
  const f = await fixture(t, (body, res) => {
    wakes.push(String(body.messages.at(-1)?.content));
    reply(res, "owner acknowledged");
  });
  const moduleUrl = new URL("../src/runtime/background-subagent.js", import.meta.url).href;
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { BackgroundSubagentManager } from ${JSON.stringify(moduleUrl)};
    import fs from 'node:fs';
    const manager = new BackgroundSubagentManager({ dataDir: process.cwd(), onComplete: () => process.exit(0) });
    for (const title of ['running', 'finished']) manager.spawnSubagent({ ownerSessionId: 'mvs_sunny_root', title, runFn: async ctx => {
      fs.appendFileSync('invocations.txt', title + '\\n');
      if (title === 'running') return new Promise(() => {});
      return { ok: true, summary: 'durable-result' };
    }});
  `], { cwd: f.root, windowsHide: true, stdio: "pipe" });
  await f.start();
  const owner = f.host.bridge.mainSessionId;
  assert.equal(f.host.subagentManager.interruptedTasksMarked, 1);
  const records = f.host.subagentManager.listTasks(owner);
  assert.deepEqual(records.map(r => r.status).sort(), ["completed", "failed"]);
  assert.equal(records.find(r => r.status === "failed")?.error, "interrupted_by_host_restart");
  assert.deepEqual(records.find(r => r.status === "completed")?.outputChunks, ["durable-result"]);
  assert.equal(f.host.hostStore.listPendingTurnQueue(owner).length, 2);
  assert.equal(wakes.length, 0);
  await f.host.stop();
  await f.start();
  assert.equal(f.host.hostStore.listPendingTurnQueue(owner).length, 2);
  f.configure();
  await until(() => wakes.length >= 2 && !f.host.harness.isSessionBusy(owner), "pending owner notifications not delivered");
  for (const task of records) {
    assert.equal(wakes.filter(w => w.includes(`${task.taskId} ${task.status}`)).length, 1);
    const rows = f.host.hostStore.db.prepare("SELECT consumed_at_ms FROM maxmini_turn_queue WHERE client_msg_id=? AND session_id=?").all(`background_${task.taskId}`, owner);
    assert.equal(rows.length, 1);
    assert.ok(rows[0]?.consumed_at_ms);
  }
  await f.host.stop();
  await f.start();
  assert.equal(f.host.subagentManager.interruptedTasksMarked, 0);
  assert.equal(f.host.hostStore.listPendingTurnQueue(owner).length, 0);
  assert.equal(f.host.hostStore.listPersistedMessages(owner).filter(m => m.markdown === "owner acknowledged").length, 2);
  assert.equal(wakes.length, 2);
  assert.equal(fs.readFileSync(path.join(f.root, "invocations.txt"), "utf8"), "running\nfinished\n");
});

test("12/13/19: a 503 before any output is not delivery; restart retries the owner wake, never the child", async t => {
  let attempts = 0;
  const f = await fixture(t, (_body, res) => {
    if (!attempts++) { res.writeHead(503); res.end(); return; }
    reply(res, "retry received");
  });
  await f.start();
  f.configure();
  const owner = f.host.bridge.mainSessionId;
  let runs = 0;
  const child = f.host.subagentManager.spawnSubagent({ ownerSessionId: owner, title: "finish", runFn: async () => {
    runs++;
    return { ok: true, summary: "result" };
  }});
  assert.ok(child.ok);
  await until(() => attempts === 1 && !f.host.harness.isSessionBusy(owner), "no initial delivery attempt");
  const pending = f.host.hostStore.listPendingTurnQueue(owner);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.claimedBy, null);
  await f.host.stop();
  await f.start();
  await until(() => attempts === 2 && !f.host.harness.isSessionBusy(owner), "no retry");
  assert.equal(f.host.hostStore.listPendingTurnQueue(owner).length, 0);
  assert.equal(runs, 1);
  assert.equal(f.host.hostStore.listPersistedMessages(owner).filter(m => m.markdown === "retry received").length, 1);
  const history = f.host.hostStore.readSessionHistory<{role: string; content: unknown}>(owner)!;
  assert.equal(history.filter(m => m.role === "user" && String(m.content).includes(child.task.taskId)).length, 1);
});

async function send(origin: string, owner: string, text: string, route = "messages", params: object = {}) {
  return fetch(`${origin}/api/v1/bunny/sessions/${owner}/${route}`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientMsgId: text, text, ...params }) });
}

test("06/15: restart repairs history before the first request and projects only today's bounded ledger", async t => {
  const requests: Wire[] = [];
  const f = await fixture(t, (body,res) => { requests.push(body); reply(res, "fresh answer"); });
  await f.start();
  f.configure();
  const sid = f.host.bridge.mainSessionId;
  const rows = Array.from({length: 62}, (_, i) => {
    const id = `source-${i}`;
    f.host.hostStore.savePersistedMessage({ id, sessionId: sid, turnId: id, role: "user", markdown: id, createdAtMs: i });
    return { role: "user" as const, content: id, messageId: id, timestamp: i };
  });
  f.host.bridge.addWorkingState("constraint", "superseded-constraint", "old");
  const { compactSessionHistoryIfNeeded } = await import("../src/runtime/history-compaction.js");
  const compact = await compactSessionHistoryIfNeeded({ sessionId: sid, messages: rows, bridge: f.host.bridge, hostStore: f.host.hostStore,
    cwd: f.root, model: "parent", permissionMode: "default" });
  f.host.hostStore.commitSessionHistory(sid, "old-turn", [...compact.messages,
    { role: "toolResult", toolCallId: "x", toolName: "read_file", content: [{type:"text", text:"orphan-data"}], isError: false, timestamp: 63 }]);
  f.host.bridge.supersedeWorkingState("old", "current-constraint");
  f.host.bridge.addWorkingState("open_question", "oversize-question" + "长".repeat(2600));
  await f.host.stop();
  const origin = await f.start();
  assert.equal((await send(origin, sid, "continue" )).status, 202);
  await until(() => requests.length > 0 && !f.host.harness.isSessionBusy(sid), "no request after restart");
  const sent = JSON.stringify(requests[0]!.messages);
  assert.ok(!/orphan-data|superseded-constraint|oversize-question/.test(sent), "stale ledger, unbounded question or orphan leaked to first request");
  assert.equal(sent.split("current-constraint").length, 2);
  assert.equal(sent.split("Session Compaction Summary").length, 2);
  const persisted = f.host.hostStore.listPersistedMessages(sid).slice(-2);
  const history = f.host.hostStore.readSessionHistory<{messageId?:string}>(sid)!;
  assert.deepEqual(history.slice(-2).map(m => m.messageId), persisted.map(m => m.id));
});

test("06: fork rejects unknown boundaries and preserves complete tool pairs only through the chosen display answer", async t => {
  const requests: Wire[] = [];
  const f = await fixture(t, (body,res) => {
    requests.push(body);
    if (requests.length === 1) reply(res, "only", { action: "list" });
    else reply(res, "stored answer");
  });
  let origin = await f.start();
  f.configure();
  const sid = f.host.bridge.mainSessionId;
  assert.equal((await send(origin, sid, "use a tool")).status, 202);
  await until(() => requests.length >= 2 && !f.host.harness.isSessionBusy(sid), "no tool answer");
  const boundary = f.host.hostStore.listPersistedMessages(sid).at(-1)!;
  assert.equal(boundary.role, "assistant");
  assert.equal((await send(origin, sid, "later-private")).status, 202);
  await until(() => requests.length >= 3 && !f.host.harness.isSessionBusy(sid), "no second answer");
  assert.equal((await send(origin, sid, "bad", "fork", { upToMessageId: "not-a-message" })).status, 400);
  const timeline = await (await fetch(`${origin}/api/v1/bunny/sessions/${sid}/messages`)).json() as { messages:{id:string}[] };
  assert.ok(timeline.messages.some(m => m.id === boundary.id), "display must use durable answer id");
  const fork = await send(origin, sid, "ok", "fork", { upToMessageId: boundary.id });
  assert.equal(fork.status, 201);
  const {sessionId, inheritedPermissions} = await fork.json() as {sessionId:string; inheritedPermissions:boolean};
  assert.equal(inheritedPermissions, false);
  await f.host.stop();
  origin = await f.start();
  assert.equal((await send(origin, sessionId, "only fork")).status, 202);
  await until(() => requests.length >= 4 && !f.host.harness.isSessionBusy(sessionId), "no fork answer");
  assert.ok(requests.at(-1)!.messages.some(m => m.role === "tool"));
  assert.doesNotMatch(JSON.stringify(requests.at(-1)!.messages), /later-private/);
  assert.equal(f.host.hostStore.listPersistedMessages(sessionId).length, 4);
});

test("06/15: compressed source IDs survive restart and a fork through an attachment excludes later data", async t => {
  const requests: Wire[] = [];
  const f = await fixture(t, (body,res) => { requests.push(body); reply(res, "answer"); });
  let origin = await f.start();
  f.configure();
  const sid = f.host.bridge.mainSessionId;
  const upload = await fetch(`${origin}/api/v1/bunny/attachments`, {method:"POST", headers:{"content-type":"text/plain", "x-filename":"memo.txt"}, body:"ATTACHED-MEMO"});
  assert.equal(upload.status, 201);
  const {attachmentId} = await upload.json() as {attachmentId:string};
  for (let i=0;i<31;i++) {
    assert.equal((await send(origin, sid, `p-${i}`, "messages", i ? {} : {attachments:[{attachmentId}]})).status, 202);
    await until(() => requests.length > i && !f.host.harness.isSessionBusy(sid), "no answer");
  }
  const display = f.host.hostStore.listPersistedMessages(sid);
  const checkpoint = f.host.hostStore.getHostConfigValue<import("../src/runtime/history-compaction.js").CompactionRecord>(`compaction.latest.${sid}`)!;
  assert.equal(checkpoint.coveredMessageIds!.length, checkpoint.coveredMessageCount);
  assert.deepEqual(checkpoint.coveredMessageIds, display.slice(0,checkpoint.coveredMessageCount).map(m=>m.id));
  await f.host.stop();
  origin = await f.start();
  const apply = (id:string, ids:string[]) => f.host.bridge.applyWorkingStateDelta({batchId:checkpoint.batchId, sessionId:sid,
    coveredMessageIds:ids, baseRevision:checkpoint.baseRevision!, operations:[{op:"add",kind:"constraint",text:"from assistant",sourceMessageId:id}]});
  const later = display.at(-1)!.id;
  assert.throws(() => apply(later,[later]), /source_out_of_range/);
  assert.equal(apply(display[1]!.id,checkpoint.coveredMessageIds!).written, 1);
  assert.equal(apply(display[1]!.id,checkpoint.coveredMessageIds!).replayed, 1);
  const fork = await send(origin,sid,"early","fork",{upToMessageId:display[0]!.id});
  assert.equal(fork.status,201);
  const {sessionId} = await fork.json() as {sessionId:string};
  assert.equal((await send(origin,sessionId,"branch")).status,202);
  await until(() => requests.length > 31 && !f.host.harness.isSessionBusy(sessionId), "no fork");
  const body = JSON.stringify(requests.at(-1)!.messages);
  assert.match(body,/ATTACHED-MEMO/);
  assert.doesNotMatch(body,/p-30|Session Compaction Summary/);
});

test("19: reconnect beyond 4096 events requires a snapshot; continue from that cursor and reject a stale epoch", async t => {
  const f = await fixture(t, (_,res)=>reply(res,"unused"));
  let origin = await f.start();
  const sid = f.host.bridge.mainSessionId;
  const next = async (afterSeq:number, epoch:string) => {
    const { default: WebSocket } = await import("ws");
    const ws = new WebSocket(`${origin.replace('http:', 'ws:')}/ws/bunny/events?afterSeq=${afterSeq}&serverEpoch=${epoch}`);
    try { return await new Promise<{type:string;seq:number;payload:{serverEpoch:string}}>((resolve,reject)=>{
      ws.once("message", raw=>resolve(JSON.parse(raw.toString()))); ws.once("error", reject);
    }); } finally { ws.close(); }
  };
  const snapshot = async () => (await (await fetch(`${origin}/api/v1/bunny/bootstrap`)).json()) as {serverEpoch:string;cursorSeq:number};
  const before = await snapshot();
  assert.ok(before.serverEpoch);
  for (let i=0;i<4097;i++) f.host.server.publishMessageDelta(sid,"test",String(i));
  const expired = await next(before.cursorSeq,before.serverEpoch);
  assert.equal(expired.type,"bunny.seq_expired");
  assert.equal(expired.payload.serverEpoch,before.serverEpoch);
  const current = await snapshot();
  f.host.server.publishMessageDelta(sid,"test","resumed");
  assert.equal((await next(current.cursorSeq,current.serverEpoch)).seq,current.cursorSeq+1);
  await f.host.stop(); origin=await f.start();
  assert.equal((await next(0,current.serverEpoch)).type,"bunny.seq_expired");
});

test("09/12: report 503 before output must stay pending, retry on restart without rerunning the worker", async t => {
  let calls=0, runs=0;
  const f=await fixture(t,(_,res)=>{
    if (!calls++) { res.writeHead(503); res.end(); return; }
    reply(res,"report received");
  });
  await f.start();
  f.configure();
  const sid=f.host.bridge.mainSessionId;
  f.host.orchestrator.setReviewer(async()=>({verdict:"partial", revision:1, source:"verifier", evidence:[]}));
  const {sessionId}=f.host.orchestrator.dispatchAsync({assignerSessionId:sid, spaceId:null, title:"report", objective:"read", reportBack:true,
    runFn:async()=>{ runs++; return {finalText:"report value"}; }});
  await until(()=>calls===1 && !f.host.harness.isSessionBusy(sid),"report not attempted");
  assert.equal(f.host.orchestrator.getAssignmentFacts(sessionId)?.report?.delivered,false);
  await f.host.stop(); await f.start();
  await until(()=>calls===2 && !f.host.harness.isSessionBusy(sid),"receipt not retried");
  assert.equal(f.host.orchestrator.getAssignmentFacts(sessionId)?.report?.delivered,true);
  assert.equal(runs,1);
  await f.host.stop(); await f.start();
  assert.equal(calls,2);
  assert.equal(f.host.hostStore.listPersistedMessages(sid).filter(m=>m.markdown==="report received").length,1);
});

test("12: unconfigured background notification cannot hide interactive setup guidance", async t => {
  const f=await fixture(t,(_,res)=>reply(res,"configured"));
  const origin=await f.start();
  const sid=f.host.bridge.mainSessionId;
  f.host.harness.admitQueuedTurn({sessionId:sid,origin:"background_task",text:"pending",turnId:"pending",clientMsgId:"background_sub_test"});
  const result=await send(origin,sid,"manual");
  const payload=await result.json() as {runtimeStatus:string};
  assert.equal(payload.runtimeStatus,"not_configured");
  assert.deepEqual(f.host.hostStore.listPendingTurnQueue(sid).map(m=>m.origin),["background_task"]);
});

test("12: seven wake sources arriving together keep provenance and exactly one durable consumption each", async t => {
  const sent:Wire[]=[];
  const f=await fixture(t,(body,res)=>{sent.push(body);reply(res,"received");});
  await f.start(); f.configure();
  const sessionId=f.host.bridge.mainSessionId;
  const origins=["user","user_answer","task_report","cron","self_reminder","background_task","peer"] as const;
  const queue=()=>origins.map(origin=>f.host.harness.admitQueuedTurn({sessionId,origin,mode:"next_turn",turnId:`t_${origin}`,clientMsgId:`w_${origin}`,text:`body-${origin}`}));
  assert.deepEqual(queue().map(r=>r.steerOutcome),["merged",...Array(6).fill("waited")]);
  queue();
  await until(()=>sent.length>0 && !f.host.harness.isSessionBusy(sessionId),"wake lost");
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0]!.messages.slice(-7).map(m=>m.content),origins.map(o=>`body-${o}`));
  assert.ok(String(sent[0]!.messages[0]?.content).includes(`Wake reason: ${origins.join(' ')}`));
  assert.deepEqual(queue().map(r=>r.steerOutcome),Array(7).fill("turn_ended"));
  assert.equal(f.host.hostStore.listPendingTurnQueue(sessionId).length,0);
});

test("09/12: empty HTTP 200 report response before output must stay pending, retry on restart without rerunning the worker", async t => {
  let calls=0, runs=0;
  const f=await fixture(t,(_,res)=>{
    if (!calls++) { reply(res, ""); return; }
    reply(res,"report received");
  });
  await f.start();
  f.configure();
  const sid=f.host.bridge.mainSessionId;
  f.host.orchestrator.setReviewer(async()=>({verdict:"partial", revision:1, source:"verifier", evidence:[]}));
  const {sessionId}=f.host.orchestrator.dispatchAsync({assignerSessionId:sid, spaceId:null, title:"report", objective:"read", reportBack:true,
    runFn:async()=>{ runs++; return {finalText:"report value"}; }});
  await until(()=>calls===1 && !f.host.harness.isSessionBusy(sid),"report not attempted");
  assert.equal(f.host.orchestrator.getAssignmentFacts(sessionId)?.report?.delivered,false);
  await f.host.stop(); await f.start();
  await until(()=>calls===2 && !f.host.harness.isSessionBusy(sid),"receipt not retried");
  assert.equal(f.host.orchestrator.getAssignmentFacts(sessionId)?.report?.delivered,true);
  assert.equal(runs,1);
  await f.host.stop(); await f.start();
  assert.equal(calls,2);
  assert.equal(f.host.hostStore.listPersistedMessages(sid).filter(m=>m.markdown==="report received").length,1);
});

test('12: preemption resends the same root turn with both steers, no duplicated user inputs', async t=>{
  const calls: Wire[]=[];
  const f=await fixture(t,(body,res)=>{ calls.push(body); if(calls.length>1) reply(res,'done'); });
  await f.start();f.configure();
  const sessionId=f.host.bridge.mainSessionId;
  const send=(id:string)=>f.host.harness.admitQueuedTurn({sessionId,text:id,clientMsgId:id,turnId:id});
  const first=send('start');
  await until(()=>calls.length===1,'first request');
  assert.equal(send('edit1').steerOutcome,'preempted');
  assert.equal(send('edit2').steerOutcome,'merged');
  await first.receipt.completion;
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1]!.messages.slice(-3).map(m=>m.content),['start','edit1','edit2']);
  assert.equal(f.host.hostStore.listPendingTurnQueue(sessionId).length,0);
  assert.equal(f.host.hostStore.listPersistedMessages(sessionId).at(-1)?.turnId,'start');
});

test('09: queued report sweeps do not exhaust the six delivery attempts',async t=>{
  let held:http.ServerResponse|undefined;
  const f=await fixture(t,(_,res)=>{held=res});
  await f.start();f.configure();
  const sid=f.host.bridge.mainSessionId;
  const orch=f.host.orchestrator;
  orch.setReviewer(async()=>({verdict:'partial',revision:1,source:'verifier',evidence:[]}));
  const {sessionId}=orch.dispatchAsync({assignerSessionId:sid,spaceId:null,title:'queued',objective:'report',reportBack:true,runFn:async()=>({finalText:'ready'})});
  await until(()=>!!held,'report missing');
  let calls=0;
  for(let i=0;i<8;i++) orch.sweepReports(()=>{calls++;return false});
  assert.equal(calls,0);
  const report=orch.getAssignmentFacts(sessionId)!.report!;
  assert.equal(report.attempts,1);
  assert.equal(orch.retryReport(sessionId,report.reportId).ok,false);
  reply(held!,'ok');
  await until(()=>!!orch.getAssignmentFacts(sessionId)?.report?.delivered,'not confirmed');
});

test('09: wrong original channel receipt cannot settle a report; same delivery key survives restart',async t=>{
  let calls=0;
  const keys=new Set<string>();
  const f=await fixture(t,()=>assert.fail('unexpected model'),new Map([['IM:isolated',input=>{
    calls++; keys.add(input.key);
    return {...input,channel:calls===1?'IM:other':input.channel,accepted:true};
  }]]));
  await f.start();
  const owner=f.host.bridge.mainSessionId;
  const orch=f.host.orchestrator;
  orch.setReviewer(async()=>({verdict:'partial',revision:1,source:'verifier',evidence:[]}));
  const {sessionId}=orch.dispatchAsync({assignerSessionId:owner,spaceId:null,title:'receipt',objective:'read',originChannel:'IM:isolated',reportBack:true,runFn:async()=>({finalText:'ready'})});
  await until(()=>calls===1,'not delivered');
  assert.equal(orch.getAssignmentFacts(sessionId)?.report?.delivered,false);
  await f.host.stop();await f.start();
  assert.equal(f.host.orchestrator.getAssignmentFacts(sessionId)?.report?.delivered,true);
  await f.host.stop();await f.start();
  assert.equal(calls,2);assert.equal(keys.size,1);
});

for (const mode of ['pass','fail','unread','malformed'] as const) test(`13: verify_goal read-only evidence gate (${mode})`, async t => {
  let spawned=false, inspected=false, woke=false;
  const f=await fixture(t,(body,res)=>{
    if (JSON.stringify(body.messages[0]).includes('Independently verify the goal')) {
      assert.deepEqual(body.tools?.map(t=>t.function.name),['read_file']);
      if (!inspected && mode!=='unread') { inspected=true; return reply(res,'evidence',{path:'check.txt'},'read_file'); }
      if (inspected) assert.match(JSON.stringify(body.messages.at(-1)),/actual evidence/);
      return reply(res,mode==='malformed'?'done':JSON.stringify({verdict:mode==='fail'?'fail':'pass',evidence:['checked'],unchecked:[]}));
    }
    if (!spawned) {spawned=true;return reply(res,'verify',{action:'verify_goal',title:'gate',objective:'verify check',evidence_paths:['check.txt']});}
    if (JSON.stringify(body.messages.at(-1)).includes('Background task sub_')) woke=true;
    reply(res,'ack');
  });
  const origin=await f.start();f.configure();const owner=f.host.bridge.mainSessionId;
  fs.writeFileSync(path.join(f.root,'work','check.txt'),'actual evidence');
  const r=await fetch(`${origin}/api/v1/bunny/sessions/${owner}/messages`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({clientMsgId:'verify',text:'check goal',autoGenerateTitle:false})});
  assert.equal(r.status,202);
  await until(()=>woke && !f.host.harness.isSessionBusy(owner),'no verifier receipt');
  const task=f.host.subagentManager.listTasks(owner)[0]!;
  assert.equal(task.status,mode==='pass'?'completed':'failed',task.error??'unexpected result');
  assert.equal(task.error,({pass:null,fail:'goal_not_verified',unread:'goal_evidence_unread',malformed:'invalid_goal_verdict'})[mode]);
  assert.equal(f.host.subagentManager.appendToTask(task.taskId,owner,'change criteria').error,'goal_verification_immutable');
});

function goalAPI(origin: string, sid: string) {
  return async (action?: string, body: object = {}, status = 200) => {
    const result = await fetch(`${origin}/api/v1/bunny/sessions/${sid}/goal`, action ? {
      method: 'POST', headers: {'content-type':'application/json'}, body:JSON.stringify({action,...body}),
    } : {});
    assert.equal(result.status,status,`${action}: ${result.status}`);
    return (await result.json() as {goal: import('../../../protocol/types.js').SunnyThreadGoal}).goal;
  };
}
test('13: session goal → main → rejected verification → continuation → verified settlement and restart', async t=>{
  let worker=0, verifier=0;
  const f=await fixture(t,(body,res)=>{
    if(JSON.stringify(body.messages[0]).includes('Independently verify the goal')){
      assert.deepEqual(body.tools?.map(t=>t.function.name),['read_file']);
      if(++verifier%2) return reply(res,'inspect',{path:'proof.txt'},'read_file');
      assert.match(JSON.stringify(body.messages.at(-1)),/local proof/);
      return reply(res,JSON.stringify({verdict:verifier===2?'fail':'pass',evidence:['local proof'],unchecked:verifier===2?['missing second check']:[]}));
    }
    worker++;
    if(worker===1) return reply(res,'current',{},'get_goal');
    if(worker===4) assert.match(JSON.stringify(body.messages.at(-1)),/missing second check/);
    if(worker===2||worker===4) return reply(res,'submit',{status:'complete',summary:'check proof',evidence_paths:['proof.txt']},'update_goal');
    return reply(res,'result '+worker);
  });
  const url=await f.start();f.configure(); const sid=f.host.bridge.mainSessionId;
  fs.writeFileSync(path.join(f.root,'work','proof.txt'),'local proof');
  const api=goalAPI(url,sid); assert.equal(await api(),null);
  const goal=await api('set',{objective:'check proof.txt',requestLimit:12});
  await until(()=>worker>=5&&!f.host.harness.isSessionBusy(sid),'no continuation');
  const final=await api();assert.equal(final.status,'complete');assert.equal(final.requestsUsed,9);assert.equal(final.tokensUsed,81);
  assert.equal(final.rounds,2);assert.equal(verifier,4);assert.match(final.review,/local proof/);
  await api('resume',final,409);await f.host.stop();
  const again=await goalAPI(await f.start(),sid)();assert.equal(again.goalId,goal.goalId);assert.equal(again.status,'complete');
});

for(const kind of ['requestLimit','tokenBudget','activeSecondsLimit'] as const) test(`13: session goal ${kind} cap, guarded rearm, pause, restart and stop`,async t=>{
  let calls=0;
  const f=await fixture(t,(_,res)=>{calls++;if(calls===1 && kind!=='activeSecondsLimit')reply(res,'checkpoint');});
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId;const api=goalAPI(url,sid);
  await api('set',{objective:'bad cap',[kind]:-1},400);
  const initial=await api('set',{objective:'continue',[kind]:1});
  await until(()=>f.host.harness.goals.read(sid)?.status==='budget_limited'&&!f.host.harness.isSessionBusy(sid),'cap');
  const capped=await api();assert.equal(capped.status,'budget_limited');assert.equal(calls,1);
  assert.equal(capped.requestsUsed,1);if(kind==='tokenBudget')assert.equal(capped.tokensUsed,9);
  await api('resume',capped,409);await api('limits',{...initial,[kind]:null},409);
  const resumed=await api('limits',{goalId:capped.goalId,revision:capped.revision,[kind]:null});
  await until(()=>calls===2,'not rearmed');
  const paused=await api('pause',resumed);assert.equal(paused.status,'paused');
  await until(()=>!f.host.harness.isSessionBusy(sid),'pause not applied');
  await api('stop',resumed,409);await f.host.stop();
  const again=goalAPI(await f.start(),sid);f.configure();assert.equal((await again()).status,'paused');
  const active=await again('resume',paused);await until(()=>calls===3,'resume');
  assert.equal(await again('stop',active),null);await until(()=>!f.host.harness.isSessionBusy(sid),'stop');assert.equal(await again(),null);
});
test('13: session goal blocked threshold and quota pause',async t=>{
  let calls=0;
  const f=await fixture(t,(_,res)=>{
    if(++calls>6){res.writeHead(429);res.end();return;}
    if(calls%2)return reply(res,'block',{status:'blocked',summary:'external dependency'},'update_goal');
    reply(res,'blocked');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId;const api=goalAPI(url,sid);
  await api('set',{objective:'blocked work',requestLimit:12});
  await until(()=>f.host.harness.goals.read(sid)?.status==='blocked','three blockers');
  const blocked=await api();assert.equal(blocked.rounds,3);assert.equal(calls,6);
  await api('resume',blocked);await until(()=>f.host.harness.goals.read(sid)?.status==='usage_limited','provider');
  assert.equal(calls,7);
});

test('13: session goal requires a reply after proposing; retry once, never verify stale text', async t => {
  let calls = 0;
  const f = await fixture(t, (_, res) => {
    if (++calls === 1) return reply(res, 'submit', {status:'complete', summary:'nothing'}, 'update_goal');
    if (calls <= 3) return reply(res, '');
    reply(res, JSON.stringify({verdict:'pass',evidence:['not valid'],unchecked:[]}));
  });
  const url = await f.start(); f.configure(); const sid = f.host.bridge.mainSessionId;
  const api = goalAPI(url,sid);
  await api('set',{objective:'write a reply',requestLimit:5});
  await until(()=>f.host.harness.goals.read(sid)?.status !== 'active','should pause');
  assert.equal((await api()).reason,'empty_reply'); assert.equal(calls,3);
});

test('13: session goal rejects changing blockers and pauses after no new work', async t => {
  let calls=0;
  const f=await fixture(t,(_,res)=>{
    if (++calls%2) return reply(res,'block',{status:'blocked',summary:calls%4===1?'waiting for review':'printer missing'},'update_goal');
    reply(res,`blocked ${calls}`);
  });
  const url=await f.start(); f.configure(); const sid=f.host.bridge.mainSessionId;
  const api=goalAPI(url,sid); await api('set',{objective:'finish',requestLimit:14});
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','no progress');
  assert.equal((await api()).reason,'no_progress');
});

test('13: session goal running limit change is atomic, pause discards a late verdict', async t => {
  let calls=0, held: http.ServerResponse | undefined;
  const f=await fixture(t,(_,res)=>{
    if(++calls===1) return reply(res,'done',{status:'complete',summary:'text answer'},'update_goal');
    if(calls===2) return reply(res,'actual answer');
    held=res;
  });
  const url=await f.start(); f.configure(); const sid=f.host.bridge.mainSessionId;
  const api=goalAPI(url,sid); await api('set',{objective:'text',requestLimit:6});
  await until(()=>!!held,'no review'); const before=await api(); assert.equal(before.phase,'verifying');
  const changed=await api('limits',{...before,requestLimit:8});
  await api('limits',{...before,requestLimit:9},409); assert.equal(changed.phase,'verifying');
  const paused=await api('pause',changed); assert.equal(paused.status,'paused');
  reply(held!,JSON.stringify({verdict:'pass',evidence:['actual answer'],unchecked:[]}));
  await until(()=>!f.host.harness.isSessionBusy(sid),'not stopped');
  assert.equal((await api()).status,'paused'); assert.equal(calls,3);
});

test('13: session goal request cap prevents starting an unfunded verifier', async t => {
  let calls=0;
  const f=await fixture(t,(_,res)=>{
    if(++calls===1) return reply(res,'submit',{status:'complete',summary:'answer'},'update_goal');
    reply(res,'actual answer');
  });
  const url=await f.start(); f.configure(); const sid=f.host.bridge.mainSessionId;
  const api=goalAPI(url,sid); await api('set',{objective:'text',requestLimit:2});
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','request guard');
  const cap=await api(); assert.equal(cap.status,'budget_limited'); assert.equal(calls,2); assert.equal(cap.tokensUsed,18);
});

test('13: session goal includes earlier registered files even when the proposal omits them', async t=>{
  let worker=0,checks=0;
  const f=await fixture(t,(body,res)=>{
    if(JSON.stringify(body.messages[0]).includes('Independently verify the goal')){
      assert.match(JSON.stringify(body.messages),/must-read.txt/);
      if(++checks===2)return reply(res,'read',{path:'must-read.txt'},'read_file');
      if(checks===3)assert.match(JSON.stringify(body.messages.at(-1)),/sample data/);
      return reply(res,JSON.stringify({verdict:'pass',evidence:['sample data'],unchecked:[]}));
    }
    if(++worker===1)return reply(res,'register',{path:'must-read.txt'},'record_deliverable');
    if(worker===2||worker===4)return reply(res,'claim',{status:'complete',summary:'done'},'update_goal');
    return reply(res,'file delivered');
  });
  const url=await f.start();f.configure(); const sid=f.host.bridge.mainSessionId;
  fs.writeFileSync(path.join(f.root,'work','must-read.txt'),'sample data');
  const api=goalAPI(url,sid);await api('set',{objective:'deliver the report',requestLimit:10});
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','review not done');
  const done=await api();assert.equal(done.status,'complete');assert.equal(done.rounds,2);assert.equal(checks,3);
});

test('13: session goal deletes with secondary chat, including a pending question',async t=>{
  let calls=0;
  const f=await fixture(t,(_,res)=>{
    calls++;reply(res,'ask',{steps:[{question:'Continue?',options:[{label:'yes'},{label:'no'}]}]},'ask_user');
  });
  const url=await f.start();f.configure();const root=url+'/api/v1/bunny/sessions';
  const create=await fetch(root,{method:'POST',body:'{}'});assert.equal(create.status,201);
  const sid=(await create.json() as {sessionId:string}).sessionId;
  const api=goalAPI(url,sid);await api('set',{objective:'confirm',requestLimit:3});
  await until(()=>f.host.bridge.listPendingQuestionnaires().some(q=>q.sessionId===sid),'no pending question');
  assert.equal((await fetch(root+'/'+sid,{method:'DELETE'})).status,200);
  await until(()=>!f.host.harness.isSessionBusy(sid),'cancel');
  assert.equal(f.host.harness.goals.read(sid),null);assert.equal(calls,1);
  assert.equal(f.host.bridge.listPendingQuestionnaires().length,0);await api(undefined,{},404);
});

test('13: session goal reads before setting objective caps, leaves user limits intact',async t=>{
  let calls=0;
  const f=await fixture(t,(body,res)=>{
    if(++calls===1) return reply(res,'snapshot',{},'get_goal');
    if(calls===2){
      const last=body.messages.at(-1)!;
      const info=JSON.parse(String(last.content));
      return reply(res,'limits',{mode:'token_budget',expected_goal_id:info.goalId,expected_updated_at:info.updatedAt,request_limit:100,token_budget:25},'update_goal');
    }
    if(calls===3)assert.match(JSON.stringify(body.messages.at(-1)),/requestLimit/);
    reply(res,'work');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId;
  const api=goalAPI(url,sid);await api('set',{objective:'25 tokens, 100 requests',requestLimit:5});
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','usage');
  const g=f.host.harness.goals.read(sid)!;
  assert.equal(g.requestLimit,5);assert.equal(g.tokenBudget,25);assert.equal(calls,3);assert.equal(g.reason,'token');
});

test('13: session goal interrupted review is paused across host restart', async t=>{
  let calls=0;
  const f=await fixture(t,(_,res)=>{
    if(++calls===1)return reply(res,'submit',{status:'complete',summary:'result'},'update_goal');
    if(calls===2)return reply(res,'actual answer');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId;
  const api=goalAPI(url,sid);const first=await api('set',{objective:'text',requestLimit:8});
  await until(()=>calls===3,'review');await f.host.stop();
  const restored=await goalAPI(await f.start(),sid)();
  assert.equal(restored.goalId,first.goalId);assert.equal(restored.status,'paused');assert.equal(restored.reason,'interrupted');assert.equal(calls,3);
});

test('13: session goal session-owned asset editing, stale revision, restart and ledger',async t=>{
  let calls=0;
  const f=await fixture(t,(wire,res)=>{
    calls++;
    assert.match(JSON.stringify(wire.messages),/asset-bytes/);
    if(calls===1)return reply(res,'finish',{status:'complete',summary:'asset inspected'},'update_goal');
    if(calls===2)return reply(res,'asset-bytes');
    reply(res,JSON.stringify({verdict:'pass',evidence:['asset-bytes'],unchecked:[]}));
  });
  const url=await f.start(),sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  const root=url+'/api/v1/bunny/sessions';
  const other=await (await fetch(root,{method:'POST',body:'{}'})).json() as {sessionId:string};
  const upload=await fetch(root+'/'+sid+'/goal/resources',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'source.txt',mimeType:'text/plain',dataBase64:Buffer.from('asset-bytes').toString('base64')})});
  assert.equal(upload.status,201);
  const {attachmentId,localPath}=await upload.json() as {attachmentId:string;localPath:string};
  assert.equal(localPath,'');
  const stored=f.host.hostStore.getAttachment(attachmentId)!;
  assert.equal((await fetch(url+'/api/v1/host/file?path='+encodeURIComponent(stored.localPath))).status,403);
  assert.equal((await fetch(url+'/api/v1/bunny/attachments/'+attachmentId)).status,404);
  await goalAPI(url,other.sessionId)('set',{objective:'foreign',resourceIds:[attachmentId]},400);
  const first=await api('set',{objective:'initial'});
  await until(()=>f.host.harness.goals.read(sid)?.status==='paused','unconfigured pause');
  const prev=await api();
  await api('edit',{...first,objective:'stale',resourceIds:[]},409);
  const edited=await api('edit',{...prev,objective:'read attached text',resourceIds:[attachmentId]});
  assert.equal(edited.resources?.[0]?.name,'source.txt');assert.equal(edited.requestsUsed,0);
  await f.host.stop();const again=goalAPI(await f.start(),sid);f.configure();
  await again('resume',await again());
  await until(()=>f.host.harness.goals.read(sid)?.status==='complete','asset verification');
  const g=await again();assert.equal(g.accounting?.byKind.work?.requests,1);assert.equal(g.accounting?.byKind.verifier?.requests,1);
  assert.equal(g.tokensUsed,27);assert.equal(g.tokenUsage?.input,18);assert.equal(g.accounting?.reservedRequests,0);
  assert.equal('ledger' in g,false);assert.equal(calls,3);
});

test('13: session goal inherits child usage and results without an extra chat wake',async t=>{
  let parent=0,child=0;
  const f=await fixture(t,(body,res)=>{
    const sys=JSON.stringify(body.messages[0]);
    if(sys.includes('Read-only background research')){child++;assert.ok(!body.tools?.some(t=>t.function.name==='update_goal'));return reply(res,'unique-child-answer');}
    if(sys.includes('Independently verify the goal'))return reply(res,JSON.stringify({verdict:'pass',evidence:['unique-child-answer'],unchecked:[]}));
    parent++;
    if(parent===1)return reply(res,'child',{action:'spawn',title:'test',objective:'return finding'});
    if(parent===2)return reply(res,'waiting');
    if(parent===3){assert.match(JSON.stringify(body.messages.at(-1)),/unique-child-answer/);return reply(res,'done',{status:'complete',summary:'checked'},'update_goal');}
    return reply(res,'unique-child-answer');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'inspect subtask',requestLimit:8});
  await until(()=>f.host.harness.goals.read(sid)?.status==='complete','child completion');
  const g=await api();assert.equal(child,1);assert.equal(parent,4);assert.equal(g.requestsUsed,6);
  assert.equal(g.accounting?.byKind.child?.tokens,9);assert.equal(g.children?.[0]?.status,'completed');assert.equal(g.tokensUsed,54);
  assert.equal(f.host.hostStore.listPendingTurnQueue(sid).length,0);
});

test('13: session goal → assignment → independent review → goal continuation',async t=>{
  let n=0;
  const f=await fixture(t,(wire,res)=>{
    const sys=JSON.stringify(wire.messages[0]);
    if(sys.includes('independent Sunny verifier')||sys.includes('Independently verify the goal'))return reply(res,JSON.stringify({verdict:'pass',evidence:['child proof'],notes:'ok',unchecked:[]}));
    if(sys.includes('autonomous Sunny sub-agent'))return reply(res,'child proof');
    if(++n===1)return reply(res,'assign',{title:'inspect',objective:'produce child proof'},'delegate_assignment');
    if(n===2)return reply(res,'await child');
    if(n===3)return reply(res,'claim',{status:'complete',summary:'checked child proof'},'update_goal');
    reply(res,'child proof');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'delegate',requestLimit:9});
  await until(()=>f.host.harness.goals.read(sid)?.status==='complete','assignment completion');
  const g=await api();assert.equal(g.accounting?.byKind.assignment?.tokens,9);assert.equal(g.accounting?.byKind.review?.tokens,9);
  assert.equal(g.children?.[0]?.status,'review_passed');assert.equal(g.requestsUsed,7);
});

test('13: session goal batches 13 evidence files and reads every batch',async t=>{
  let n=0,reads=0;
  const paths=Array.from({length:13},(_,i)=>`proof${i}.txt`);
  const f=await fixture(t,(wire,res)=>{
    if(JSON.stringify(wire.messages[0]).includes('Independently verify the goal')){
      const batch=JSON.parse(String(wire.messages[1]!.content)).evidencePaths as string[];
      const i=wire.messages.filter(m=>m.role==='tool').length;
      if(i<batch.length){reads++;return reply(res,'read'+reads,{path:batch[i]},'read_file');}
      return reply(res,JSON.stringify({verdict:'pass',evidence:['seen'],unchecked:[]}));
    }
    if(++n===1)return reply(res,'claim',{status:'complete',summary:'checked',evidence_paths:paths},'update_goal');
    reply(res,'done');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  for(const p of paths)fs.writeFileSync(path.join(f.root,'work',p),'evidence');
  await api('set',{objective:'verify files',requestLimit:20});
  await until(()=>f.host.harness.goals.read(sid)?.status==='complete','multi-batch');
  assert.equal(reads,13);assert.equal((await api()).accounting?.byKind.verifier?.requests,15);
});

test('13: session goal configured channel pauses before verifier, only user confirmation releases review',async t=>{
  let n=0;
  const f=await fixture(t,(_,res)=>{
    if(++n===1)return reply(res,'claim',{status:'complete',summary:'review me'},'update_goal');
    if(n===2)return reply(res,'result');
    reply(res,JSON.stringify({verdict:'pass',evidence:['result'],unchecked:[]}));
  },undefined,false);
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'review text',requestLimit:5});
  await until(()=>f.host.harness.goals.read(sid)?.reason==='verification_consent','consent');
  const g=await api();assert.equal(g.status,'paused');assert.equal(n,2);
  await api('resume',g,409);await api('verify',{...g,revision:0},409);await api('verify',g);
  await until(()=>f.host.harness.goals.read(sid)?.status==='complete','consent settlement');
  assert.equal(n,3);assert.equal((await api()).accounting?.byKind.verifier?.tokens,9);
});

test('13: session goal interrupted request stays charged exactly once after restart',async t=>{
  let sent=0;
  const f=await fixture(t,()=>{sent++;});
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'interrupt me',requestLimit:2});
  await until(()=>sent===1,'in-flight');
  const g=await api();assert.equal(g.accounting?.reservedRequests,1);
  await api('pause',g);await f.host.stop();
  const saved=await goalAPI(await f.start(),sid)();
  assert.equal(saved.accounting?.reservedRequests,0);assert.equal(saved.accounting?.unknownRequests,1);
  assert.equal(saved.requestsUsed,1);assert.equal(saved.accounting?.usageIncomplete,true);
});

test('13: session goal background command needs permission; denial creates no process task',async t=>{
  let n=0;
  const f=await fixture(t,(_,res)=>{
    if(++n===1)return reply(res,'command',{command:'echo isolated-background-proof',background:true},'run_command');
    return reply(res,'cannot proceed');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'controlled command',requestLimit:2});
  await until(()=>f.host.bridge.listPendingPermissions().length===1,'missing permission');
  const request=f.host.bridge.listPendingPermissions()[0]!;
  const decision=await fetch(url+'/api/v1/bunny/permissions/reply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestIds:[request.requestId],decision:'deny'})});
  assert.equal(decision.status,200);
  await until(()=>f.host.harness.goals.read(sid)?.status==='budget_limited','denied command');
  assert.equal((await api()).children?.length,0);
});

test('13: session goal approved command joins once, elapsed work charged, no unbound wake',async t=>{
  let n=0;
  const f=await fixture(t,(wire,res)=>{
    if(++n===1)return reply(res,'command',{command:'echo isolated-background-proof',background:true},'run_command');
    if(n===2)return reply(res,'wait for output');
    if(n===3)assert.match(JSON.stringify(wire.messages.at(-1)),/isolated-background-proof/);
    return reply(res,'read result');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'approved local command',requestLimit:3});
  await until(()=>f.host.bridge.listPendingPermissions().length===1,'missing permission');
  const request=f.host.bridge.listPendingPermissions()[0]!;
  const decision=await fetch(url+'/api/v1/bunny/permissions/reply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestIds:[request.requestId],decision:'allowOnce'})});
  assert.equal(decision.status,200);
  await until(()=>f.host.harness.goals.read(sid)?.status==='budget_limited','command receipt');
  const g=await api();assert.equal(g.children?.length,1);assert.equal(g.children![0]!.kind,'bg');assert.equal(g.children![0]!.status,'completed');
  assert.ok(g.activeMs>0);assert.equal(n,3);assert.equal(f.host.hostStore.listPendingTurnQueue(sid).length,0);
});

test('13: session goal disjoint cache, input and output survive durable projection',async t=>{
  const f=await fixture(t,(_,res)=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(`data: ${JSON.stringify({choices:[{delta:{content:'ok'},finish_reason:'stop'}],usage:{prompt_tokens:12,prompt_tokens_details:{cached_tokens:5},cache_creation_input_tokens:4,completion_tokens:6,total_tokens:22}})}\n\ndata: [DONE]\n\n`);
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'count cached input',requestLimit:1});
  await until(()=>f.host.harness.goals.read(sid)?.status==='budget_limited','cap');
  await f.host.stop();const g=await goalAPI(await f.start(),sid)();
  assert.equal(g.tokensUsed,22);assert.deepEqual(g.tokenUsage,{input:7,output:6,cacheWrite:4,cacheRead:5});
});

test('13: session goal boundary: missing cache data and unattributed totals are not reported as input',async t=>{
  const f=await fixture(t,(_,res)=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(`data: ${JSON.stringify({choices:[{delta:{content:'ok'},finish_reason:'stop'}],usage:{total_tokens:23}})}\n\ndata: [DONE]\n\n`);
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'count',requestLimit:1});
  await until(()=>f.host.harness.goals.read(sid)?.status==='budget_limited','limit');
  const g=await api();assert.equal(g.tokensUsed,23);assert.equal(g.accounting?.usageIncomplete,true);
  assert.equal(g.tokenUsage?.input,0);assert.equal(g.tokenUsage?.cacheWriteUnreported,true);
});

test('13: session goal boundary: confirmed verification holds the session and queues ordinary input',async t=>{
  let n=0,held:http.ServerResponse|undefined;
  const f=await fixture(t,(body,res)=>{
    if(JSON.stringify(body.messages[0]).includes('Independently verify the goal')){held=res;return;}
    if(++n===1)return reply(res,'claim',{status:'complete',summary:'review me'},'update_goal');
    reply(res,'result');
  },undefined,false);
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'text',requestLimit:6});
  await until(()=>f.host.harness.goals.read(sid)?.reason==='verification_consent','wait');
  await api('verify',await api());await until(()=>!!held,'review started');
  const busy=f.host.harness.isSessionBusy(sid);
  const response=await send(url,sid,'ordinary request');
  const queued=f.host.hostStore.listPendingTurnQueue(sid).length;
  reply(held!,JSON.stringify({verdict:'pass',evidence:['result'],unchecked:[]}));
  await until(()=>n===3&&!f.host.harness.isSessionBusy(sid),'drained');
  assert.ok(response.ok);assert.equal(busy,true);assert.equal(queued,1);assert.equal((await api()).requestsUsed,3);
});

test('13: session goal boundary: same-size resource substitution is refused and detached bytes are retired',async t=>{
  const f=await fixture(t,(_,res)=>reply(res,'unexpected'));
  const url=await f.start(),sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  const upload=await fetch(`${url}/api/v1/bunny/sessions/${sid}/goal/resources`,{method:'POST',body:'original'});
  const {attachmentId}=await upload.json() as {attachmentId:string};
  const file=f.host.hostStore.getAttachment(attachmentId)!.localPath;
  await api('set',{objective:'read it',resourceIds:[attachmentId]});
  await until(()=>f.host.harness.goals.read(sid)?.status==='paused','pause');
  const state=await api();fs.writeFileSync(file,'replaced');
  await api('edit',{...state,objective:'read again'},400);
  await api('edit',{...state,objective:'remove',resourceIds:[]});
  assert.ok(!fs.existsSync(file));assert.ok(!f.host.hostStore.getAttachment(attachmentId));
});

test('13: session goal boundary: failed assignment review cannot become a successful goal',async t=>{
  let n=0;
  const f=await fixture(t,(wire,res)=>{
    const sys=JSON.stringify(wire.messages[0]);
    if(sys.includes('independent Sunny verifier'))return reply(res,JSON.stringify({verdict:'fail',evidence:['not done'],unchecked:[]}));
    if(sys.includes('Independently verify the goal'))return reply(res,JSON.stringify({verdict:'pass',evidence:['claim'],unchecked:[]}));
    if(sys.includes('autonomous Sunny sub-agent'))return reply(res,'claim');
    if(++n===1)return reply(res,'assign',{title:'verify me',objective:'not done'},'delegate_assignment');
    if(n===3)return reply(res,'claim',{status:'complete',summary:'trust me'},'update_goal');
    reply(res,'claim');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'delegate',requestLimit:10});
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','finish');
  const g=await api();assert.equal(g.status,'paused');assert.equal(g.reason,'child_failed');assert.equal(n,2);
});

test('13: session goal boundary: final media declaration is not proof of a missing file',async t=>{
  let n=0;
  const f=await fixture(t,(wire,res)=>{
    if(JSON.stringify(wire.messages[0]).includes('Independently verify the goal'))return reply(res,JSON.stringify({verdict:'pass',evidence:['claim'],unchecked:[]}));
    if(++n%2)return reply(res,'proposal',{status:'complete',summary:'ready'},'update_goal');
    reply(res,'<deliver-assets><media role="deliverable" src="missing.txt" /></deliver-assets>');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'write a file',requestLimit:12});
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','stop after rejection');
  const g=await api();assert.equal(g.status,'paused');assert.equal(g.reason,'review_stalled');
});

test('13: session goal handoff: approved isolated worktree evidence is read in both reviews',async t=>{
  let parent=0,worker=0,reads=0;
  const f=await fixture(t,(wire,res)=>{
    const sys=JSON.stringify(wire.messages[0]);
    if(sys.includes('independent Sunny verifier')||sys.includes('Independently verify the goal')){
      const job=JSON.parse(String(wire.messages[1]!.content));
      const file=(job.paths??job.evidencePaths)[0];
      if(file&&!wire.messages.some(m=>m.role==='tool'))return reply(res,'read',{path:file},'read_file');
      if(JSON.stringify(wire.messages.at(-1)).includes('isolated-file-contents'))reads++;
      return reply(res,JSON.stringify({verdict:'pass',evidence:['seen'],unchecked:[]}));
    }
    if(sys.includes('autonomous Sunny sub-agent')){
      if(++worker===1)return reply(res,'write',{path:'proof.txt',content:'isolated-file-contents'},'write_file');
      return reply(res,'created proof');
    }
    if(++parent===1)return reply(res,'assign',{worktree:true,title:'isolated',objective:'write proof'},'delegate_assignment');
    if(parent===2)return reply(res,'await');
    if(parent%2)return reply(res,'claim',{status:'complete',summary:'ready'},'update_goal');
    reply(res,'produced evidence');
  });
  const cwd=path.join(f.root,'work');
  const git=(...args:string[])=>execFileSync('git',args,{cwd,stdio:'pipe'});
  git('init','-q');git('-c','user.name=fixture','-c','user.email=fixture.invalid','-c','commit.gpgSign=false','commit','--allow-empty','-qm','test');
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'delegate in a worktree',requestLimit:18});
  await until(()=>!!f.host.bridge.listPendingPermissions().length,'write approval');
  const request=f.host.bridge.listPendingPermissions()[0]!;
  const approval=await fetch(url+'/api/v1/bunny/permissions/reply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestIds:[request.requestId],decision:'allowOnce'})});
  assert.equal(approval.status,200);
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','both reviews');
  const g=await api();assert.equal(g.status,'complete',g.reason);assert.equal(reads,2);assert.ok(!fs.existsSync(path.join(cwd,'proof.txt')));
});

test('13: session goal handoff: gated assignment needs claim and conclusion before resume',async t=>{
  let n=0;
  const f=await fixture(t,(wire,res)=>{
    const sys=JSON.stringify(wire.messages[0]);
    if(sys.includes('independent Sunny verifier')||sys.includes('Independently verify the goal'))return reply(res,JSON.stringify({verdict:'pass',evidence:['ok'],unchecked:[]}));
    if(sys.includes('autonomous Sunny sub-agent'))return reply(res,'ok');
    if(++n===1)return reply(res,'assign',{title:'inspect',objective:'task'},'delegate_assignment');
    if(n===3)return reply(res,'claim',{status:'complete',summary:'verified'},'update_goal');
    reply(res,'result');
  },undefined,true,true);
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'delegate',requestLimit:10});
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','gate');
  const g=await api();assert.equal(g.reason,'awaiting_conclusion');await api('resume',g,409);
  const id=g.children![0]!.id,task=f.host.orchestrator.getAssignmentFacts(id)!;
  assert.ok(f.host.orchestrator.claimVerdict(id,task,1).ok);await api('resume',g,409);
  assert.ok(f.host.orchestrator.concludeAssignment(id,task,1).ok);await api('resume',g);
  await until(()=>f.host.harness.goals.read(sid)?.status==='complete','completed');assert.equal(n,4);
});

test('13: session goal handoff: route changes invalidate pending consent',async t=>{
  let calls=0;
  const f=await fixture(t,(_,res)=>{
    if(++calls===1)return reply(res,'claim',{status:'complete',summary:'ready'},'update_goal');
    reply(res,'result');
  },undefined,false);
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'review',requestLimit:5});
  await until(()=>f.host.harness.goals.read(sid)?.reason==='verification_consent','consent');
  f.host.harness.updateConfig({mode:'live',provider:'local-proxy',apiFormat:'openai-chat',model:'changed',baseUrl:f.baseUrl,allowKeylessLocalBaseUrl:true});
  await api('verify',await api());await until(()=>f.host.harness.goals.read(sid)?.reason==='route_changed','route changed');
  assert.equal(calls,2);assert.equal((await api()).status,'paused');
});
