import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import {
  clampEffort,
  DecisionModelService,
  evaluateHeuristicEffort,
  resolveModelEffortCapability,
} from "../src/agent/decision-model-service.js";
import { createMultiProviderStreamFn } from "../src/agent/llm-stream-adapter.js";
import { runConfigAuto, runConfigSet, runMagpieBindAuto, runMagpieProbe } from "../src/cli-commands.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MagpieBridgeService } from "../src/magpie/magpie-bridge.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";

async function startMockMagpieGateway(): Promise<{
  port: number;
  endpoint: string;
  requests: Array<{ url: string; body: Record<string, unknown>; auth?: string }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ url: string; body: Record<string, unknown>; auth?: string }> = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let parsedBody: Record<string, unknown> = {};
    try {
      if (rawBody) parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      // ignore
    }

    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              id: "agy-cli/gemini-4-neon",
              display_name: "Gemini 4 Neon",
              owned_by: "agy-cli",
              context_window: 922000,
              reasoning: true,
              reasoning_levels: ["off", "minimal", "low", "medium", "high"],
              pricing: {
                prompt: "0.000002",
                completion: "0.000008",
                input_cache_read: "0.0000002",
              },
            },
            {
              id: "opencode-zen-free/deepseek-v4.1-flash-free",
              display_name: "DeepSeek V4.1 Flash Free",
              owned_by: "opencode-zen-free",
              context_window: 258624,
              reasoning: true,
              reasoning_levels: ["low", "high", "max"],
              pricing: { prompt: "0", completion: "0" },
            },
          ],
        })
      );
      return;
    }

    if (req.method === "POST" && req.url === "/mcp/magpie/web-search") {
      if (parsedBody.method === "notifications/initialized") { res.writeHead(202).end(); return; }
      const result = parsedBody.method === "initialize" ? { protocolVersion: "2024-11-05", capabilities: { tools: {} } }
        : parsedBody.method === "tools/list" ? { tools: [{ name: "web_search", inputSchema: {
            type: "object", properties: { query: { type: "string" } }, required: ["query"],
          } }] } : null;
      res.writeHead(result ? 200 : 403, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: parsedBody.id, result }));
      return;
    }

    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      requests.push({ url: req.url, body: parsedBody, auth: req.headers.authorization });
      const sys = ((parsedBody.messages as Array<{ role: string; content: string }>) ?? []).find(
        (m) => m.role === "system"
      )?.content;
      if (sys?.includes("推理强度决策器")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ effort: "xhigh", reason: "跨端并发崩溃排查" }) } }],
            usage: { prompt_tokens: 140, completion_tokens: 18, total_tokens: 158 },
          })
        );
        return;
      }

      // Main streaming SSE turn with thinking_delta + text_delta + usage tail frame
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "先分析并发根因。" } }] })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "已完成排查并给出修复方案。" } }] })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 300,
            total_tokens: 1500,
            prompt_tokens_details: { cached_tokens: 400 },
          },
        })}\n\n`
      );
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    port,
    endpoint: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("V3 Magpie read-only bridge discovers gateway, binds models/MCP, and strips emails/secrets from quota pools", async () => {
  const mockMagpie = await startMockMagpieGateway();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-v3-magpie-"));
  const magpieDir = path.join(tmpDir, "magpie-cfg");
  const dataDir = path.join(tmpDir, "host-data-root");
  fs.mkdirSync(magpieDir, { recursive: true });

  // Write mock gateway.json, applied.json, quotas.json (with email that MUST be stripped), plus forbidden logins.json
  fs.writeFileSync(
    path.join(magpieDir, "gateway.json"),
    JSON.stringify({ addr: `[::]:${mockMagpie.port}`, pid: process.pid, version: "0.1.7612", host: "TEST-PC" })
  );
  fs.writeFileSync(
    path.join(magpieDir, "applied.json"),
    JSON.stringify({ "minimax-code": { fields: { model: "magpie/agy-cli/gemini-4-neon:high" } } })
  );
  fs.writeFileSync(
    path.join(magpieDir, "quotas.json"),
    JSON.stringify({
      "agy-cli/private.user@example.com": {
        at: new Date().toISOString(),
        quota: {
          provider: "agy-cli",
          plan: "Google AI Ultra",
          user: "private.user@example.com",
          windows: [
            {
              name: "7 days",
              used: 39.1,
              resetsAt: new Date(Date.now() + 86_400_000).toISOString(),
              pool: "Claude & GPT",
              aside: true,
            },
          ],
        },
      },
    })
  );
  const fakeLoginToken = ["sk", "must", "never", "be", "read", "1234567890"].join("-");
  fs.writeFileSync(path.join(magpieDir, "logins.json"), JSON.stringify({ secret: fakeLoginToken }));

  try {
    const probe = await runMagpieProbe({ configDir: magpieDir });
    assert.equal(probe.ok, true);
    assert.equal(probe.status.version, "0.1.7612");
    assert.equal(probe.status.routedPrimaryModel, "agy-cli/gemini-4-neon");
    assert.equal(probe.status.routedUtilityModel, "opencode-zen-free/deepseek-v4.1-flash-free");
    assert.equal(probe.quotaPools.length, 1);
    assert.equal(probe.quotaPools[0]!.remainingPercent, 60.9);
    const serialized = JSON.stringify(probe);
    assert.equal(serialized.includes("private.user@example.com"), false);
    assert.equal(serialized.includes(fakeLoginToken), false);

    const bind = await runMagpieBindAuto({ dataDir, configDir: magpieDir, force: true });
    assert.equal(bind.ok, true);
    assert.equal(bind.result.boundPrimaryModel, "agy-cli/gemini-4-neon");
    assert.equal(bind.result.boundUtilityModel, "opencode-zen-free/deepseek-v4.1-flash-free");
    assert.equal(bind.result.boundDecisionModel, "opencode-zen-free/deepseek-v4.1-flash-free");
    assert.equal(bind.result.boundMcpSearch, true);

    // Config auto & decision CLI key checks
    const autoRes = await runConfigAuto({ dataDir, configDir: magpieDir, force: true, skipRelayProbe: true, skipPortProbe: true });
    assert.equal(autoRes.ok, true);
    assert.equal(autoRes.magpie.status.online, true);

    const setRes = runConfigSet({ dataDir, key: "runtime.effort", rawValue: "auto" });
    assert.equal(setRes.value, "auto");
    assert.throws(() => runConfigSet({ dataDir, key: "decision.apiKeyEnvVar", rawValue: ["sk", "1234567890123456789012"].join("-") }));
  } finally {
    await mockMagpie.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("V3 DecisionModelService clamping, 3-tier auto decision, heuristic fallback, and 4-protocol effort injection", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-v3-dec-"));
  const store = new MaxminiHostStore(tmpDir);

  try {
    // 1. Model capability & clamping tests
    const gptCap = resolveModelEffortCapability("xyu/gpt-6.3-astra");
    assert.equal(gptCap.kind, "multi_tier");
    assert.equal(clampEffort("minimal", gptCap), "low");
    assert.equal(clampEffort("xhigh", gptCap), "xhigh");

    const geminiCap = resolveModelEffortCapability("agy-cli/gemini-4-neon");
    assert.equal(clampEffort("xhigh", geminiCap), "high");

    const binaryCap = resolveModelEffortCapability("minimax-m3");
    assert.equal(binaryCap.kind, "binary");
    assert.equal(clampEffort("off", binaryCap), "off");
    assert.equal(clampEffort("minimal", binaryCap), "off");
    assert.equal(clampEffort("high", binaryCap), "on");

    const fixedCap = resolveModelEffortCapability("gpt-4o-mini");
    assert.equal(fixedCap.kind, "fixed_only");
    assert.equal(clampEffort("high", fixedCap), null);

    // 2. Heuristic fallback scoring
    assert.equal(evaluateHeuristicEffort({ prompt: "你好", attachmentCount: 0, historyTurns: 0, lastTurnUsedTools: false, lastTurnHadError: false }).wanted, "low");
    assert.equal(evaluateHeuristicEffort({ prompt: "帮我排查 EXC_BAD_ACCESS 崩溃堆栈", attachmentCount: 0, historyTurns: 1, lastTurnUsedTools: false, lastTurnHadError: false }).wanted, "high");

    // 3. Fast-path, session continuity, and heuristic fallback when unconfigured
    const svc = new DecisionModelService({ hostStore: store, env: {} });
    const fast = await svc.decideTurnEffort({
      sessionId: "s1",
      targetModel: "agy-cli/gemini-4-neon",
      preference: "auto",
      prompt: "你好",
      historyTurns: 0,
    });
    assert.equal(fast.source, "fast-rule");
    assert.equal(fast.resolvedEffort, "low");

    const heur = await svc.decideTurnEffort({
      sessionId: "s1",
      targetModel: "agy-cli/gemini-4-neon",
      preference: "auto",
      prompt: "请全面排查这个并发竞态崩溃 SIGABRT 的根因并给出修复方案",
      historyTurns: 1,
    });
    assert.equal(heur.source, "heuristic-fallback");
    assert.equal(heur.resolvedEffort, "high");

    // Session continuity for short follow-up "继续"
    const cont = await svc.decideTurnEffort({
      sessionId: "s1",
      targetModel: "agy-cli/gemini-4-neon",
      preference: "auto",
      prompt: "继续",
      historyTurns: 2,
    });
    assert.equal(cont.source, "session-continuity");
    assert.equal(cont.resolvedEffort, "high");

    // 4. Verify 4-protocol effort payload injection in llm-stream-adapter
    const capturedBodies: Record<string, Record<string, unknown>> = {};
    const mockFetch: typeof fetch = async (url, init) => {
      const u = String(url);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (u.includes("/responses")) {
        capturedBodies.responses = body;
        return new Response(JSON.stringify({ output_text: "ok" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (u.includes("/chat/completions")) {
        capturedBodies.chat = body;
        return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (u.includes("/messages")) {
        capturedBodies.anthropic = body;
        return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      capturedBodies.google = body;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), { status: 200, headers: { "content-type": "application/json" } });
    };

    const streamFn = createMultiProviderStreamFn({ fetchImpl: mockFetch });
    const ctx = { systemPrompt: "sys", messages: [{ role: "user" as const, content: "hi", timestamp: 1 }], tools: [] };

    for (const spec of [
      { provider: "openai", model: "gpt-6.3-astra", baseUrl: "http://127.0.0.1:9999/v1", apiFormat: "openai-responses" as const, resolvedEffort: "high" as const, effortCapabilityKind: "multi_tier" as const },
      { provider: "local-proxy", model: "minimax-m3", baseUrl: "http://127.0.0.1:9999/v1", apiFormat: "openai-chat" as const, resolvedEffort: "on" as const, effortCapabilityKind: "binary" as const },
      { provider: "anthropic", model: "claude-opus-5-5", baseUrl: "http://127.0.0.1:9999/v1", apiFormat: "anthropic-messages" as const, resolvedEffort: "high" as const, effortCapabilityKind: "multi_tier" as const },
      { provider: "google", model: "gemini-4-neon", baseUrl: "http://127.0.0.1:9999", apiFormat: "google-generate" as const, resolvedEffort: "medium" as const, effortCapabilityKind: "multi_tier" as const },
    ]) {
      const s = await streamFn(spec, ctx, { apiKey: null });
      for await (const _ of s) { /* drain */ }
    }

    assert.deepEqual(capturedBodies.responses?.reasoning, { effort: "high", summary: "auto" });
    assert.deepEqual(capturedBodies.chat?.thinking, { type: "enabled" });
    assert.deepEqual(capturedBodies.anthropic?.thinking, { type: "enabled", budget_tokens: 16384 });
    assert.equal(Number(capturedBodies.anthropic?.max_tokens) >= 24576, true);
    assert.deepEqual(
      (capturedBodies.google?.generationConfig as Record<string, unknown>)?.thinkingConfig,
      { includeThoughts: true, thinkingBudget: 12288 }
    );
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("V3 End-to-End Host Server: zero presets, Magpie probe, effort_decided + thinking_delta + usage_events + terminal/exec", async () => {
  const mockMagpie = await startMockMagpieGateway();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-v3-e2e-"));
  const magpieDir = path.join(tmpDir, "magpie-cfg");
  fs.mkdirSync(magpieDir, { recursive: true });
  fs.writeFileSync(
    path.join(magpieDir, "gateway.json"),
    JSON.stringify({ addr: `[::]:${mockMagpie.port}`, pid: process.pid, version: "0.1.7612", host: "TEST-HOST" })
  );
  fs.writeFileSync(
    path.join(magpieDir, "applied.json"),
    JSON.stringify({ "minimax-code": { fields: { model: "magpie/agy-cli/gemini-4-neon" } } })
  );

  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(tmpDir, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(tmpDir, "host"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const magpieBridge = new MagpieBridgeService({ configDir: magpieDir, allowDefaultPortProbe: false });

  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    hostName: "TEST-HOST",
    dataDir: tmpDir,
    workspaceRoot: tmpDir,
    bridge,
    hostStore,
    projector,
    outlet,
    magpieBridge,
    env: {},
  });

  const { port } = await server.listen();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/bunny/events`);

  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", (buf) => {
      try {
        const frame = JSON.parse(String(buf)) as { type: string; payload: Record<string, unknown> };
        wsEvents.push(frame);
      } catch {
        // ignore
      }
    });

    // 1. Fresh host bootstrap has ZERO preset spaces, ZERO preset messages, ZERO hardcoded activeModels
    const boot0 = (await (await fetch(`${baseUrl}/api/v1/bunny/bootstrap`)).json()) as {
      activeModels: string[];
      workbench: { inProgressSpaces: unknown[]; inactiveSpaces: unknown[] };
      utilityModel: { model: string };
    };
    assert.deepEqual(boot0.activeModels, []);
    assert.equal(boot0.workbench.inProgressSpaces.length, 0);
    assert.equal(boot0.utilityModel.model, "");

    // 2. POST /api/v1/magpie/probe auto-binds primary, utility, decision & MCP
    const probeResp = (await (
      await fetch(`${baseUrl}/api/v1/magpie/probe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ autoBind: true, force: true }),
      })
    ).json()) as {
      status: { online: boolean; modelCount: number };
      boundPrimaryModel: string;
      boundDecisionModel: string;
      runtime: { ready: boolean; effortCapability: { kind: string } };
      utilityModel: { effectiveMode: string; model: string };
    };
    assert.equal(probeResp.status.online, true);
    assert.equal(probeResp.boundPrimaryModel, "agy-cli/gemini-4-neon");
    assert.equal(probeResp.runtime.ready, true);
    assert.equal(probeResp.utilityModel.effectiveMode, "remote-model");

    // 3. Send complex user turn with effort='auto' -> remote Decision returns xhigh -> clamped to high for gemini-4-neon -> usage recorded!
    const sendResp = await fetch(`${baseUrl}/api/v1/bunny/sessions/${bridge.mainSessionId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientMsgId: "v3_msg_1",
        text: "请帮我排查多端并发崩溃根因并修复 SQLite 写入竞态。",
        effort: "auto",
        autoGenerateTitle: false,
      }),
    });
    assert.equal(sendResp.status, 202);

    // Wait for turn completion & usage event
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !wsEvents.some((e) => e.type === "bunny.turn.ended")) {
      await new Promise((r) => setTimeout(r, 40));
    }

    const decided = wsEvents.find((e) => e.type === "bunny.turn.effort_decided");
    assert.ok(decided, "Expected bunny.turn.effort_decided event");
    assert.equal(decided.payload.source, "decision-model");
    assert.equal(decided.payload.wantedEffort, "xhigh");
    assert.equal(decided.payload.resolvedEffort, "high");

    const thinkEv = wsEvents.find((e) => e.type === "bunny.turn.thinking_delta");
    assert.ok(thinkEv, "Expected bunny.turn.thinking_delta event");

    // Verify usage summary ledger includes both chat & decision tokens
    const usage = (await (
      await fetch(`${baseUrl}/api/v1/usage/summary?sessionId=${bridge.mainSessionId}`)
    ).json()) as {
      sessionContext: { usedTokens: number; limitTokens: number };
      windows: { today: { totalTokens: number; turns: number } };
      byModel: Array<{ model: string; totalTokens: number }>;
    };
    assert.equal(usage.sessionContext.usedTokens, 1500); // provider total: 1200 prompt (including 400 cached) + 300 output
    const chatUsage = hostStore.db.prepare("SELECT input_tokens, cache_read_tokens, output_tokens FROM usage_events WHERE source_kind='chat' ORDER BY rowid DESC LIMIT 1").get();
    assert.deepEqual([chatUsage?.input_tokens, chatUsage?.cache_read_tokens, chatUsage?.output_tokens], [800, 400, 300]);
    assert.equal(usage.sessionContext.limitTokens, 922000);
    assert.ok(usage.windows.today.turns >= 2, "Expected chat + decision usage events");
    assert.ok(usage.byModel.length >= 2);

    // 4. Real bounded terminal exec + dangerous command block
    const termOk = (await (
      await fetch(`${baseUrl}/api/v1/host/terminal/exec`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: "node -e \"console.log('sunny-term-ok')\"" }),
      })
    ).json()) as { ok: boolean; stdout: string };
    assert.equal(termOk.ok, true);
    assert.match(termOk.stdout, /sunny-term-ok/);

    const termBlocked = await fetch(`${baseUrl}/api/v1/host/terminal/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "rm -rf /" }),
    });
    assert.equal(termBlocked.status, 403);
  } finally {
    ws.close();
    await server.close();
    hostStore.close();
    bridge.close();
    await mockMagpie.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
