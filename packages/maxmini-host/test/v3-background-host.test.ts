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
async function fixture(t: TestContext, serve: (body: Wire, res: http.ServerResponse) => void, originReceipts?: import("../src/runtime/local-runtime-host-v2.js").LocalRuntimeHostV2Options["originReceipts"], autoVerify=true, verdictGate=false, extras:Pick<import('../src/runtime/local-runtime-host-v2.js').LocalRuntimeHostV2Options,'env'|'sessionDevices'>={}) {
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
  const config = { originReceipts, dataDir: root, workspaceRoot: path.join(root, "work"), host: "127.0.0.1", port: 0, sessionDevices:extras.sessionDevices,env: {...extras.env,...(autoVerify?{SUNNY_GOAL_VERIFICATION:'subagent'}:{}),...(verdictGate?{SUNNY_ASSIGNMENT_VERDICT_GATE:'1'}:{})},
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
  const usage=f.host.hostStore.getFullUsageDashboard({sessionId:sid});
  assert.equal(usage.windows.days30.turns,7);
  assert.equal(usage.windows.days30.totalTokens,g.tokensUsed);
  assert.equal(usage.bySource.find(x=>x.sourceKind==='subtask')?.turns,3);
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

async function permitOne(f: Awaited<ReturnType<typeof fixture>>,url:string,decision='allowOnce') {
  await until(()=>!!f.host.bridge.listPendingPermissions().length,'pending one-time permission');
  const req=f.host.bridge.listPendingPermissions()[0]!;
  assert.equal(req.allowAlwaysSupported,false);
  const response=await fetch(url+'/api/v1/bunny/permissions/reply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestIds:[req.requestId],decision})});
  assert.equal(response.status,200);
}
for(const grant of [false,true])test(`18: goal timer approval=${grant}, same ledger, no ordinary chat wake`,async t=>{
  let n=0,received=false;
  const f=await fixture(t,(wire,res)=>{
    if(++n===1)return reply(res,'timer',{action:'create',run_at_ms:Date.now()+60000,prompt:'metered-signal'},'schedule_cron');
    if(n===3)received=JSON.stringify(wire.messages.at(-1)).includes('metered-signal');
    reply(res,'waiting');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'remind me',requestLimit:grant?3:2});
  await permitOne(f,url,grant?'allowOnce':'deny');
  await until(()=>f.host.harness.goals.read(sid)?.reason===(grant?'scheduled':'requests'),'timer status');
  assert.equal(f.host.hostStore.listCronJobs().length,grant?1:0);
  if(!grant)return;
  const before=await api();assert.equal(before.requestsUsed,2);
  await f.host.stop();const url2=await f.start();f.configure();
  const tick=await f.host.cronScheduler.tick(Date.now()+120000);assert.equal(tick.triggered.length,1);
  await until(()=>f.host.harness.goals.read(sid)?.status==='budget_limited','metered return');
  const after=await goalAPI(url2,sid)();assert.equal(after.goalId,before.goalId);assert.equal(after.requestsUsed,3);
  assert.ok(received);assert.equal(n,3);assert.equal(f.host.hostStore.listPendingTurnQueue(sid).length,0);
});
for(const action of ['retry-review','takeover','append'])test(`08: paused goal ${action} after restart retains owner, cap and review`,async t=>{
  let n=0,review=0,worker=0;
  const f=await fixture(t,(wire,res)=>{
    const sys=JSON.stringify(wire.messages[0]);
    if(sys.includes('independent Sunny verifier'))return reply(res,JSON.stringify({verdict:++review===1?'fail':'pass',evidence:['ok'],unchecked:[]}));
    if(sys.includes('autonomous Sunny sub-agent')){worker++;assert.ok(!wire.tools?.some(t=>t.function.name==='schedule_cron'));return reply(res,'result');}
    if(++n===1)return reply(res,'assign',{title:'inspect',objective:'work'},'delegate_assignment');
    reply(res,'wait');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'delegate',requestLimit:8});
  await until(()=>f.host.harness.goals.read(sid)?.reason==='child_failed','review failed');
  const g=await api(),id=g.children![0]!.id;assert.equal(g.requestsUsed,4);
  const task=f.host.orchestrator.getAssignmentFacts(id)!;
  await f.host.stop();const next=await f.start();f.configure();
  const post=(owner:string)=>fetch(`${next}/api/v1/bunny/assignments/${id}/${action}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({assignerSessionId:owner,assignedAt:task.assignedAt,generation:task.generation,taskId:task.taskId,reportKey:task.reportKey,objective:'try again',text:'try again',requestId:'retry-1',operationId:'retry-1'})});
  assert.ok(!(await post('wrong')).ok);
  if(action==='takeover'){
    const bad=f.host.orchestrator.takeoverAssignment(id,{assignerSessionId:sid,spaceId:task.spec.spaceId,objective:'retry',title:'retry',model:' '});
    assert.equal(bad.ok,false);assert.equal(f.host.harness.goals.running(sid),false);
    assert.equal(f.host.orchestrator.getAssignmentFacts(id)?.completion,undefined);
    assert.equal((await goalAPI(next,sid)()).reason,'child_failed');
  }
  const controls=controlClient(next,sid);
  await controls.flag('plan',true);assert.equal((await post(sid)).ok,false);
  assert.equal((await goalAPI(next,sid)()).requestsUsed,4);assert.equal(review,1);
  await controls.flag('plan',false);
  const res=await post(sid);assert.equal(res.status,200,await res.text());
  await until(()=>f.host.harness.goals.read(sid)?.reason==='child_return','return');
  const end=await goalAPI(next,sid)();assert.equal(end.goalId,g.goalId);assert.equal(end.requestsUsed,action==='retry-review'?5:6);
  assert.equal(review,2);assert.equal(worker,action==='retry-review'?1:2);assert.equal(n,2);assert.equal(end.children?.at(-1)?.status,'review_passed');
  if(action==='takeover')assert.equal(end.children?.[0]?.status,'taken_over');
});

for(const grant of [false,true])test(`08: model goal takeover approval=${grant} and successor reentry`,async t=>{
  let n=0,review=0,worker=0;
  const f=await fixture(t,async (wire,res)=>{
    const sys=JSON.stringify(wire.messages[0]);
    if(sys.includes('independent Sunny verifier'))return reply(res,JSON.stringify({verdict:++review===3?'pass':'fail',evidence:['ok'],unchecked:[]}));
    if(sys.includes('autonomous Sunny sub-agent')){worker++;return reply(res,'result');}
    if(++n===1)return reply(res,'assign',{title:'inspect',objective:'work'},'delegate_assignment');
    if(n===2){
      const id=f.host.harness.goals.read(f.host.bridge.mainSessionId)!.children![0]!.id;
      await until(()=>f.host.orchestrator.getAssignmentFacts(id)?.review==='failed','review failed');
      return reply(res,'take',{action:'takeover',assignment_id:id,text:'repair on same ledger'},'manage_assignment');
    }
    reply(res,'wait');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'delegate',requestLimit:9});
  await until(()=>!!f.host.bridge.listPendingPermissions().length,'model permission');
  assert.match(f.host.bridge.listPendingPermissions()[0]!.summary,/repair on same ledger/);
  await permitOne(f,url,grant?'allowOnce':'deny');
  await until(()=>f.host.harness.goals.read(sid)?.reason==='child_failed','model paused');
  const g=await api();assert.equal(worker,grant?2:1);assert.equal(g.requestsUsed,grant?7:5);
  const first=g.children![0]!.id, last=g.children!.at(-1)!.id;
  const take=(id:string,operationId:string)=>f.host.orchestrator.takeoverAssignment(id,{operationId,assignerSessionId:sid,spaceId:null,objective:'retry',title:'retry'});
  if(grant){
    assert.equal(take(first,'stale').ok,false);assert.equal(take(last,'replacement').ok,true);
    assert.equal(take(last,'replacement').successor?.deduplicated,true);assert.equal(f.host.harness.isSessionBusy(sid),true);
    await until(()=>!f.host.harness.goals.running(sid),'released');
    const end=await api();assert.equal(end.requestsUsed,9);assert.equal(worker,3);assert.equal(end.children?.at(-1)?.status,'review_passed');
  }else{
    await api('edit',{goalId:g.goalId,revision:g.revision,objective:'new objective'});
    assert.equal(take(first,'after-edit').ok,false);assert.equal(worker,1);
  }
});
for(const action of ['pause','stop','delete'])test(`18: goal timer ${action} cannot wake ordinary turns`,async t=>{
  let n=0;
  const f=await fixture(t,(_,res)=>++n===1?reply(res,'timer',{action:'create',run_at_ms:Date.now()+60000,prompt:'signal'},'schedule_cron'):reply(res,'waiting'));
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'remind',requestLimit:3});await permitOne(f,url);
  await until(()=>f.host.harness.goals.read(sid)?.reason==='scheduled','scheduled');
  const g=await api(),job=f.host.hostStore.listCronJobs()[0]!;
  assert.ok(!('scheduleKey' in g)&&!('reminders' in g));
  if(action==='delete'){
    assert.ok((await fetch(url+'/api/v1/bunny/cron/jobs/'+job.jobId,{method:'DELETE'})).ok);
    await until(()=>f.host.harness.goals.read(sid)?.reason==='timer_removed','removed');
  }else await api(action,{goalId:g.goalId,revision:g.revision});
  await f.host.cronScheduler.tick(Date.now()+120000);
  assert.equal(n,2);assert.equal(f.host.hostStore.listPendingTurnQueue(sid).length,0);
});

type ControlsView=ReturnType<LocalRuntimeHostV2['harness']['controls']['snapshot']>;
function controlClient(url:string,sid:string){
  const route=`${url}/api/v1/bunny/sessions/${sid}`;
  let rev=0;
  const api=async(action?:string,data:object={},status=200)=>{
    const r=await fetch(route+'/controls',action?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision:rev,action,...data})}:{});
    const result=await r.json() as ControlsView;
    assert.equal(r.status,status,JSON.stringify(result).slice(0,140));if(r.ok)rev=result.revision;return result;
  };
  const send=async(text:string,status?:number)=>{
    const r=await fetch(route+'/messages',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({clientMsgId:crypto.randomUUID(),text})});
    if(status)assert.equal(r.status,status);else assert.ok(r.ok);
  };
  return {api,send,flag:(key:string,value:boolean)=>api('flag',{key,value})};
}
test('20: controls objects, checklist, pin, CAS, reset, capacity and restart isolation',async t=>{
  const f=await fixture(t,(_,res)=>reply(res,'hello'),undefined,true,false,{env:{SUNNY_OBJECT_LIMIT:'2',SUNNY_DISABLE_SERVICES:'tidy'}});
  const url=await f.start(),sid=f.host.bridge.mainSessionId,{api,flag}=controlClient(url,sid);
  const base=await api();assert.equal(base.guide,'发送第一条消息');assert.ok(base.channels.includes('ios_stream'));
  assert.deepEqual(base.unavailable,['browser','computer','connector']);await api('grant',{kind:'browser',id:'missing',confirm:true},503);
  const doc=(await api('create',{kind:'canvas',title:'Draft',text:'private draft'})).opened!;
  await api('save',{id:doc.id,text:'new draft'});await api('save',{id:doc.id,text:'stale',revision:0},409);
  const list=(await api('create',{kind:'checklist',title:'Steps',text:'A\nB'})).opened!;
  await api('toggle',{id:list.id,index:1});await api('pin',{id:list.id});
  await api('create',{kind:'canvas',title:'full',text:'full'},409);
  assert.equal((await flag('objects',false)).objects.length,0);await api('open',{id:list.id},403);
  await flag('objects',true);await flag('pins',false);await api('pin',{id:list.id},400);await flag('pins',true);
  const tidied=await fetch(url+'/api/v1/bunny/spaces/other/context',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({tidy:true})});assert.equal(tidied.status,403);
  await f.host.stop();const url2=await f.start(),next=controlClient(url2,sid).api;
  const state=await next();assert.equal(state.objects[0]?.id,list.id);assert.deepEqual(state.opened?.done,[1]);
  f.host.hostStore.upsertChatSession({sessionId:'other',isPrimary:false,title:'other',spaceId:null});
  await controlClient(url2,'other').api('open',{id:list.id},404);
  assert.equal((await next('open',{id:doc.id})).opened?.text,'new draft');
  await next('remove',{id:list.id,confirm:true});await next('create',{kind:'checklist',title:'restored',text:'ok'});
  await next('reset',{},400);assert.equal((await next('reset',{confirm:true})).objects.length,2);
});
for(const enabled of [true,false])test(`20: controls V2 plan, guard, policy, prompts, observation, report and feedback enabled=${enabled}`,async t=>{
  const wires:Wire[]=[];
  const f=await fixture(t,(wire,res)=>{wires.push(wire);if(wires.length<=3)return reply(res,'read'+wires.length,{path:'a.txt'},'read_file');reply(res,'visible response');},undefined,true,false,{env:enabled?{SUNNY_BLOCK_TERMS:'blockedword'}:{}});
  fs.writeFileSync(path.join(f.root,'work','a.txt'),'local input');
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,{api,flag,send}=controlClient(url,sid);
  for(const key of ['inspector','plan','guard','reports','observe','reminders','guide','feedback'])await flag(key,enabled);
  if(enabled){await api('prompt',{text:'speak clearly'});await send('blockedword',403);assert.equal(wires.length,0);}
  await send(enabled?'private question':'blockedword');
  await until(()=>wires.length===4&&!f.host.harness.isSessionBusy(sid),'initial turn');
  const sys=JSON.stringify(wires[0]!.messages[0]);assert.equal(sys.includes('First message:'),enabled);
  assert.equal(sys.includes('speak clearly'),enabled);assert.equal(sys.includes('Read-only planning'),enabled);
  const tools=wires[0]!.tools!.map(t=>t.function.name);
  for(const name of ['write_file','run_command','delegate_assignment','schedule_cron','run_ptc_batch'])assert.equal(tools.includes(name),!enabled,name);
  assert.equal(JSON.stringify(wires[3]!.messages.at(-1)).includes('No progress:'),enabled);
  const state=await api();assert.equal(!!state.report,enabled);assert.equal(!!state.inspection,enabled);
  if(enabled){
    assert.equal(state.telemetry?.tools,3);assert.equal(state.report?.calls,4);assert.equal(state.guide,'尝试派发一项任务');
    assert.doesNotMatch(JSON.stringify(state.inspection),/private question|local input|speak clearly/);
    await api('react',{id:'unknown',text:'up'},404);assert.equal((await api('react',{id:state.messageId,text:'up'})).reaction,'up');
    await flag('plan',false);await flag('inspector',false);await send('execute');
    await until(()=>wires.length===5&&!f.host.harness.isSessionBusy(sid),'execute');assert.ok(wires[4]!.tools?.some(t=>t.function.name==='write_file'));
    assert.equal((await api()).inspection,undefined);assert.equal((await api('reset',{confirm:true})).guide,'发送第一条消息');
  }else{assert.equal(state.telemetry,undefined);assert.equal(state.messageId,undefined);}
});
test('20: controls write review refuses a changed file and accepts a fresh preview once',async t=>{
  let n=0;const f=await fixture(t,(_,res)=>++n%2?reply(res,'save'+n,{path:'x.txt',content:'proposed'},'write_file'):reply(res,'done'));
  const file=path.join(f.root,'work','x.txt');fs.writeFileSync(file,'initial');
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,{flag,send}=controlClient(url,sid);
  await flag('review',true);
  for(const i of [1,2]){
    await send('change '+i);await until(()=>!!f.host.bridge.listPendingPermissions().length,'preview');
    assert.match(f.host.bridge.listPendingPermissions()[0]!.summary,/覆盖 x.txt[\s\S]*proposed/);
    if(i===1)fs.writeFileSync(file,'external');await permitOne(f,url);
    await until(()=>!f.host.harness.isSessionBusy(sid),'write finished');assert.equal(fs.readFileSync(file,'utf8'),i===1?'external':'proposed');
  }
});
for(const kind of ['browser','computer','connector'] as const)test(`20: controls ${kind} grant, one approved operation, user takeover, revoke and no fallback`,async t=>{
  const calls:string[]=[],released:string[]=[];let n=0;
  const f=await fixture(t,(wire,res)=>{
    const target=wire.tools?.find(x=>x.function.name.startsWith(kind+'_use_'));
    if(++n===1&&target)return reply(res,'use',{operation:'read',input:'title'},target.function.name);
    reply(res,'ok');
  },undefined,true,false,{sessionDevices:[{id:'A',kind,capabilities:['read'],async invoke(op,data){calls.push(op+':'+data);return 'title response';},release(reason){released.push(reason);}}]});
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,{api,send}=controlClient(url,sid);
  const target={id:'A',kind,confirm:true};await api('grant',{...target,id:'B'},503);await api('grant',target);
  const stale=f.host.harness.controls.deviceTools(sid)[0]!;await send('read');await permitOne(f,url);
  await until(()=>!f.host.harness.isSessionBusy(sid),'device finished');await api();await api('takeover',target);
  await api('grant',target);await assert.rejects(async()=>stale.execute('stale',{operation:'read',input:'stale'}),/device_unavailable/);
  await api('revoke',target);assert.deepEqual(calls,['read:title']);assert.deepEqual(released,['takeover','revoke']);assert.deepEqual(f.host.harness.controls.deviceTools(sid),[]);
});

test('20: device revocation during observed turn aborts only the granted generation',async t=>{
  let calls=0,aborted=false;
  const f=await fixture(t,(wire,res)=>{
    const target=wire.tools?.find(x=>x.function.name.startsWith('browser_use_'));
    if(++calls===1&&target)return reply(res,'use',{operation:'read',input:'title'},target.function.name);
    reply(res,'finished');
  },undefined,true,false,{sessionDevices:[{kind:'browser',id:'owned',capabilities:['read'],
    async invoke(_op,_data,signal){return new Promise<string>(resolve=>{
      started=true;signal.addEventListener('abort',()=>{aborted=true;resolve('late data');},{once:true});
    });},release(){}}]});
  let started=false;
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,{api,flag,send}=controlClient(url,sid);
  await flag('observe',true);await flag('inspector',true);
  const device={kind:'browser',id:'owned',confirm:true};const first=await api('grant',device);
  await send('read');await permitOne(f,url);await until(()=>started,'device operation');
  try{await api('revoke',device);}finally{if(!aborted)f.host.harness.controls.close(sid);}
  assert.equal(aborted,true);await until(()=>!f.host.harness.isSessionBusy(sid),'aborted');
  await api('grant',device);await api('takeover',{...device,revision:first.revision},409);
  assert.equal((await api()).devices[0]?.granted,true);await api('takeover',device);
});

test('18: goal timer removed before the turn settles cannot silently restart',async t=>{
  let n=0,held:http.ServerResponse|undefined;
  const f=await fixture(t,(_,res)=>{
    if(++n===1)return reply(res,'timer',{action:'create',run_at_ms:Date.now()+60000,prompt:'signal'},'schedule_cron');
    if(n===2){held=res;return;}
    reply(res,'unexpected');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'wait for a signal',requestLimit:3});await permitOne(f,url);
  await until(()=>!!held,'turn in progress');const job=f.host.hostStore.listCronJobs()[0]!;
  assert.ok((await fetch(url+'/api/v1/bunny/cron/jobs/'+job.jobId,{method:'DELETE'})).ok);
  reply(held!,'waiting');await until(()=>f.host.harness.goals.read(sid)?.status!=='active','settled');
  assert.equal((await api()).reason,'timer_removed');assert.equal(n,2);
});

test('13: provider 429 pauses the goal until explicit recovery without resetting counters',async t=>{
  let n=0;const f=await fixture(t,(_,res)=>{
    if(++n===1){res.writeHead(429);res.end('rate limit');return;}
    reply(res,'resumed');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'preserve budget',requestLimit:2});
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','rate limit');
  const g=await api();assert.equal(g.status,'usage_limited');assert.equal(g.reason,'provider_limit');assert.equal(g.requestsUsed,1);
  await api('resume',{goalId:g.goalId,revision:g.revision});
  await until(()=>f.host.harness.goals.read(sid)?.status!=='active','cap');
  const end=await api();assert.equal(end.status,'budget_limited');assert.equal(end.requestsUsed,2);assert.equal(n,2);
});

test('08/14: goal takeover after restart keeps the exact dirty isolated checkout across successors',async t=>{
  let parent=0,worker=0,review=0,read=0;
  const f=await fixture(t,(wire,res)=>{
    const sys=JSON.stringify(wire.messages[0]);
    if(sys.includes('independent Sunny verifier')){
      const job=JSON.parse(String(wire.messages[1]!.content));
      if(job.paths?.length&&!wire.messages.some(m=>m.role==='tool'))return reply(res,'inspect',{path:job.paths[0]},'read_file');
      return reply(res,JSON.stringify({verdict:++review===3?'pass':'fail',evidence:['checked'],unchecked:[]}));
    }
    if(sys.includes('autonomous Sunny sub-agent')){
      if(++worker===1)return reply(res,'write',{path:'draft.txt',content:'kept local edits'},'write_file');
      if(worker%2===1)return reply(res,'read'+worker,{path:'draft.txt'},'read_file');
      if(worker>2&&JSON.stringify(wire.messages.at(-1)).includes('kept local edits'))read++;
      return reply(res,'draft');
    }
    if(++parent===1)return reply(res,'assign',{worktree:true,title:'isolated',objective:'keep draft'},'delegate_assignment');
    reply(res,'await');
  });
  const cwd=path.join(f.root,'work');const git=(...args:string[])=>execFileSync('git',args,{cwd,stdio:'pipe'});
  git('init','-q');git('-c','user.name=fixture','-c','user.email=fixture.invalid','-c','commit.gpgSign=false','commit','--allow-empty','-qm','test');
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId;
  await goalAPI(url,sid)('set',{objective:'preserve draft',requestLimit:20});
  await until(()=>!!f.host.bridge.listPendingPermissions().length,'write approval');
  const request=f.host.bridge.listPendingPermissions()[0]!;assert.equal(request.toolName,'write_file');
  const approval=await fetch(url+'/api/v1/bunny/permissions/reply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestIds:[request.requestId],decision:'allowOnce'})});
  assert.equal(approval.status,200);
  await until(()=>f.host.harness.goals.read(sid)?.reason==='child_failed','first review');
  await f.host.stop();const next=await f.start();f.configure();
  for(let i=1;i<=2;i++){
    const id=(await goalAPI(next,sid)()).children!.at(-1)!.id;
    const result=f.host.orchestrator.takeoverAssignment(id,{operationId:'handoff'+i,assignerSessionId:sid,spaceId:null,title:'continue',objective:'read draft'});
    assert.ok(result.ok,result.error);await until(()=>!f.host.harness.goals.running(sid),'handoff review');
    assert.equal(read,i);
  }
  assert.equal(parent,2);assert.equal(review,3);assert.equal(fs.existsSync(path.join(cwd,'draft.txt')),false);
});

test('20: read-only plan refuses automatic goal execution before charging usage',async t=>{
  let n=0;const f=await fixture(t,(_,res)=>{n++;reply(res,'ok');});
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid),{flag}=controlClient(url,sid);
  await flag('plan',true);await api('set',{objective:'do not execute',requestLimit:1},409);
  assert.equal(await api(),null);assert.equal(n,0);await flag('plan',false);
  await api('set',{objective:'execute now',requestLimit:1});await until(()=>f.host.harness.goals.read(sid)?.status==='budget_limited','cap');assert.equal(n,1);
});

test('20: session usage preserves missing categories in aggregate and survives restart',async t=>{
  const f=await fixture(t,(_,res)=>{
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const chunk={choices:[{delta:{content:'answer'},finish_reason:'stop'}],usage:{prompt_tokens:6,completion_tokens:3,total_tokens:49}};
    res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,{api,send}=controlClient(url,sid);
  await send('count');await until(()=>!!f.host.hostStore.listPersistedMessages(sid).some(m=>m.role==='assistant')&&!f.host.harness.isSessionBusy(sid),'done');
  const data=await api();assert.equal(data.report?.tokens,49);assert.equal(data.report?.unattributed,40);
  await f.host.stop();const next=await f.start();assert.deepEqual((await controlClient(next,sid).api()).report,data.report);
});

test('20: session shell preference is validated, bound before approval and inherited by background commands',async t=>{
  if(process.platform!=='win32'){t.skip('Windows native shells only');return;}
  let n=0;const output:string[]=[];
  const f=await fixture(t,(wire,res)=>{
    if(++n%2===1)return reply(res,'cmd'+n,{command:'Write-Output sunny-shell-proof',background:n===3},'run_command');
    output.push(JSON.stringify(wire.messages.at(-1)));reply(res,'ok');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,{api,send,flag}=controlClient(url,sid);
  await api('shell',{text:'unknown'},400);await api('shell',{text:'powershell'});
  for(let i=0;i<2;i++){
    await send('test shell');await until(()=>f.host.bridge.listPendingPermissions().length===1,'command');
    const req=f.host.bridge.listPendingPermissions()[0]!;assert.match(req.summary,/pwsh|windows-powershell/);
    assert.equal((await fetch(url+'/api/v1/bunny/permissions/reply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestIds:[req.requestId],decision:'allowOnce'})})).status,200);
    await until(()=>!f.host.harness.isSessionBusy(sid),'finished');
  }
  assert.match(output[0]!,/sunny-shell-proof/);assert.match(output[1]!,/bg_/);
  await until(()=>f.host.subagentManager.listTasks().some(x=>x.outputChunks.join('').includes('sunny-shell-proof')),'background proof');
  const bound=await api();assert.equal(bound.shellPreference,'powershell');assert.match(bound.shellFamily!,/pwsh|windows-powershell/);
  await flag('shell',false);assert.ok(!f.host.harness.listRegisteredToolNames().includes('run_command'));
  await flag('shell',true);await f.host.stop();const next=await f.start();assert.equal((await controlClient(next,sid).api()).shellFamily,bound.shellFamily);
});

test('18: repeated goal cron slot is consumed once; edit retires the old generation',async t=>{
  let calls=0;
  const f=await fixture(t,(_,res)=>++calls===1?reply(res,'timer',{action:'create',cron_expression:'* * * * *',prompt:'scheduled'},'schedule_cron'):reply(res,'wait'));
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,api=goalAPI(url,sid);
  await api('set',{objective:'repeat',requestLimit:3});await permitOne(f,url);
  await until(()=>f.host.harness.goals.read(sid)?.reason==='scheduled','schedule');
  const job=f.host.hostStore.listCronJobs()[0]!;
  const run=()=>f.host.cronScheduler.triggerManualRun(job.jobId,'repeat-1');
  assert.equal((await run())?.status,'succeeded');assert.equal(await run(),null);
  await until(()=>f.host.harness.goals.read(sid)?.status==='budget_limited','spent');
  const g=await api();assert.equal(g.requestsUsed,3);
  await api('edit',{objective:'other',goalId:g.goalId,revision:g.revision});
  assert.equal(f.host.hostStore.listCronJobs()[0]?.enabled,false);
  assert.equal((await f.host.cronScheduler.tick(Date.now()+120000)).triggered.length,0);
  assert.equal(calls,3);assert.equal(f.host.hostStore.listPendingTurnQueue(sid).length,0);
});

test('14: missing predecessor or changed checkout never allocates replacement work',async t=>{
  const f=await fixture(t,(_,res)=>reply(res,'unused'));await f.start();
  const service=f.host.worktreeService,cwd=path.join(f.root,'work');
  const git=(dir:string,...args:string[])=>execFileSync('git',args,{cwd:dir,stdio:'pipe'});
  git(cwd,'init','-q');git(cwd,'-c','user.name=fixture','-c','user.email=fixture.invalid','-c','commit.gpgSign=false','commit','--allow-empty','-qm','test');
  await assert.rejects(service.resumeIsolated('next',cwd,'unknown'),{code:'WORKTREE_MISSING'});
  const a=await service.resumeIsolated('prev',cwd);
  git(a.effectiveCwd,'switch','--detach');
  await assert.rejects(service.resumeIsolated('next',cwd,'prev'),{code:'WORKSPACE_OUT_OF_BOUNDS'});
  assert.equal(service.getAllocation('next'),null);assert.equal(service.getAllocation('prev')?.allocationId,a.allocationId);
});

test('20: Git Bash receives the approved foreground command and stale shell grants fail closed',async t=>{
  if(process.platform!=='win32'){t.skip('Windows shells only');return;}
  const {createWindowsShellDetector}=await import('../src/vendor-upstream/minimax-code/agent-shell/windows-shell-detector.js');
  if(!(await createWindowsShellDetector().detect()).some(s=>s.family==='git-bash'&&s.available)){t.skip('Git Bash unavailable');return;}
  let output='',calls=0;
  const f=await fixture(t,(wire,res)=>{
    if(++calls===1)return reply(res,'git-shell',{command:'printf "sunny-bash-%s" "$BASH_VERSION"'},'run_command');
    output=JSON.stringify(wire.messages.at(-1));reply(res,'done');
  });
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,{api,send}=controlClient(url,sid);
  await api('shell',{text:'git-bash'});await send('run');await until(()=>!!f.host.bridge.listPendingPermissions().length,'git bash permission');
  const req=f.host.bridge.listPendingPermissions()[0]!;assert.match(req.summary,/git-bash/);
  await api('shell',{text:'auto'},409);
  const response=await fetch(url+'/api/v1/bunny/permissions/reply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestIds:[req.requestId],decision:'allowOnce'})});
  assert.equal(response.status,200);await until(()=>!f.host.harness.isSessionBusy(sid),'git bash result');
  assert.match(output,/sunny-bash-\d+\./);
  const controls=f.host.harness.controls,args={command:'unused'};
  (await controls.prepareShell(sid,args)).bind();await api('shell',{text:'powershell'});
  await assert.rejects(controls.approvedShell(sid,args),/shell_changed/);
  await assert.rejects(controls.approvedShell(sid,args),/shell_not_approved/);
});

test('20: session tool switches remove and restore the actual V2 registry',async t=>{
  const f=await fixture(t,(_,res)=>reply(res,'done'));
  const url=await f.start();f.configure();const sid=f.host.bridge.mainSessionId,{flag}=controlClient(url,sid);
  const gates={tasks:['task_manage','manage_assignment','delegate_assignment'],schedules:['schedule_cron'],working:['working_state'],shell:['run_command'],skills:['load_skill']};
  for(const [key,names] of Object.entries(gates)){
    for(const enabled of [false,true]){
      await flag(key,enabled);const registry=f.host.harness.listRegisteredToolNames();
      for(const name of names)assert.equal(registry.includes(name),enabled,name);
    }
  }
});
