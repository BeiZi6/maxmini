import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MagpieBridgeService } from "../src/magpie/magpie-bridge.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";
import { createLocalRuntimeHostV2 } from "../src/runtime/local-runtime-host-v2.js";

async function fixture(t: TestContext, v2 = false) {
  const base = path.resolve(".tmp");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, "governance-http-"));
  const options = { host: "127.0.0.1", port: 0, dataDir: dir, workspaceRoot: dir, minimaxHomeDir: dir,
    compatSkillDirs: [], env: { MAGPIE_CONFIG_DIR: dir }, allowMagpieDefaultPortProbe: false };
  const runtime = v2 ? await createLocalRuntimeHostV2({ ...options, enableCronLoop: false, enableReportSweepLoop: false }) : undefined;
  const bridge = runtime?.bridge ?? new LocalBunnyRuntimeBridge({ bunnyDataDir: dir });
  const hostStore = runtime?.hostStore ?? new MaxminiHostStore(dir);
  const server = runtime?.server ?? new MaxminiHostServer({ ...options, bridge, hostStore, runtimeMode: "contract",
    projector: new WorkbenchProjector(bridge, hostStore), outlet: new MaxminiRealtimeOutlet(hostStore),
    magpieBridge: new MagpieBridgeService({ env: {}, configDir: dir, allowDefaultPortProbe: false }),
  });
  t.after(async () => {
    if (runtime) await runtime.stop();
    else {
      await server.close();
      bridge.close();
      hostStore.close();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { origin } = await (runtime ? runtime.start() : server.listen());
  async function request(route: string, body?: object, status = 200, method = body ? "POST" : "GET") {
    const res = await fetch(`${origin}/api/v1/bunny/${route}`, {
      method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await res.json() as Record<string, unknown>;
    assert.equal(res.status, status, `${method} ${route}: ${JSON.stringify(data).slice(0, 280)}`);
    return data;
  }
  return { request, bridge, dir, origin, server, orch: runtime?.orchestrator ?? server.orchestrator };
}

test("16 HTTP: preview and malformed governance never mutate, split moves only selected sessions", async t => {
  const { bridge, request } = await fixture(t);
  const src = bridge.createSpace({ name: "source" });
  for (const sessionId of ["a", "b"]) bridge.upsertAssignment({ sessionId, title: sessionId, spaceId: src.id, state: "completed" });
  const route = `spaces/${src.id}/govern`;
  const archive = { operationId: "archive", opKind: "archive" };
  const previewRoute = "spaces/governance/preview";
  await request(previewRoute, archive, 400);
  const safe = await request(previewRoute, { ...archive, sourceSpaceId: src.id, preview: false });
  assert.equal(safe.preview, true);
  assert.equal(safe.sourceSpaceId, src.id);
  assert.equal(bridge.listSpaces()[0]?.id, src.id);
  const preview = await request(route, { ...archive, preview: true });
  assert.equal(preview.preview, true);
  for (const bad of [{ operationId: "x" }, { ...archive, opKind: "oops" }, { ...archive, preview: "true" },
    { ...archive, sourceRevision: "1" }, { ...archive, sourceSpaceId: "other" }]) await request(route, bad, 400);
  assert.equal(bridge.listSpaces()[0]?.id, src.id);
  assert.equal(bridge.bunnyDb.prepare("SELECT * FROM sunny_space_governance").all().length, 0);
  const split = { operationId: "split", opKind: "split", targetSpaceId: "child", targetName: "child name",
    targetSummary: "child summary", sessionIds: ["a"], sourceRevision: preview.sourceRevision };
  await request(route, { ...split, sourceRevision: 0 }, 409);
  await request(route, { ...split, sourceContextRevision: "stale" }, 409);
  await request(route, { ...split, preview: true });
  assert.equal(bridge.getAssignment("a")?.spaceId, src.id);
  await request(route, split);
  assert.equal((await request(route, split)).deduplicated, true);
  assert.equal((await request(route, { ...split, preview: true })).preview, true);
  assert.equal(bridge.getAssignment("a")?.spaceId, "child");
  assert.equal(bridge.getAssignment("b")?.spaceId, src.id);
  assert.equal(bridge.listSpaces().find(s => s.id === "child")?.name, "child name");
  assert.equal(bridge.readSpaceContext("child").summary, "child summary");
  const merge = { opKind: "merge", operationId: "merge", targetSpaceId: "child", targetSummary: "merged" };
  const plan = await request(route, { ...merge, preview: true });
  const { sourceContextRevision, targetContextRevision } = plan.impact as Record<string, string>;
  const commit = { ...merge, sourceRevision: plan.sourceRevision, targetRevision: plan.targetRevision, sourceContextRevision, targetContextRevision };
  await request(route, { ...commit, targetRevision: 0 }, 409);
  await request(route, { ...commit, targetContextRevision: "stale" }, 409);
  await request(route, commit);
  assert.equal(bridge.readSpaceContext("child").summary, "merged");
});

test("15 HTTP: preserve CAS conflict shape, truncation and read-only session guard", async t => {
  const { bridge, request } = await fixture(t);
  const src = bridge.createSpace({ name: "brief", initialContextMd: "## Note\nkeep" });
  const route = `spaces/${src.id}/context`;
  const expectedRevision = bridge.readSpaceContext(src.id).revision;
  const conflict = await request(route, { sections: { Note: "lost" }, expectedRevision: 1 }, 409, "PUT");
  assert.equal(conflict.error, "SPACE_CONTEXT_CONFLICT");
  assert.equal(conflict.current_revision, expectedRevision);
  assert.deepEqual(conflict.current_sections, [{ heading: "## Note", content: "## Note\nkeep" }]);
  assert.equal(conflict.current_summary, undefined);
  assert.equal(conflict.current_content_truncated, false);
  await request(route, { content: "lost", expectedRevision, actorSessionId: "task" }, 403, "PUT");
  await request(route, { content: "lost", sections: {}, expectedRevision }, 400, "PUT");
  await request(`spaces/${src.id}`, { expectedRevision: 0, goal: "stale" }, 409, "PATCH");
  assert.equal(bridge.readSpaceContext(src.id).revision, expectedRevision);
  fs.writeFileSync(bridge.getSpaceContextPath(src.id), "x".repeat(32001));
  const truncated = await request(route, { content: "lost", expectedRevision }, 409, "PUT");
  assert.equal(truncated.current_content_truncated, true);
  assert.equal((truncated.current_summary as string).length, 32000);
  assert.ok(truncated.next_step);
  assert.equal(bridge.readSpaceContext(src.id).summary.length, 32001);
});

test("02/03 HTTP: atomic version and owner checks on permission reply, questionnaire reply and dismissal", async t => {
  const { bridge, request } = await fixture(t);
  const owner = { sessionId: "s", spaceId: null };
  for (const requestId of ["a", "b"]) bridge.askPermission({ ...owner, requestId, toolName: "t", summary: "ask",
    riskLevel: "low", fingerprint: "fp", version: requestId === "a" ? 1 : 2 });
  const reply = { ...owner, requestIds: ["a", "b"], decision: "allowOnce" };
  for (const invalid of [{ version: 1 }, { versions: { a: 1, b: 3 } }, { sessionId: "other" }, { spaceId: "other" }]) {
    await request("permissions/reply", { ...reply, ...invalid }, 409);
  }
  assert.equal(bridge.listPendingPermissions().length, 2);
  bridge.askPermission({ ...owner, sessionId: "other", requestId: "c", toolName: "t", summary: "ask", riskLevel: "low", fingerprint: "fp" });
  await request("permissions/reply", { requestIds: ["a", "c"], decision: "allowOnce" }, 409);
  assert.equal(bridge.listPendingPermissions().length, 3);
  await request("permissions/reply", { requestIds: ["c"], decision: "deny" });
  await request("permissions/reply", { ...reply, versions: { a: 1, b: 2 } });
  assert.equal(bridge.listPendingPermissions().length, 0);
  const q = { ...owner, originTaskId: "task", version: 3 };
  for (const requestId of ["submit", "dismiss"]) bridge.askQuestionnaire({ ...q, requestId, agentName: "worker", title: "Q",
    steps: [{ id: "step", question: "?", selectionMode: "single", options: [{ id: "yes", label: "Y" }] }] });
  const answers = [{ stepId: "step", selectedOptionIds: ["yes"] }];
  for (const bad of [{ sessionId: "wrong" }, { spaceId: "wrong" }, { originTaskId: null }, { version: 2 }]) {
    await request("questionnaires/submit/reply", { ...q, ...bad, answers }, 409);
    await request("questionnaires/dismiss/dismiss", { ...q, ...bad }, 409);
  }
  assert.equal(bridge.listPendingQuestionnaires().length, 2);
  await request("questionnaires/submit/reply", { ...q, answers });
  await request("questionnaires/submit/dismiss", { owner: q }, 409);
  await request("questionnaires/dismiss/dismiss", { owner: { ...q, version: 4 } }, 409);
  await request("questionnaires/dismiss/dismiss", { owner: q });
  await request("questionnaires/dismiss/reply", { ...q, answers }, 410);
  assert.equal(bridge.listPendingQuestionnaires().length, 0);
});

test("10 HTTP: retry and claim use dispatch identity, only a claimed pass can conclude", async t => {
  const { bridge, request, orch } = await fixture(t, true);
  const assignerSessionId = bridge.mainSessionId;
  orch.setReviewer(async () => { throw new Error("offline"); });
  const { sessionId } = orch.dispatchAsync({ requestId: "gate", assignerSessionId, spaceId: null,
    title: "gate", objective: "check", verdictGate: true, runFn: async () => ({ finalText: "done" }) });
  await tick();
  const route = `assignments/${sessionId}`;
  const { generation, taskId, assignedAt, reportKey, review } = await request(route);
  assert.equal(review, "failed");
  const identity = { assignerSessionId, generation, taskId, assignedAt, reportKey };
  orch.setReviewer(async () => ({ revision: 1, verdict: "partial", source: "verifier", evidence: [] }));
  await request(`${route}/retry-review`, {}, 400);
  await request(`${route}/retry-review`, { ...identity, sessionId: "other" }, 400);
  await request(`${route}/retry-review`, { ...identity, userRequested: false }, 409);
  await request(`${route}/retry-review`, { ...identity, generation: 9 }, 409);
  await request(`${route}/retry-review`, { ...identity, assignerSessionId: sessionId }, 409);
  await request(`${route}/retry-review`, identity);
  await tick();
  assert.equal((await request(route)).verdictRevision, 1);
  await request(`${route}/claim-verdict`, { ...identity, revision: 1, reportKey: "old" }, 409);
  await request(`${route}/claim-verdict`, { ...identity, revision: 1 });
  await request(`${route}/conclude`, { ...identity, revision: 1 }, 409);
  const current = orch.getAssignmentFacts(sessionId)!;
  assert.ok(orch.recordVerdict(sessionId, current, { revision: 2, verdict: "pass", source: "verifier", evidence: [] }).ok);
  await request(`${route}/conclude`, { ...identity, revision: 2 }, 409);
  assert.equal(orch.getAssignmentFacts(sessionId)?.completion, undefined);
  await request(`${route}/claim-verdict`, { ...identity, revision: 2 });
  await request(`${route}/conclude`, { ...identity, revision: 2, taskId: "other" }, 409);
  await request(`${route}/conclude`, { ...identity, revision: 2 });
  assert.equal(orch.getAssignmentFacts(sessionId)?.completion?.reason, "review_passed");
});

test("08 HTTP: append rejects wrong owner and duplicate request does not create another generation", async t => {
  const {bridge, request, orch} = await fixture(t,true);
  const assignerSessionId = bridge.mainSessionId;
  const {sessionId} = orch.dispatchAsync({assignerSessionId, spaceId:null, title:"append",objective:"hold", verdictGate:true,
    runFn: ({signal})=>new Promise(resolve=>signal.addEventListener("abort",()=>resolve({finalText:"stopped"}),{once:true}))});
  await tick();
  const route = `assignments/${sessionId}/append`;
  const body = {reason:"next_turn",text:"additional",requestId:"stable-append",assignerSessionId};
  await request(route,{...body,assignerSessionId:"other"},400);
  await request(route,{...body,attachments:["not-linked"]},400);
  await request(route,body);
  await request(route,body);
  assert.equal(orch.getAssignmentFacts(sessionId)?.appendReceipts.length,1);
  orch.cancelAssignment(sessionId,assignerSessionId);
});

test("17 HTTP: preview and download share scope, version, role, revocation and read revision", async t => {
  const {bridge,dir,origin} = await fixture(t,true);
  const file = path.join(dir,"report.txt");
  fs.writeFileSync(file,"first");
  const register = (p:string) => bridge.recordArtifact({sessionId:bridge.mainSessionId, spaceId:null, turnId:"one", name:"审阅.txt", path:p, mimeType:"text/plain", role:"deliverable",size:5, deliveredAtMs:Date.now()});
  const outside = register(path.join(dir,"..","outside.txt"));
  const a = register(file);
  const get = (id:string,action:string,body?:object) => fetch(`${origin}/api/v1/bunny/artifacts/${id}/${action}`,body ? {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)} : {});
  for (const suffix of ["content","download"]) assert.equal((await get(outside.id,suffix)).status,403);
  const first = await get(a.id,"content");
  assert.equal(first.status,200);
  const version = first.headers.get("x-artifact-version");
  assert.ok(version);
  assert.equal(await first.text(),"first");
  const read = {baseRevision:0,version};
  const race=await Promise.all([get(a.id,"read",read),get(a.id,"read",read)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  fs.writeFileSync(file,"second");
  for (const suffix of ["content","download"]) assert.equal((await get(a.id,`${suffix}?expectedVersion=${version}`)).status,409);
  const b = register(file);
  assert.equal(bridge.getArtifact(a.id)?.role,"evidence");
  assert.equal(bridge.getArtifact(b.id)?.role,"deliverable");
  const c = bridge.captureArtifact({ ...b, name:"snapshot.txt" });
  fs.writeFileSync(file,"third");
  const d = bridge.captureArtifact({ ...b, name:"snapshot.txt" });
  assert.equal(await (await get(c.id,"content")).text(),"second");
  assert.equal(await (await get(d.id,"download")).text(),"third");
  assert.equal(bridge.getArtifact(c.id)?.role,"evidence");
  const grantBytes = await get(d.id,'content');
  const scope = {sessionId:bridge.mainSessionId,version:grantBytes.headers.get('x-artifact-version')};
  assert.equal((await get(d.id,'grant',{...scope,sessionId:'other'})).status,403);
  assert.equal((await get(d.id,'grant',{...scope,version:'old'})).status,409);
  const grant = await (await get(d.id,'grant',scope)).json() as {id:string;path:string};
  assert.equal(await (await fetch(origin+grant.path)).text(),'third');
  assert.equal((await get(c.id,'revoke-link',{...scope,grantId:grant.id})).status,404);
  assert.equal((await get(d.id,'revoke-link',{...scope,grantId:grant.id})).status,200);
  assert.equal((await fetch(origin+grant.path)).status,410);
  assert.equal((await get(d.id,'content')).status,200);
  const secondGrant=await (await get(d.id,'grant',scope)).json() as {path:string};
  await get(d.id,'revoke',scope);
  assert.equal((await fetch(origin+secondGrant.path)).status,410);

  assert.equal((await get(b.id,"revoke",{sessionId:"other"})).status,403);
  assert.equal((await get(b.id,"revoke",{sessionId:bridge.mainSessionId})).status,200);
  for (const suffix of ["content","download"]) assert.equal((await get(b.id,suffix)).status,410);
});

test('08 HTTP: stale or partial dispatch snapshots cannot stop, cancel, replace or append to another generation', async t => {
  const {request,bridge,orch}=await fixture(t,true);
  const assignerSessionId=bridge.mainSessionId;
  const {sessionId}=orch.dispatchAsync({assignerSessionId,spaceId:null,title:'owner',objective:'work',runFn:({signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve({finalText:'end'}),{once:true}))});
  await tick();
  const {generation,assignedAt,reportKey,taskId}=orch.getAssignmentFacts(sessionId)!;
  const identity={sessionId,assignerSessionId,generation,assignedAt,reportKey,taskId};
  for (const action of ['stop','cancel','takeover','append']) {
    const route=`assignments/${sessionId}/${action}`;
    await request(route,{...identity,generation:generation+1,objective:'other',prompt:'other'},409);
    await request(route,{assignerSessionId,taskId},409);
    assert.equal(orch.getAssignmentFacts(sessionId)?.state,'running');
  }
  await request(`assignments/${sessionId}/cancel`,identity);
  assert.equal(orch.getAssignmentFacts(sessionId)?.state,'cancelled');
});

test('09 HTTP: original report is retried only after six attempts; concurrent resends cannot reset the budget twice',async t=>{
  const {bridge,orch,request,origin}=await fixture(t,true);
  const assignerSessionId=bridge.mainSessionId;
  let runs=0;
  const {sessionId}=orch.dispatchAsync({assignerSessionId,spaceId:null,title:'result',objective:'report',reportBack:true,originChannel:'IM:offline',runFn:async()=>{runs++; return {finalText:'result'};}});
  await tick(); await tick();
  const {generation,taskId,assignedAt,reportKey,report}=orch.getAssignmentFacts(sessionId)!;
  assert.ok(report);
  const body={sessionId,assignerSessionId,taskId,generation,assignedAt,reportKey,reportId:report.reportId};
  const path=`assignments/${sessionId}/retry-report`;
  await request(path,body,409);
  for(let i=0;i<7;i++) orch.sweepReports(()=>false);
  assert.equal(orch.getAssignmentFacts(sessionId)!.report?.attempts,6);
  await request(path,{...body,reportId:'prior'},409);
  await request(path,{...body,generation:generation+1},409);
  const send = () => fetch(origin + '/api/v1/bunny/' + path, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const responses = await Promise.all([send(),send()]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  await Promise.all(responses.map(r=>r.text()));
  assert.equal(orch.getAssignmentFacts(sessionId)!.report?.attempts,1);
  assert.equal(orch.sweepReports(item=>item.reportId===body.reportId && item.originChannel==='IM:offline').delivered,1);
  await request(path,body,409);
  assert.equal(runs,1);
});
