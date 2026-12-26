import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { DecisionModelService, resolveModelEffortCapability, type DecisionModelServiceOptions } from "../src/agent/decision-model-service.js";
import { createMultiProviderStreamFn } from "../src/agent/llm-stream-adapter.js";
import { AgentRuntimeConfigService } from "../src/agent/runtime-config.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MagpieBridgeService } from "../src/magpie/magpie-bridge.js";
import { ModelCatalogService } from "../src/models/model-catalog-service.js";
import { UtilityModelService } from "../src/utility-model-service.js";
import type { ModelSpec } from "../src/vendor-upstream/minimax-code/index.js";

const root = path.resolve(".tmp", "v3-model-path-fixture");
const local = "http://127.0.0.1:43123";
const secret = ["sk", "private-test-value123456"].join("-");
const email = ["somebody", "mail.invalid"].join("@");
const chat = { id: "first", name: "First", protocol: "openai-chat", baseUrl: `${local}/v1`, authMode: "env", apiKeyEnvVar: "CHANNEL_KEY", enabledModels: ["one", "two"] } as const;
const prompt = "请检查项目的并发回归问题并详细解释原因";
const usage = { prompt_tokens: 30, prompt_tokens_details: { cached_tokens: 10 }, completion_tokens: 8, completion_tokens_details: { reasoning_tokens: 3 }, total_tokens: 38 };

function fixture(t: TestContext, fetchImpl: typeof fetch = async () => { throw new Error("unexpected request"); }) {
  // Reuse the production schema without touching the machine's host state.
  const store: MaxminiHostStore = Object.assign(Object.create(MaxminiHostStore.prototype), { db: new DatabaseSync(":memory:") });
  store["initSchema"]();
  t.after(() => store.close());
  const env = { CHANNEL_KEY: secret, MAXMINI_AGENT_API_KEY: "unrelated", MAXMINI_DECISION_API_KEY: "unrelated", MAXMINI_UTILITY_API_KEY: "unrelated" };
  const opts = { hostStore: store, env, fetchImpl };
  const bridge = new MagpieBridgeService({ configDir: root, env, endpointOverride: local, fetchImpl });
  const runtime = new AgentRuntimeConfigService(opts);
  const utility = new UtilityModelService(opts);
  const charges: Array<Parameters<NonNullable<DecisionModelServiceOptions["onDecisionUsage"]>>[0]> = [];
  const decision = new DecisionModelService({ ...opts, onDecisionUsage: (u) => charges.push(u) });
  const catalog = new ModelCatalogService({ ...opts, dataDir: root, magpieBridge: bridge, utilityService: utility });
  catalog.attachRuntimeServices(runtime, decision);
  return { store, runtime, utility, decision, charges, catalog, bridge };
}

function metadata(t: TestContext, files: Record<string, unknown>) {
  const reads: string[] = [];
  t.mock.method(fs, "existsSync", (file: string) => file === root || Object.hasOwn(files, path.basename(file)));
  t.mock.method(fs, "lstatSync", (file: string) => ({ isFile: () => file !== root, isSymbolicLink: () => false, nlink: 1, size: 100 }));
  t.mock.method(fs, "readFileSync", (file: string) => {
    reads.push(path.basename(file));
    return JSON.stringify(files[path.basename(file)]);
  });
  return reads;
}

async function send(apiFormat: ModelSpec["apiFormat"], fetchImpl: typeof fetch) {
  const stream = await createMultiProviderStreamFn({ fetchImpl })(
    { apiFormat, model: "one", baseUrl: `${local}/${apiFormat === "google-generate" ? "v1beta" : "v1"}`, provider: "fixture" },
    { systemPrompt: "", messages: [{ role: "user", timestamp: 1, content: [{ type: "image", mimeType: "image/png", dataBase64: "YWJj" }] }], tools: [] },
    { apiKey: secret }
  );
  return stream.result();
}

test("bridge only reads metadata, anonymizes distinct accounts, ignores unsafe ids and clears stale status", async (t) => {
  let ok = true;
  const { bridge } = fixture(t, async () => ok ? Response.json({ data: [
    { id: "group/g", display_name: email, owned_by: secret, members: [email, "safe"], supported_reasoning_levels: ["high", secret] },
    { id: email }, { id: secret }, { id: "safe" },
  ] }) : new Response(null, { status: 503 }));
  const account = { quota: { user: email, plan: secret, windows: [{ used: 25, name: email, pool: secret, resetsAt: email }] } };
  const reads = metadata(t, { "gateway.json": { host: email, version: secret }, "applied.json": {}, "quotas.json": { [`sample/${email}`]: account, "sample/another": account } });
  const status = await bridge.probe();
  const pools = bridge.readQuotaPools();
  assert.deepEqual(reads.sort(), ["applied.json", "gateway.json", "quotas.json"]);
  assert.equal(pools.length, 2);
  assert.equal(new Set(pools.map((p) => p.id)).size, 2);
  assert.doesNotMatch(JSON.stringify([status, pools]), /@|private-test|somebody|mail_invalid/);
  assert.equal(status.modelCount, 2);
  ok = false;
  await bridge.probe();
  assert.equal(bridge.getModelMetadata("safe"), null);
});

test("unsafe endpoints, reserved bridge auth, invalid env, missing credentials and unavailable models fail closed", async (t) => {
  let requests = 0;
  const fetchImpl: typeof fetch = async () => { requests++; return Response.json({ data: [] }); };
  const { catalog, runtime, decision, utility } = fixture(t, fetchImpl);
  const bad = new MagpieBridgeService({ configDir: root, endpointOverride: "https://forbidden.invalid", fetchImpl });
  assert.equal((await bad.probe()).online, false);
  const input = { ...chat, enabledModels: ["one"] };
  for (const patch of [{ id: "magpie-local" }, { authMode: "magpie-bridge" as const }, { apiKeyEnvVar: "1_KEY" }, { baseUrl: `${local}?key=x` }, { endpoints: { chat: "https://elsewhere.invalid" } }, { name: email }]) {
    assert.throws(() => catalog.upsertProvider({ ...input, ...patch }));
  }
  for (const service of [runtime, utility, decision]) assert.throws(() => service.updateConfig({ baseUrl: "https://user:pass@relay.invalid" }));
  catalog.upsertProvider({ ...input, apiKeyEnvVar: "ABSENT_KEY" });
  await assert.rejects(catalog.fetchProviderModels("first"));
  assert.equal(requests, 0);
  assert.equal(catalog.resolveExecutionTarget("first/one"), null);
  assert.throws(() => catalog.updateRoleBindings({ primary: "no-such/model" }));
  assert.equal(catalog.getRoleBindings().primary, "");
});

test("primary, subtask, utility Responses and Decision Gemini use separate models and channel credentials", async (t) => {
  const calls: Array<{ url: string; headers: Headers; body: string }> = [];
  const { catalog, runtime, utility, decision, store, charges } = fixture(t, async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers), body: String(init?.body) });
    if (String(url).endsWith("/responses")) return Response.json({ output_text: "标题", usage: { input_tokens: 15, output_tokens: 4, input_tokens_details: { cached_tokens: 6 }, output_tokens_details: { reasoning_tokens: 2 } } });
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"effort":"high","reason":"并发检查"}' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 7, totalTokenCount: 17 } });
  });
  catalog.upsertProvider({ ...chat, enabledModels: [...chat.enabledModels] });
  catalog.upsertProvider({ ...chat, id: "helper", protocol: "openai-responses", enabledModels: ["title"] });
  catalog.upsertProvider({ ...chat, id: "judge", protocol: "google-gemini", baseUrl: `${local}/v1beta`, enabledModels: ["flash"] });
  catalog.updateRoleBindings({ primary: "first/one", subtask: "first/two", utility: "helper/title", decision: "judge/flash" });
  assert.equal(runtime.resolveCredentials().apiKey, secret);
  assert.equal(catalog.resolveExecutionCandidates("s", "subtask")[0]?.model, "two");
  assert.equal((await utility.generateTitle({ sessionId: "s", messages: [{ role: "user", content: prompt }] })).title, "标题");
  const input = { targetModel: "gpt-5", sessionId: "s", preference: "auto" as const, prompt: `${prompt} ${email} ${secret}` };
  assert.equal((await decision.decideTurnEffort(input)).resolvedEffort, "high");
  assert.deepEqual(calls.map(c => c.url), [`${local}/v1/responses`, `${local}/v1beta/models/flash:generateContent`]);
  assert.equal(calls[0]?.headers.get("authorization"), `Bearer ${secret}`);
  assert.equal(calls[1]?.headers.get("x-goog-api-key"), secret);
  assert.doesNotMatch(calls[1]!.body, /private-test|somebody/);
  assert.equal(charges[0]?.provider, "judge");
  assert.equal(charges[0]?.inputTokens, 10);
  const row = store.db.prepare("SELECT * FROM usage_events WHERE source_kind='utility'").get();
  assert.equal(row?.provider, "helper");
  assert.equal(row?.cache_read_tokens, 6);
  assert.equal(row?.reasoning_tokens, 2);
  assert.equal(row?.input_tokens, 9);
  catalog.updateRoleBindings({ decision: "heuristic-local" });
  assert.equal((await decision.decideTurnEffort(input)).source, "heuristic-fallback");
  assert.equal(catalog.resolveExecutionCandidates("s", "decision").length, 0);
  assert.ok(!JSON.stringify(catalog.getCatalogSnapshot()).includes(secret));
});

for(const role of ['decision','utility'] as const)test(`05: ${role} keeps reported cache and unclassified total`,async t=>{
  const {catalog,utility,decision,charges,store}=fixture(t,async()=>Response.json({
    choices:[{message:{content:role==='decision'?'{"effort":"high"}':'title'}}],usage:{...usage,total_tokens:78},
  }));
  catalog.upsertProvider({...chat,enabledModels:[...chat.enabledModels]});
  catalog.updateRoleBindings({primary:'first/one',[role]:'first/two'});
  if(role==='decision'){
    await decision.decideTurnEffort({targetModel:'gpt-5',sessionId:'s',preference:'auto',prompt});
    assert.equal(charges.length,1);assert.equal(charges[0]?.inputTokens,20);
    assert.deepEqual(charges[0],{...charges[0],model:'two',cacheReadTokens:10,reasoningTokens:3,totalTokens:78});
  }else{
    await utility.generateTitle({sessionId:'s',messages:[{role:'user',content:prompt}]});
    const w=store.getFullUsageDashboard({sessionId:'s'}).windows.days30;
    assert.equal(w.cacheReadTokens,10);assert.equal(w.totalTokens,78);assert.equal(w.unattributedTokens,40);
  }
});

test("nested groups expand enabled members only, clamp per model, preserve auto and reject cycles", (t) => {
  const { catalog } = fixture(t);
  catalog.upsertProvider({ ...chat, enabledModels: [...chat.enabledModels] });
  const group = { name: "Group", source: "local", disabledMembers: [], routing: "order", sinkOnRateLimit: false, affinity: "off", defaultEffort: "auto" } as const;
  catalog.saveRoutingGroup({ ...group, disabledMembers: [], id: "inner", members: ["first/one", "first/two"] });
  catalog.saveRoutingGroup({ ...group, disabledMembers: [], id: "outer", members: ["group/inner", "first/two"] });
  assert.throws(() => catalog.saveRoutingGroup({ ...group, disabledMembers: [], id: "inner", members: ["group/outer"] }));
  catalog.upsertOverride({ providerId: "first", modelId: "one", supportedEfforts: ["low", "high"], modalities: ["image", "text"] });
  assert.equal(catalog.setSessionModelOverride("s", { modelRef: "group/outer", effort: "minimal" }).effort, "low");
  assert.equal(catalog.setSessionModelOverride("s", { modelRef: "group/outer" }).effort, "low");
  assert.equal(catalog.setSessionModelOverride("s", { modelRef: "group/outer", effort: "auto" }).effort, "auto");
  const candidates = catalog.resolveExecutionCandidates("s");
  assert.deepEqual(candidates.map(x => x.model), ["one", "two"]);
  assert.equal(candidates[0]?.sinkOnRateLimit, false);
  catalog.updateProviderEnabledModels("first", ["two"]);
  assert.equal(catalog.resolveExecutionTarget("group/outer")?.modelId, "two");
  assert.equal(catalog.resolveExecutionTarget("first/one"), null);
});

test("advertised binary and explicitly empty effort tables take precedence over family guesses", () => {
  const model = { id: "gpt-5", displayName: "test", contextWindow: 512 };
  assert.equal(resolveModelEffortCapability(model.id, { ...model, reasoningLevels: ["on", "off"] }).kind, "binary");
  assert.equal(resolveModelEffortCapability(model.id, { ...model, reasoningLevels: [] }).kind, "fixed_only");
});

test("JSON and SSE usage normalize cache and reasoning without double counting across four protocols", async () => {
  const cases: Array<[ModelSpec["apiFormat"], object]> = [
    ["openai-chat", { choices: [{ message: { content: "ok" } }], usage }],
    ["openai-responses", { output_text: "ok", usage: { input_tokens: 30, output_tokens: 8, input_tokens_details: { cached_tokens: 10 }, output_tokens_details: { reasoning_tokens: 3 } } }],
    ["anthropic-messages", { content: [{ type: "text", text: "ok" }], usage: { input_tokens: 20, output_tokens: 8, cache_read_input_tokens: 10, reasoning_tokens: 3 } }],
    ["google-generate", { candidates: [{ content: { parts: [{ text: "ok" }] } }], usageMetadata: { promptTokenCount: 30, cachedContentTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 3 } }],
  ];
  for (const [format, data] of cases) {
    let request = "";
    const msg = await send(format, async (url, init) => {
      assert.ok(!String(url).includes(secret));
      assert.equal(init?.redirect, "error");
      request = String(init?.body);
      return Response.json(data);
    });
    assert.match(request, /YWJj/);
    assert.equal(msg.usage?.cacheWriteTokens, undefined, 'omitted cache writes are not a reported zero');
    assert.deepEqual(msg.usage, { inputTokens: 20, outputTokens: 8, cacheReadTokens: 10, reasoningTokens: 3, totalTokens: 38, estimated: false }, format);
  }
  const sse = await send("openai-chat", async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }], usage })}\n\n`, { headers: { "content-type": "text/event-stream" } }));
  assert.equal(sse.usage?.reasoningTokens, 3);
  assert.equal(sse.usage?.inputTokens, 20);
});

test("gateway errors stay retryable without exposing response bytes or manufacturing successful empty replies", async () => {
  const fail = await send("openai-chat", async () => new Response(secret, { status: 429 }));
  assert.match(fail.errorMessage!, /429/);
  assert.ok(!fail.errorMessage!.includes(secret));
  const empty = await send("openai-chat", async () => Response.json({}));
  assert.equal(empty.stopReason, "error");
});
