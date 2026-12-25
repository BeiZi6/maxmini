import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import WebSocket from "ws";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import {
  UtilityConfigValidationError,
  UtilityFeatureDisabledError,
  UtilityModelService,
} from "../src/utility-model-service.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";

async function startMockOpenAIServer(): Promise<{
  url: string;
  calls: Array<{ model: string; auth: string | undefined; prompt: string }>;
  close: () => Promise<void>;
}> {
  const calls: Array<{ model: string; auth: string | undefined; prompt: string }> = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
    };
    const userMsg = body.messages.find((m) => m.role === "user")?.content ?? "";
    const sysMsg = body.messages.find((m) => m.role === "system")?.content ?? "";
    calls.push({ model: body.model, auth: req.headers.authorization, prompt: userMsg });

    let content = "OK";
    if (sysMsg.includes("conversation title")) {
      content = '"Maxmini M2 Utility Model Integration"';
    } else if (sysMsg.includes("prompt optimizer")) {
      content = "Optimized: inspect packages/maxmini-host and run /test carefully.";
    } else if (sysMsg.includes("Translate each markdown block")) {
      content = JSON.stringify({ translations: ["你好，Sunny 已上线。"] });
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("UtilityModelService: deterministic local fallbacks, verbatim token preservation, feature flags, and secret validation", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-util-unit-"));
  const store = new MaxminiHostStore(tmpDir);
  const service = new UtilityModelService({ hostStore: store, env: {} });

  try {
    const cfg = service.getConfigView();
    assert.equal(cfg.effectiveMode, "local-fallback");
    assert.equal(cfg.apiKeyConfigured, false);
    assert.equal(cfg.features.autoTitle, true);

    // Must reject raw secret-like strings in apiKeyEnvVar
    assert.throws(
      () => service.updateConfig({ apiKeyEnvVar: "raw-lowercase-secret-value" }),
      UtilityConfigValidationError
    );

    // 1. Auto-title fallback
    const title = await service.generateTitle({
      sessionId: "sess_1",
      messages: [{ role: "user", content: "请帮我排查 iOS 26 Liquid Glass 在滚动列表掉帧的问题。" }],
    });
    assert.equal(title.source, "local-fallback");
    assert.ok(title.title.includes("iOS 26 Liquid Glass"));

    // 2. Prompt optimize with verbatim special token preservation
    const opt = await service.optimizePrompt({
      draft: "帮我检查 @packages/maxmini-host/src/http-ws-router.ts 并执行 /test 验证 https://example.com",
      mode: "task",
    });
    assert.equal(opt.source, "local-fallback");
    assert.ok(opt.optimizedPrompt.includes("@packages/maxmini-host/src/http-ws-router.ts"));
    assert.ok(opt.optimizedPrompt.includes("/test"));
    assert.ok(opt.optimizedPrompt.includes("https://example.com"));
    assert.ok(opt.preservedTokens.length >= 3);

    // 3. Prompt generate
    const gen = await service.generatePrompt({
      goal: "Add iOS 26 MarqueeGlow Metal shader",
      kind: "code",
      constraints: ["120Hz budget < 0.8ms", "No UB smoothstep"],
    });
    assert.equal(gen.kind, "code");
    assert.ok(gen.prompt.includes("Add iOS 26 MarqueeGlow Metal shader"));

    // 4. Quick reply suggestions (only when explicit options exist)
    const sugYes = await service.generateSuggestions({
      assistantMessage: "I can proceed in two ways:\n1. Run unit tests first\n2. Push directly to CI\nWhich do you prefer?",
    });
    assert.deepEqual(sugYes.suggestions, ["Run unit tests first", "Push directly to CI"]);
    const sugNo = await service.generateSuggestions({
      assistantMessage: "Everything is complete and verified.",
    });
    assert.deepEqual(sugNo.suggestions, []);

    // 5. Session summary & compaction
    const sum = await service.summarizeSession({
      messages: [
        { role: "user", content: "Build Maxmini M2 utility endpoints" },
        { role: "assistant", content: "Implemented UtilityModelService and verified tests." },
      ],
      mode: "compact",
    });
    assert.ok(sum.summary.length > 0);
    assert.equal(sum.bullets.length, 2);
    assert.ok(sum.suggestedNextSteps.length >= 1);

    // 6. Dictation polish
    const dict = await service.polishDictation({
      transcript: "嗯，那个，帮我把 iOS 端设置页的工具模型开关加上",
    });
    assert.ok(!dict.polishedText.startsWith("嗯"));
    assert.ok(dict.polishedText.endsWith("。"));

    // 7. Live translate offline fallback
    const tr = await service.liveTranslate({
      blocks: ["Hello, Sunny is ready."],
      targetLanguage: "zh-CN",
    });
    assert.equal(tr.translations.length, 1);
    assert.ok(tr.translations[0]!.includes("zh-CN"));

    // 8. Tool group summary
    const tg = await service.summarizeToolGroup({
      tools: [
        { name: "tools.read", target: "http-ws-router.ts", status: "done" },
        { name: "tools.edit", target: "http-ws-router.ts", status: "done" },
      ],
      language: "zh",
    });
    assert.equal(tg.count, 2);
    assert.ok(tg.label.includes("2"));

    // 9. Git commit & slug/goal
    const commit = await service.generateGitCommit({
      diffSummary: "Add utility model service and iOS settings panel",
      files: ["packages/maxmini-host/src/utility-model-service.ts"],
    });
    assert.ok(commit.subject.startsWith("feat(host):"));
    const slug = await service.generateSlugAndGoal({
      text: "Add Alma Utility Model Suite for Maxmini",
      prefix: "feat",
    });
    assert.ok(slug.branchName.startsWith("feat/"));
    assert.match(slug.slug, /^[a-z0-9-]+$/);

    // 10. Memory / skill extraction + bash risk check
    const ext = await service.extractMemoryAndSkills({
      messages: [
        { role: "user", content: "以后记住：严禁写入真实公网 IP 或任何密钥。" },
        { role: "assistant", content: "已记录约束。" },
      ],
      bashCommand: "rm -rf /tmp/test && git push --force",
    });
    assert.ok(ext.memories.length >= 1);
    assert.equal(ext.bashRisk?.level, "high");

    // Feature toggle enforcement
    service.updateConfig({ features: { promptOptimize: false } });
    await assert.rejects(
      () => service.optimizePrompt({ draft: "hello" }),
      UtilityFeatureDisabledError
    );
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("UtilityModelService + HTTP/WS Router: remote OpenAI-compatible dispatch, translation override, and WS events", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-util-http-"));
  const mockApi = await startMockOpenAIServer();
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(tmpDir, "bunny") });
  const hostStore = new MaxminiHostStore(path.join(tmpDir, "host"));
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const utilityModel = new UtilityModelService({
    hostStore,
    env: {
      TEST_UTIL_ENV: "mock-loopback-token",
      TEST_TRANS_ENV: "mock-translate-token",
    },
  });
  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    bridge,
    hostStore,
    projector,
    outlet,
    utilityModel,
    workspaceRoot: tmpDir,
  });

  let ws: WebSocket | null = null;
  try {
    const addr = await server.listen();
    ws = new WebSocket(`${addr.wsOrigin}/ws/bunny/events`);
    await new Promise<void>((resolve, reject) => {
      ws!.once("open", () => resolve());
      ws!.once("error", reject);
    });
    const receivedEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    ws.on("message", (raw) => {
      receivedEvents.push(JSON.parse(raw.toString("utf8")));
    });

    // Update config to point at local mock OpenAI-compatible server + translation override
    const putResp = await fetch(`${addr.origin}/api/v1/utility/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "openai-compatible",
        model: "mini-utility-fast",
        baseUrl: mockApi.url,
        apiKeyEnvVar: "TEST_UTIL_ENV",
        translationOverride: {
          enabled: true,
          provider: "openai-compatible",
          model: "mini-translate-fast",
          baseUrl: mockApi.url,
          apiKeyEnvVar: "TEST_TRANS_ENV",
        },
      }),
    });
    assert.equal(putResp.status, 200);
    const updatedCfg = (await putResp.json()) as { effectiveMode: string; apiKeyConfigured: boolean };
    assert.equal(updatedCfg.effectiveMode, "remote-model");
    assert.equal(updatedCfg.apiKeyConfigured, true);

    // Probe connectivity
    const testResp = await fetch(`${addr.origin}/api/v1/utility/test`, { method: "POST" });
    assert.equal(testResp.status, 200);
    const probe = (await testResp.json()) as { ok: boolean; source: string };
    assert.equal(probe.ok, true);
    assert.equal(probe.source, "remote-model");

    // Generate title via HTTP -> emits bunny.thread.title_updated WS event
    const titleResp = await fetch(`${addr.origin}/api/v1/utility/title`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_remote_1",
        messages: [{ role: "user", content: "Integrate utility models into Maxmini" }],
      }),
    });
    assert.equal(titleResp.status, 200);
    const titleJson = (await titleResp.json()) as { title: string; source: string };
    assert.equal(titleJson.source, "remote-model");
    assert.equal(titleJson.title, "Maxmini M2 Utility Model Integration");

    // Optimize prompt preserves tokens even if remote model omitted one
    const optResp = await fetch(`${addr.origin}/api/v1/utility/prompt/optimize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        draft: "check @protocol/types.ts and run /test",
        mode: "chat",
      }),
    });
    assert.equal(optResp.status, 200);
    const optJson = (await optResp.json()) as { optimizedPrompt: string; source: string };
    assert.equal(optJson.source, "remote-model");
    assert.ok(optJson.optimizedPrompt.includes("@protocol/types.ts"));
    assert.ok(optJson.optimizedPrompt.includes("/test"));

    // Live translation routes to translationOverride model & env var
    const trResp = await fetch(`${addr.origin}/api/v1/utility/translate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        blocks: ["Hello, Sunny is online."],
        targetLanguage: "zh-CN",
      }),
    });
    assert.equal(trResp.status, 200);
    const trJson = (await trResp.json()) as { model: string; translations: string[] };
    assert.equal(trJson.model, "mini-translate-fast");
    assert.equal(trJson.translations[0], "你好，Sunny 已上线。");
    assert.ok(mockApi.calls.some((c) => c.model === "mini-translate-fast" && c.auth === "Bearer mock-translate-token"));

    // First user message auto-generates title
    const msgResp = await fetch(`${addr.origin}/api/v1/bunny/sessions/sess_auto_title/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientMsgId: "msg_auto_1",
        text: "Help me verify Maxmini SideStore build",
      }),
    });
    assert.equal(msgResp.status, 202);
    const msgJson = (await msgResp.json()) as { suggestedTitle: string };
    assert.equal(msgJson.suggestedTitle, "Maxmini M2 Utility Model Integration");

    // Disabled feature over HTTP returns 409
    await fetch(`${addr.origin}/api/v1/utility/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ features: { dictationPolish: false } }),
    });
    const disabledResp = await fetch(`${addr.origin}/api/v1/utility/dictation/polish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transcript: "test" }),
    });
    assert.equal(disabledResp.status, 409);

    await new Promise((r) => setTimeout(r, 80));
    assert.ok(receivedEvents.some((e) => e.type === "bunny.utility.config_updated"));
    assert.ok(receivedEvents.some((e) => e.type === "bunny.thread.title_updated"));
  } finally {
    ws?.close();
    await server.close();
    await mockApi.close();
    outlet.dispose();
    hostStore.close();
    bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
