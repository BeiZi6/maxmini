import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import { runConfigGet, runConfigSet, runDoctor } from "../src/cli-commands.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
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

function waitForEvent(
  events: Array<{ type: string; ts: number; payload: Record<string, unknown> }>,
  predicate: (evt: { type: string; ts: number; payload: Record<string, unknown> }) => boolean,
  timeoutMs = 10_000
): Promise<{ type: string; ts: number; payload: Record<string, unknown> }> {
  const existing = events.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const hit = events.find(predicate);
      if (hit) {
        clearInterval(timer);
        resolve(hit);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS event. Seen types: ${events.map((e) => e.type).join(", ")}`));
      }
    }, 15);
  });
}

test("Live Agent Harness Full Multi-Step E2E: SSE streaming + MCP web_search + web_fetch + permission.ask pause/resume + ask_user + Bunny delegation + <100ms send_to_user dedup", async () => {
  const tmpDir = makeTempDir("maxmini-live-harness-e2e-");
  const workspaceDir = path.join(tmpDir, "workspace");
  fs.mkdirSync(workspaceDir, { recursive: true });

  // 1. Local Article Server (fetched via web_fetch after web_search returns its URL)
  const articleServer = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<html><head><title>Live Harness Verification Note</title></head><body><h1>Maxmini Live Harness</h1><p>FACT_TOKEN_9482: Vendored minimax-code pi-agent loop active.</p></body></html>");
  });
  const articleAddr = await listenServer(articleServer);

  // 2. Local Free MCP Search Server (Magpie-style tool discovery + structured results)
  let mcpSearchCalls = 0;
  const mcpServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method?: string; params?: Record<string, unknown> };
    if (rpc.method === "initialize") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }));
      return;
    }
    if (rpc.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }
    if (rpc.method === "tools/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            tools: [{ name: "magpie-gemini-app_gemini_search", inputSchema: { type: "object", properties: { query: { type: "string" } } } }],
          },
        })
      );
      return;
    }
    if (rpc.method === "tools/call") {
      mcpSearchCalls += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  answer: "Found Maxmini live harness architecture note.",
                  results: [
                    {
                      title: "Live Harness Verification Note",
                      url: `${articleAddr.origin}/note`,
                      snippet: "Architecture note containing FACT_TOKEN_9482.",
                    },
                  ],
                }),
              },
            ],
          },
        })
      );
    }
  });
  const mcpAddr = await listenServer(mcpServer);

  // 3. Local OpenAI-Compatible Streaming SSE LLM Server driving real multi-step tool loop
  let mainLlmRound = 0;
  let subLlmCalls = 0;
  let reviewCalls = 0;
  let sendToUserDispatchedAtMs = 0;
  const observedToolResultNames: string[] = [];

  const llmServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      messages?: Array<{ role: string; content: string | null; name?: string }>;
      input?: Array<Record<string, unknown>>;
    };

    // Check /v1/responses endpoint (used in second assertion below)
    if (req.url?.includes("/v1/responses")) {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "Responses API " })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "streamed OK." })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "response.completed", response: { output: [] } })}\n\n`);
      res.end();
      return;
    }

    const msgs = body.messages ?? [];
    const sys = msgs.find((m) => m.role === "system")?.content ?? "";
    const toolMsgs = msgs.filter((m) => m.role === "tool");
    for (const tm of toolMsgs) {
      if (tm.name && !observedToolResultNames.includes(tm.name)) {
        observedToolResultNames.push(tm.name);
      }
    }

    // Delegated Bunny worker turn (distinct system prompt)
    if (sys.includes("independent Sunny verifier")) {
      reviewCalls++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const delta = toolMsgs.length ? { content: JSON.stringify({ verdict: "pass", evidence: ["Read deliverable-report.md and matched FACT_TOKEN_9482"] }) } :
        { tool_calls: [{ index: 0, id: "review_read", function: { name: "read_file", arguments: JSON.stringify({ path: "deliverable-report.md" }) } }] };
      if (toolMsgs.length) assert.match(String(toolMsgs[0]?.content), /FACT_TOKEN_9482/);
      res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: toolMsgs.length ? "stop" : "tool_calls" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
      return;
    }
    if (sys.includes("autonomous Sunny sub-agent")) {
      subLlmCalls += 1;
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Subtask inspected deliverable-report.md and identified FACT_TOKEN_9482." } }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    // Main Sunny Coordinator multi-step tool loop
    mainLlmRound += 1;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });

    const emitToolCall = (id: string, name: string, args: Record<string, unknown>, textDelta?: string) => {
      if (textDelta) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: textDelta } }] })}\n\n`);
      }
      const argsStr = JSON.stringify(args);
      const mid = Math.max(1, Math.floor(argsStr.length / 2));
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: argsStr.slice(0, mid) } }] } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: argsStr.slice(mid) } }] } }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    };

    if (mainLlmRound === 1) {
      // Mid-turn immediate send_to_user (must stream to /ws/bunny/events in < 100ms!)
      sendToUserDispatchedAtMs = Date.now();
      emitToolCall("tc_progress_1", "send_to_user", {
        content: "收到，我先通过本机免费 MCP 搜索查证资料，再写入交付报告。",
        end_turn: false,
      });
      return;
    }

    if (mainLlmRound === 2) {
      emitToolCall("tc_search_1", "web_search", { query: "Maxmini live harness note" });
      return;
    }

    if (mainLlmRound === 3) {
      const searchResultText = toolMsgs[toolMsgs.length - 1]?.content ?? "";
      assert.match(searchResultText, /Live Harness Verification Note/);
      emitToolCall("tc_fetch_1", "web_fetch", { url: `${articleAddr.origin}/note` });
      return;
    }

    if (mainLlmRound === 4) {
      const fetchResultText = toolMsgs[toolMsgs.length - 1]?.content ?? "";
      assert.match(fetchResultText, /FACT_TOKEN_9482/);
      // High-risk tool call -> MUST pause on permission.ask until approved via /api/v1/bunny/permissions/reply!
      emitToolCall("tc_write_1", "write_file", {
        path: "deliverable-report.md",
        content: "# Verified Report\n\nConfirmed FACT_TOKEN_9482 via local MCP web_search + web_fetch.\n",
      });
      return;
    }

    if (mainLlmRound === 5) {
      // Real ask_user questionnaire -> pauses until replied via /api/v1/bunny/questionnaires/:id/reply
      emitToolCall("tc_ask_1", "ask_user", {
        title: "Confirm delegation",
        steps: [
          {
            id: "step_confirm",
            question: "Should Sunny dispatch a follow-up verification sub-task?",
            selectionMode: "single",
            options: [
              { id: "yes_delegate", label: "Yes, run verification subtask", recommended: true },
              { id: "no_skip", label: "No, finish now" },
            ],
          },
        ],
      });
      return;
    }

    if (mainLlmRound === 6) {
      const askResultText = toolMsgs[toolMsgs.length - 1]?.content ?? "";
      assert.match(askResultText, /yes_delegate/);
      // Record deliverable + delegate Bunny subtask
      emitToolCall("tc_deliv_1", "record_deliverable", {
        path: "deliverable-report.md",
        name: "deliverable-report.md",
        role: "deliverable",
        mime_type: "text/markdown",
      });
      return;
    }

    if (mainLlmRound === 7) {
      emitToolCall("tc_subtask_1", "delegate_assignment", {
        title: "Verify live harness deliverable",
        objective: "Confirm deliverable-report.md is valid and report verdict.",
      });
      return;
    }

    // Final round: send_to_user(end_turn: true) with synthesized outcome
    emitToolCall(
      "tc_final_1",
      "send_to_user",
      {
        content: "全部闭环完成：已通过本机 MCP 检索并核实 FACT_TOKEN_9482，获批写入 deliverable-report.md，并完成委派子任务验收。",
        end_turn: true,
      },
      "总结生成中..."
    );
  });
  const llmAddr = await listenServer(llmServer);

  const testEnv: Record<string, string> = {
    TEST_LIVE_AGENT_KEY: "test-ephemeral-token-not-a-secret",
  };

  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(tmpDir, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(tmpDir, "host"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);

  // Default mode is LIVE (no runtimeMode override!)
  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    dataDir: tmpDir,
    bridge,
    hostStore,
    projector,
    outlet,
    workspaceRoot: workspaceDir,
    env: testEnv,
    allowLoopbackFetchForTests: true,
  });

  let ws: WebSocket | null = null;

  try {
    const hostAddr = await server.listen();

    // Configure main model + Option 1 local MCP search via REST endpoints
    const rtUpdate = await fetch(`${hostAddr.origin}/api/v1/runtime/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai-compatible",
        apiFormat: "openai-chat",
        model: "test-live-model",
        baseUrl: llmAddr.origin,
        apiKeyEnvVar: "TEST_LIVE_AGENT_KEY",
      }),
    });
    assert.equal(rtUpdate.status, 200);
    const rtView = (await rtUpdate.json()) as { effectiveMode: string; ready: boolean; loadedTools: string[] };
    assert.equal(rtView.effectiveMode, "live-harness");
    assert.equal(rtView.ready, true);
    assert.ok(rtView.loadedTools.includes("web_search"));
    assert.ok(rtView.loadedTools.includes("web_fetch"));
    assert.ok(rtView.loadedTools.includes("delegate_assignment"));

    const searchUpdate = await fetch(`${hostAddr.origin}/api/v1/search/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        defaultPlugin: "local-mcp-search",
        localMcp: {
          enabled: true,
          transport: "http",
          url: `${mcpAddr.origin}/mcp`,
          toolName: "auto",
        },
      }),
    });
    assert.equal(searchUpdate.status, 200);

    // Create a Bunny Space to verify live WorkbenchProjector synchronization
    const space = (await fetch(`${hostAddr.origin}/api/v1/bunny/spaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Live Harness Space", goal: "Verify real Agent loop" }),
    }).then((r) => r.json())) as { id: string };

    // Connect /ws/bunny/events
    ws = new WebSocket(`${hostAddr.wsOrigin}/ws/bunny/events`);
    await new Promise<void>((resolve) => ws!.once("open", () => resolve()));
    const events: Array<{ type: string; ts: number; payload: Record<string, unknown> }> = [];
    ws.on("message", (raw) => {
      events.push(JSON.parse(raw.toString("utf8")));
    });

    // Trigger a REAL live Agent turn
    const postRes = (await fetch(`${hostAddr.origin}/api/v1/bunny/sessions/${bridge.mainSessionId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientMsgId: "live-e2e-msg-1",
        text: "请用本机 MCP 搜索验证资料，写入 deliverable-report.md，并派发子任务验收。",
        spaceId: space.id,
        autoGenerateTitle: false,
      }),
    }).then((r) => r.json())) as { accepted: boolean; runtimeMode: string; runtimeStatus: string; turnId: string };

    assert.equal(postRes.accepted, true);
    assert.equal(postRes.runtimeMode, "live-harness");
    assert.equal(postRes.runtimeStatus, "running");

    // 1. Verify mid-turn send_to_user arrived on /ws/bunny/events immediately (< 100ms from dispatch)
    const midCommit = await waitForEvent(
      events,
      (e) => e.type === "bunny.message.committed" && e.payload.toolCallId === "tc_progress_1"
    );
    const midLatencyMs = midCommit.ts - sendToUserDispatchedAtMs;
    assert.ok(midLatencyMs < 100, `Expected mid-turn send_to_user latency < 100ms, got ${midLatencyMs}ms`);

    // 2. Wait for real permission.ask pause on write_file!
    const permEvt = await waitForEvent(
      events,
      (e) => e.type === "bunny.permission.ask" && e.payload.toolName === "write_file"
    );
    const permReqId = String(permEvt.payload.requestId);
    // File MUST NOT exist while paused at permission gate!
    assert.equal(fs.existsSync(path.join(workspaceDir, "deliverable-report.md")), false);

    // Approve via REST API -> resumes real Harness!
    const permReply = await fetch(`${hostAddr.origin}/api/v1/bunny/permissions/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestIds: [permReqId], decision: "allowOnce", idempotencyKey: "ik-live-1" }),
    });
    assert.equal(permReply.status, 200);

    // 3. Wait for real ask_user questionnaire pause!
    const askEvt = await waitForEvent(events, (e) => e.type === "bunny.questionnaire.ask");
    const askReqId = String(askEvt.payload.requestId);
    const qReply = await fetch(`${hostAddr.origin}/api/v1/bunny/questionnaires/${askReqId}/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentName: "bunny",
        answers: [{ stepId: "step_confirm", selectedOptionIds: ["yes_delegate"] }],
      }),
    });
    assert.equal(qReply.status, 200);

    // 4. Wait for turn completion
    await waitForEvent(events, (e) => e.type === "bunny.turn.ended" && e.payload.turnId === postRes.turnId);

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && reviewCalls < 2) await new Promise(r => setTimeout(r, 20));
    assert.equal(reviewCalls, 2, "Independent verifier must read the deliverable before closure");
    // Verify real side effects across every layer:
    assert.equal(mcpSearchCalls, 1, "MCP search server should have been invoked by web_search");
    assert.equal(subLlmCalls, 1, "Delegated Bunny subtask should have run a real sub-turn");
    assert.equal(fs.existsSync(path.join(workspaceDir, "deliverable-report.md")), true);
    assert.match(fs.readFileSync(path.join(workspaceDir, "deliverable-report.md"), "utf8"), /FACT_TOKEN_9482/);

    // Verify ZERO duplicate sends on /ws/bunny/events for committed send_to_user segments
    const committed = events.filter((e) => e.type === "bunny.message.committed" && e.payload.turnId === postRes.turnId);
    assert.equal(committed.length, 2, `Expected exactly 2 committed messages (mid + final), got ${committed.length}`);
    assert.equal(committed[0]!.payload.toolCallId, "tc_progress_1");
    assert.equal(committed[1]!.payload.toolCallId, "tc_final_1");
    assert.ok(events.some((e) => e.type === "bunny.message.delta"), "Should stream token deltas");

    // Verify WorkbenchProjector & context.md updated from real Bunny delegation!
    const workbench = (await fetch(`${hostAddr.origin}/api/v1/bunny/workbench`).then((r) => r.json())) as {
      inProgressSpaces: Array<{ spaceId: string; totalTaskCount: number; endedCount: number; latestProgress: string }>;
    };
    const spaceCard = workbench.inProgressSpaces.find((s) => s.spaceId === space.id);
    assert.ok(spaceCard, "Updated space should appear in In Progress workbench");
    assert.equal(spaceCard.totalTaskCount, 1);
    assert.equal(spaceCard.endedCount, 1);
    assert.match(spaceCard.latestProgress, /Verify live harness deliverable/);

    // 5. Verify OpenAI /v1/responses SSE streaming path as well
    await fetch(`${hostAddr.origin}/api/v1/runtime/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiFormat: "openai-responses" }),
    });
    const probeRes = (await fetch(`${hostAddr.origin}/api/v1/runtime/test`, { method: "POST" }).then((r) =>
      r.json()
    )) as { ok: boolean; sampleReply?: string };
    assert.equal(probeRes.ok, true);
    assert.match(probeRes.sampleReply ?? "", /Responses API streamed OK/);
  } finally {
    ws?.close();
    await server.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    await new Promise<void>((r) => llmServer.close(() => r()));
    await new Promise<void>((r) => mcpServer.close(() => r()));
    await new Promise<void>((r) => articleServer.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Live mode without API key returns actionable guidance (never crashes or fakes AI) and CLI config/doctor stay safe", async () => {
  const tmpDir = makeTempDir("maxmini-live-nokey-");
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(tmpDir, "bunny-data") });
  const hostStore = new MaxminiHostStore(path.join(tmpDir, "host-data"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);

  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    dataDir: tmpDir,
    bridge,
    hostStore,
    projector,
    outlet,
    workspaceRoot: tmpDir,
    env: {}, // Explicitly no API keys configured!
  });

  let ws: WebSocket | null = null;
  try {
    const addr = await server.listen();
    ws = new WebSocket(`${addr.wsOrigin}/ws/bunny/events`);
    await new Promise<void>((resolve) => ws!.once("open", () => resolve()));
    const events: Array<{ type: string; ts: number; payload: Record<string, unknown> }> = [];
    ws.on("message", (raw) => events.push(JSON.parse(raw.toString("utf8"))));

    // Healthz clearly exposes live-harness readiness & loaded tools
    const health = (await fetch(`${addr.origin}/healthz`).then((r) => r.json())) as {
      runtime: { mode: string; ready: boolean; apiKeyEnvVar: string; loadedTools: string[] };
      search: { enabled: boolean; defaultPlugin: string };
    };
    assert.equal(health.runtime.mode, "live-harness");
    assert.equal(health.runtime.ready, false);
    assert.equal(health.runtime.apiKeyEnvVar, "MAXMINI_AGENT_API_KEY");
    assert.ok(health.runtime.loadedTools.includes("web_search"));

    // Plaintext secret rejected on PUT /api/v1/runtime/config
    const syntheticKey = ["sk", "1234567890abcdefghijklmnop"].join("-");
    const badPut = await fetch(`${addr.origin}/api/v1/runtime/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKeyEnvVar: syntheticKey }),
    });
    assert.equal(badPut.status, 400);

    // Sending message without key returns not_configured & pushes setup guide (never crashes)
    const resp = (await fetch(`${addr.origin}/api/v1/bunny/sessions/${bridge.mainSessionId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientMsgId: "nokey-1", text: "Hello Sunny", autoGenerateTitle: false }),
    }).then((r) => r.json())) as { accepted: boolean; runtimeStatus: string; missingReason: string };

    assert.equal(resp.accepted, true);
    assert.equal(resp.runtimeStatus, "not_configured");
    assert.match(resp.missingReason, /MAXMINI_AGENT_API_KEY/);

    const guideEvt = await waitForEvent(
      events,
      (e) => e.type === "bunny.message.committed" && e.payload.toolCallId === "__runtime_setup_guide__"
    );
    assert.match(String(guideEvt.payload.markdown ?? ""), /MAXMINI_AGENT_API_KEY/);

    // CLI config set/get & doctor --json cover agent_runtime and web_search
    const setModel = runConfigSet({ dataDir: tmpDir, key: "runtime.model", rawValue: "gpt-4.1" });
    assert.equal(setModel.ok, true);
    assert.equal(runConfigGet({ dataDir: tmpDir, key: "runtime.model" }).value, "gpt-4.1");

    const doc = await runDoctor({ dataDir: tmpDir, skipRelayProbe: true, skipPortProbe: true });
    assert.equal(doc.ok, true);
    assert.ok(doc.checks.some((c) => c.id === "agent_runtime" && c.detail.includes("gpt-4.1")));
    assert.ok(doc.checks.some((c) => c.id === "web_search"));
  } finally {
    ws?.close();
    await server.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
