/**
 * H9 Background Subagent & Command Manager (Clean-room equivalent aligned with MiniMax Code v0.8.5
 * packages/agent-modules/background-task + packages/local-runtime-v2/src/service/turn-system/execution/subagent-concurrency-admission.ts).
 * Strictly separates ID namespaces:
 *   - sub_<id>: ordinary delegated subagent
 *   - asg_<id>: Bunny orchestrated assignment (managed by BunnyOrchestrator)
 *   - bg_<id> : background shell command
 * Enforces owner isolation, concurrency limits, step/token budgets, incremental offset reads, and clean stop.
 */

import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type ManagedTaskNamespace = "sub" | "bg";
export type ManagedTaskStatus = "running" | "completed" | "failed" | "stopped" | "budget_exceeded";

export interface ManagedSubagentTask {
  goalOwner?:string;
  taskId: string;
  namespace: ManagedTaskNamespace;
  ownerSessionId: string;
  title: string;
  status: ManagedTaskStatus;
  model: string | null;
  writableRoot: string | null;
  verification?: boolean;
  maxSteps: number;
  stepsUsed: number;
  maxTokens: number;
  tokensUsed: number;
  maxOutputChars: number;
  timeoutMs?: number;
  outputChunks: string[];
  error?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  finishedAtMs: number | null;
}

export interface SubagentConcurrencyPolicy {
  maxConcurrentSubagents: number;
  maxConcurrentBackgroundCmds: number;
}

interface LiveTaskEntry {
  record: ManagedSubagentTask;
  controller: AbortController;
  child?: ChildProcess;
  timeout?: NodeJS.Timeout;
  outputLength: number;
  appendedInputs: string[];
  appendIds: Set<string>;
}

type Failure = { ok: false; error: string };
type TerminalStatus = Exclude<ManagedTaskStatus, "running">;

function snapshot(record: ManagedSubagentTask): ManagedSubagentTask {
  return { ...record, outputChunks: [...record.outputChunks] };
}

function entryFor(record: ManagedSubagentTask, appendIds: string[] = []): LiveTaskEntry {
  return {
    record, controller: new AbortController(), appendedInputs: [], appendIds: new Set(appendIds),
    outputLength: record.outputChunks.reduce((length, chunk) => length + chunk.length, 0),
  };
}

function stopCommand(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  // The shell may have started a child of its own. Only target this live handle's tree.
  if (process.platform === "win32") {
    const taskkill = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    execFile(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, error => {
      if (error) child.kill();
    });
  } else {
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); }
  }
}

export class BackgroundSubagentManager {
  private readonly tasks = new Map<string, LiveTaskEntry>();
  private readonly policy: SubagentConcurrencyPolicy;
  private readonly onComplete?: (task: ManagedSubagentTask) => void;
  private readonly nowFn: () => number;
  private readonly db?: DatabaseSync;
  private disposed = false;
  readonly interruptedTasksMarked: number = 0;

  constructor(options?: {
    dataDir?: string;
    maxConcurrentSubagents?: number;
    maxConcurrentBackgroundCmds?: number;
    onComplete?: (task: ManagedSubagentTask) => void;
    nowFn?: () => number;
  }) {
    this.policy = {
      maxConcurrentSubagents: options?.maxConcurrentSubagents ?? 6,
      maxConcurrentBackgroundCmds: options?.maxConcurrentBackgroundCmds ?? 4,
    };
    this.onComplete = options?.onComplete;
    this.nowFn = options?.nowFn ?? Date.now;
    if (options?.dataDir !== undefined) {
      fs.mkdirSync(options.dataDir, { recursive: true });
      this.db = new DatabaseSync(path.join(options.dataDir, "background-tasks.sqlite"));
      try {
        this.db.exec("CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, status TEXT NOT NULL, payload TEXT NOT NULL)");
        for (const row of this.db.prepare("SELECT payload FROM tasks").all()) {
          const { record, appendIds } = JSON.parse(String(row.payload));
          const entry = entryFor(record, appendIds);
          this.tasks.set(record.taskId, entry);
          // The previous process may already have caused external side effects. Never resume its work.
          if (record.status === "running") {
            this.finish(entry, "failed", "interrupted_by_host_restart", true);
            this.interruptedTasksMarked++;
          }
        }
      } catch (error) {
        this.db.close();
        throw error;
      }
    }
  }

  private save(entry: LiveTaskEntry, initial = false): boolean {
    if (!this.db) return true;
    // Persist receipts, never pending prompts, callbacks or process handles.
    const { record, appendIds } = entry;
    const payload = JSON.stringify({ record, appendIds: [...appendIds] });
    if (initial) {
      this.db.prepare("INSERT INTO tasks VALUES (?, ?, ?)").run(record.taskId, record.status, payload);
      return true;
    }
    // A previous instance finishing late must not overwrite a recovered terminal record.
    return this.db.prepare("UPDATE tasks SET status=?, payload=? WHERE id=? AND status='running'")
      .run(record.status, payload, record.taskId).changes === 1;
  }

  private checkpoint(entry: LiveTaskEntry): boolean {
    entry.record.updatedAtMs = this.nowFn();
    try {
      if (this.save(entry)) return true;
    } catch {
      this.finish(entry, "failed", "task_persistence_failed");
      return false;
    }
    this.finish(entry, "failed", "interrupted_by_host_restart");
    return false;
  }

  private start(namespace: ManagedTaskNamespace, input: {
    goalOwner?:string;
    ownerSessionId: string; title: string; model?: string | null; writableRoot?: string | null; verification?: boolean;
    maxSteps?: number; maxTokens?: number; timeoutMs?: number; maxOutputChars?: number;
  }): { ok: true; entry: LiveTaskEntry } | Failure {
    if (this.disposed) return { ok: false, error: "manager_disposed" };
    if (!input.ownerSessionId?.trim()) return { ok: false, error: "owner_required" };
    const command = namespace === "bg";
    const limit = command ? this.policy.maxConcurrentBackgroundCmds : this.policy.maxConcurrentSubagents;
    let count = 0;
    for (const { record } of this.tasks.values()) {
      if (record.namespace === namespace && record.status === "running") count++;
    }
    if (!Number.isSafeInteger(limit) || count >= limit) {
      return { ok: false, error: command ? "BACKGROUND_CMD_CONCURRENCY_LIMIT" : "SUBAGENT_CONCURRENCY_LIMIT" };
    }
    const maxSteps = input.maxSteps ?? 12;
    const maxTokens = input.maxTokens ?? 120_000;
    const maxOutputChars = input.maxOutputChars ?? 1_048_576;
    const timeoutMs = input.timeoutMs ?? (command ? 60_000 : undefined);
    if (![maxSteps, maxTokens, maxOutputChars].every(n => Number.isSafeInteger(n) && n > 0) ||
      (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647))) {
      return { ok: false, error: "invalid_task_budget" };
    }
    const now = this.nowFn();
    const entry = entryFor({
      taskId: `${namespace}_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`,
      namespace, ownerSessionId: input.ownerSessionId, title: input.title, status: "running", ...(input.goalOwner === undefined ? {} : { goalOwner: input.goalOwner }),
      model: input.model ?? null, writableRoot: input.writableRoot ?? null, ...(input.verification ? { verification: true } : {}),
      maxSteps: command ? 1 : maxSteps, stepsUsed: command ? 1 : 0,
      maxTokens: command ? 0 : maxTokens, tokensUsed: 0, maxOutputChars, ...(timeoutMs === undefined ? {} : { timeoutMs }),
      outputChunks: [], error: null, createdAtMs: now, updatedAtMs: now, finishedAtMs: null,
    });
    try {
      this.save(entry, true);
    } catch {
      return { ok: false, error: "task_persistence_failed" };
    }
    this.tasks.set(entry.record.taskId, entry);
    if (timeoutMs !== undefined) {
      entry.timeout = setTimeout(() => this.finish(entry, "failed", command ? "background_command_timeout" : "subagent_timeout"), timeoutMs);
    }
    return { ok: true, entry };
  }

  private finish(entry: LiveTaskEntry, status: TerminalStatus, error: string | null = null, recovering = false): void {
    const { record } = entry;
    if (record.status !== "running") return;
    record.status = status;
    record.error = error;
    record.finishedAtMs = record.updatedAtMs = this.nowFn();
    clearTimeout(entry.timeout);
    entry.appendedInputs.length = 0;
    // An abort listener can synchronously dispose the manager and close the database.
    let committed = false;
    try {
      committed = this.save(entry);
    } catch (err) {
      if (recovering) throw err;
      record.status = "failed";
      record.error = "task_persistence_failed";
    }
    if (record.status !== "completed") {
      entry.controller.abort();
      if (entry.child) stopCommand(entry.child);
    }
    entry.child = undefined;
    if (!committed || !this.onComplete) return;
    // On recovery allow the composition root to finish wiring the event sink first.
    const notify = async () => {
      try { await this.onComplete?.(snapshot(record)); } catch { /* Observers cannot change a committed result. */ }
    };
    if (recovering) queueMicrotask(notify);
    else notify();
  }

  private appendOutput(entry: LiveTaskEntry, chunk: string): void {
    const { record } = entry;
    if (!chunk || record.status !== "running") return;
    const remaining = record.maxOutputChars - entry.outputLength;
    if (remaining > 0) {
      const part = chunk.slice(0, remaining);
      record.outputChunks.push(part);
      entry.outputLength += part.length;
    }
    if (chunk.length > remaining) {
      this.finish(entry, "budget_exceeded", "output_budget_exceeded");
      return;
    }
    this.checkpoint(entry);
  }

  spawnSubagent(input: {
    goalOwner?:string;
    verification?: boolean;
    ownerSessionId: string;
    title: string;
    model?: string | null;
    writableRoot?: string | null;
    maxSteps?: number;
    maxTokens?: number;
    maxOutputChars?: number;
    timeoutMs?: number;
    runFn: (ctx: {
      taskId: string;
      signal: AbortSignal;
      appendOutput: (chunk: string) => void;
      consumeBudget: (stepsDelta: number, tokensDelta: number) => boolean;
      drainAppendedInputs: () => string[];
    }) => Promise<{ ok: boolean; summary?: string; error?: string }>;
  }): { ok: true; task: ManagedSubagentTask } | { ok: false; error: string } {
    const result = this.start("sub", input);
    if (!result.ok) return result;
    const { entry } = result;
    const { record, controller } = entry;
    const consumeBudget = (steps: number, tokens: number): boolean => {
      if (record.status !== "running") return false;
      if (![steps, tokens].every(n => Number.isSafeInteger(n) && n >= 0)) {
        this.finish(entry, "budget_exceeded", "invalid_budget_delta");
        return false;
      }
      record.stepsUsed += steps;
      record.tokensUsed += tokens;
      if (record.stepsUsed > record.maxSteps || record.tokensUsed > record.maxTokens) {
        this.finish(entry, "budget_exceeded", `Budget exceeded (steps ${record.stepsUsed}/${record.maxSteps}, tokens ${record.tokensUsed}/${record.maxTokens})`);
        return false;
      }
      return this.checkpoint(entry);
    };

    void (async () => {
      try {
        const res = await input.runFn({
          taskId: record.taskId, signal: controller.signal, consumeBudget,
          appendOutput: chunk => this.appendOutput(entry, chunk),
          drainAppendedInputs: () => entry.appendedInputs.splice(0),
        });
        if (res.ok && res.summary) this.appendOutput(entry, res.summary);
        this.finish(entry, res.ok ? "completed" : "failed", res.ok ? null : res.error ?? "subagent_failed");
      } catch (err) {
        this.finish(entry, "failed", err instanceof Error ? err.message : String(err));
      }
    })();
    return { ok: true, task: snapshot(record) };
  }

  spawnBackgroundCommand(input: {
    goalOwner?:string;
    ownerSessionId: string;
    command: string;
    cwd: string;
    timeoutMs?: number;
    maxOutputChars?: number;
  }): { ok: true; task: ManagedSubagentTask } | { ok: false; error: string } {
    const result = this.start("bg", { ...input, title: input.command.slice(0, 60), writableRoot: input.cwd });
    if (!result.ok) return result;
    const { entry } = result;
    try {
      const windows = process.platform === "win32";
      const shell = windows ? "powershell.exe" : "/bin/sh";
      const args = windows ? ["-NoProfile", "-NonInteractive", "-Command", input.command] : ["-c", input.command];
      const child = spawn(shell, args, {
        cwd: input.cwd, windowsHide: true, detached: !windows, stdio: ["ignore", "pipe", "pipe"],
      });
      entry.child = child;
      child.on("error", err => this.finish(entry, "failed", err.message));
      child.once("close", code => {
        if (code === 0) this.finish(entry, "completed");
        else this.finish(entry, "failed", `exit_code_${code ?? -1}`);
      });
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding("utf8");
        stream.on("data", (chunk: string) => this.appendOutput(entry, chunk));
        stream.on("error", err => this.finish(entry, "failed", err.message));
      }
    } catch (err) {
      this.finish(entry, "failed", err instanceof Error ? err.message : String(err));
    }
    return { ok: true, task: snapshot(entry.record) };
  }

  private owned(taskId: string, ownerSessionId: string): { ok: true; entry: LiveTaskEntry } | Failure {
    const entry = this.tasks.get(taskId);
    if (!entry) return { ok: false, error: "task_not_found" };
    if (entry.record.ownerSessionId !== ownerSessionId) return { ok: false, error: "owner_mismatch" };
    return { ok: true, entry };
  }

  appendToTask(taskId: string, ownerSessionId: string, text: string, dedupeId?: string): { ok: boolean; status?: string; error?: string } {
    const result = this.owned(taskId, ownerSessionId);
    if (!result.ok) return result;
    const { entry } = result;
    if (entry.record.verification) return { ok: false, error: 'goal_verification_immutable' };
    if (entry.record.namespace !== "sub") return { ok: false, error: "append_not_supported" };
    if (dedupeId && entry.appendIds.has(dedupeId)) return { ok: true, status: "duplicate" };
    if (entry.record.status !== "running") return { ok: false, error: `task_not_running:${entry.record.status}` };
    if (!text.trim()) return { ok: false, error: "empty_input" };
    if (dedupeId) entry.appendIds.add(dedupeId);
    if (!this.checkpoint(entry)) {
      if (dedupeId) entry.appendIds.delete(dedupeId);
      return { ok: false, error: entry.record.error ?? "task_not_running" };
    }
    entry.appendedInputs.push(text);
    return { ok: true, status: "steered" };
  }

  queryTask(taskId: string, ownerSessionId: string): { ok: true; task: ManagedSubagentTask } | Failure {
    const result = this.owned(taskId, ownerSessionId);
    return result.ok ? { ok: true, task: snapshot(result.entry.record) } : result;
  }

  readOutputIncremental(
    taskId: string,
    ownerSessionId: string,
    fromCharOffset = 0,
    maxChars = 16_384
  ): { ok: true; status: ManagedTaskStatus; content: string; nextOffset: number; totalLength: number } | Failure {
    const result = this.owned(taskId, ownerSessionId);
    if (!result.ok) return result;
    const { record, outputLength: totalLength } = result.entry;
    const start = Math.min(totalLength, Math.max(0, Math.floor(fromCharOffset) || 0));
    const nextOffset = Math.min(totalLength, start + Math.max(1, Math.floor(maxChars) || 1));
    let content = "";
    let offset = 0;
    for (const chunk of record.outputChunks) {
      if (offset >= nextOffset) break;
      if (offset + chunk.length > start) content += chunk.slice(Math.max(0, start - offset), nextOffset - offset);
      offset += chunk.length;
    }
    return { ok: true, status: record.status, content, nextOffset, totalLength };
  }

  stopTask(taskId: string, ownerSessionId: string): { ok: boolean; error?: string } {
    const result = this.owned(taskId, ownerSessionId);
    if (!result.ok) return result;
    this.finish(result.entry, "stopped");
    return { ok: true };
  }

  listTasks(ownerSessionId?: string): ManagedSubagentTask[] {
    const out: ManagedSubagentTask[] = [];
    for (const { record } of this.tasks.values()) {
      if (ownerSessionId === undefined || record.ownerSessionId === ownerSessionId) out.push(snapshot(record));
    }
    return out.sort((a, b) => b.createdAtMs - a.createdAtMs);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.tasks.values()) this.finish(entry, "stopped");
    this.db?.close();
  }
}
