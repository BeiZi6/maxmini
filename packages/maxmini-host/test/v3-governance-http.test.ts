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
  const get = (id:string,action:string,body?:object) => fetch(`${origin}/api/v1/bunny/artifacts/${id}/${action}`,body ? {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)} : {});
  for (const suffix of ["content","download"]) assert.equal((await get(outside.id,suffix)).status,403);
  const a = register(file);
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
  assert.equal((await get(c.id,"content")).status,410);
  assert.equal(await (await get(d.id,"download")).text(),"third");
  assert.equal(bridge.getArtifact(c.id)?.role,"evidence");
  const grantBytes = await get(d.id,'content');
  const scope = {sessionId:bridge.mainSessionId,version:grantBytes.headers.get('x-artifact-version')};
  assert.equal((await get(d.id,'grant',{...scope,sessionId:'other'})).status,403);
  assert.equal((await get(d.id,'grant',{...scope,version:'old'})).status,409);
  const grant = await (await get(d.id,'grant',scope)).json() as {id:string;path:string};
  assert.equal(await (await fetch(origin+grant.path)).text(),'third');
  assert.equal((await get(c.id,'revoke-link',{...scope,grantId:grant.id})).status,409);
  assert.equal((await get(c.id,'revoke-link',{...scope,version:c.version,grantId:grant.id})).status,404);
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

test('17: separate clients see grant, replacement tombstone, expiry and irreversible withdrawal', async t => {
  const {bridge,dir,origin,request} = await fixture(t,true);
  const sessionId = bridge.mainSessionId;
  const file = path.join(dir,'v.txt');
  const make = (text:string,role:'deliverable'|'evidence'='deliverable') => {
    fs.writeFileSync(file,text);
    return bridge.captureArtifact({sessionId,spaceId:null,turnId:'t',name:'v.txt',path:file,mimeType:'text/plain',role,size:text.length,deliveredAtMs:Date.now()});
  };
  const row = async (id:string) => ((await request('artifacts?includeRevoked=1')).artifacts as Array<{id:string;version:string;revoked:boolean;superseded:boolean;grantState:string;grants:Array<{id:string}>}>).find(x=>x.id===id)!;
  const download = (route:string) => fetch(origin+'/api/v1/bunny/'+route);
  const a=make('one'), scope={sessionId,version:(await row(a.id)).version};
  assert.match(scope.version,/^[a-f0-9]{16}$/);
  const first=await request(`artifacts/${a.id}/grant`,scope,201);
  assert.equal((await row(a.id)).grants[0]?.id,first.id);
  assert.equal((await row(a.id)).grantState,'active');
  const evidence=make('reference','evidence');
  assert.equal(await (await download(`artifacts/${evidence.id}/content`)).text(),'reference');
  const b=make('two');
  const old=await row(a.id);
  assert.ok(old.revoked && old.superseded);
  assert.equal((await fetch(origin+first.path)).status,410);
  for (const action of ['content','download','download?expectedVersion='+scope.version]) assert.equal((await download(`artifacts/${a.id}/${action}`)).status,410);
  await request(`artifacts/${a.id}/grant`,scope,409);
  await request(`artifacts/${b.id}/revoke`,scope,409);
  const fresh={sessionId,version:(await row(b.id)).version};
  const expired=await request(`artifacts/${b.id}/grant`,{...fresh,ttlMs:1},201);
  await new Promise(resolve=>setTimeout(resolve,12));
  assert.equal((await fetch(origin+expired.path)).status,410);
  assert.equal((await row(b.id)).grantState,'expired');
  const active=await request(`artifacts/${b.id}/grant`,fresh,201);
  await request(`artifacts/${b.id}/revoke-link`,{...fresh,grantId:active.id});
  assert.equal((await row(b.id)).grantState,'revoked');
  assert.equal((await fetch(origin+active.path)).status,410);
  assert.equal(await (await download(`artifacts/${b.id}/download?expectedVersion=${fresh.version}`)).text(),'two');
  await request(`artifacts/${b.id}/revoke`,fresh);
  assert.equal((await row(b.id)).revoked,true);
  assert.equal((await download(`artifacts/${b.id}/download`)).status,410);
  assert.deepEqual(((await request('artifacts')).artifacts as {id:string}[]).map(a=>a.id),[evidence.id]);
});

test('02/03: independent clients race on high risk scopes and edited three-step answers', async t => {
  const {bridge,origin,request}=await fixture(t,true);
  const owner={sessionId:bridge.mainSessionId,spaceId:null,version:1};
  const post=(route:string,data:object)=>fetch(`${origin}/api/v1/bunny/${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  for (const [id,riskLevel] of [['a','low'],['b','low'],['c','high']] as const) bridge.askPermission({...owner,requestId:id,toolName:'write_file',summary:'review',canonicalScope:'same-name',fingerprint:id,riskLevel});
  const decision={...owner,requestIds:['a','b'],decision:'allowAlways'};
  await request('permissions/reply',decision,409);
  await request('permissions/reply',{...decision,requestIds:['c']},409);
  await request('permissions/reply',{...decision,requestIds:['a']});
  assert.deepEqual(bridge.listPendingPermissions().map(p=>p.requestId),['b','c']);
  const decisions=await Promise.all(['allowOnce','deny'].map(decision=>post('permissions/reply',{...owner,requestIds:['c'],decision})));
  assert.deepEqual(decisions.map(x=>x.status).sort(),[200,409]);
  const options=[{id:'a',label:'A'},{id:'b',label:'B'}];
  bridge.askQuestionnaire({...owner,requestId:'multi',title:'Choices',agentName:'test',steps:[
    {id:'one',question:'1',options,selectionMode:'single'}, {id:'many',question:'2',options,selectionMode:'multiple'},
    {id:'note',question:'3',options:[],selectionMode:'single',allowFreeText:true}]});
  const route='questionnaires/multi/reply';
  const draft=[{stepId:'one',selectedOptionIds:['a']},{stepId:'many',selectedOptionIds:['a','b']}];
  await request(route,{...owner,answers:draft},400);
  draft[0]!.selectedOptionIds=['b'];
  const answers=[...draft,{stepId:'note',selectedOptionIds:[],freeText:'  edited  '}];
  const variants=[answers,[{stepId:'one',selectedOptionIds:['a']},...answers.slice(1)]];
  const replies=await Promise.all(variants.map(answers=>post(route,{...owner,answers})));
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  const winner=variants[replies.findIndex(r=>r.ok)]!;
  assert.equal((await request(route,{...owner,answers:winner})).alreadyAnswered,true);
  assert.equal(bridge.getQuestionnaireAnswer('multi')!.answers[2]?.freeText,'edited');
  assert.equal(bridge.bunnyDb.prepare("SELECT count(*) AS n FROM local_runtime_assignment_task_events WHERE event_type='user_answer'").get()?.n,1);
});

test('17: JSON relay parts validate version and link on every read, including after revoke', async t=>{
  const {bridge,dir,request,origin}=await fixture(t,true);
  const file=path.join(dir,'binary');
  const bytes=Buffer.alloc(220000,0xff);
  fs.writeFileSync(file,bytes);
  const sessionId=bridge.mainSessionId;
  const a=bridge.captureArtifact({sessionId,spaceId:null,name:'photo.bin',path:file,role:'deliverable',size:bytes.length,mimeType:'application/octet-stream',deliveredAtMs:2});
  const grant=await request(`artifacts/${a.id}/grant`,{sessionId,version:a.version},201);
  const url=`${origin}${grant.path}?format=chunk&expectedVersion=${a.version}&offset=`;
  const first=await (await fetch(url+'0')).json() as {data:string;id:string;total:number};
  assert.equal(first.total,bytes.length);
  assert.equal(first.id,a.id);
  const part=Buffer.from(first.data,'base64');
  assert.ok(part.length<bytes.length && part.length>0);
  const second=await (await fetch(url+part.length)).json() as {data:string};
  assert.deepEqual(Buffer.concat([part,Buffer.from(second.data,'base64')]),bytes);
  await request(`artifacts/${a.id}/revoke-link`,{sessionId,version:a.version,grantId:grant.id});
  assert.equal((await fetch(url+part.length)).status,410);
  await request(`artifacts/${a.id}/download?format=chunk&expectedVersion=old&offset=0`,undefined,409);
  await request(`artifacts/${a.id}/download?format=chunk&expectedVersion=${a.version}&offset=-1`,undefined,400);
});

test('18: scoped memory does not leak across sibling sessions or spaces', (t) => {
  const base = path.resolve('.tmp');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'memory-scope-'));
  const store = new MaxminiHostStore(dir);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  for (const [id, scope, spaceId, sessionId] of [['g','global',null,null],['s','space','x',null],['a','session','x','one'],['b','session','x','two'],['c','session',null,'main']] as const) {
    store.upsertMemoryEntry({id, scope, spaceId, sessionId, title:id, content:'needle', tags:[], sourceSessionId:sessionId, createdAtMs:1, updatedAtMs:1});
  }
  const ids = (space?:string, session?:string) => store.searchMemoryEntries('needle', space, session).map(x=>x.id).sort();
  assert.deepEqual(ids(), ['g']);
  assert.deepEqual(ids('x'), ['g','s']);
  assert.deepEqual(ids('x','one'), ['a','g','s']);
  assert.deepEqual(ids('x','two'), ['b','g','s']);
  assert.deepEqual(ids('y','one'), ['g']);
  assert.deepEqual(ids(undefined,'main'), ['c','g']);
});

test('18: review is durable, explicit, scoped, single-winner and reversible while disabled', async t => {
  const {request,bridge} = await fixture(t,true);
  const sessionId = bridge.mainSessionId;
  const p = await request('memory',{sessionId,content:'private note',id:'overwritten'},201);
  assert.notEqual(p.id,'overwritten');
  const view = await request('memory/review');
  assert.equal((view.pending as any[])[0].sourceSessionId,sessionId);
  assert.deepEqual((await request('memory?sessionId='+sessionId)).entries,[]);
  const approve = {action:'approve',id:p.id,baseRevision:view.revision};
  const saved = await request('memory/review',approve);
  await request('memory/review',{...approve,action:'reject'},409);
  assert.deepEqual((await request('memory')).entries,[]);
  assert.equal(((await request('memory?sessionId='+sessionId)).entries as any[]).length,1);
  const off = await request('memory/review',{action:'disable',baseRevision:saved.revision});
  assert.deepEqual((await request('memory?sessionId='+sessionId)).entries,[]);
  await request('memory',{content:'denied'},403);
  const removed = await request('memory/review',{action:'revoke',id:p.id,baseRevision:off.revision});
  await request('memory/review',{action:'enable',baseRevision:removed.revision});
  assert.deepEqual((await request('memory?sessionId='+sessionId)).entries,[]);
  await request('memory',{scope:'space',content:'bad'},400);
});

test('18: restart preserves pending review and disabled policy without publishing a rejected proposal', t => {
  const dir = fs.mkdtempSync(path.join(path.resolve('.tmp'),'review-'));
  let store = new MaxminiHostStore(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  store.proposeMemory({id:'m',scope:'global',sessionId:null,spaceId:null,title:'review',content:'note',tags:[],sourceSessionId:'origin',createdAtMs:1,updatedAtMs:1});
  assert.ok(store.reviewMemory('disable','',1));
  store.close(); store = new MaxminiHostStore(dir);
  assert.equal(store.memoryReview().pending[0]?.sourceSessionId,'origin');
  assert.equal(store.memoryReview().enabled,false);
  assert.equal(store.reviewMemory('approve','m',2),false);
  assert.ok(store.reviewMemory('reject','m',2));
  assert.ok(store.reviewMemory('enable','',3));
  assert.deepEqual(store.searchMemoryEntries('note'),[]);
});

test('01/11 HTTP: unavailable workbench is partial on cold read and preserves the last good cursor on refresh', async t => {
  const { request, server, bridge } = await fixture(t, true);
  const unavailable = () => { throw new Error('projection unavailable'); };
  const cold = t.mock.method(server.projector, 'snapshot', unavailable);
  const empty = await request('workbench');
  assert.equal(empty.partial, true);
  assert.equal(empty.stale, true);
  assert.equal(empty.asOfSeq, 0);
  cold.mock.restore();
  const space = bridge.createSpace({ name: 'Original' });
  const fresh = await request('workbench');
  assert.ok(JSON.stringify(fresh.inProgressSpaces).includes(space.id));
  const fault = t.mock.method(server.projector, 'snapshot', unavailable);
  bridge.createSpace({ name: 'Later' });
  const previous = { ...fresh, stale: true };
  assert.deepEqual(await request('workbench'), previous);
  assert.deepEqual((await request('bootstrap')).workbench, previous);
  fault.mock.restore();
  const recovered = await request('workbench');
  assert.ok(!recovered.stale && !recovered.partial);
  assert.ok(JSON.stringify(recovered.inProgressSpaces).includes('Later'));
});
