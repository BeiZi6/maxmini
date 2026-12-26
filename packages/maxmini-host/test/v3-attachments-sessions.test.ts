import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LiveBunnyHarnessRuntime } from "../src/agent/live-harness-runtime.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { SearchPluginRegistry } from "../src/search/search-registry.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";
import {
  AssistantMessageEventStream,
  type LlmContext,
  type StreamFn,
  type UserContentBlock,
} from "../src/vendor-upstream/minimax-code/index.js";

function createTestHost(streamFn?: StreamFn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-v3-att-"));
  const bunnyDir = path.join(tmpDir, "bunny");
  const hostDir = path.join(tmpDir, "host");
  const wsDir = path.join(tmpDir, "ws");
  fs.mkdirSync(bunnyDir, { recursive: true });
  fs.mkdirSync(hostDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });

  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: bunnyDir, mainSessionId: "mvs_sunny_root" });
  const hostStore = new MaxminiHostStore(hostDir);
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const searchRegistry = new SearchPluginRegistry({ hostStore, dataDir: hostDir, env: {} });
  const agentRuntime = streamFn
    ? new LiveBunnyHarnessRuntime({
        hostStore,
        bridge,
        outlet,
        searchRegistry,
        workspaceRoot: wsDir,
        attachmentsDir: path.join(hostDir, "attachments"),
        streamFn,
        env: { OPENAI_API_KEY: "test-placeholder-key" },
      })
    : undefined;
  if (agentRuntime) {
    agentRuntime.updateConfig({
      mode: "live",
      provider: "openai",
      model: "gpt-5.4",
      apiKeyEnvVar: "OPENAI_API_KEY",
      effort: "medium",
    });
  }
  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    bridge,
    hostStore,
    projector,
    outlet,
    dataDir: hostDir,
    workspaceRoot: wsDir,
    searchRegistry,
    agentRuntime,
    env: { OPENAI_API_KEY: "test-placeholder-key" },
  });
  return { tmpDir, hostDir, wsDir, bridge, hostStore, server };
}

test("V3 attachment upload sanitizes filename, persists in isolated dir, and passes multimodal image + text to LLM", async () => {
  const capturedContexts: LlmContext[] = [];
  const fakeStream: StreamFn = (model, context) => {
    capturedContexts.push(context);
    const s = new AssistantMessageEventStream();
    queueMicrotask(() => {
      const msg = {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: "已收到图片与日志文件并分析完成。" }],
        provider: model.provider,
        model: model.model,
        stopReason: "stop" as const,
        timestamp: Date.now(),
      };
      s.push({ type: "start", partial: msg });
      s.push({ type: "text_delta", delta: "已收到图片与日志文件并分析完成。", partial: msg });
      s.push({ type: "done", reason: "stop", message: msg });
    });
    return s;
  };

  const { tmpDir, hostDir, bridge, hostStore, server } = createTestHost(fakeStream);
  const { origin } = await server.listen();
  try {
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const upImg = await fetch(`${origin}/api/v1/bunny/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "../../evil/screenshot.png",
        mimeType: "image/png",
        dataBase64: pngBase64,
      }),
    });
    assert.equal(upImg.status, 201);
    const imgRec = (await upImg.json()) as {
      attachmentId: string;
      name: string;
      mimeType: string;
      sizeBytes: number;
      localPath: string;
      isImage: boolean;
    };
    assert.equal(imgRec.name, "screenshot.png");
    assert.equal(imgRec.isImage, true);
    assert.ok(imgRec.localPath.startsWith(path.join(hostDir, "attachments")));
    assert.ok(fs.existsSync(imgRec.localPath));

    const logText = "ERROR line 42: connection reset by peer\n";
    const upTxt = await fetch(`${origin}/api/v1/bunny/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "crash.log",
        mimeType: "text/plain",
        dataBase64: Buffer.from(logText, "utf8").toString("base64"),
      }),
    });
    assert.equal(upTxt.status, 201);
    const txtRec = (await upTxt.json()) as { attachmentId: string; isImage: boolean; localPath: string };
    assert.equal(txtRec.isImage, false);

    const dl = await fetch(`${origin}/api/v1/bunny/attachments/${imgRec.attachmentId}`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get("content-type"), "image/png");

    const sendRes = await fetch(`${origin}/api/v1/bunny/sessions/mvs_sunny_root/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientMsgId: "msg_att_only_1",
        text: "",
        attachments: [{ attachmentId: imgRec.attachmentId }, { attachmentId: txtRec.attachmentId }],
      }),
    });
    assert.equal(sendRes.status, 202);

    for (let i = 0; i < 40 && capturedContexts.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(capturedContexts.length >= 1, "expected live harness to invoke model with attachments");
    const firstUser = capturedContexts[0]!.messages.find((m) => m.role === "user");
    assert.ok(firstUser && Array.isArray(firstUser.content), "expected multimodal UserContentBlock[]");
    const blocks = firstUser.content as UserContentBlock[];
    const imgBlock = blocks.find((b) => b.type === "image");
    const txtBlock = blocks.find((b) => b.type === "text");
    assert.ok(imgBlock && imgBlock.type === "image" && imgBlock.dataBase64 === pngBase64);
    assert.ok(txtBlock && txtBlock.type === "text" && txtBlock.text.includes("connection reset by peer"));
    assert.ok(txtBlock && txtBlock.type === "text" && txtBlock.text.includes(txtRec.localPath));
  } finally {
    await server.close();
    try { hostStore.close(); } catch {}
    try { bridge.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

test("V3 multi-session endpoints create, list, and delete non-primary sessions while protecting primary", async () => {
  const { tmpDir, bridge, hostStore, server } = createTestHost();
  const { origin } = await server.listen();
  try {
    const list0 = await (await fetch(`${origin}/api/v1/bunny/sessions`)).json() as {
      sessions: Array<{ sessionId: string; isPrimary: boolean }>;
    };
    assert.equal(list0.sessions.length, 1);
    assert.equal(list0.sessions[0]!.sessionId, "mvs_sunny_root");
    assert.equal(list0.sessions[0]!.isPrimary, true);

    const createRes = await fetch(`${origin}/api/v1/bunny/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "重构讨论" }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { sessionId: string; title: string; isPrimary: boolean };
    assert.equal(created.title, "重构讨论");
    assert.equal(created.isPrimary, false);

    const delPrimary = await fetch(`${origin}/api/v1/bunny/sessions/mvs_sunny_root`, { method: "DELETE" });
    assert.equal(delPrimary.status, 400);

    const delSec = await fetch(`${origin}/api/v1/bunny/sessions/${created.sessionId}`, { method: "DELETE" });
    assert.equal(delSec.status, 200);
  } finally {
    await server.close();
    try { hostStore.close(); } catch {}
    try { bridge.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
