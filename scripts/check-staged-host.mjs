// Windows package acceptance. No installed profile, registry, default port or PATH Node.
// node scripts/check-staged-host.mjs <staged runtime> <screen binary> [--live]
// --live forwards synthetic tool requests to the actual local Magpie gateway.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const runtime = path.resolve(process.argv[2]);
const screenBin = path.resolve(process.argv[3]);
const live = process.argv.includes('--live');
const node = path.join(runtime, 'node.exe');
const host = path.join(runtime, 'maxmini-host');
const cli = path.join(host, 'dist/packages/maxmini-host/src/cli.js');
const root = path.resolve(import.meta.dirname, '../.tmp');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'Sunny 隔离验证 '));
const workspace = path.join(dir, 'workspace');
const screenToken = randomBytes(32).toString('hex');
const internalToken = randomBytes(32).toString('hex');
const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: path.join(process.env.SystemRoot, 'System32'),
  USERPROFILE: dir, HOME: dir, TEMP: dir, TMP: dir, LOCALAPPDATA: dir, APPDATA: dir, MAGPIE_CONFIG_DIR: path.join(dir, 'gateway') };
const children = new Set();
const stats = { live, checks: [], calls: [], tools: [] };
let step = 'startup';
function check(label, condition) { if (!condition) throw Error(label); stats.checks.push(label); }
function launch(bin, args, extra, pattern) {
  const child = spawn(bin, args, { cwd: path.dirname(cli), env: { ...env, ...extra }, windowsHide: true, stdio: 'pipe' });
  children.add(child);
  child.once('exit', () => children.delete(child));
  child.stderr.resume();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('start timeout')), 18000);
    let text = '';
    child.stdout.on('data', data => {
      text += data;
      const match = pattern.exec(text);
      if (match) { clearTimeout(timer); resolve([child, match[1]]); }
    });
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('exit', code => { clearTimeout(timer); reject(Error(`exit ${code}`)); });
  });
}
let proxy, origin, daemon, screenAddr, ws;
async function request(url, body, options = {}) {
  const response = await fetch(origin + url, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(8000), ...options });
  return { status: response.status, data: await response.json() };
}
async function get(url) { const {status, data} = await request(url); assert.equal(status, 200); return data; }
const bootstrap = () => get('/api/v1/bunny/bootstrap');
async function start(discover) {
  [daemon, origin] = await launch(node, [cli, 'start', '--data-dir', dir, '--host', '127.0.0.1', '--port', '0',
    '--shutdown-on-stdin-eof', ...(discover ? [] : ['--no-magpie-probe'])], { MAXMINI_SCREEN_LISTEN: screenAddr,
    MAXMINI_SCREEN_TOKEN: screenToken, MAXMINI_INTERNAL_SHUTDOWN_TOKEN: internalToken }, /listening on (http:\/\/127\.0\.0\.1:\d+)/);
  return get('/healthz');
}
async function stop(stdin) {
  ws?.close();
  const exit = once(daemon, 'exit', {signal: AbortSignal.timeout(11000)});
  if (stdin) daemon.stdin.end();
  else {
    const r = await request('/internal/shutdown', {}, {headers: {'X-Maxmini-Internal-Token': internalToken}});
    check('internal shutdown accepted', r.status === 200 && r.data.shuttingDown);
  }
  const [code] = await exit;
  check(stdin ? 'EOF shutdown' : 'graceful shutdown', code === 0 && !fs.existsSync(path.join(dir,'host.lock')));
}
const events = [];
async function watch(snapshot) {
  ws = new WebSocket(`${origin.replace('http:', 'ws:')}/ws/bunny/events?afterSeq=${snapshot.cursorSeq}&serverEpoch=${snapshot.serverEpoch}`);
  ws.onmessage = ({data}) => events.push(JSON.parse(data));
  await once(ws, 'open', {signal: AbortSignal.timeout(4000)});
}
async function watchGateway() {
  // Only model listing, inference and read-only MCP discovery. Never forward credentials or log content.
  proxy = http.createServer(async (req,res) => {
    try {
      const listing = req.method === 'GET' && req.url === '/v1/models';
      const discovery = req.method === 'POST' && req.url === '/mcp/magpie/web-search';
      if (!listing && !discovery && (req.url !== '/v1/chat/completions' || req.method !== 'POST' || stats.calls.length >= 7)) return res.writeHead(403).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = listing ? undefined : Buffer.concat(chunks);
      const payload = body && JSON.parse(body);
      if (discovery) {
        const methods = stats.mcp ??= [];
        if (methods.length >= 6 || payload.method !== ['initialize','notifications/initialized','tools/list'][methods.length%3]) return res.writeHead(403).end();
        methods.push(payload.method);
      }
      const entry = payload && !discovery && { model: payload.model, effort: payload.reasoning_effort ?? (payload.thinking?.type === 'enabled' ? 'on' : payload.thinking?.type === 'disabled' ? 'off' : null), tools: payload.tools?.length ?? 0 };
      if (entry) {
        if (!/^[\w./:-]{1,90}$/.test(entry.model)) return res.writeHead(400).end();
        stats.calls.push(entry);
      } else if (listing) stats.probes = (stats.probes ?? 0) + 1;
      const transport = new AbortController();
      res.once('close', () => {
        if (!res.writableFinished) {
          transport.abort();
          if (entry) entry.disconnected = true;
        }
      });
      const upstream = await fetch(`http://127.0.0.1:3425${req.url}`, {method: req.method, body, headers: {'content-type':'application/json',accept:'application/json, text/event-stream'},
        signal: AbortSignal.any([transport.signal, AbortSignal.timeout(60000)]), redirect: 'error'});
      if (entry) entry.status = upstream.status;
      res.writeHead(upstream.status, {'content-type':upstream.headers.get('content-type') ?? 'application/json'});
      for await (const chunk of upstream.body) res.write(chunk);
      res.end();
    } catch { if (!res.headersSent) res.writeHead(502); res.end(); }
  });
  proxy.listen(0,'127.0.0.1'); await once(proxy,'listening');
  fs.mkdirSync(env.MAGPIE_CONFIG_DIR);
  fs.writeFileSync(path.join(env.MAGPIE_CONFIG_DIR, 'gateway.json'), JSON.stringify({addr:'127.0.0.1:'+proxy.address().port}));
}
try {
  step = 'package';
  for (const file of [node, cli, screenBin, path.join(host,'node_modules/ws/LICENSE'), path.join(host,'dist/licenses/NOTICE')]) assert.ok(fs.statSync(file).size > 0);
  const prompt = JSON.parse(execFileSync(node, [cli, 'prompt', '--json'], { env, cwd: dir, windowsHide: true, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }));
  check('bundled prompt', prompt.sourcePath === path.join(host, 'dist/docs/AGENT_SETUP_PROMPT.md') && prompt.promptText.includes('doctor --json'));
  step = 'screen';
  [,screenAddr] = await launch(screenBin, ['serve','--listen','127.0.0.1:0'], {MAXMINI_SCREEN_TOKEN:screenToken}, /listening on (127\.0\.0\.1:\d+) \(auth=true\)/);
  const screenGet = async url => (await fetch(`http://${screenAddr}${url}`, {headers:{Authorization:`Bearer ${screenToken}`},redirect:'error'})).json();
  const screen = await screenGet('/healthz');
  const screenDirect = await screenGet('/api/v1/screen/status');
  check('screen requires authentication', (await fetch(`http://${screenAddr}/healthz`)).status === 401);
  step = 'unconfigured';
  const first = await start(false);
  stats.initial = {version:first.hostVersion, mode:first.runtime.mode, ready:first.runtime.ready, reason:!!first.runtime.missingReason};
  check('unconfigured guidance', first.hostVersion === '0.3.0' && first.runtime.mode === 'live-harness' && !first.runtime.ready && first.runtime.missingReason);
  check('workspace and SQLite isolation', [workspace,'host-data/maxmini-host.sqlite','bunny-data/bunny/data/bunny.sqlite'].every(p=>fs.existsSync(path.resolve(dir,p))));
  const screenStatus = await get('/api/v1/screen/status');
  stats.screen = {backend:screen.backend};
  assert.deepEqual(screenStatus,screenDirect);
  check('screen authenticated proxy', screen.service === 'maxmini-screen' && screen.epochId && screenStatus.epochId === screen.epochId);
  const snap = await bootstrap();
  check('workbench', snap.workbench && snap.mainSessionId && snap.sessions.length);
  await stop(true);
  if (live) await watchGateway();
  step = 'restart';
  const second = await start(live);
  const current = await bootstrap();
  check('stable device and new epoch', first.deviceId && first.deviceId === second.deviceId && current.serverEpoch !== snap.serverEpoch);
  await watch(snap);
  for (let i=0; i<30 && !events.length; ++i) await wait(50);
  check('epoch snapshot notice', events[0]?.type === 'bunny.seq_expired');
  ws.close(); await watch(current);
  const sid = current.mainSessionId;
  const messages = `/api/v1/bunny/sessions/${sid}/messages`;
  if (live) {
    step = 'model';
    stats.modelCount = current.magpie.modelCount;
    check('live catalog', current.magpie.online && second.runtime.ready && current.magpie.modelCount > 0);
    check('Magpie MCP tool discovery', current.magpie.mcpSearchReady && stats.mcp?.join(',') === 'initialize,notifications/initialized,tools/list');
    const selected = process.argv.find(arg=>arg.startsWith('--model='))?.slice(8);
    if (selected) {
      const r = await request(`/api/sessions/${sid}/model`, { modelRef:selected, effort:'low' }, { method:'PATCH' });
      check('session model', r.status === 200);
    }
    const mark = 'SUNNY-'+randomUUID().slice(0,8);
    const target = path.join(workspace, 'result.txt');
    fs.writeFileSync(path.join(workspace,'source.txt'), mark);
    const payload = {clientMsgId:randomUUID(), autoGenerateTitle:false, mode:'next_turn', effort:'low',
      text:'这是一次工作目录内的文件复制验收。请先调用 read_file 读取相对路径 source.txt，再使用 write_file 将原文写入相对路径 result.txt。只允许这两个文件操作，不要调用命令、联网或派发任务。成功后回复复制的原文。'};
    const send = await request(messages, payload);
    check('turn accepted', send.status === 202);
    check('deduplicated', (await request(messages, payload)).data.deduplicated);
    step = 'tool execution';
    const deadline = Date.now()+120000;
    let granted = false;
    while (Date.now()<deadline && !events.some(e=>e.type==='bunny.turn.ended')) {
      const pending = (await bootstrap()).pendingPermissions;
      for (const p of pending) {
        check('exact write scope', !granted && p.sessionId === sid && p.toolName === 'write_file' && p.summary.endsWith(target));
        const reply = actorId => request('/api/v1/bunny/permissions/reply', {sessionId:sid,actorId,version:p.version,requestIds:[p.requestId],decision:'allowOnce'});
        const replies = await Promise.all([reply('desktop'), reply('ios')]);
        stats.approvalHTTP = replies.map(r=>r.status);
        check('approval race', replies.some(r=>r.status===200) && replies.every(r=>[200,409].includes(r.status)));
        granted = true;
      }
      await wait(200);
    }
    stats.tools = events.filter(e=>e.type==='bunny.tool.end').map(e=>[e.payload.toolName, !e.payload.isError]);
    const done = events.find(e=>e.type==='bunny.turn.ended');
    check('turn completed', done && done.payload.status === 'completed' && done.payload.turnId === send.data.turnId);
    const index = type => events.findIndex(e=>e.type==='bunny.'+type && e.payload.turnId===send.data.turnId);
    const registered = index('turn.tools_registered');
    const names = events[registered]?.payload.tools;
    check('registered file tools', names?.includes('read_file') && names.includes('write_file'));
    const toolSteps = events.flatMap((e,i)=>e.type==='bunny.tool.start'||e.type==='bunny.tool.end'?[i]:[]);
    check('register execute commit end', registered < toolSteps[0] && toolSteps.at(-1) < index('turn.committed') && index('turn.committed') < index('turn.ended'));
    check('read and exactly one write',granted && stats.tools.some(([n,ok])=>n==='read_file'&&ok) && stats.tools.filter(([n,ok])=>n==='write_file'&&ok).length===1 && fs.readFileSync(target,'utf8').trim()===mark);
    step = 'audit';
    const {audits} = await get(`/api/v1/runtime/turn-audits?sessionId=${sid}`);
    const audit = audits.find(a=>a.turnId===done.payload.turnId);
    stats.audit = audit && {model:audit.model,requested:audit.requestedEffort,effort:audit.resolvedEffort,format:audit.apiFormat};
    const outbound=stats.calls.filter(c=>c.tools);
    check('wire model and audit', audit && outbound.length && outbound.every(c=>c.model===audit.model && c.status===200 && (c.effort==='none'?'off':c.effort)===audit.resolvedEffort));
    check('one gateway probe per start', stats.probes === 1);
    step = 'live cancellation';
    const before = stats.calls.length;
    const next = await request(messages,{...payload,clientMsgId:randomUUID(),text:'请用中文介绍四季的变化，约五百字，不调用工具。'});
    check('second turn accepted',next.status===202 && !!next.data.turnId);
    const route = `/api/v1/bunny/sessions/${sid}/turns/${encodeURIComponent(next.data.turnId)}/cancel`;
    for(let i=0;i<500 && !stats.calls[before]?.status;i++) await wait(20);
    check('live response opened',stats.calls[before]?.status===200);
    check('cancel accepted',(await request(route,{})).status===202);
    const ended = ()=>events.find(e=>e.type==='bunny.turn.ended' && e.payload.turnId===next.data.turnId);
    for(let i=0;i<250 && (!ended() || !stats.calls[before].disconnected);i++) await wait(20);
    check('cancel transport closed',stats.calls[before].disconnected && stats.calls.length===before+1);
    check('cancel terminal',ended()?.payload.status==='cancelled' || ended()?.payload.status==='canceled');
    check('expired cancellation rejected',(await request(route,{})).status===409);
    await stop(false); await start(true);
    check('persisted real response', (await get(messages)).messages.some(m=>m.role==='assistant' && m.markdown.includes(mark)));
  }
  await stop(false);
  stats.ok = true;
} catch (err) {
  stats.failed = step;
  stats.reason = err.name === 'Error' && /^[\w .-]{1,60}$/.test(err.message) ? err.message : err.code ?? err.name;
  stats.line = err.stack?.match(/check-staged-host\.mjs:(\d+)/)?.[1];
  process.exitCode = 1;
} finally {
  ws?.close();
  proxy?.close(); proxy?.closeAllConnections();
  await Promise.all([...children].map(async c => { const exited = once(c,'exit',{signal:AbortSignal.timeout(3000)}).catch(()=>{}); c.kill(); await exited; }));
  console.log(JSON.stringify(stats));
  fs.rmSync(dir, {recursive:true,force:true,maxRetries:4});
}
