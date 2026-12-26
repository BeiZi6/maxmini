import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { CronJobRecord } from "../../../protocol/types.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { computeNextCronTimestamp, CronSchedulerService } from "../src/runtime/cron-scheduler.js";
import { WorktreeExecutionService } from "../src/runtime/worktree-service.js";

function sandbox(t: TestContext, beforeRemove?: () => void) {
  fs.mkdirSync(".tmp", { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(".tmp", "isolation-"));
  const previous = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = path.resolve(".tmp");
  t.after(() => {
    if (previous == null) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = previous;
    beforeRemove?.();
    fs.rmSync(dir, { recursive: true, maxRetries: 3 });
  });
  return dir;
}

function database(t: TestContext) {
  const dir = sandbox(t, () => store.close());
  let store = new MaxminiHostStore(dir);
  return { store, restart() { store.close(); return store = new MaxminiHostStore(dir); } };
}

const now = Date.parse("2026-06-01T01:00:00Z");
function reminder(jobId: string, overrides: Partial<CronJobRecord> = {}): CronJobRecord {
  return {
    jobId, name: jobId, cronExpression: null, runAtMs: now, timezone: "UTC", sessionId: "original",
    spaceId: null, prompt: "hello", originChannel: "desktop", enabled: true, lastRunAtMs: null,
    nextRunAtMs: now, createdAtMs: now - 1000, updatedAtMs: now - 1000, ...overrides,
  };
}

test("18: restart coalesces missed slots using the original time zone, not the legacy one-minute placeholder", async t => {
  const { store, restart } = database(t);
  const created = Date.parse("2026-05-30T00:30:30Z");
  store.upsertCronJob(reminder("daily", {
    cronExpression: "0 9 * * *", runAtMs: null, timezone: "Asia/Shanghai", createdAtMs: created,
    updatedAtMs: created, nextRunAtMs: created + 60_000,
  }));
  const recovered = restart();
  const scheduler = new CronSchedulerService({ hostStore: recovered, nowFn: () => now, onTrigger: async () => {} });
  const result = await scheduler.tick();
  assert.deepEqual(result.triggered.map(r => r.scheduledForMs), [Date.parse("2026-05-30T01:00:00Z")]);
  assert.equal(recovered.listCronJobs()[0]?.nextRunAtMs, now + 86_400_000);
  assert.equal((await scheduler.tick()).triggered.length, 0);
});

test("18: a cancelled reminder in an earlier tick snapshot is never recreated or woken", async t => {
  const { store } = database(t);
  store.upsertCronJob(reminder("second"));
  store.upsertCronJob(reminder("first", { createdAtMs: now - 1 }));
  const seen: string[] = [];
  const scheduler = new CronSchedulerService({ hostStore: store, nowFn: () => now, onTrigger: async ({ job }) => {
    seen.push(job.jobId);
    store.deleteCronJob("second");
  } });
  await scheduler.tick();
  assert.deepEqual(seen, ["first"]);
  assert.equal(store.listCronJobs().length, 1);
});

test("14: an exclusive path survives restart and excludes nested paths and duplicate task IDs", async t => {
  const dataDir = sandbox(t);
  const workspacePath = path.join(dataDir, "project");
  const child = path.join(workspacePath, "sub");
  fs.mkdirSync(child, { recursive: true });
  const service = new WorktreeExecutionService({ dataDir });
  const claim = await service.allocate({ taskId: "first", workspacePath, exclusive: true });
  await service.disposeAll();
  const reopened = new WorktreeExecutionService({ dataDir });
  assert.deepEqual(reopened.getAllocation("first"), claim);
  await assert.rejects(reopened.allocate({ taskId: "other", workspacePath: child }), { code: "WORKSPACE_OCCUPIED" });
  await assert.rejects(reopened.allocate({ taskId: "first", workspacePath }), { code: "WORKSPACE_OCCUPIED" });
  assert.equal((await reopened.cleanup("first")).cleaned, true);
  await reopened.allocate({ taskId: "other", workspacePath: child });
  await reopened.disposeAll();
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.email=test@example.invalid", "-c", "user.name=Fixture", "-c", "commit.gpgSign=false", ...args], {
    cwd, windowsHide: true, encoding: "utf8", stdio: "pipe",
  }).trim();
}

function repository(t: TestContext) {
  const dataDir = sandbox(t);
  const repo = path.join(dataDir, "fixture");
  const workspacePath = path.join(repo, "sub");
  fs.mkdirSync(workspacePath, { recursive: true });
  git(repo, "init", "-b", "main");
  assert.equal(path.resolve(git(repo, "rev-parse", "--show-toplevel")), repo);
  fs.writeFileSync(path.join(workspacePath, "file.txt"), "initial\n");
  git(repo, "add", "sub/file.txt");
  git(repo, "commit", "-m", "initial");
  fs.writeFileSync(path.join(workspacePath, "file.txt"), "user edit\n");
  return { dataDir, repo, workspacePath };
}

test("14: dirty cleanup retains allocation, source edits and isolated subdirectory diff", async t => {
  const { dataDir, workspacePath, repo } = repository(t);
  const service = new WorktreeExecutionService({ dataDir });
  t.after(() => service.disposeAll());
  const alloc = await service.allocate({ taskId: "isolated", workspacePath, worktree: true });
  assert.equal(alloc.effectiveCwd, path.join(alloc.worktreePath!, "sub"));
  const isolated = path.join(alloc.effectiveCwd, "file.txt");
  assert.equal(fs.readFileSync(isolated, "utf8").trim(), "initial");
  fs.writeFileSync(isolated, "task edit\n");
  assert.match((await service.getDiff("isolated"))!.diffText, /\+task edit/);
  assert.equal((await service.cleanup("isolated")).cleaned, false);
  assert.equal(service.getAllocation("isolated")?.allocationId, alloc.allocationId);
  assert.equal(fs.readFileSync(isolated, "utf8"), "task edit\n");
  assert.equal(fs.readFileSync(path.join(workspacePath, "file.txt"), "utf8"), "user edit\n");
  assert.equal(git(repo, "branch", "--show-current"), "main");
  git(alloc.effectiveCwd, "add", "file.txt");
  git(alloc.effectiveCwd, "commit", "-m", "save");
  const recovered = new WorktreeExecutionService({ dataDir });
  assert.match((await recovered.getDiff("isolated"))!.diffText, /\+task edit/);
  assert.equal((await recovered.cleanup("isolated")).worktreeRemoved, true);
  assert.equal(fs.existsSync(alloc.worktreePath!), false);
  assert.equal(git(repo, "log", "-1", "--format=%s", alloc.branchName!), "save");
});

test("14: a failed switch rolls back only the new checkout; non-Git and escaped paths are rejected", async t => {
  const { dataDir, workspacePath, repo } = repository(t);
  const service = new WorktreeExecutionService({ dataDir });
  await assert.rejects(service.allocate({ taskId: "outside", workspacePath: dataDir, workspaceRoot: repo }), { code: "WORKSPACE_OUT_OF_BOUNDS" });
  await assert.rejects(service.allocate({ taskId: "plain", workspacePath: dataDir, worktree: true }), { code: "NOT_A_GIT_REPOSITORY" });
  git(repo, "branch", "existing");
  const before = git(repo, "worktree", "list", "--porcelain");
  const branches = git(repo, "branch", "--list");
  await assert.rejects(service.allocate({ taskId: "blocked", workspacePath, worktree: true, branchPrefix: "existing" }), { code: "WORKTREE_CREATE_FAILED" });
  assert.deepEqual(service.listAllocations(), []);
  assert.equal(git(repo, "worktree", "list", "--porcelain"), before);
  assert.equal(git(repo, "branch", "--list"), branches);
  assert.equal(fs.readFileSync(path.join(workspacePath, "file.txt"), "utf8"), "user edit\n");
});

test("18: unconfirmed destinations fail closed, failed reminders remain consumed and history survives deletion", async t => {
  const { store } = database(t);
  const seen: string[] = [];
  const scheduler = new CronSchedulerService({ hostStore: store, nowFn: () => now, onTrigger: async ({ job }) => {
    seen.push(job.jobId);
    throw new Error("delivery failed");
  } });
  store.upsertCronJob(reminder("external", { originChannel: "im:old-room" }));
  store.upsertCronJob(reminder("local"));
  store.upsertCronJob(reminder("invalid", { timezone: "Invalid/Zone" }));
  const { triggered } = await scheduler.tick();
  assert.equal(triggered.filter(r => r.status === "failed").length, 3);
  assert.deepEqual(seen, ["local"]);
  assert.throws(() => scheduler.setEnabled("local", true), /consumed/);
  store.deleteCronJob("local");
  assert.equal(store.listCronRuns("local")[0]?.error, "delivery failed");
  assert.match(store.listCronRuns("external")[0]!.error!, /Unconfirmed/);
  assert.equal((await scheduler.tick()).triggered.length, 0);
});

test("18: manual requests deduplicate across restart, preserve original address and obey pause", async t => {
  const { store, restart } = database(t);
  let clock = now;
  const seen: string[] = [];
  const open = (hostStore: MaxminiHostStore) => new CronSchedulerService({
    hostStore, nowFn: () => clock, canDeliver: job => job.sessionId === "original" && job.originChannel === "im:verified",
    onTrigger: async ({ job }) => { seen.push(job.originChannel); },
  });
  const first = open(store);
  first.upsertJob(reminder("manual", { cronExpression: "30 9 * * *", timezone: "Asia/Shanghai", runAtMs: null, originChannel: "im:verified" }));
  first.setEnabled("manual", false);
  assert.equal(await first.triggerManualRun("manual", "key"), null);
  first.setEnabled("manual", true);
  assert.equal((await first.triggerManualRun("manual", "key"))?.status, "succeeded");
  const recovered = restart();
  clock += 1000;
  assert.equal(await open(recovered).triggerManualRun("manual", "key"), null);
  assert.equal(recovered.listCronJobs()[0]?.nextRunAtMs, now + 30 * 60_000);
  assert.deepEqual(seen, ["im:verified"]);
});

test("18: calendar skips missing spring hours and supports sparse annual schedules", () => {
  assert.equal(computeNextCronTimestamp("30 2 * * *", Date.parse("2026-03-08T06:59:00Z"), "America/New_York"), Date.parse("2026-03-09T06:30:00Z"));
  assert.equal(computeNextCronTimestamp("0 9 1 1 *", now, "Asia/Kathmandu"), Date.parse("2027-01-01T03:15:00Z"));
  assert.equal(computeNextCronTimestamp("61 3 * * *", now, "UTC"), null);
});
