import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  AgentPermissionGate,
  AgentRuntimeConfigService,
  buildAnthropicMessages,
  buildGeminiContents,
  createMultiProviderStreamFn,
  trimSessionHistoryToTurnBoundary,
  updateSpaceContextLatestProgress,
} from "../src/agent/index.js";
import { runConfigGet, runConfigSet } from "../src/cli-commands.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import {
  BraveByokSearchPlugin,
  ExaByokSearchPlugin,
  SearchPluginRegistry,
  SearchProviderError,
  TavilyByokSearchPlugin,
  createDefaultSearchConfig,
  htmlToMarkdown,
  isLoopbackIp,
  isPrivateOrReservedIp,
  safeWebFetch,
} from "../src/search/index.js";
import type { AgentMessage, LlmContext } from "../src/vendor-upstream/minimax-code/index.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listenServer(server: http.Server): Promise<{ origin: string; port: number }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ origin: `http://127.0.0.1:${port}`, port });
    });
  });
}

// ---------------------------------------------------------------------------
// 1. CLI config set numeric/boolean parsing & persistence across restart
// ---------------------------------------------------------------------------
test("CLI config set parses all runtime.* and search.* numeric/boolean keys, persists across restart, and rejects invalid values", () => {
  const dir = makeTempDir("maxmini-audit-cli-");
  try {
    assert.equal(runConfigSet({ dataDir: dir, key: "runtime.maxTurns", rawValue: "16" }).value, 16);
    assert.equal(runConfigSet({ dataDir: dir, key: "runtime.timeoutMs", rawValue: "60000" }).value, 60000);
    assert.equal(runConfigSet({ dataDir: dir, key: "runtime.allowKeylessLocalBaseUrl", rawValue: "true" }).value, true);

    assert.equal(runConfigSet({ dataDir: dir, key: "search.enabled", rawValue: "false" }).value, false);
    assert.equal(runConfigSet({ dataDir: dir, key: "search.fallbackEnabled", rawValue: "false" }).value, false);
    assert.equal(runConfigSet({ dataDir: dir, key: "search.timeoutMs", rawValue: "10000" }).value, 10000);
    assert.equal(runConfigSet({ dataDir: dir, key: "search.maxResults", rawValue: "10" }).value, 10);
    assert.equal(runConfigSet({ dataDir: dir, key: "search.localMcp.enabled", rawValue: "false" }).value, false);
    assert.equal(runConfigSet({ dataDir: dir, key: "search.localMcp.timeoutMs", rawValue: "15000" }).value, 15000);

    // Read back via runConfigGet
    assert.equal(runConfigGet({ dataDir: dir, key: "runtime.maxTurns" }).value, 16);
    assert.equal(runConfigGet({ dataDir: dir, key: "runtime.timeoutMs" }).value, 60000);
    assert.equal(runConfigGet({ dataDir: dir, key: "runtime.allowKeylessLocalBaseUrl" }).value, true);
    assert.equal(runConfigGet({ dataDir: dir, key: "search.enabled" }).value, false);
    assert.equal(runConfigGet({ dataDir: dir, key: "search.fallbackEnabled" }).value, false);
    assert.equal(runConfigGet({ dataDir: dir, key: "search.timeoutMs" }).value, 10000);
    assert.equal(runConfigGet({ dataDir: dir, key: "search.maxResults" }).value, 10);
    assert.equal(runConfigGet({ dataDir: dir, key: "search.localMcp.enabled" }).value, false);
    assert.equal(runConfigGet({ dataDir: dir, key: "search.localMcp.timeoutMs" }).value, 15000);

    // Simulate process restart with fresh store & services
    const freshStore = new MaxminiHostStore(path.join(dir, "host-data"));
    try {
      const rtCfg = new AgentRuntimeConfigService({ hostStore: freshStore }).getConfig();
      assert.equal(rtCfg.maxTurns, 16);
      assert.equal(rtCfg.timeoutMs, 60000);
      assert.equal(rtCfg.allowKeylessLocalBaseUrl, true);

      const srCfg = new SearchPluginRegistry({ hostStore: freshStore, dataDir: dir }).getConfig();
      assert.equal(srCfg.enabled, false);
      assert.equal(srCfg.fallbackEnabled, false);
      assert.equal(srCfg.timeoutMs, 10000);
      assert.equal(srCfg.maxResults, 10);
      assert.equal(srCfg.localMcp.enabled, false);
      assert.equal(srCfg.localMcp.timeoutMs, 15000);
    } finally {
      freshStore.close();
    }

    // Reject malformed integer / boolean values
    for (const [key, badVal] of [
      ["runtime.maxTurns", "abc"],
      ["runtime.maxTurns", "-2"],
      ["runtime.maxTurns", "3.5"],
      ["runtime.timeoutMs", "0"],
      ["search.maxResults", "10px"],
      ["search.localMcp.timeoutMs", "NaN"],
      ["runtime.allowKeylessLocalBaseUrl", "yes"],
      ["search.enabled", "nope"],
      ["search.fallbackEnabled", "2"],
      ["search.localMcp.enabled", "off"],
    ] as const) {
      assert.throws(() => runConfigSet({ dataDir: dir, key, rawValue: badVal }), /requires/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. Multi-provider tool-call serialization & OpenAI Responses SSE streaming
// ---------------------------------------------------------------------------
test("Anthropic & Gemini builders merge consecutive toolResult messages into a single user turn", () => {
  const ctx: LlmContext = {
    systemPrompt: "You are Sunny.",
    tools: [],
    messages: [
      { role: "user", content: "Search two docs", timestamp: 1 },
      {
        role: "assistant",
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        stopReason: "toolUse",
        timestamp: 2,
        content: [
          { type: "toolCall", id: "tc_1", name: "web_search", arguments: { query: "first" } },
          { type: "toolCall", id: "tc_2", name: "web_search", arguments: { query: "second" } },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "tc_1",
        toolName: "web_search",
        content: [{ type: "text", text: "result 1" }],
        isError: false,
        timestamp: 3,
      },
      {
        role: "toolResult",
        toolCallId: "tc_2",
        toolName: "web_search",
        content: [{ type: "text", text: "result 2" }],
        isError: false,
        timestamp: 4,
      },
    ],
  };

  // Anthropic: strictly alternating [user, assistant, user] with 2 tool_result blocks
  const anth = buildAnthropicMessages(ctx);
  assert.equal(anth.length, 3);
  assert.deepEqual(anth.map((m) => m.role), ["user", "assistant", "user"]);
  const anthToolBlocks = anth[2]!.content as Array<{ type: string; tool_use_id: string }>;
  assert.equal(anthToolBlocks.length, 2);
  assert.equal(anthToolBlocks[0]!.type, "tool_result");
  assert.equal(anthToolBlocks[0]!.tool_use_id, "tc_1");
  assert.equal(anthToolBlocks[1]!.tool_use_id, "tc_2");

  // Gemini: strictly alternating [user, model, user] with 2 functionResponse parts
  const gem = buildGeminiContents(ctx);
  assert.equal(gem.length, 3);
  assert.deepEqual(gem.map((m) => m.role), ["user", "model", "user"]);
  const gemParts = gem[2]!.parts as Array<{ functionResponse: { name: string; response: { result: string } } }>;
  assert.equal(gemParts.length, 2);
  assert.equal(gemParts[0]!.functionResponse.response.result, "result 1");
  assert.equal(gemParts[1]!.functionResponse.response.result, "result 2");
});

test("OpenAI /v1/responses SSE maps item_id -> call_id across function_call_arguments.delta and .done", async () => {
  let reqCount = 0;
  const server = http.createServer((_req, res) => {
    reqCount += 1;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    if (reqCount === 1) {
      // Scenario A: added carries id + call_id; delta carries ONLY item_id; done carries ONLY item_id
      res.write(`data: ${JSON.stringify({
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "fc_item_99", type: "function_call", call_id: "call_abc_1", name: "web_search", arguments: "" },
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        type: "response.function_call_arguments.delta",
        output_index: 0,
        item_id: "fc_item_99",
        delta: '{"query":"maxmini',
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        type: "response.function_call_arguments.delta",
        output_index: 0,
        item_id: "fc_item_99",
        delta: ' harness","max_results":5}',
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        type: "response.function_call_arguments.done",
        output_index: 0,
        item_id: "fc_item_99",
        arguments: '{"query":"maxmini harness","max_results":5}',
      })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "response.completed", response: { output: [] } })}\n\n`);
      res.end();
      return;
    }

    // Scenario B: only added + function_call_arguments.done (no delta events)
    res.write(`data: ${JSON.stringify({
      type: "response.output_item.added",
      output_index: 0,
      item: { id: "fc_item_100", type: "function_call", call_id: "call_abc_2", name: "web_fetch", arguments: "" },
    })}\n\n`);
    res.write(`data: ${JSON.stringify({
      type: "response.function_call_arguments.done",
      output_index: 0,
      item_id: "fc_item_100",
      arguments: '{"url":"https://example.org/spec"}',
    })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.completed", response: { output: [] } })}\n\n`);
    res.end();
  });

  try {
    const addr = await listenServer(server);
    const streamFn = createMultiProviderStreamFn();

    const s1 = await streamFn(
      { provider: "openai-compatible", model: "gpt-4.1", baseUrl: addr.origin, apiFormat: "openai-responses" },
      { systemPrompt: "Sys", messages: [{ role: "user", content: "hi", timestamp: 1 }], tools: [] },
      { apiKey: "ephemeral-test-token" }
    );
    for await (const _e of s1) { /* drain */ }
    const msg1 = await s1.result();
    const calls1 = msg1.content.filter((b) => b.type === "toolCall");
    assert.equal(calls1.length, 1);
    assert.equal(calls1[0]!.id, "call_abc_1");
    assert.equal(calls1[0]!.name, "web_search");
    assert.deepEqual(calls1[0]!.arguments, { query: "maxmini harness", max_results: 5 });

    const s2 = await streamFn(
      { provider: "openai-compatible", model: "gpt-4.1", baseUrl: addr.origin, apiFormat: "openai-responses" },
      { systemPrompt: "Sys", messages: [{ role: "user", content: "fetch", timestamp: 2 }], tools: [] },
      { apiKey: "ephemeral-test-token" }
    );
    for await (const _e of s2) { /* drain */ }
    const msg2 = await s2.result();
    const calls2 = msg2.content.filter((b) => b.type === "toolCall");
    assert.equal(calls2.length, 1);
    assert.equal(calls2[0]!.id, "call_abc_2");
    assert.deepEqual(calls2[0]!.arguments, { url: "https://example.org/spec" });
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

// ---------------------------------------------------------------------------
// 3. Dynamic module live config sync (no drift after REST PUT)
// ---------------------------------------------------------------------------
test("GET /api/v1/dynamic/modules reflects live PUT /api/v1/runtime/config and PUT /api/v1/search/config updates immediately", async () => {
  const dir = makeTempDir("maxmini-audit-dyn-");
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(dir, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(dir, "host"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    dataDir: dir,
    bridge,
    hostStore,
    projector,
    outlet,
    workspaceRoot: dir,
  });

  try {
    const addr = await server.listen();

    // Seed dynamic module state first to prove stale cached dynamic state cannot override live REST updates
    await fetch(`${addr.origin}/api/v1/dynamic/config/agent-runtime-harness`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ values: { model: "stale-model" } }),
    });

    // Update via primary REST endpoints
    const rtPut = await fetch(`${addr.origin}/api/v1/runtime/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        permissionMode: "strict",
        baseUrl: "https://api.anthropic.com",
      }),
    });
    assert.equal(rtPut.status, 200);

    const srPut = await fetch(`${addr.origin}/api/v1/search/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        defaultPlugin: "searxng-search",
        fallbackEnabled: false,
        searxngBaseUrl: "http://127.0.0.1:8080",
        localMcp: { transport: "http", url: "http://127.0.0.1:8765/mcp" },
      }),
    });
    assert.equal(srPut.status, 200);

    const modsResp = (await fetch(`${addr.origin}/api/v1/dynamic/modules`).then((r) => r.json())) as {
      modules: Array<{ moduleId: string; fields: Array<{ key: string; value: unknown }> }>;
    };
    const fieldMap = (modId: string) => {
      const m = modsResp.modules.find((x) => x.moduleId === modId)!;
      return Object.fromEntries(m.fields.map((f) => [f.key, f.value]));
    };

    const rtFields = fieldMap("agent-runtime-harness");
    assert.equal(rtFields.provider, "anthropic");
    assert.equal(rtFields.model, "claude-sonnet-4-5");
    assert.equal(rtFields.permissionMode, "strict");
    assert.equal(rtFields.baseUrl, "https://api.anthropic.com");

    const srFields = fieldMap("web-search-plugins");
    assert.equal(srFields.defaultPlugin, "searxng-search");
    assert.equal(srFields.fallbackEnabled, false);
    assert.equal(srFields.searxngBaseUrl, "http://127.0.0.1:8080");
    assert.equal(srFields.mcpTransport, "http");
    assert.equal(srFields.mcpUrl, "http://127.0.0.1:8765/mcp");
  } finally {
    await server.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. SSRF transition IPv6 blocking & HTML out-of-range numeric entity guard
// ---------------------------------------------------------------------------
test("SSRF guard blocks IPv4-translated, NAT64, IPv4-compatible, and 6to4 private/loopback IPv6 addresses", async () => {
  const blockedUrls = [
    "http://[::ffff:0:127.0.0.1]/",
    "http://[::ffff:0:169.254.169.254]/latest/meta-data/",
    "http://[64:ff9b::127.0.0.1]/",
    "http://[64:ff9b::10.0.0.1]/",
    "http://[64:ff9b:1::198.51.100.4]/",
    "http://[::127.0.0.1]/",
    "http://[::10.0.0.2]/",
    "http://[2002:7f00:0001::1]/",
    "http://[0:0:0:0:0:ffff:7f00:1]/",
  ];

  for (const url of blockedUrls) {
    const resDefault = await safeWebFetch(url);
    assert.equal(resDefault.ok, false, `Expected default SSRF block for ${url}`);
    assert.match(resDefault.error ?? "", /Blocked|Invalid/i);

    // Even when allowLoopbackForTests is enabled, transition-smuggled IPv6 must remain blocked
    const resTestMode = await safeWebFetch(url, { allowLoopbackForTests: true });
    assert.equal(resTestMode.ok, false, `Expected transition SSRF block even with allowLoopbackForTests for ${url}`);
  }

  assert.equal(isLoopbackIp("::ffff:0:127.0.0.1"), true);
  assert.equal(isLoopbackIp("64:ff9b::127.0.0.1"), true);
  assert.equal(isLoopbackIp("::127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("2606:4700:4700::1111"), false);
});

test("htmlToMarkdown safely handles out-of-range & surrogate numeric HTML entities without throwing RangeError", () => {
  const html = `<html><head><title>Safe &#99999999; Title</title></head><body>
    <p>Out of range dec: &#99999999; | Out of range hex: &#x110000; | Surrogates: &#55296; &#xDFFF; | Valid: &#65; &#x1F680;</p>
  </body></html>`;
  const parsed = htmlToMarkdown(html);
  assert.ok(parsed.title.includes("\uFFFD"));
  assert.ok(parsed.markdown.includes("Valid: A 🚀"));
  assert.ok(parsed.markdown.includes("\uFFFD"));
});

// ---------------------------------------------------------------------------
// 5. Runtime boundary polish: BYOK timeout, aborted permission gate, history trim, context.md preservation
// ---------------------------------------------------------------------------
test("BYOK search plugins (Tavily, Brave, Exa) enforce ctx.timeoutMs via AbortSignal", async () => {
  const hangingFetch: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new Error("aborted_by_timeout"));
      });
    });

  const cfg = createDefaultSearchConfig();
  const ctx = {
    config: cfg,
    env: {
      TAVILY_API_KEY: "test-tavily-env",
      BRAVE_API_KEY: "test-brave-env",
      EXA_API_KEY: "test-exa-env",
    },
    fetchImpl: hangingFetch,
    timeoutMs: 60,
  };

  for (const plugin of [new TavilyByokSearchPlugin(), new BraveByokSearchPlugin(), new ExaByokSearchPlugin()]) {
    const start = Date.now();
    await assert.rejects(
      () => plugin.search({ query: "timeout test" }, ctx),
      (err: unknown) => err instanceof SearchProviderError && /aborted_by_timeout|timed out/i.test(err.message)
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 1500, `Expected ${plugin.id} to abort quickly on timeoutMs=60, took ${elapsed}ms`);
  }
});

test("AgentPermissionGate aborts immediately on pre-aborted signal without creating orphan permission cards", async () => {
  const dir = makeTempDir("maxmini-audit-perm-");
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: dir });
  const gate = new AgentPermissionGate(bridge);
  try {
    bridge.upsertAssignment({
      sessionId: "sub_abort_1",
      spaceId: null,
      title: "Abort check",
      state: "running",
    });

    const ac = new AbortController();
    ac.abort();

    const result = await gate.checkToolCall(
      {
        assistantMessage: {
          role: "assistant",
          content: [{ type: "toolCall", id: "tc_cmd", name: "run_command", arguments: { command: "echo hi" } }],
          provider: "openai-compatible",
          model: "test",
          stopReason: "toolUse",
          timestamp: Date.now(),
        },
        toolCall: { type: "toolCall", id: "tc_cmd", name: "run_command", arguments: { command: "echo hi" } },
        args: { command: "echo hi" },
        context: {
          systemPrompt: "",
          messages: [],
          tools: [
            {
              name: "run_command",
              label: "Run Command",
              description: "Run command",
              requiresApproval: true,
              riskLevel: "high",
              parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
              execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
            },
          ],
        },
      },
      {
        sessionId: "sub_abort_1",
        spaceId: null,
        permissionMode: "default",
        assignmentSessionId: "sub_abort_1",
      },
      ac.signal
    );

    assert.equal(result?.block, true);
    assert.equal(bridge.listPendingPermissions().length, 0, "Must not leave orphan pending permission card");
    assert.equal(bridge.getAssignment("sub_abort_1")?.state, "running", "Must not flip assignment to waiting_approval");
  } finally {
    gate.dispose();
    bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("trimSessionHistoryToTurnBoundary never splits assistant toolCall from its toolResult", () => {
  const history: AgentMessage[] = [];
  // Build 25 complete turns of 3 messages each = 75 messages (user -> assistant(toolCall) -> toolResult)
  for (let i = 0; i < 25; i += 1) {
    history.push({ role: "user", content: `Prompt ${i}`, timestamp: i * 10 });
    history.push({
      role: "assistant",
      provider: "openai-compatible",
      model: "test",
      stopReason: "toolUse",
      timestamp: i * 10 + 1,
      content: [{ type: "toolCall", id: `tc_${i}`, name: "read_file", arguments: { path: "a.ts" } }],
    });
    history.push({
      role: "toolResult",
      toolCallId: `tc_${i}`,
      toolName: "read_file",
      content: [{ type: "text", text: `data ${i}` }],
      isError: false,
      timestamp: i * 10 + 2,
    });
  }

  // Raw slice(-61) would start at index 14 (a toolResult!). Turn-boundary trim must align to index 15 (user).
  const trimmed = trimSessionHistoryToTurnBoundary(history, 61);
  assert.equal(trimmed[0]!.role, "user");
  assert.ok(trimmed.length <= 61);
  assert.equal(trimmed.length, 60);

  // Verify every toolResult in trimmed has its matching assistant toolCall before it
  const seenToolCalls = new Set<string>();
  for (const m of trimmed) {
    if (m.role === "assistant") {
      for (const b of m.content) {
        if (b.type === "toolCall") seenToolCalls.add(b.id);
      }
    } else if (m.role === "toolResult") {
      assert.ok(seenToolCalls.has(m.toolCallId), `Orphaned toolResult ${m.toolCallId} detected!`);
    }
  }
});

test("updateSpaceContextLatestProgress updates only Latest Progress while preserving Conventions, Decisions, Progress, Open Questions, and Next Steps", () => {
  const original = [
    "# Maxmini Space",
    "",
    "## Conventions",
    "- Never touch ios/ directory.",
    "",
    "## Decisions",
    "- 2026-12-25: Use Option 1 local MCP search.",
    "",
    "## Latest Progress",
    "Old progress line.",
    "",
    "## Progress",
    "- Milestone 1 done.",
    "",
    "## Open Questions",
    "- Pending macOS batch compile.",
    "",
    "## Suggested Next Steps",
    "- Run unified push after merge.",
    "",
    "## Next Steps",
    "- Verify SideStore build.",
    "",
  ].join("\n");

  const updated = updateSpaceContextLatestProgress(original, "Maxmini Space", "[completed] Audit fix: All green");
  assert.match(updated, /## Latest Progress\n\[completed\] Audit fix: All green\n/);
  assert.doesNotMatch(updated, /Old progress line\./);
  assert.match(updated, /## Conventions\n- Never touch ios\/ directory\./);
  assert.match(updated, /## Decisions\n- 2026-12-25: Use Option 1 local MCP search\./);
  assert.match(updated, /## Progress\n- Milestone 1 done\./);
  assert.match(updated, /## Open Questions\n- Pending macOS batch compile\./);
  assert.match(updated, /## Suggested Next Steps\n- Run unified push after merge\./);
  assert.match(updated, /## Next Steps\n- Verify SideStore build\./);
});
