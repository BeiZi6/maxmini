import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { WechatFallbackOutlet, sanitizeWechatError, type WechatDispatchPayload } from "../src/im-outlets/wechat.js";

test("WechatFallbackOutlet enforces per-chatId FIFO ordering, CDN AbortController timeout+retry, image+text merge, and sanitized error passthrough", async () => {
  const dispatched: WechatDispatchPayload[] = [];
  const sentReplies: Array<{ chatId: string; text: string }> = [];
  let cdnAttemptCount = 0;

  const wechat = new WechatFallbackOutlet({
    botId: "wxbot-1",
    cdnTimeoutMs: 45,
    cdnMaxAttempts: 2,
    cdnRetryDelayMs: 10,
    imageMergeWindowMs: 120,
    transport: {
      downloadMedia: async (url, signal) => {
        if (url.includes("flaky")) {
          cdnAttemptCount += 1;
          if (cdnAttemptCount === 1) {
            // Hang until AbortController fires
            return await new Promise<Uint8Array>((_, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")), { once: true });
            });
          }
          return new Uint8Array([1, 2, 3, 4]);
        }
        if (url.includes("broken")) {
          throw new Error("CDN 502 Bearer secret_abc1234567890 at 198.51.100.77 C:\\Users\\hitxy\\secret.key");
        }
        return new Uint8Array([9, 8, 7]);
      },
      sendText: async (chatId, text) => {
        sentReplies.push({ chatId, text });
      },
    },
    onDispatchToSunny: async (payload) => {
      // Make first message artificially slower to prove per-chatId FIFO ordering
      if (payload.text === "msg-1") {
        await new Promise((r) => setTimeout(r, 40));
      }
      dispatched.push(payload);
    },
  });

  try {
    // Fix 1: per-chatId strict FIFO ordering
    const p1 = wechat.handleInbound({ msgId: "m1", botId: "wxbot-1", chatId: "chatA", senderId: "u1", kind: "text", text: "msg-1" });
    const p2 = wechat.handleInbound({ msgId: "m2", botId: "wxbot-1", chatId: "chatA", senderId: "u1", kind: "text", text: "msg-2" });
    await Promise.all([p1, p2]);
    assert.deepEqual(dispatched.map((d) => d.text), ["msg-1", "msg-2"]);

    // Fix 2 + Fix 3: flaky CDN times out via AbortController, retries & succeeds; then merges with immediate text
    await wechat.handleInbound({
      msgId: "img-1",
      botId: "wxbot-1",
      chatId: "chatB",
      senderId: "u2",
      kind: "image",
      mediaUrl: "https://cdn.example/flaky.jpg",
      fileName: "diagram.jpg",
    });
    assert.equal(cdnAttemptCount, 2, "First hanging attempt should abort and retry");
    await wechat.handleInbound({
      msgId: "txt-1",
      botId: "wxbot-1",
      chatId: "chatB",
      senderId: "u2",
      kind: "text",
      text: "请帮我看看这张图",
    });
    const merged = dispatched.find((d) => d.chatId === "chatB");
    assert.ok(merged, "Merged image+text payload must be dispatched");
    assert.deepEqual(merged.msgIds, ["img-1", "txt-1"]);
    assert.equal(merged.text, "请帮我看看这张图");
    assert.equal(merged.attachments.length, 1);
    assert.equal(merged.attachments[0]?.fileName, "diagram.jpg");

    // Fix 3 standalone flush: pure image with no follow-up text flushes after merge window
    await wechat.handleInbound({
      msgId: "img-solo",
      botId: "wxbot-1",
      chatId: "chatC",
      senderId: "u3",
      kind: "image",
      mediaUrl: "https://cdn.example/solo.jpg",
    });
    await new Promise((r) => setTimeout(r, 180));
    const solo = dispatched.find((d) => d.chatId === "chatC");
    assert.ok(solo && solo.msgIds[0] === "img-solo" && solo.attachments.length === 1);

    // Fix 4: real sanitized error passthrough (redacts Bearer token, IP, Windows path)
    await wechat.handleInbound({
      msgId: "img-err",
      botId: "wxbot-1",
      chatId: "chatD",
      senderId: "u4",
      kind: "image",
      mediaUrl: "https://cdn.example/broken.jpg",
    });
    const errReply = sentReplies.find((r) => r.chatId === "chatD");
    assert.ok(errReply, "Error must be passed through to WeChat user");
    assert.ok(errReply.text.includes("[REDACTED_TOKEN]"));
    assert.ok(errReply.text.includes("[REDACTED_IP]"));
    assert.ok(errReply.text.includes("[REDACTED_PATH]"));
    assert.ok(!errReply.text.includes("secret_abc"));

    // Direct sanitizer check for sk- keys
    assert.equal(sanitizeWechatError("fail sk-abcdef1234567890").includes("[REDACTED_KEY]"), true);
  } finally {
    wechat.dispose();
  }
});

test("WechatFallbackOutlet outbound adapter integrates with MaxminiRealtimeOutlet with dedup", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-wx-out-"));
  const store = new MaxminiHostStore(tmpDir);
  const outlet = new MaxminiRealtimeOutlet(store);
  const texts: string[] = [];
  const typingStates: boolean[] = [];

  const wechat = new WechatFallbackOutlet({
    botId: "wxbot-2",
    transport: {
      downloadMedia: async () => new Uint8Array(),
      sendText: async (_chatId, text) => { texts.push(text); },
      sendTyping: async (_chatId, active) => { typingStates.push(active); },
    },
    onDispatchToSunny: async () => undefined,
  });

  try {
    outlet.registerChannel(wechat.createOutboundAdapter("chat-ha"));
    await outlet.onTurnStarted("sess-ha", "turn-ha");
    await outlet.onSendToUserBoundary({
      sessionId: "sess-ha",
      turnId: "turn-ha",
      toolCallId: "tc-1",
      messages: ["中继暂不可用，已通过微信备用通道即时送达。"],
      endTurn: true,
    });
    await outlet.onMainTurnEnded({
      sessionId: "sess-ha",
      turnId: "turn-ha",
      status: "completed",
      committedMessages: [
        { toolCallId: "tc-1", segmentIndex: 0, markdown: "中继暂不可用，已通过微信备用通道即时送达。", endTurn: true },
      ],
      turnDeliverables: [],
    });
    assert.equal(texts.length, 1);
    assert.deepEqual(typingStates, [true, false]);
  } finally {
    wechat.dispose();
    outlet.dispose();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
