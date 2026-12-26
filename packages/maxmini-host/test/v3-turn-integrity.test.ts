import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createLocalRuntimeHostV2 } from '../src/runtime/local-runtime-host-v2.js';

async function until(ready: () => boolean) {
  for (let i=0;i<250;i++) { if (ready()) return; await delay(20); }
  assert.fail('timed out waiting for host');
}

async function start(t:TestContext, hold=false) {
  const dir=path.resolve('.tmp');
  fs.mkdirSync(dir,{recursive:true});
  const root=fs.mkdtempSync(path.join(dir,'turn-integrity-'));
  const requests:http.ServerResponse[]=[];
  const wires:{messages:{role:string;content:string}[]}[]=[];
  const llm=http.createServer(async (req,res)=>{
    let raw='';
    for await (const data of req) raw+=data;
    wires.push(JSON.parse(raw));
    requests.push(res);
    if (hold) return;
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: {"choices":[{"delta":{"content":"final text"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(r=>llm.listen(0,'127.0.0.1',r));
  const addr=llm.address();
  assert.ok(addr && typeof addr==='object');
  const host=await createLocalRuntimeHostV2({dataDir:root,workspaceRoot:root,host:'127.0.0.1',port:0,env:{},
    minimaxHomeDir:path.join(root,'none'),compatSkillDirs:[],enableCronLoop:false,enableReportSweepLoop:false});
  t.after(async()=>{
    llm.closeAllConnections();
    await host.stop();
    await new Promise<void>(r=>llm.close(()=>r()));
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  });
  const {origin}=await host.start();
  host.harness.updateConfig({mode:'live',provider:'local-proxy',apiFormat:'openai-chat',model:'test',baseUrl:`http://127.0.0.1:${addr.port}/v1`,allowKeylessLocalBaseUrl:true});
  const sid=host.bridge.mainSessionId;
  const post=(route:string,body:object)=>fetch(`${origin}/api/v1/bunny/sessions/${sid}/${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const send=async (clientMsgId:string)=>{
    const res=await post('messages',{clientMsgId,text:'hello',autoGenerateTitle:false,mode:'next_turn',effort:'low'});
    assert.equal(res.status,202);
    const {turnId}=await res.json() as {turnId:string};
    assert.ok(turnId);
    return turnId;
  };
  return {host,requests,sid,post,send,store:host.hostStore,wires,origin,root};
}

test('06: failed final write rolls back the compressed prefix, assistant row and archive together',async t=>{
  const {store,send,sid,requests,host}=await start(t);
  const history=Array.from({length:60},(_,n)=>({role:'user',content:`item-${n}`,timestamp:n}));
  store.commitSessionHistory(sid,'old',history);
  store.db.exec(`CREATE TEMP TRIGGER fail_write BEFORE INSERT ON maxmini_history_turns BEGIN SELECT RAISE(ABORT,'test_interruption'); END`);
  await send('first');
  await until(()=>requests.length===1&&!host.harness.isSessionBusy(sid));
  assert.deepEqual(store.readSessionHistory(sid),history);
  assert.equal(!!store.getHostConfigValue(`compaction.latest.${sid}`),false,'uncommitted checkpoint became visible');
  assert.equal(store.listPersistedMessages(sid).filter(m=>m.role==='assistant').length,0,'rolled-back answer reinserted');
  store.db.exec('DROP TRIGGER fail_write');
  await send('second');
  await until(()=>requests.length===2&&!host.harness.isSessionBusy(sid));
  const batch=store.getHostConfigValue<{batchId:string}>(`compaction.latest.${sid}`);
  assert.ok(batch?.batchId);
  assert.equal(store.readSessionHistory<{historyCompaction:{batchId:string}}>(sid)?.[0]?.historyCompaction.batchId,batch.batchId);
  assert.equal(store.listPersistedMessages(sid).filter(m=>m.role==='assistant').length,1);
});

test('04: cancellation is scoped to one running turn, stale requests never abort its successor',async t=>{
  const {host,send,sid,requests,post,store}=await start(t,true);
  const cancel=(id:string)=>post(`turns/${encodeURIComponent(id)}/cancel`,{});
  const first=await send('first');
  await until(()=>requests.length===1);
  const second=await send('second');
  assert.equal((await cancel(second)).status,409);
  assert.ok(host.harness.isSessionBusy(sid));
  assert.equal((await cancel(first)).status,202);
  await until(()=>requests.length===2 && requests[0]!.destroyed);
  assert.equal((await cancel(first)).status,409);
  assert.equal(requests[1]!.destroyed,false);
  assert.equal((await cancel(second)).status,202);
  await until(()=>!host.harness.isSessionBusy(sid) && requests[1]!.destroyed);
  assert.equal(store.listPendingTurnQueue(sid).length,0);
  assert.equal(requests.length,2);
  assert.equal((await cancel(second)).status,409);
});

function finish(res:http.ServerResponse, text:string, tool?:{name:string;args:object}) {
  const delta=tool?{tool_calls:[{index:0,id:'call-1',function:{name:tool.name,arguments:JSON.stringify(tool.args)}}]}:{content:text};
  if(!res.headersSent) res.writeHead(200,{'content-type':'text/event-stream'});
  res.end(`data: ${JSON.stringify({choices:[{delta,finish_reason:tool?'tool_calls':'stop'}]})}\n\ndata: [DONE]\n\n`);
}

async function watch(t:TestContext, origin:string) {
  const {cursorSeq,serverEpoch}=await (await fetch(origin+'/api/v1/bunny/bootstrap')).json() as {cursorSeq:number;serverEpoch:string};
  const socket=new WebSocket(`${origin.replace('http:', 'ws:')}/ws/bunny/events?afterSeq=${cursorSeq}&serverEpoch=${serverEpoch}`);
  const events:{type:string;payload:{turnId:string;status?:string;silent?:boolean;outcome?:string;wakeReasons?:string[]}}[]=[];
  socket.onmessage=({data})=>events.push(JSON.parse(String(data)));
  await new Promise<void>((resolve,reject)=>{socket.onopen=()=>resolve();socket.onerror=()=>reject(new Error('WS failed'));});
  t.after(()=>socket.close());
  return events;
}

test('12: human steering discards one unfinished response, resends seven sources in one turn and commits each input once',async t=>{
  const {host,send,post,requests,wires,store,sid,origin}=await start(t,true);
  const events=await watch(t,origin);
  const first=await send('owner');
  await until(()=>requests.length===1);
  requests[0]!.writeHead(200,{'content-type':'text/event-stream'});
  requests[0]!.write('data: {"choices":[{"delta":{"content":"discard-this"}}]}\n\n');
  await until(()=>events.some(e=>e.type==='bunny.message.delta'));
  const origins=['user_answer','task_report','cron','self_reminder','background_task','peer'] as const;
  for (const origin of origins) {
    const admission=host.harness.admitQueuedTurn({sessionId:sid,origin,mode:'preempt',turnId:`turn_${origin}`,clientMsgId:`id_${origin}`,text:`from-${origin}`});
    assert.notEqual(admission.steerOutcome,'preempted');
  }
  assert.equal(requests[0]!.destroyed,false);
  const steer={clientMsgId:'later',text:'new-input',mode:'preempt',autoGenerateTitle:false};
  const ack=await (await post('messages',steer)).json() as {steerOutcome:string};
  assert.equal(ack.steerOutcome,'preempted');
  assert.equal((await post('messages',steer)).status,200);
  await until(()=>requests.length>=2&&requests[0]!.destroyed);
  const retry=wires[1]!.messages;
  for (const value of ['hello',...origins.map(o=>`from-${o}`),'new-input']) {
    assert.equal(retry.filter(m=>m.content===value).length,1,`resend lost or duplicated ${value}`);
  }
  assert.ok(!JSON.stringify(retry).includes('discard-this'));
  finish(requests[1]!,'one-final-answer');
  await until(()=>events.some(e=>e.type==='bunny.turn.ended'));
  assert.deepEqual(events.filter(e=>e.type==='bunny.turn.started').map(e=>e.payload.turnId),[first]);
  assert.equal(events.filter(e=>e.type==='bunny.assistant.response_discarded').length,1);
  assert.deepEqual(events.find(e=>e.type==='bunny.turn.committed')?.payload.wakeReasons,['user',...origins]);
  assert.equal(events.find(e=>e.type==='bunny.turn.ended')?.payload.status,'completed');
  assert.equal(store.listPendingTurnQueue(sid).length,0);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM maxmini_history_turns WHERE session_id=?').get(sid)?.n,1);
  const history=store.readSessionHistory<{role:string;content:string}>(sid)!;
  assert.deepEqual(history.filter(m=>m.role==='user').map(m=>m.content),['hello',...origins.map(o=>`from-${o}`),'new-input']);
  assert.equal(history.filter(m=>m.role==='assistant').length,1);
});

test('12: steering during permission wait leaves the original tool alive and joins its next safe point',async t=>{
  const {host,send,post,requests,wires,store,sid,origin,root}=await start(t,true);
  const first=await send('owner');
  await until(()=>requests.length===1);
  finish(requests[0]!,'',{name:'write_file',args:{path:'approved.txt',content:'exact'}});
  let p:{sessionId:string;requestId:string;version:number}|undefined;
  for (let i=0;i<100&&!p;i++) {
    const snap=await (await fetch(origin+'/api/v1/bunny/bootstrap')).json() as {pendingPermissions:(typeof p)[]};
    p=snap.pendingPermissions[0]; if (!p) await delay(20);
  }
  assert.equal(p?.sessionId,sid);
  const ack=await (await post('messages',{clientMsgId:'interrupt',text:'after-tool',mode:'preempt',autoGenerateTitle:false})).json() as {steerOutcome:string};
  assert.equal(ack.steerOutcome,'waited');
  const reply=await fetch(origin+'/api/v1/bunny/permissions/reply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId:sid,requestIds:[p!.requestId],version:p!.version,decision:'allowOnce'})});
  assert.equal(reply.status,200);
  await until(()=>requests.length>=2);
  assert.equal(fs.readFileSync(path.join(root,'approved.txt'),'utf8'),'exact');
  assert.equal(wires[1]!.messages.at(-1)?.content,'after-tool');
  assert.equal(wires[1]!.messages.filter(m=>m.role==='tool').length,1);
  finish(requests[1]!,'done');
  await until(()=>!host.harness.isSessionBusy(sid));
  assert.equal(store.listPendingTurnQueue(sid).length,0);
  assert.equal(store.listPersistedMessages(sid).find(m=>m.role==='assistant')?.turnId,first);
});

for (const originKind of ['user','cron'] as const) test(`12: silent send_to_user closure respects ${originKind} provenance`, async t=>{
  const {requests,host,sid,origin}=await start(t,true);
  const events=await watch(t,origin);
  host.harness.admitQueuedTurn({sessionId:sid,origin:originKind,turnId:'primary',clientMsgId:'start',text:'hello',effort:'low'});
  await until(()=>requests.length===1);
  finish(requests[0]!,'',{name:'send_to_user',args:{end_turn:true}});
  await until(()=>requests.length===2||events.some(e=>e.type==='bunny.turn.ended'));
  if(originKind==='user') {
    assert.equal(requests.length,2,'human input was silently swallowed');
    finish(requests[1]!,'final text');
  }
  await until(()=>events.some(e=>e.type==='bunny.turn.ended'));
  assert.equal(events.find(e=>e.type==='bunny.turn.ended')?.payload.silent,originKind==='cron');
});

test('06: PostCompact failure cannot turn a durable answer into a failed turn',async t=>{
  const {host,sid,store,origin,send}=await start(t);
  const events=await watch(t,origin);
  store.commitSessionHistory(sid,'old',Array.from({length:60},(_,n)=>({role:'user',content:`item-${n}`,timestamp:n})));
  const original=host.extensionRegistry.runHooks.bind(host.extensionRegistry);
  let observed=false;
  host.extensionRegistry.runHooks=async (...args)=>{
    if(args[0]==='PostCompact') {observed=!!store.getHostConfigValue(`compaction.latest.${sid}`);throw new Error('test post-commit callback failure');}
    return original(...args);
  };
  await send('first');
  await until(()=>events.some(e=>e.type==='bunny.turn.ended'));
  assert.ok(observed);
  assert.equal(events.find(e=>e.type==='bunny.turn.ended')?.payload.status,'completed');
  assert.equal(events.filter(e=>e.type==='bunny.turn.committed').length,1);
  assert.equal(events.filter(e=>e.type==='bunny.hook.post_compact_failed').length,1);
});

test('12: failed provider abort keeps the original call live and consumes the steer at the next safe point', async t => {
  const {host,send,sid,requests,wires,store,origin,post}=await start(t,true);
  const events=await watch(t,origin);
  await send('owner');
  await until(()=>requests.length===1);
  const abort=AbortController.prototype.abort;
  let failures=0;
  const fault=t.mock.method(AbortController.prototype,'abort',function(this:AbortController, reason?:unknown) {
    if (reason instanceof Error && reason.message==='LLM call preempted by new user input') {
      failures++; throw new Error('provider rejected cancellation');
    }
    abort.call(this,reason);
  });
  const ack=await (await post('messages',{clientMsgId:'after-fault',text:'not lost',mode:'preempt',autoGenerateTitle:false})).json() as {steerOutcome:string};
  fault.mock.restore();
  assert.equal(failures,1);
  assert.equal(ack.steerOutcome,'preempt_failed');
  assert.equal(requests[0]!.destroyed,false);
  finish(requests[0]!,'first answer');
  await until(()=>requests.length===2);
  assert.equal(wires[1]!.messages.filter(m=>m.content==='not lost').length,1);
  finish(requests[1]!,'second answer');
  await until(()=>!host.harness.isSessionBusy(sid));
  assert.equal(events.filter(e=>e.type==='bunny.assistant.response_discarded').length,0);
  assert.equal(store.listPendingTurnQueue(sid).length,0);
  assert.equal(store.readSessionHistory<{content:string}>(sid)!.filter(m=>m.content==='not lost').length,1);
});

test('12: simultaneous preempted + merged inputs reuse one request; incompatible effort is handed_back once',async t=>{
  const {host,send,requests,wires,sid,store}=await start(t,true);
  await send('first'); await until(()=>requests.length===1);
  const steer=(text:string,effort:'low'|'high')=>host.harness.admitQueuedTurn({sessionId:sid,clientMsgId:text,text,turnId:`turn_${text}`,mode:'preempt',effort});
  assert.equal(steer('a-input','low').steerOutcome,'preempted');
  assert.equal(steer('b-input','low').steerOutcome,'merged');
  assert.equal(steer('c-input','high').steerOutcome,'handed_back');
  await until(()=>requests.length===2);
  assert.deepEqual(wires[1]!.messages.filter(m=>m.role==='user').map(m=>m.content),['hello','a-input','b-input']);
  finish(requests[1]!,'first answer');
  await until(()=>requests.length===3);
  assert.equal(wires[2]!.messages.at(-1)?.content,'c-input');
  finish(requests[2]!,'second answer');
  await until(()=>!host.harness.isSessionBusy(sid));
  assert.deepEqual(store.readSessionHistory<{role:string;content:string}>(sid)!.filter(m=>m.role==='user').map(m=>m.content),['hello','a-input','b-input','c-input']);
  assert.equal(store.listPendingTurnQueue(sid).length,0);
});

test('12: turn_ended while cancellation unwinds releases the next human input to exactly one successor',async t=>{
  const {host,send,requests,wires,sid,store}=await start(t,true);
  const id=await send('first'); await until(()=>requests.length===1);
  assert.equal(host.harness.cancelTurn(sid,id),true);
  const next={sessionId:sid,clientMsgId:'successor',text:'after-cancel',turnId:'turn_after',mode:'preempt' as const};
  assert.equal(host.harness.admitQueuedTurn(next).steerOutcome,'turn_ended');
  await until(()=>requests.length===2);
  assert.equal(wires[1]!.messages.at(-1)?.content,'after-cancel');
  finish(requests[1]!,'received'); await until(()=>!host.harness.isSessionBusy(sid));
  assert.equal(host.harness.admitQueuedTurn(next).steerOutcome,'turn_ended');
  assert.equal(requests.length,2);
  assert.equal(store.listPendingTurnQueue(sid).length,0);
  assert.equal(store.readSessionHistory<{content:string}>(sid)!.filter(m=>m.content==='after-cancel').length,1);
});

test('13: live harness PTC enforces per-call permission, nesting and batch budget',async t=>{
  const {host,requests,wires,send,sid,root}=await start(t,true);
  const write={tool:'write_file',args:{path:'blocked.txt',content:'forbidden'}};
  await send('ptc');await until(()=>requests.length===1);
  finish(requests[0]!,'',{name:'run_ptc_batch',args:{calls:[{tool:'run_ptc_batch',args:{}},write]}});
  await until(()=>host.bridge.listPendingPermissions().length===1);
  const pending=host.bridge.listPendingPermissions()[0]!;
  assert.equal(pending.toolName,'write_file');
  host.bridge.replyPermissions([pending.requestId],'deny');
  await until(()=>requests.length===2);
  assert.match(JSON.stringify(wires[1]!.messages),/PTC_NESTING_FORBIDDEN/);
  finish(requests[1]!,'',{name:'run_ptc_batch',args:{calls:Array(21).fill(write)}});
  await until(()=>requests.length===3);
  assert.match(JSON.stringify(wires[2]!.messages),/PTC_TOOL_CALL_LIMIT_EXCEEDED/);
  finish(requests[2]!,'done');await until(()=>!host.harness.isSessionBusy(sid));
  assert.equal(fs.existsSync(path.join(root,'blocked.txt')),false);
});

test('18: production memory tool proposes instead of publishing and honors disable mid-turn',async t=>{
  const {host,requests,wires,send,sid,store}=await start(t,true);
  await send('remember');await until(()=>requests.length===1);
  finish(requests[0]!,'',{name:'memory_store',args:{action:'save',content:'review me'}});
  await until(()=>requests.length===2);
  const state=store.memoryReview();assert.equal(state.pending[0]?.sessionId,sid);
  assert.deepEqual(store.searchMemoryEntries('',null,sid),[]);
  assert.ok(store.reviewMemory('disable','',state.revision));
  finish(requests[1]!,'',{name:'memory_store',args:{action:'save',scope:'global',content:'blocked'}});
  await until(()=>requests.length===3);
  assert.match(JSON.stringify(wires[2]!.messages.at(-1)),/memory_disabled/);
  assert.equal(store.memoryReview().pending.length,1);
  finish(requests[2]!,'done');await until(()=>!host.harness.isSessionBusy(sid));
});
