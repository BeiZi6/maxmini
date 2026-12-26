import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import {
  BunnyOrchestrator,
  type AsyncAssignmentSpec,
  type AssignmentRunOutcome,
} from "../src/bunny/bunny-orchestrator.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";

const selfReport = { finalText: "I passed", hasStructuredVerification: true, verificationPassed: true };
const root = "mvs_sunny_root";
function spec(requestId: string, runFn: AsyncAssignmentSpec["runFn"] = async () => selfReport): AsyncAssignmentSpec {
  return { requestId, assignerSessionId: root, spaceId: null, title: requestId, objective: `do ${requestId}`, runFn };
}

function fixture(t: TestContext, maxConcurrent = 20, env: NodeJS.ProcessEnv = {}) {
  const dir = fs.mkdtempSync(path.resolve(".v3-orchestration-"));
  let clock = 1_700_000_000_000;
  function open() {
    const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: dir });
    const hostStore = new MaxminiHostStore(dir);
    const orch = new BunnyOrchestrator({ bridge, hostStore, maxConcurrent, nowFn: () => clock, env });
    return { bridge, hostStore, orch };
  }
  let current = open();
  function close() {
    current.orch.dispose?.();
    current.bridge.close();
    current.hostStore.close();
  }
  t.after(() => {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { ...current, advance: (ms: number) => { clock += ms; }, restart() { close(); return current = open(); } };
}

test("10: a child cannot close its own assignment even with a structured pass", async (t) => {
  const { orch, bridge } = fixture(t);
  const { sessionId } = orch.dispatchAsync(spec("self"));
  await tick();
  assert.equal(bridge.getAssignment(sessionId)?.state, "review_failed");
  assert.equal(orch.reopenOnLateResult(sessionId, "late").reopened, false);
});

test("07: a duplicate request after restart does not replay a completed side effect", async (t) => {
  const env = fixture(t);
  let runs = 0;
  const input = spec("once", async () => { runs++; return selfReport; });
  const receipt = env.orch.dispatchAsync(input);
  await tick();
  const { orch } = env.restart();
  const dup = orch.dispatchAsync(input);
  assert.equal(dup.sessionId, receipt.sessionId);
  assert.equal(dup.deduplicated, true);
  assert.equal(runs, 1);
});

const held = () => new Promise<AssignmentRunOutcome>(() => {});

test("07: slot released for a question, re-admitted FIFO, crash fails started work and only runs queued input", async t => {
  const env = fixture(t, 1);
  const { orch, bridge } = env;
  const one = orch.dispatchAsync(spec("one", held));
  const two = orch.dispatchAsync(spec("two", held));
  assert.equal(two.queuePosition, 1);
  bridge.askQuestionnaire({ sessionId: one.sessionId, spaceId: null, agentName: "worker", title: "Q", requestId: "q", steps: [{ id: "s", question: "ready?", selectionMode: "single", options: [{ id: "yes", label: "yes" }] }] });
  assert.equal(bridge.getAssignment(one.sessionId)?.state, "waiting_answer");
  assert.equal(bridge.getAssignment(two.sessionId)?.state, "running");
  bridge.dismissQuestionnaire("q");
  const third = orch.dispatchAsync(spec("three", held));
  assert.equal(third.queuePosition, 2);
  const after = env.restart();
  const runs: string[] = [];
  after.orch.setRunnerFactory(task => async () => { runs.push(task.title); return selfReport; });
  assert.equal(after.orch.recover().interruptedAssignmentsMarked, 2);
  await tick();
  assert.deepEqual(runs, ["three"]);
  assert.equal(after.orch.recover().interruptedAssignmentsMarked, 0);
  assert.equal(after.bridge.getAssignment(one.sessionId)?.state, "failed");
  assert.equal(after.orch.getRunningCount(), 0);
});

test("08: preemption waits for old runner, next_turn keeps input and generation, cancellation is final", async t => {
  const { orch, bridge } = fixture(t);
  let finish!: (outcome: AssignmentRunOutcome) => void;
  const { sessionId: id } = orch.dispatchAsync(spec("start", () => new Promise(resolve => { finish = resolve; })));
  const seen: string[] = [];
  assert.throws(() => orch.dispatchAsync({ ...spec("nested"), assignerSessionId: id }), /nested/);
  assert.equal(orch.stopAssignment(id, "wrong").ok, false);
  assert.equal(orch.takeoverAssignment(id, spec("replacement")).ok, false);
  assert.equal(orch.appendToAssignment(id, { reason: "decision", mode: "next_turn", requestId: "add", text: "retry",
    runFn: async ctx => { seen.push(ctx.objective); return selfReport; } }).ok, true);
  assert.deepEqual(seen, []);
  finish({ finalText: "old", error: "ignored" });
  await tick();
  assert.match(seen[0]!, /retry/);
  assert.equal(orch.getAssignmentFacts(id)?.generation, 2);
  assert.equal(orch.appendToAssignment(id, { reason: "decision", requestId: "add", text: "retry" }).deduplicated, true);
  const input = { ...spec("successor"), operationId: "replace" };
  assert.equal(orch.takeoverAssignment(id, { ...input, objective: "" }).ok, false);
  assert.equal(bridge.getAssignment(id)?.state, "review_failed");
  const successor = orch.takeoverAssignment(id, input).successor!;
  assert.equal(orch.takeoverAssignment(id, input).successor?.sessionId, successor.sessionId);
  assert.equal(orch.getAssignmentFacts(id)?.completion?.reason, "taken_over");
  for (const session of [id, successor.sessionId]) {
    if (session !== id) assert.ok(orch.cancelAssignment(session).ok);
    assert.equal(orch.appendToAssignment(session, { reason: "supplement", text: "x" }).ok, false);
    assert.equal(orch.reopenOnLateResult(session, "x").reopened, false);
  }
});

test("09: source, async questions, background deferral, archive, channel, six attempts and durable manual resend", async t => {
  const env = fixture(t);
  const { orch, bridge, hostStore } = env;
  const sp = bridge.createSpace({ name: "reports" });
  const { sessionId: id } = orch.dispatchAsync({ ...spec("user"), spaceId: sp.id, originChannel: "IM:42", turnSource: "api" });
  bridge.askQuestionnaire({ sessionId: id, spaceId: null, agentName: "worker", title: "Q", requestId: "q", steps: [{ id: "s", question: "ready?", selectionMode: "single", options: [{ id: "yes", label: "yes" }] }], async: true });
  orch.setBackgroundCount(id, 1);
  await tick();
  assert.equal(orch.getAssignmentFacts(id)?.state, "running");
  assert.equal(orch.getAssignmentFacts(id)?.report, undefined);
  orch.setBackgroundCount(id, 0);
  assert.equal(orch.getAssignmentFacts(id)?.completion?.reason, "user_round");
  assert.equal(orch.reopenOnLateResult(id, "x").reopened, false);
  hostStore.setHostConfigValue(`space.archived.${sp.id}`, { archived: true });
  assert.equal(orch.sweepReports(() => true).delivered, 0);
  hostStore.setHostConfigValue(`space.archived.${sp.id}`, { archived: false });
  for (let i = 0; i < 3; i++) orch.sweepReports(() => false);
  const next = env.restart().orch;
  for (let i = 0; i < 4; i++) next.sweepReports(() => { throw new Error("offline"); });
  const report = next.getAssignmentFacts(id)!.report!;
  assert.equal(report.attempts, 6);
  assert.equal(report.lastError, "offline");
  assert.equal(report.originChannel, "IM:42");
  assert.ok(next.retryReport(id, report.reportId).ok);
  assert.equal(next.sweepReports(() => true).delivered, 1);
  assert.equal(next.sweepReports(() => true).delivered, 0);
});

test("10: fresh claim required, partial never passes, rework invalidates old review", async t => {
  const { orch, bridge, hostStore } = fixture(t);
  const sp = bridge.createSpace({ name: "verdict" });
  const { sessionId: id } = orch.dispatchAsync({ ...spec("gate"), spaceId: sp.id, verdictGate: true });
  await tick();
  const target = orch.getAssignmentFacts(id)!;
  const v = { revision: 1, source: "verifier" as const, evidence: ["a"], verdict: "partial" as const };
  assert.equal(target.review, "verdictReviewing");
  assert.ok(orch.recordVerdict(id, target, v).ok);
  assert.ok(orch.claimVerdict(id, target, 1).ok);
  assert.equal(orch.concludeAssignment(id, target, 1).ok, false);
  assert.ok(orch.recordVerdict(id, target, { ...v, revision: 2, verdict: "pass" }).ok);
  assert.equal(orch.recordVerdict(id, target, v).ok, false);
  assert.equal(orch.concludeAssignment(id, target, 2).ok, false);
  assert.ok(orch.claimVerdict(id, target, 2).ok);
  const projector = new WorkbenchProjector(bridge, hostStore);
  const pending = projector.projectSpaceCard(sp.id)!;
  assert.equal(pending.awaitingCount, 1);
  assert.equal(pending.endedCount, 0);
  assert.ok(orch.appendToAssignment(id, { reason: "rework", text: "again" }).ok);
  await tick();
  assert.equal(orch.recordVerdict(id, target, { ...v, revision: 3 }).ok, false);
  const fresh = orch.getAssignmentFacts(id)!;
  assert.ok(orch.recordVerdict(id, fresh, { ...v, verdict: "pass" }).ok);
  assert.ok(orch.claimVerdict(id, fresh, 1).ok);
  assert.ok(orch.concludeAssignment(id, fresh, 1).ok);
  assert.equal(projector.projectSpaceCard(sp.id)?.reviewPassedCount, 1);
  assert.equal(orch.reopenOnLateResult(id, "x").reopened, false);
});

test("10: ordinary review retries twice, manual retry and user stop persist; only automatic may reopen", async t => {
  const env = fixture(t);
  const { orch } = env;
  let attempts = 0;
  orch.setReviewer(async () => { attempts++; throw new Error("review unavailable"); });
  const { sessionId: id } = orch.dispatchAsync(spec("review"));
  await tick();
  const failed = orch.getAssignmentFacts(id)!;
  assert.equal(failed.review, "failed");
  assert.equal(failed.outcome?.finalText, selfReport.finalText);
  assert.equal(failed.report?.attempts, 0);
  assert.equal(attempts, 3);
  orch.setReviewer(async () => {});
  assert.ok(orch.retryReview(id, failed, true).ok);
  await tick();
  assert.equal(orch.getAssignmentFacts(id)?.completion?.automatic, true);
  orch.setReviewer(() => new Promise<void>(() => {}));
  assert.ok(orch.reopenOnLateResult(id, "result").reopened);
  assert.ok(orch.stopAssignment(id).ok);
  const after = env.restart().orch;
  after.setReviewer(async () => { attempts++; });
  after.recover();
  assert.equal(after.getAssignmentFacts(id)?.review, "stopped");
  assert.equal(attempts, 3);
});

test("11: pending approvals and long background work are not idle; hanging release is opt-in", t => {
  const env = fixture(t, 2, { MCODE_ASSIGNMENT_HUNG_WORK_CLOSE: "0" });
  const { orch, bridge } = env;
  const background = orch.dispatchAsync(spec("long background", held));
  const waiting = orch.dispatchAsync(spec("approval", held));
  orch.setBackgroundCount(background.sessionId, 1);
  bridge.askPermission({ sessionId: waiting.sessionId, spaceId: null, requestId: "pending", fingerprint: "pending-write", toolName: "write_file", summary: "test", riskLevel: "high" });
  assert.equal(bridge.getAssignment(waiting.sessionId)?.state, "waiting_approval");
  env.advance(86_400_000);
  assert.deepEqual(orch.sweepStalledTasks(), []);
  assert.equal(orch.getAssignmentFacts(background.sessionId)?.state, "running");
  assert.equal(orch.getAssignmentFacts(background.sessionId)?.completion, undefined);
  assert.equal(orch.getAssignmentFacts(waiting.sessionId)?.completion, undefined);
});

test("11: exact idle boundary, tool errors, real work exemption, exceptional release, stale view", async t => {
  const env = fixture(t, 2, { MCODE_ASSIGNMENT_HUNG_WORK_CLOSE: "1" });
  const { orch, bridge, hostStore } = env;
  const sp = bridge.createSpace({ name: "activity" });
  const { sessionId: id } = orch.dispatchAsync({ ...spec("busy", held), spaceId: sp.id });
  env.advance(599999);
  assert.deepEqual(orch.sweepStalledTasks(), []);
  env.advance(1);
  assert.deepEqual(orch.sweepStalledTasks(), [id]);
  orch.recordProgress(id);
  for (const name of ["a", "b", "b"]) assert.equal(orch.recordTaskError(id, "same", name), "running");
  assert.equal(orch.recordTaskError(id, "same", "b"), "stalled");
  orch.recordToolSuccess(id);
  assert.equal(orch.getAssignmentFacts(id)?.identicalErrorCount, 0);
  orch.recordToolStart(id);
  env.advance(3599999);
  assert.deepEqual(orch.sweepStalledTasks(), []);
  env.advance(1);
  assert.deepEqual(orch.sweepStalledTasks(), [id]);
  assert.equal(orch.getRunningCount(), 0);
  const projector = new WorkbenchProjector(bridge, hostStore);
  const card = projector.snapshot(10, 1234).inProgressSpaces[0]!;
  assert.equal(card.releasedCount, 1);
  assert.equal(card.reviewPassedCount, 0);
  assert.equal(card.endedTasks[0]?.orbState, "error");
  const stale = await projector.readSnapshot(11, () => new Promise(() => {}), 1);
  assert.equal(stale.stale, true);
  assert.equal(stale.asOfSeq, 10);
  assert.equal(stale.asOfMs, 1234);
});

test('08: four append reasons wait for the predecessor and never overlap or replay a receipt',async t=>{
  const {orch}=fixture(t);
  for(const reason of ['rework','supplement','decision','next_turn'] as const){
    let release!:(v:AssignmentRunOutcome)=>void;
    let signal!:AbortSignal;
    const {sessionId}=orch.dispatchAsync(spec('case-'+reason,ctx=>new Promise(resolve=>{signal=ctx.signal;release=resolve})));
    let count=0;
    const input={reason,requestId:'edit-'+reason,text:'revised',runFn:async()=>{count++;return selfReport}};
    assert.ok(orch.appendToAssignment(sessionId,input).ok);
    assert.equal(signal.aborted,reason!=='next_turn');
    assert.equal(count,0);
    release({finalText:'prior'});await tick();
    assert.equal(count,1);
    assert.equal(orch.getAssignmentFacts(sessionId)?.generation,2);
    assert.ok(orch.appendToAssignment(sessionId,input).deduplicated);
    assert.equal(count,1);
  }
});
