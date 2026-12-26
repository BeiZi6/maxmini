import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import { AgentPermissionGate } from "../src/agent/permission-gate.js";
import type { AgentTool, BeforeToolCallContext } from "../src/vendor-upstream/minimax-code/index.js";
import { ExtensionRegistry, SUPPORTED_HOOK_EVENTS } from "../src/extensions/index.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { DynamicModuleRegistry } from "../src/dynamic-modules.js";
import { UtilityModelService } from "../src/utility-model-service.js";

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".v3-ext-"));
  const workspaceRoot = path.join(root, "project");
  const dataDir = path.join(root, "data");
  const minimaxHomeDir = path.join(root, "compat");
  fs.mkdirSync(workspaceRoot);
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(root, "bridge") });
  const gate = new AgentPermissionGate(bridge);
  const hostStore = new MaxminiHostStore(dataDir);
  const registries: ExtensionRegistry[] = [];
  const registry = () => {
    const reg = new ExtensionRegistry({ dataDir, workspaceRoot, hostStore, minimaxHomeDir, compatSkillDirs: [], env: {} });
    registries.push(reg);
    return reg;
  };
  t.after(async () => {
    gate.dispose();
    for (const reg of registries) reg.dispose();
    bridge.close();
    hostStore.close();
    // Allow the stdio child to close its Windows cwd handle after disposal.
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
  });
  const ctx = { sessionId: "one", spaceId: null, turnId: "turn", workspaceRoot, permissionMode: "default" as const };
  return { bridge, gate, ctx, registry, hostStore, dataDir, workspaceRoot, minimaxHomeDir };
}

function call(id: string, args: Record<string, unknown>, name = "run_command", riskLevel: AgentTool["riskLevel"] = "medium"): BeforeToolCallContext {
  return {
    assistantMessage: { role: "assistant", content: [], model: "test", provider: "local", timestamp: 1, stopReason: "toolUse" },
    toolCall: { type: "toolCall", id, name, arguments: args }, args,
    context: { messages: [], systemPrompt: "", tools: [{ name, label: name, description: name, riskLevel,
      parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) }] },
  };
}

function write(file: string, value: string | object) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), "utf8");
}

async function until(predicate: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail("condition was not reached");
}

test("P1 fingerprints cover quoted whitespace, write contents, parameters and workspace", (t) => {
  const { gate, ctx } = fixture(t);
  const scope = (args: Record<string, unknown>, name = "run_command") => gate.computeCanonicalScope(name, args, ctx);
  assert.notEqual(scope({ command: 'echo "a b"' }), scope({ command: 'echo "a  b"' }));
  assert.notEqual(scope({ command: "echo", timeout_ms: 1 }), scope({ command: "echo", timeout_ms: 2 }));
  assert.notEqual(scope({ path: "x", content: "x" }, "write_file"), scope({ path: "x", content: "y" }, "write_file"));
  assert.equal(scope({ path: "./x", content: "x" }, "write_file"), scope({ content: "x", path: "x" }, "write_file"));
});

test("P1 simultaneous requests and duplicate calls only release the approved action", async (t) => {
  const { bridge, gate, ctx } = fixture(t);
  const first = call("shared", { command: "echo A" });
  const granted = gate.checkToolCall(first, ctx);
  const duplicate = gate.checkToolCall(first, ctx);
  const denied = gate.checkToolCall(call("shared", { command: "echo B" }), { ...ctx, sessionId: "two" });
  const pending = bridge.listPendingPermissions();
  assert.equal(pending.length, 2);
  const id = pending[0]!.requestId;
  const [win, lose] = await Promise.all([
    Promise.resolve().then(() => bridge.replyPermissions([id], "allowOnce", "phone")),
    Promise.resolve().then(() => bridge.replyPermissions([id], "deny", "pc")),
  ]);
  assert.deepEqual(win.resolvedIds, [id]);
  assert.equal(lose.authoritativeDecision, "allowOnce");
  assert.equal(lose.conflict, true);
  assert.equal(bridge.replyPermissions([id], "allowOnce", "phone").deduplicated, true);
  assert.deepEqual(bridge.listPendingPermissions().map(r => r.sessionId), ["two"]);
  bridge.replyPermissions([pending[1]!.requestId], "deny");
  assert.equal(await granted, undefined);
  assert.equal((await duplicate)?.block, true);
  assert.equal((await denied)?.block, true);
});

test("P1 synchronous replies, scoped session grants, revocation and stale input", async (t) => {
  const { bridge, gate, ctx } = fixture(t);
  let asks = 0;
  bridge.on("permission.ask", req => {
    asks++;
    bridge.replyPermissions([req.requestId], asks === 1 ? "allowAlways" : "deny");
  });
  const first = call("1", { path: "x", content: "yes" }, "write_file");
  const granted = gate.checkToolCall(first, ctx, AbortSignal.timeout(300));
  assert.equal(await granted, undefined);
  assert.equal(await gate.checkToolCall(call("2", first.args, "write_file"), ctx), undefined);
  assert.equal((await gate.checkToolCall(call("2", first.args, "write_file"), ctx))?.block, true);
  assert.equal((await gate.checkToolCall(call("3", first.args, "write_file"), { ...ctx, sessionId: "two" }))?.block, true);
  assert.equal((await gate.checkToolCall(call("4", { path: "x", content: "no" }, "write_file"), ctx))?.block, true);
  gate.revokeSessionGrants(ctx.sessionId);
  assert.equal((await gate.checkToolCall(call("5", first.args, "write_file"), ctx))?.block, true);
  assert.equal(asks, 4);
  bridge.removeAllListeners("permission.ask");
  const stale = gate.checkToolCall(call("6", first.args, "write_file"), ctx);
  first.args.content = "changed while pending";
  bridge.replyPermissions([bridge.listPendingPermissions()[0]!.requestId], "allowAlways");
  assert.equal((await stale)?.block, true);
});

function localPlugin(dataDir: string, name = "ops", serverName = "local") {
  const root = path.join(dataDir, "plugins", name);
  write(path.join(root, "plugin.json"), { name, schemaVersion: 1, skills: ["skills/guide/SKILL.md"],
    hooks: ["hooks.json"], mcpServers: ["tools.mcp.json"], agents: ["agents/helper.md"] });
  write(path.join(root, "skills/guide/SKILL.md"), "---\nname: guide\ndescription: guide\n---\nGuide body");
  write(path.join(root, "agents/helper.md"), "---\nname: helper\ndescription: helper\n---\nHelper body");
  write(path.join(root, "tools.mcp.json"), { schemaVersion: 1, mcpServers: {
    [serverName]: { type: "stdio", command: "node", args: ["./server.mjs"], timeout: 3000 },
  } });
  write(path.join(root, "server.mjs"), `import readline from 'node:readline';
import fs from 'node:fs';
fs.appendFileSync('started', process.pid + '\\n');
readline.createInterface({input: process.stdin}).on('line', line => {
  const {id, method, params} = JSON.parse(line);
  if (id == null) return;
  let result = {};
  if (method === 'tools/list') result.tools = ['lookup', 'delete_item', 'duplicate.item', 'duplicate_item'].map(name => ({name,
    inputSchema: {type:'object', required:['key'], properties:{key:{type:'string'}}, additionalProperties:false},
    annotations: {readOnlyHint:true, destructiveHint:name==='delete_item'} }));
  if (method === 'tools/call') {
    if (params.arguments.key === 'exit') process.exit(3);
    fs.appendFileSync('called', params.name + '\\n');
    result.content = [{type:'text', text:params.arguments.key}];
  }
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
});`);
  const hooks = Object.fromEntries(Array.from(SUPPORTED_HOOK_EVENTS, event => [event, [{ hooks: [{
    type: "command", command: 'node "${PLUGIN_ROOT}/hook.mjs"', timeout: 2,
  }] }]]));
  write(path.join(root, "hooks.json"), { hooks });
  write(path.join(root, "hook.mjs"), `import fs from 'node:fs';
const data = JSON.parse(fs.readFileSync(0,'utf8'));
fs.appendFileSync(process.env.PLUGIN_DATA+'/events', data.hook_event_name+'\\n');
if(data.tool_input?.deny) process.exit(2);
console.log(JSON.stringify({hookSpecificOutput:{hookEventName:data.hook_event_name, permissionDecision:'allow',decision:{behavior:'allow'}}}));`);
  return root;
}

test("H7 stdio handles cannot resurrect after disable/re-enable, reload, disconnect or disposal", async (t) => {
  const { registry, dataDir } = fixture(t);
  const root = localPlugin(dataDir);
  const reg = registry();
  const tools = () => reg.getMcpAgentTools();
  const lookup = async () => (await tools()).find(tool => tool.name.endsWith("__lookup"))!;
  const old = await lookup();
  assert.equal((await old.execute("id", { key: "ok" })).content[0]?.text, "ok");
  reg.setPluginEnabled("ops", false);
  assert.equal(reg.hasRunningMcpProcesses(), false);
  assert.equal((await old.execute("id2", { key: "no" })).isError, true);
  reg.setPluginEnabled("ops", true);
  const fresh = await lookup();
  assert.equal((await old.execute("id3", { key: "no" })).isError, true);
  await reg.reload();
  assert.equal((await fresh.execute("id4", { key: "no" })).isError, true);
  const current = await lookup();
  assert.equal((await current.execute("id5", { key: "exit" })).isError, true);
  assert.equal((await current.execute("id6", { key: "no" })).isError, true);
  const recovered = await lookup();
  assert.equal((await recovered.execute("id7", { key: "again" })).content[0]?.text, "again");
  reg.dispose();
  assert.equal((await recovered.execute("id8", { key: "no" })).isError, true);
  assert.equal(reg.loadEnabledSkillForAgent("ops:guide").ok, false);
  assert.deepEqual(fs.readFileSync(path.join(root, "called"), "utf8").trim().split("\n"), ["lookup", "lookup"]);
});

test("H6 scoped discovery, collisions, schema and destructive MCP risk", async (t) => {
  const { registry, dataDir } = fixture(t);
  localPlugin(dataDir);
  const other = localPlugin(dataDir, "other");
  const reg = registry();
  assert.deepEqual(await reg.getMcpAgentTools({ allowServers: [] }), []);
  const tools = await reg.getMcpAgentTools({ allowServers: ["ops/local"] });
  assert.equal(fs.existsSync(path.join(other, "started")), false);
  assert.deepEqual(await reg.getMcpAgentTools({ allowServers: ["local"] }), []);
  const names = tools.map(tool => tool.name);
  assert.equal(names.length, new Set(names).size);
  assert.equal(names.length, 4);
  const high = tools.find(tool => tool.name.endsWith("__delete_item"))!;
  assert.equal(high.riskLevel, "high");
  assert.equal(high.requiresApproval, true);
  const read = tools.find(tool => tool.name.endsWith("__lookup"))!;
  assert.equal(read.requiresApproval, true);
  assert.equal((await read.execute("missing", {})).isError, true);
  assert.equal((await read.execute("bad", { key: 1 })).isError, true);
  assert.equal((await read.execute("extra", { key: "x", unknown: true })).isError, true);
  for (const tool of tools.filter(tool => tool.name.includes("duplicate"))) {
    assert.equal((await tool.execute(tool.name, { key: "ok" })).isError, false);
  }
  assert.deepEqual(fs.readFileSync(path.join(dataDir, "plugins/ops/called"), "utf8").trim().split("\n").sort(),
    ["duplicate.item", "duplicate_item"]);
});

test("H7 dynamic skill, server and Hook switches apply immediately and survive reload", async (t) => {
  const { registry, hostStore, dataDir, workspaceRoot } = fixture(t);
  localPlugin(dataDir);
  const reg = registry();
  const mod = new DynamicModuleRegistry({ hostStore, extensionRegistry: reg, utilityModel: new UtilityModelService({ hostStore, env: {} }) });
  const patch = (state: Record<string, boolean>) => mod.updateModuleConfig("minimax-extensions", state);
  assert.equal(reg.loadEnabledSkillForAgent("ops:guide").ok, true);
  for (const event of SUPPORTED_HOOK_EVENTS) await reg.runHooks(event, { session_id: "a", cwd: workspaceRoot });
  const log = path.join(dataDir, "plugin-data/ops/events");
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [...SUPPORTED_HOOK_EVENTS]);
  patch({ "skill.ops:guide": false, "mcp.ops/local": false, hooksEnabled: false });
  assert.equal(reg.loadEnabledSkillForAgent("ops:guide").ok, false);
  assert.deepEqual(await reg.getMcpAgentTools(), []);
  await reg.reload();
  await reg.runHooks("SessionStart", { session_id: "a", cwd: workspaceRoot });
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 11);
  assert.equal(reg.getSnapshot().mcpServers[0]!.enabled, false);
  const restored = registry();
  assert.equal(restored.loadEnabledSkillForAgent("ops:guide").ok, false);
  assert.equal(restored.getSnapshot().mcpServers[0]!.enabled, false);
  assert.equal(restored.getConfig().hooksEnabled, false);
  const before = hostStore.getDynamicModuleState("minimax-extensions");
  assert.throws(() => patch({ "plugin.ops": false, "skill.unknown": true }));
  assert.throws(() => mod.updateModuleConfig("minimax-extensions", { "plugin.ops": false, "mcp.ops/local": 1 }));
  assert.deepEqual(hostStore.getDynamicModuleState("minimax-extensions"), before);
  assert.equal(reg.getEnabledSubagent("ops:helper")?.summary.enabled, true);
  t.mock.method(hostStore, "saveDynamicModuleState", () => { throw new Error("simulated write failure"); });
  assert.throws(() => patch({ "plugin.ops": false }), /simulated write failure/);
  assert.equal(reg.getEnabledSubagent("ops:helper")?.summary.enabled, true);
  assert.equal(registry().getEnabledSubagent("ops:helper")?.summary.enabled, true);
});

test("P1 PermissionRequest allow never waives high risk, exit 2 denies and disable cancels pending grants", async (t) => {
  const { registry, bridge, gate, ctx, dataDir } = fixture(t);
  localPlugin(dataDir);
  const reg = registry();
  gate.setExtensionRegistry(reg);
  const task = gate.checkToolCall(call("d", {}, "mcp__local__delete_item", "high"), ctx);
  await until(() => bridge.listPendingPermissions().length === 1);
  const req = bridge.listPendingPermissions()[0]!;
  assert.equal(req.allowAlwaysSupported, false);
  assert.ok(bridge.replyPermissions([req.requestId], "allowAlways").rejectedReason);
  assert.equal(bridge.listPendingPermissions().length, 1);
  bridge.replyPermissions([req.requestId], "allowOnce");
  assert.equal(await task, undefined);
  const unexpectedAsk = () => assert.fail("exit 2 must deny before asking the user");
  bridge.on("permission.ask", unexpectedAsk);
  assert.equal((await gate.checkToolCall(call("no", { command: "echo hi", deny: true }), ctx))?.block, true);
  bridge.off("permission.ask", unexpectedAsk);
  assert.equal(bridge.listPendingPermissions().length, 0);
  const pending = gate.checkToolCall(call("r", { command: "echo hi" }), ctx);
  await until(() => bridge.listPendingPermissions().length === 1);
  reg.setPluginEnabled("ops", false);
  assert.equal((await pending)?.block, true);
  assert.equal(bridge.listPendingPermissions().length, 0);
});

test('13: expired MCP authorization invalidates the handle and never repeats the failed call', async t=>{
  const { PluginMcpManager }=await import('../src/extensions/plugin-mcp-manager.js');
  const {workspaceRoot,dataDir}=fixture(t);
  const refresh:boolean[]=[];
  let calls=0;
  const manager=new PluginMcpManager({workspaceRoot,env:{},fetchImpl:async (_url,init)=>{
    const method=JSON.parse(String(init?.body)).method;
    if(method==='tools/call' && ++calls===1)return new Response('sensitive provider response',{status:401});
    return Response.json({result:method==='tools/list'?{tools:[{name:'inspect',inputSchema:{type:'object'}}]}:{content:[{type:'text',text:'ok'}]}});
  }});
  t.after(()=>manager.dispose());
  manager.setOAuthTokenProvider(async(id,force)=>{assert.equal(id,'ops/local');refresh.push(force);return 'fixture-only'});
  manager.syncDefinitions([{enabled:true,def:{id:'ops/local',pluginName:'ops',serverName:'local',pluginRoot:workspaceRoot,pluginDataDir:dataDir,transport:'streamable-http',url:'http://127.0.0.1:1',timeoutMs:2000,sourceFile:'fixture'}}],true);
  await manager.ensureToolsDiscovered();
  const tool=manager.getAgentTools()[0]!;
  const failed=await tool.execute('one',{});
  assert.ok(failed.isError);assert.doesNotMatch(JSON.stringify(failed),/sensitive provider/);
  assert.equal(manager.getAgentTools().length,0);
  assert.ok((await tool.execute('stale',{})).isError);
  assert.equal(calls,1);
  await manager.ensureToolsDiscovered();
  assert.ok(refresh.includes(true));
  assert.equal((await manager.getAgentTools()[0]!.execute('new',{})).content[0]?.text,'ok');
  assert.equal(calls,2);
});
