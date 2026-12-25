import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiRealtimeOutlet, makeDeliveryKey, type OutboundMessageEnvelope } from "../src/realtime-outlet.js";

test("MaxminiRealtimeOutlet enforces per-channel ledger, TurnChannelQueue barrier, structural dedup, failure compensation, and typing lifecycle", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-outlet-"));
  const store = new MaxminiHostStore(tmpDir);
  const outlet = new MaxminiRealtimeOutlet(store);

  try {
    const iosSent: OutboundMessageEnvelope[] = [];
    const iosDeliverables: string[] = [];
    const iosTypingLog: string[] = [];

    const wxSent: OutboundMessageEnvelope[] = [];
    const wxTypingLog: string[] = [];
    let wxShouldFailOnce = true;
    let pendingObservedBeforeIo = false;

    outlet.registerChannel({
      channelId: "ios_stream",
      sendMessage: async (msg) => {
        // Verify `pending` was persisted in SQLite BEFORE network I/O completes
        const row = store.getDelivery(msg.deliveryKey);
        if (row?.status === "pending") pendingObservedBeforeIo = true;
        await new Promise((r) => setTimeout(r, 40));
        iosSent.push(msg);
      },
      sendDeliverables: async ({ deliverables }) => {
        iosDeliverables.push(...deliverables.map((d) => d.name));
      },
      typing: {
        start: () => { iosTypingLog.push("start"); },
        end: () => { iosTypingLog.push("end"); },
      },
    });

    outlet.registerChannel({
      channelId: "wechat:bot1:chat99",
      typingRenewIntervalMs: 30,
      sendMessage: async (msg) => {
        if (wxShouldFailOnce && msg.toolCallId === "call_01") {
          wxShouldFailOnce = false;
          throw new Error("429 rate_limited");
        }
        wxSent.push(msg);
      },
      typing: {
        start: () => { wxTypingLog.push("start"); },
        end: () => { wxTypingLog.push("end"); },
      },
    });

    const sessionId = "mvs_root";
    const turnId = "turn_01";

    // 1. Start turn -> typing enters typing_active
    await outlet.onTurnStarted(sessionId, turnId);
    assert.equal(outlet.getTypingPhase(sessionId, turnId, "ios_stream"), "typing_active");
    assert.equal(outlet.getTypingPhase(sessionId, turnId, "wechat:bot1:chat99"), "typing_active");

    // Wait briefly so periodic typing renewal fires on WeChat channel
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(wxTypingLog.filter((e) => e === "start").length >= 2, "WeChat typing renew should fire");

    // 2. Concurrent Timing A (slow 40ms send on ios, 429 fail on wechat) + Timing B (main_turn_ended)
    //    Also send TWO identical texts with different toolCallIds to prove structural dedup (never contentHash)!
    const pTimingA1 = outlet.onSendToUserBoundary({
      sessionId,
      turnId,
      toolCallId: "call_01",
      messages: ["好的，继续下一步。"],
      endTurn: false,
    });
    const pTimingA2 = outlet.onSendToUserBoundary({
      sessionId,
      turnId,
      toolCallId: "call_02",
      messages: ["好的，继续下一步。"],
      endTurn: false,
    });

    // Fire Timing B immediately while Timing A1 is still in-flight (must serialize behind queue!)
    const pTimingB = outlet.onMainTurnEnded({
      sessionId,
      turnId,
      status: "completed",
      committedMessages: [
        { toolCallId: "call_01", segmentIndex: 0, markdown: "好的，继续下一步。", endTurn: false },
        { toolCallId: "call_02", segmentIndex: 0, markdown: "好的，继续下一步。", endTurn: true },
      ],
      turnDeliverables: [
        {
          id: "art-1",
          spaceId: "sp-1",
          sessionId,
          turnId,
          name: "report.md",
          path: "/tmp/report.md",
          role: "deliverable",
          mimeType: "text/markdown",
          size: 512,
          deliveredAtMs: Date.now(),
        },
        {
          id: "art-2",
          spaceId: "sp-1",
          sessionId,
          turnId,
          name: "debug.png",
          path: "/tmp/debug.png",
          role: "evidence",
          mimeType: "image/png",
          size: 512,
          deliveredAtMs: Date.now(),
        },
      ],
    });

    await Promise.all([pTimingA1, pTimingA2, pTimingB]);

    // Pending state was persisted BEFORE network I/O
    assert.equal(pendingObservedBeforeIo, true);

    // iOS received call_01 and call_02 EXACTLY ONCE each (zero duplicate from Timing B race!)
    assert.equal(iosSent.length, 2);
    assert.deepEqual(iosSent.map((m) => m.toolCallId), ["call_01", "call_02"]);

    // WeChat failed call_01 in Timing A, succeeded call_02 in Timing A, then compensated call_01 in Timing B!
    assert.equal(wxSent.length, 2);
    assert.equal(new Set(wxSent.map((m) => m.toolCallId)).size, 2);
    const wxCall1Ledger = store.getDelivery(makeDeliveryKey("wechat:bot1:chat99", sessionId, turnId, "call_01", 0));
    assert.equal(wxCall1Ledger?.status, "sent");
    assert.equal(wxCall1Ledger?.attemptCount, 2);

    // Only role="deliverable" was delivered (evidence skipped)
    assert.deepEqual(iosDeliverables, ["report.md"]);

    // Typing ended cleanly & idempotently on both channels
    assert.equal(outlet.getTypingPhase(sessionId, turnId, "ios_stream"), "ended");
    assert.equal(outlet.getTypingPhase(sessionId, turnId, "wechat:bot1:chat99"), "ended");
    assert.equal(iosTypingLog.filter((e) => e === "end").length, 1);
    assert.equal(wxTypingLog.filter((e) => e === "end").length, 1);
    // Mid-turn send_to_user with endTurn:false re-asserted typing.start()
    assert.ok(iosTypingLog.filter((e) => e === "start").length >= 2);
  } finally {
    outlet.dispose();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("MaxminiRealtimeOutlet handles endTurn=true immediate typing end and plain-text __final__:0 fallback", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-outlet-final-"));
  const store = new MaxminiHostStore(tmpDir);
  const outlet = new MaxminiRealtimeOutlet(store);

  try {
    const received: OutboundMessageEnvelope[] = [];
    const typingEvents: string[] = [];
    outlet.registerChannel({
      channelId: "ios_stream",
      sendMessage: async (m) => { received.push(m); },
      typing: {
        start: () => { typingEvents.push("start"); },
        end: () => { typingEvents.push("end"); },
      },
    });

    // Turn 1: endTurn=true ends typing immediately during Timing A, Timing B does not double-end
    await outlet.onTurnStarted("s1", "t1");
    await outlet.onSendToUserBoundary({
      sessionId: "s1",
      turnId: "t1",
      toolCallId: "c1",
      messages: ["Done!"],
      endTurn: true,
    });
    assert.equal(outlet.getTypingPhase("s1", "t1", "ios_stream"), "ended");
    await outlet.onMainTurnEnded({
      sessionId: "s1",
      turnId: "t1",
      status: "completed",
      committedMessages: [{ toolCallId: "c1", segmentIndex: 0, markdown: "Done!", endTurn: true }],
      turnDeliverables: [],
    });
    assert.equal(typingEvents.filter((e) => e === "end").length, 1);
    assert.equal(received.length, 1);

    // Turn 2: no send_to_user, plain-text fallback uses __final__:0
    await outlet.onTurnStarted("s1", "t2");
    await outlet.onMainTurnEnded({
      sessionId: "s1",
      turnId: "t2",
      status: "completed",
      committedMessages: [],
      plainTextEndingFollowUp: "Fallback summary",
      turnDeliverables: [],
    });
    assert.equal(received.length, 2);
    assert.equal(received[1]?.toolCallId, "__final__");
    assert.equal(received[1]?.markdown, "Fallback summary");
    assert.equal(outlet.getTypingPhase("s1", "t2", "ios_stream"), "ended");
  } finally {
    outlet.dispose();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
