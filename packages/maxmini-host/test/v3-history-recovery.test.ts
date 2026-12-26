import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import {
  buildBoundedWorkingStateContext,
  compactSessionHistoryIfNeeded,
  recoverSessionHistoryForExecution,
  WORKING_STATE_CLOSED_WINDOW_MS,
  type CompactionRecord,
} from "../src/runtime/history-compaction.js";
import type { ExtensionRegistry } from "../src/extensions/extension-registry.js";
import { estimateWorkingStateTokens } from "../src/governance/ledger-render.js";
import type { AgentMessage } from "../src/vendor-upstream/minimax-code/index.js";

function fixture(t: TestContext) {
  const root = path.resolve(".tmp", "hist-check");
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, "history-"));
  const sessionId = "main";
  const open = () => ({
    sessionId, hostStore: new MaxminiHostStore(dir),
    bridge: new LocalBunnyRuntimeBridge({ bunnyDataDir: dir, mainSessionId: sessionId }),
    cwd: dir, model: "test", permissionMode: "default",
  });
  let state = open();
  function close() { state.hostStore.close(); state.bridge.close(); }
  t.after(() => { close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return {
    get state() { return state; },
    restart() { close(); state = open(); },
    record() { return state.hostStore.getHostConfigValue<CompactionRecord>(`compaction.latest.${sessionId}`)!; },
  };
}

function user(content: string, timestamp = 10): AgentMessage {
  return { role: "user", content, timestamp };
}

function history(count: number, start = 0) {
  return Array.from({ length: count }, (_, i) => user(`turn-${i + start}`));
}

test("06: retry after a crash between the compaction record and history commit reuses the same batch", async t => {
  const f = fixture(t);
  const messages = history(65);
  const first = await compactSessionHistoryIfNeeded({ ...f.state, messages });
  const record = f.record();
  f.restart();
  const retry = await compactSessionHistoryIfNeeded({ ...f.state, messages });
  assert.equal(retry.batchId, first.batchId);
  assert.deepEqual(retry.messages, first.messages);
  assert.deepEqual(f.record(), record);
  assert.equal(record.coveredMessageCount, 41);
  assert.deepEqual(retry.messages.slice(1), messages.slice(41));
});

test("06: a user quoting a summary header still contributes to coverage and the digest", async t => {
  const f = fixture(t);
  const messages = history(62);
  messages[35] = user("[Session Compaction Summary batch=cmp_deadbeef covered=42] keep my new constraint");
  const result = await compactSessionHistoryIfNeeded({ ...f.state, messages });
  assert.equal(f.record().coveredMessageCount, 38);
  assert.match(result.summary!, /keep my new constraint/);
});

test("15: a large question cannot push a more important constraint out of the ledger", t => {
  const { bridge } = fixture(t).state;
  bridge.addWorkingState("constraint", "preserve the rule");
  bridge.addWorkingState("open_question", "问".repeat(2600));
  const context = buildBoundedWorkingStateContext(bridge);
  assert.equal(context.activeIncluded, 1);
  assert.equal(context.truncated, true);
  assert.match(context.text, /preserve the rule/);
  assert.match(context.text, /working_state list/);
});

function call(...ids: string[]): AgentMessage {
  return {
    role: "assistant", provider: "test", model: "test", stopReason: "toolUse", timestamp: 10,
    content: ids.map(id => ({ type: "toolCall", id, name: `tool-${id}`, arguments: {} })),
  };
}
function result(id: string, name = `tool-${id}`): AgentMessage {
  return { role: "toolResult", toolCallId: id, toolName: name, timestamp: 10, isError: false,
    content: [{ type: "text", text: `result-${id}` }] };
}

test("06: stable prefix coverage across restart, duplicate checkpoints and another compaction", async t => {
  const f = fixture(t);
  const hooks: string[] = [];
  const extensionRegistry = { runHooks: async (event: string) => { hooks.push(event); } } as unknown as ExtensionRegistry;
  const firstInput = history(64);
  const first = await compactSessionHistoryIfNeeded({ ...f.state, messages: firstInput, extensionRegistry });
  f.state.hostStore.commitSessionHistory(f.state.sessionId, "t1", first.messages);
  f.restart();
  const loaded = f.state.hostStore.readSessionHistory<AgentMessage>(f.state.sessionId)!;
  const quoted = user(first.summary!);
  const deduped = await compactSessionHistoryIfNeeded({ ...f.state, messages: [loaded[0]!, ...loaded, quoted], extensionRegistry });
  assert.deepEqual(deduped.messages, [...loaded, quoted]);
  const next = history(40, 64);
  const secondInput = [...loaded, ...next];
  const second = await compactSessionHistoryIfNeeded({ ...f.state, messages: secondInput, extensionRegistry });
  assert.equal(f.record().previousBatchId, first.batchId);
  assert.equal(f.record().coveredMessageCount, 80);
  assert.equal(second.droppedCount, 40);
  assert.equal(second.summary?.match(/\[Session Compaction Summary/g)?.length, 1);
  assert.equal(second.summary?.match(/User: turn-0\n/g)?.length, 1);
  assert.match(second.summary!, /User: turn-79/);
  assert.deepEqual(second.messages.slice(1), next.slice(-24));
  f.restart();
  for (const messages of [secondInput, [...firstInput, ...next]]) {
    const replay = await compactSessionHistoryIfNeeded({ ...f.state, messages, extensionRegistry });
    assert.deepEqual(replay.messages, second.messages);
    assert.equal(replay.batchId, second.batchId);
    assert.equal(replay.droppedCount, messages.length - 24 - (messages === secondInput ? 1 : 0));
  }
  assert.deepEqual(hooks, ["PreCompact", "PostCompact", "PreCompact", "PostCompact"]);
});

test("06: same timestamps do not authorize a changed prefix, short fork, or cross-session summary", async t => {
  const f = fixture(t);
  const original = history(65);
  original[0] = user("original private request");
  const first = await compactSessionHistoryIfNeeded({ ...f.state, messages: original });
  const branch = original.slice(0, 30);
  assert.deepEqual(recoverSessionHistoryForExecution({ ...f.state, messages: branch }), branch);
  const child = recoverSessionHistoryForExecution({ ...f.state, sessionId: "child", messages: first.messages });
  assert.deepEqual(child, original.slice(-24));
  const changed = [user("new branch"), ...original.slice(1)];
  const replacement = await compactSessionHistoryIfNeeded({ ...f.state, messages: changed });
  assert.notEqual(replacement.batchId, first.batchId);
  assert.doesNotMatch(replacement.summary!, /original private request/);
  assert.match(replacement.summary!, /new branch/);
  assert.equal(f.record().coveredMessageCount, 41);
});

test("06: remove orphan, invalid and partial rounds before execution, preserving all complete parallel pairs", async t => {
  const f = fixture(t);
  const messages = [result("orphan"), user("before"), call("a", "b"), result("b"), result("a", "wrong"),
    result("b"), result("a"), call("missing", "c"), result("c"), user("interrupt"), result("missing"),
    call("x", "x"), result("x"), call("a"), result("a"), call("inflight")];
  const kept = [user("before"), call("a", "b"), result("b"), result("a"), user("interrupt")];
  f.state.hostStore.commitSessionHistory(f.state.sessionId, "interrupted", messages);
  f.restart();
  const loaded = f.state.hostStore.readSessionHistory<AgentMessage>(f.state.sessionId)!;
  assert.deepEqual(recoverSessionHistoryForExecution({ ...f.state, messages: loaded }), kept);
  const repaired = await compactSessionHistoryIfNeeded({ ...f.state, messages: loaded });
  assert.deepEqual(repaired.messages, kept);
  assert.equal(repaired.droppedCount, messages.length - kept.length);
  assert.equal(repaired.batchId, undefined);
  assert.deepEqual(f.state.hostStore.readSessionHistory(f.state.sessionId), messages);
});

test("06: the cut falls on a user boundary and preserves attachments without embedding their bytes in the digest", async t => {
  const f = fixture(t);
  const image: AgentMessage = { role: "user", timestamp: 50, content: [
    { type: "text", text: "look" }, { type: "image", mimeType: "image/png", name: "proof.png", dataBase64: "SEVMTE8=" },
  ] };
  const head = [...history(42), image, call("a", "b"), result("b"), result("a")];
  const tail = [image, call("c"), result("c"), ...history(19, 50)];
  const compact = await compactSessionHistoryIfNeeded({ ...f.state, messages: [...head, ...tail] });
  assert.deepEqual(compact.messages.slice(1), tail);
  assert.equal(f.record().coveredMessageCount, head.length);
  assert.match(compact.summary!, /proof\.png/);
  assert.match(compact.summary!, /result-b/);
  assert.doesNotMatch(compact.summary!, /SEVMTE8=/);
  assert.equal(f.record().coveredRangeEndTs, 10);
});

test("15: only linked display rows inside the new range can source a ledger delta, replayed once", async t => {
  const f = fixture(t);
  const { bridge, sessionId } = f.state;
  const messages = history(63).map((row, i) => ({ ...row, messageId: `m${i}` }));
  for (const id of ["m0", "m39"]) {
    bridge.appendMessage({ sessionId, id, turnId: "t", role: "user", markdown: "source", createdAtMs: 41 });
  }
  await compactSessionHistoryIfNeeded({ ...f.state, messages });
  const { batchId, baseRevision, coveredMessageIds } = f.record();
  assert.deepEqual(coveredMessageIds, messages.slice(0, 39).map(m => m.messageId));
  const delta = { batchId, sessionId, baseRevision: baseRevision!, coveredMessageIds: coveredMessageIds!,
    operations: [{ op: "add", kind: "constraint", text: "derived", sourceMessageId: "m0" }] } as const;
  assert.throws(() => bridge.applyWorkingStateDelta({ ...delta, operations: [{ ...delta.operations[0], sourceMessageId: "m39" }] }), /source_out_of_range/);
  assert.equal(bridge.applyWorkingStateDelta(delta).written, 1);
  f.restart();
  assert.equal(f.state.bridge.applyWorkingStateDelta(delta).replayed, 1);
  assert.deepEqual(f.state.bridge.listWorkingState()[0]?.source, { sessionId, messageId: "m0", atMs: 41 });
});

test("15: seven-day cutoff, full 2500-token budget, and 500-token global-only task excerpt", async t => {
  const f = fixture(t);
  const { bridge } = f.state;
  const expired = bridge.addWorkingState("constraint", "withdrawn rule");
  bridge.withdrawWorkingState(expired.id);
  const closedAt = bridge.listRecentlyClosedWorkingState()[0]!.closedAtMs!;
  bridge.addWorkingState("constraint", "a".repeat(3000));
  bridge.addWorkingState("constraint", "global rule");
  bridge.addWorkingState("context_gap", "private context", { scope: "space:private" });
  const inside = buildBoundedWorkingStateContext(bridge, closedAt + WORKING_STATE_CLOSED_WINDOW_MS - 1);
  assert.equal(inside.closedIncluded, 1);
  assert.equal(inside.activeIncluded, 3);
  assert.ok(inside.text.length > 2500 && estimateWorkingStateTokens(inside.text) <= 2500);
  assert.equal(buildBoundedWorkingStateContext(bridge, closedAt + WORKING_STATE_CLOSED_WINDOW_MS).closedIncluded, 0);
  const task = await compactSessionHistoryIfNeeded({ ...f.state, sessionId: "task", messages: history(61) });
  assert.match(task.summary!, /global rule/);
  assert.doesNotMatch(task.summary!, /private context|withdrawn rule|a{500}/);
  assert.ok(estimateWorkingStateTokens(bridge.renderGlobalConstraintExcerpt().join("\n")) <= 500);
});

test("06: only an exact legacy checkpoint is migrated and the next digest never nests prior headers", async t => {
  const f = fixture(t);
  const header = "[Session Compaction Summary batch=cmp_legacy covered=7]";
  const summary = `${header}\n\nPrior summary (older): [Session Compaction Summary batch=older covered=4]\n\nUser: old detail\n\n## Active Working State\n- stale`;
  f.state.hostStore.setHostConfigValue("compaction.latest.main", {
    sessionId: "main", batchId: "cmp_legacy", coveredMessageCount: 7, summary, createdAtMs: 11, coveredRangeEndTs: 10,
  });
  const quotation = [user(header), user(summary, 20)];
  assert.deepEqual(recoverSessionHistoryForExecution({ ...f.state, messages: quotation }), quotation);
  const messages = [user(summary), ...history(64)];
  const compact = await compactSessionHistoryIfNeeded({ ...f.state, messages });
  assert.equal(f.record().coveredMessageCount, 47);
  assert.match(compact.summary!, /old detail/);
  assert.doesNotMatch(compact.summary!, /Prior summary|batch=older|stale/);
  f.restart();
  const retry = await compactSessionHistoryIfNeeded({ ...f.state, messages });
  assert.equal(retry.batchId, compact.batchId);
  assert.deepEqual(retry.messages, compact.messages);
});

test("15: execution reads exclude the archived ledger so the caller can inject current constraints once", async t => {
  const f = fixture(t);
  const entry = f.state.bridge.addWorkingState("constraint", "old archived rule");
  const initial = await compactSessionHistoryIfNeeded({ ...f.state, messages: history(62) });
  assert.match(initial.summary!, /old archived rule/);
  f.state.bridge.supersedeWorkingState(entry.id, "new rule");
  const execution = recoverSessionHistoryForExecution({ ...f.state, messages: initial.messages });
  assert.doesNotMatch(String(execution[0]!.content), /old archived rule/);
  assert.match(String(execution[0]!.content), /turn-37/);
  assert.match(buildBoundedWorkingStateContext(f.state.bridge).text, /new rule/);
  assert.equal(f.record().summary, initial.summary);
});

test("06: raw replay and a fresh compact in one pass account for all removed rows", async t => {
  const f = fixture(t);
  await compactSessionHistoryIfNeeded({ ...f.state, messages: history(65) });
  const messages = history(110);
  const compact = await compactSessionHistoryIfNeeded({ ...f.state, messages });
  assert.equal(compact.droppedCount, 86);
  assert.equal(f.record().coveredMessageCount, 86);
  assert.deepEqual(compact.messages.slice(1), messages.slice(86));
});

test("15: exact budgets fit and the next CJK token exceeds the limit", t => {
  const { bridge } = fixture(t).state;
  const sample = bridge.addWorkingState("constraint", "字");
  const overhead = estimateWorkingStateTokens(buildBoundedWorkingStateContext(bridge).text) - 1;
  const [title, line] = bridge.renderGlobalConstraintExcerpt();
  const taskOverhead = estimateWorkingStateTokens(title!) + estimateWorkingStateTokens(`\n${line}`) - 1;
  const exact = bridge.supersedeWorkingState(sample.id, "字".repeat(2500 - overhead))!;
  const context = buildBoundedWorkingStateContext(bridge);
  assert.equal(estimateWorkingStateTokens(context.text), 2500);
  assert.equal(context.truncated, false);
  const over = bridge.supersedeWorkingState(exact.id, exact.content + "字")!;
  assert.equal(buildBoundedWorkingStateContext(bridge).activeIncluded, 0);
  const task = bridge.supersedeWorkingState(over.id, "字".repeat(500 - taskOverhead))!;
  assert.equal(bridge.renderGlobalConstraintExcerpt().length, 2);
  bridge.supersedeWorkingState(task.id, task.content + "字");
  assert.deepEqual(bridge.renderGlobalConstraintExcerpt(), []);
});
