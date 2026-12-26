import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { BackgroundSubagentManager, type ManagedSubagentTask } from "../src/runtime/background-subagent.js";

type SubagentInput = Parameters<BackgroundSubagentManager["spawnSubagent"]>[0];
type Context = Parameters<SubagentInput["runFn"]>[0];

function task(result: ReturnType<BackgroundSubagentManager["queryTask"]>) {
  assert.ok(result.ok, JSON.stringify(result));
  return result.task;
}

function running(manager: BackgroundSubagentManager, options: Partial<SubagentInput> = {}) {
  let context!: Context;
  let finish!: (result: { ok: boolean; summary?: string }) => void;
  const record = task(manager.spawnSubagent({
    ownerSessionId: "owner", title: "work", ...options,
    runFn: ctx => {
      context = ctx;
      return new Promise(resolve => { finish = resolve; });
    },
  }));
  return { id: record.taskId, context, finish };
}

test("append retries remain duplicates after the subagent consumes the input", async t => {
  const manager = new BackgroundSubagentManager();
  t.after(() => manager.dispose());
  const { id, context, finish } = running(manager);
  const append = () => manager.appendToTask(id, "owner", "one", "request-1");
  assert.equal(append().status, "steered");
  assert.equal(append().status, "duplicate");
  assert.deepEqual(context.drainAppendedInputs(), ["one"]);
  assert.equal(append().status, "duplicate");
  assert.deepEqual(context.drainAppendedInputs(), []);
  finish({ ok: true });
  await Promise.resolve();
  assert.equal(task(manager.queryTask(id, "owner")).status, "completed");
});

test("a small token budget aborts immediately and late output cannot change the result", async t => {
  const completed: ManagedSubagentTask[] = [];
  const manager = new BackgroundSubagentManager({ onComplete: record => completed.push(record) });
  t.after(() => manager.dispose());
  const { id, context, finish } = running(manager, { maxSteps: 2, maxTokens: 3 });
  assert.equal(context.consumeBudget(1, 3), true);
  context.appendOutput("early");
  assert.equal(context.consumeBudget(0, 1), false);
  assert.equal(context.signal.aborted, true);
  assert.equal(completed.length, 1);
  assert.equal(completed[0]?.status, "budget_exceeded");
  assert.ok(completed[0]?.finishedAtMs != null);
  context.appendOutput("late");
  assert.equal(context.consumeBudget(1, 0), false);
  finish({ ok: true, summary: "ignored" });
  await Promise.resolve();
  assert.equal(completed.length, 1);
  assert.deepEqual(task(manager.queryTask(id, "owner")), completed[0]);
  assert.deepEqual(completed[0]?.outputChunks, ["early"]);
});

function sandbox(t: TestContext) {
  const root = path.basename(process.cwd()) === "maxmini-host" ? "../.." : ".";
  const base = path.resolve(root, ".tmp", "bg-check");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, "tasks-"));
  // Budget settlement precedes process close; Windows retains the cwd until then.
  t.after(() => fs.promises.rm(dir, { recursive: true, maxRetries: 12, retryDelay: 100 }));
  return dir;
}

test("owner checks cover list, query, read, append and stop, including duplicate IDs", t => {
  const manager = new BackgroundSubagentManager({ maxConcurrentSubagents: 1 });
  t.after(() => manager.dispose());
  const { id, context } = running(manager);
  assert.match(id, /^sub_/);
  assert.deepEqual(manager.listTasks(""), []);
  assert.deepEqual(manager.listTasks("other"), []);
  assert.equal(manager.appendToTask(id, "owner", "private", "known").ok, true);
  for (const result of [manager.queryTask(id, "other"), manager.readOutputIncremental(id, "other"),
    manager.appendToTask(id, "other", "change", "known"), manager.stopTask(id, "other")]) {
    assert.deepEqual(result, { ok: false, error: "owner_mismatch" });
  }
  assert.deepEqual(context.drainAppendedInputs(), ["private"]);
  assert.equal(context.signal.aborted, false);
  const request = { title: "blocked", runFn: async () => ({ ok: true }) };
  assert.deepEqual(manager.spawnSubagent({ ...request, ownerSessionId: " " }), { ok: false, error: "owner_required" });
  assert.deepEqual(manager.spawnSubagent({ ...request, ownerSessionId: "other" }), { ok: false, error: "SUBAGENT_CONCURRENCY_LIMIT" });
  assert.deepEqual(manager.queryTask("asg_unrelated", "owner"), { ok: false, error: "task_not_found" });
  assert.equal(manager.stopTask(id, "owner").ok, true);
  const second = running(manager, { ownerSessionId: "other" });
  assert.equal(manager.appendToTask(second.id, "other", "new", "known").status, "steered");
});

test("incremental reads span chunks and preserve explicit offsets and snapshots", async t => {
  const manager = new BackgroundSubagentManager();
  t.after(() => manager.dispose());
  const { id, context, finish } = running(manager);
  context.appendOutput("abc");
  context.appendOutput("你好");
  manager.listTasks("owner")[0]!.outputChunks.push("forged");
  task(manager.queryTask(id, "owner")).outputChunks.length = 0;
  const first = manager.readOutputIncremental(id, "owner", -1, 4.5);
  assert.deepEqual(first, { ok: true, content: "abc你", nextOffset: 4, totalLength: 5, status: "running" });
  finish({ ok: true, summary: "!" });
  await nextTurn();
  assert.deepEqual(manager.readOutputIncremental(id, "owner", first.nextOffset), {
    ok: true, content: "好!", nextOffset: 6, totalLength: 6, status: "completed",
  });
  assert.deepEqual(manager.readOutputIncremental(id, "owner", 20), {
    ok: true, content: "", nextOffset: 6, totalLength: 6, status: "completed",
  });
});

test("step, summary and invalid budgets cannot bypass limits or publish twice", async t => {
  const completed: ManagedSubagentTask[] = [];
  const manager = new BackgroundSubagentManager({ onComplete: record => completed.push(record) });
  t.after(() => manager.dispose());
  const steps = running(manager, { maxSteps: 1 });
  assert.equal(steps.context.consumeBudget(1, 0), true);
  assert.equal(steps.context.consumeBudget(1, 0), false);
  steps.finish({ ok: true });
  const invalid = running(manager);
  assert.equal(invalid.context.consumeBudget(NaN, 0), false);
  const output = running(manager, { maxOutputChars: 4 });
  output.context.appendOutput("123");
  output.finish({ ok: true, summary: "45" });
  await nextTurn();
  assert.deepEqual(completed.map(r => r.status), ["budget_exceeded", "budget_exceeded", "budget_exceeded"]);
  assert.deepEqual(completed[2]?.outputChunks, ["123", "4"]);
  let calls = 0;
  const result = manager.spawnSubagent({ ownerSessionId: "owner", maxTokens: Infinity, title: "invalid",
    runFn: async () => { calls++; return { ok: true }; } });
  assert.deepEqual(result, { ok: false, error: "invalid_task_budget" });
  assert.equal(calls, 0);
});

test("explicit stop and disposal settle even if the runner does not acknowledge abort", async () => {
  const completed: ManagedSubagentTask[] = [];
  const manager = new BackgroundSubagentManager({ onComplete: record => completed.push(record), nowFn: () => 42 });
  const a = running(manager);
  const b = running(manager);
  manager.stopTask(a.id, "owner");
  manager.stopTask(a.id, "owner");
  manager.dispose();
  manager.dispose();
  assert.equal(a.context.signal.aborted && b.context.signal.aborted, true);
  assert.deepEqual(completed.map(r => [r.taskId, r.status, r.finishedAtMs]), [[a.id, "stopped", 42], [b.id, "stopped", 42]]);
  a.finish({ ok: true });
  b.finish({ ok: false });
  await nextTurn();
  assert.deepEqual(manager.listTasks(), completed);
});

function commandManager(t: TestContext) {
  const cwd = sandbox(t);
  const completed: ManagedSubagentTask[] = [];
  let resolve!: (record: ManagedSubagentTask) => void;
  const done = new Promise<ManagedSubagentTask>(res => { resolve = res; });
  const manager = new BackgroundSubagentManager({ maxConcurrentBackgroundCmds: 1,
    onComplete: record => { completed.push(record); resolve(record); } });
  t.after(() => manager.dispose());
  return { manager, cwd, completed, done };
}

const node = `${process.platform === "win32" ? "& " : ""}"${process.execPath}"`;
const print = `${node} -e "process.stdout.write('hello')"`;

test("command output, owner and concurrency use the bg namespace independently", async t => {
  const { manager, cwd, completed, done } = commandManager(t);
  const request = { ownerSessionId: "owner", cwd, command: print };
  const { taskId } = task(manager.spawnBackgroundCommand(request));
  assert.match(taskId, /^bg_/);
  assert.equal(manager.stopTask(taskId, "other").ok, false);
  assert.equal(manager.readOutputIncremental(taskId, "other").ok, false);
  assert.equal(manager.appendToTask(taskId, "owner", "input").ok, false);
  assert.deepEqual(manager.spawnBackgroundCommand(request), { ok: false, error: "BACKGROUND_CMD_CONCURRENCY_LIMIT" });
  assert.equal((await done).status, "completed");
  assert.deepEqual(manager.readOutputIncremental(taskId, "owner", 1, 2), {
    ok: true, status: "completed", content: "el", nextOffset: 3, totalLength: 5,
  });
  assert.equal(completed.length, 1);
});

test("a command spawn error followed by close publishes a single terminal record", async t => {
  const { manager, cwd, completed, done } = commandManager(t);
  const record = task(manager.spawnBackgroundCommand({ ownerSessionId: "owner", command: print, cwd: path.join(cwd, "missing") }));
  const failure = await done;
  await nextTurn();
  assert.equal(failure.status, "failed");
  assert.match(failure.error!, /ENOENT/);
  assert.deepEqual(completed, [task(manager.queryTask(record.taskId, "owner"))]);
});

test("commands enforce output and time budgets even if close arrives later", async t => {
  const limited = commandManager(t);
  task(limited.manager.spawnBackgroundCommand({ ownerSessionId: "owner", cwd: limited.cwd, command: print, maxOutputChars: 3 }));
  const truncated = await limited.done;
  assert.equal(truncated.status, "budget_exceeded");
  assert.deepEqual(truncated.outputChunks.join(""), "hel");
  const timeout = commandManager(t);
  task(timeout.manager.spawnBackgroundCommand({ ownerSessionId: "owner", cwd: timeout.cwd, timeoutMs: 10,
    command: `${node} -e "setTimeout(()=>{},500)"` }));
  assert.equal((await timeout.done).error, "background_command_timeout");
  assert.equal(limited.completed.length, 1);
  assert.equal(timeout.completed.length, 1);
});

test("restart interrupts active tasks once and preserves offsets, usage, append receipts and completed results", async t => {
  const dataDir = sandbox(t);
  const events: ManagedSubagentTask[] = [];
  const open = (time: number) => new BackgroundSubagentManager({ dataDir, nowFn: () => time,
    onComplete: record => events.push(record) });
  const first = open(1);
  const finished = running(first);
  finished.finish({ ok: true, summary: "final" });
  await nextTurn();
  const pending = running(first);
  pending.context.appendOutput("before");
  pending.context.consumeBudget(1, 23);
  first.appendToTask(pending.id, "owner", "steer", "key");
  assert.deepEqual(pending.context.drainAppendedInputs(), ["steer"]);
  const command = task(first.spawnBackgroundCommand({ ownerSessionId: "owner", cwd: dataDir, command: print }));
  // Reopen before either active runner can settle. Old callbacks may arrive after takeover.
  const second = open(2);
  assert.equal(second.interruptedTasksMarked, 2);
  pending.finish({ ok: true, summary: "stale" });
  first.dispose();
  await nextTurn();
  assert.equal(second.listTasks("owner").length, 3);
  assert.deepEqual(second.listTasks("other"), []);
  for (const id of [pending.id, command.taskId]) {
    const interrupted = task(second.queryTask(id, "owner"));
    assert.equal(interrupted.status, "failed");
    assert.match(interrupted.error!, /interrupted.*restart/);
    assert.equal(interrupted.finishedAtMs, 2);
  }
  assert.deepEqual(second.readOutputIncremental(pending.id, "owner", 2), {
    ok: true, content: "fore", nextOffset: 6, totalLength: 6, status: "failed",
  });
  assert.equal(task(second.queryTask(pending.id, "owner")).tokensUsed, 23);
  assert.equal(second.appendToTask(pending.id, "owner", "retry", "key").status, "duplicate");
  assert.equal(second.appendToTask(pending.id, "owner", "new", "other").ok, false);
  assert.deepEqual(task(second.queryTask(finished.id, "owner")), events[0]);
  second.dispose();
  const third = open(3);
  assert.equal(third.interruptedTasksMarked, 0);
  assert.deepEqual(third.listTasks("owner"), second.listTasks("owner"));
  third.dispose();
  await nextTurn();
  assert.deepEqual(events.map(e => e.taskId).sort(), [finished.id, pending.id, command.taskId].sort());
});

test("a process exit without dispose preserves progress and does not invoke the runner again", async t => {
  const dataDir = sandbox(t);
  const moduleUrl = new URL("../src/runtime/background-subagent.js", import.meta.url).href;
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { BackgroundSubagentManager } from ${JSON.stringify(moduleUrl)};
    import fs from "node:fs";
    const manager = new BackgroundSubagentManager({ dataDir: process.cwd() });
    const result = manager.spawnSubagent({ ownerSessionId: "owner", title: "interrupted", runFn: ctx => {
      fs.appendFileSync("calls.txt", "called");
      ctx.appendOutput("partial");
      ctx.consumeBudget(2, 10);
      return new Promise(() => {});
    }});
    if (!result.ok) throw new Error(result.error);
  `], { cwd: dataDir, windowsHide: true, stdio: "pipe" });
  const events: ManagedSubagentTask[] = [];
  for (const expected of [1, 0]) {
    const manager = new BackgroundSubagentManager({ dataDir, onComplete: r => events.push(r) });
    try {
      assert.equal(manager.interruptedTasksMarked, expected);
      const [record] = manager.listTasks("owner");
      assert.equal(record?.status, "failed");
      assert.equal(record.error, "interrupted_by_host_restart");
      assert.deepEqual(record.outputChunks, ["partial"]);
      assert.equal(record.stepsUsed, 2);
      assert.equal(record.tokensUsed, 10);
      await nextTurn();
      assert.deepEqual(events, [record]);
    } finally { manager.dispose(); }
  }
  assert.equal(fs.readFileSync(path.join(dataDir, "calls.txt"), "utf8"), "called");
});

test("an abort listener can dispose the manager without losing the terminal checkpoint", t => {
  const dataDir = sandbox(t);
  const events: ManagedSubagentTask[] = [];
  const manager = new BackgroundSubagentManager({ dataDir, onComplete: r => events.push(r) });
  const { id, context } = running(manager);
  context.signal.addEventListener("abort", () => manager.dispose());
  assert.equal(manager.stopTask(id, "owner").ok, true);
  const second = new BackgroundSubagentManager({ dataDir });
  try {
    assert.equal(second.interruptedTasksMarked, 0);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.status, "stopped");
    assert.deepEqual(task(second.queryTask(id, "owner")), events[0]);
  } finally { second.dispose(); }
});
