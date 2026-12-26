/**
 * MiniMax Code Plugin V1 Synchronous Command Hook Runner.
 * Implements the official Plugin V1 Hook contract:
 *   - 11 lifecycle events (SessionStart, SessionEnd, UserPromptSubmit, PreToolUse,
 *     PermissionRequest, PostToolUse, SubagentStart, SubagentStop, Stop, PreCompact, PostCompact)
 *   - Safe case-sensitive matcher regex (<= 256 chars, no lookaround/backrefs)
 *   - Per-handler 1..10s timeout + shared event budget (15s ordinary, 3s SessionEnd)
 *   - 1 MiB stdin, 64 KiB stdout/stderr, 65,536 chars additionalContext bounds
 *   - PLUGIN_ROOT / MINIMAX_PLUGIN_ROOT / PLUGIN_DATA (isolated in <dataDir>) / MINIMAX_PROJECT_DIR
 *   - Exit code 0 / 2 / fail-open semantics and JSON hookSpecificOutput / decision parsing
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import type {
  ExtensionDiagnostic,
  ExtensionSourceKind,
  PluginHookEventName,
} from "../../../../protocol/types.js";
import { assertPathOutsideProtectedMinimax, expandPluginPlaceholders } from "./path-safety.js";

export const SUPPORTED_HOOK_EVENTS = new Set<PluginHookEventName>([
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "PreCompact",
  "PostCompact",
]);

export const MAX_HOOK_HANDLERS_PER_PLUGIN = 64;
export const MAX_HOOK_MATCHER_LENGTH = 256;
const MAX_STDIN_BYTES = 1 * 1024 * 1024;
const MAX_STDIO_BYTES = 64 * 1024;
const MAX_INJECTED_CONTEXT_CHARS = 65_536;
const MAX_CONCURRENT_HOOKS = 8;
const ORDINARY_EVENT_BUDGET_MS = 15_000;
const SESSION_END_BUDGET_MS = 3_000;

export interface LoadedPluginHookHandler {
  pluginName: string;
  pluginRoot: string;
  pluginDataDir: string;
  source: ExtensionSourceKind;
  sourceFile: string;
  event: PluginHookEventName;
  matcher?: string;
  matcherRegex?: RegExp;
  command: string;
  commandWindows?: string;
  timeoutSec: number;
  enabled: boolean;
}

export interface HookExecutionPayload {
  session_id: string;
  cwd: string;
  turn_id?: string;
  model?: string;
  permission_mode?: string;
  source?: string;
  reason?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_use_id?: string;
  tool_response?: unknown;
  agent_id?: string;
  agent_type?: string;
  stop_hook_active?: boolean;
  last_assistant_message?: string;
  trigger?: "manual" | "auto";
}

export interface AggregatedHookOutcome {
  blocked: boolean;
  blockReason?: string;
  permissionDecision?: "allow" | "deny" | "ask";
  permissionDecisionReason?: string;
  interrupt?: boolean;
  updatedInput?: Record<string, unknown>;
  additionalContext: string[];
  diagnostics: ExtensionDiagnostic[];
}

export function compileSafeHookMatcher(rawMatcher: string): { ok: true; regex: RegExp } | { ok: false; reason: string } {
  if (rawMatcher.length > MAX_HOOK_MATCHER_LENGTH) {
    return { ok: false, reason: `Hook matcher exceeds ${MAX_HOOK_MATCHER_LENGTH} characters.` };
  }
  if (/\(\?[=!<]/.test(rawMatcher) || /\\[1-9]/.test(rawMatcher)) {
    return { ok: false, reason: "Hook matcher cannot use look-around, named groups, or backreferences." };
  }
  if (/\([^)]*[+*][^)]*\)[+*?]/.test(rawMatcher)) {
    return { ok: false, reason: "Hook matcher contains nested quantifier pattern rejected for ReDoS safety." };
  }
  try {
    return { ok: true, regex: new RegExp(rawMatcher) };
  } catch (err) {
    return { ok: false, reason: `Invalid hook matcher regex: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function getMatcherTarget(event: PluginHookEventName, payload: HookExecutionPayload): string | null {
  switch (event) {
    case "SessionStart":
      return payload.source ?? "startup";
    case "SessionEnd":
      return payload.reason ?? "other";
    case "PreToolUse":
    case "PermissionRequest":
    case "PostToolUse":
      return payload.tool_name ?? null;
    case "SubagentStart":
    case "SubagentStop":
      return payload.agent_type ?? null;
    case "PreCompact":
    case "PostCompact":
      return payload.trigger ?? "auto";
    case "UserPromptSubmit":
    case "Stop":
      return null; // matcher ignored per spec
  }
}

interface SingleHookExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  overflowed: boolean;
  spawnError?: string;
}

function runCommandHookProcess(
  handler: LoadedPluginHookHandler,
  stdinJson: string,
  workspaceRoot: string,
  timeoutMs: number,
  minimaxHomeDir: string | undefined,
  extraEnv: Record<string, string | undefined> | undefined,
  signal?: AbortSignal
): Promise<SingleHookExecResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ exitCode: null, stdout: "", stderr: "", timedOut: false, aborted: true, overflowed: false });
      return;
    }

    // Ensure PLUGIN_DATA exists strictly outside protected ~/.minimax
    try {
      assertPathOutsideProtectedMinimax(handler.pluginDataDir, minimaxHomeDir);
      fs.mkdirSync(handler.pluginDataDir, { recursive: true });
    } catch (err) {
      resolve({
        exitCode: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        aborted: false,
        overflowed: false,
        spawnError: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const rawCmd =
      process.platform === "win32" && handler.commandWindows?.trim()
        ? handler.commandWindows
        : handler.command;

    const expandedCmd = expandPluginPlaceholders(rawCmd, {
      pluginRoot: handler.pluginRoot,
      pluginData: handler.pluginDataDir,
      projectDir: workspaceRoot,
      env: extraEnv,
    });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(extraEnv ?? {}),
      PLUGIN_ROOT: handler.pluginRoot,
      MINIMAX_PLUGIN_ROOT: handler.pluginRoot,
      PLUGIN_DATA: handler.pluginDataDir,
      MINIMAX_PROJECT_DIR: workspaceRoot,
    };

    const child = spawn(expandedCmd, {
      cwd: workspaceRoot,
      env,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let aborted = false;
    let overflowed = false;
    let settled = false;

    const killChild = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
    };

    const finish = (exitCode: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
        aborted,
        overflowed,
        spawnError,
      });
    };

    const onAbort = () => {
      aborted = true;
      killChild();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, Math.max(100, timeoutMs));

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_STDIO_BYTES) {
        overflowed = true;
        killChild();
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.byteLength;
      if (stderrBytes > MAX_STDIO_BYTES) {
        overflowed = true;
        killChild();
        return;
      }
      stderrChunks.push(chunk);
    });

    child.on("error", (err) => finish(null, err.message));
    child.on("close", (code) => finish(code));

    try {
      child.stdin?.end(stdinJson, "utf8");
    } catch {
      // ignore broken pipe if hook exits immediately
    }
  });
}

export class PluginHookRunner {
  private readonly minimaxHomeDir?: string;
  private readonly extraEnv?: Record<string, string | undefined>;

  constructor(options?: { minimaxHomeDir?: string; env?: Record<string, string | undefined> }) {
    this.minimaxHomeDir = options?.minimaxHomeDir;
    this.extraEnv = options?.env;
  }

  async executeEvent(
    event: PluginHookEventName,
    handlers: LoadedPluginHookHandler[],
    payload: HookExecutionPayload,
    signal?: AbortSignal
  ): Promise<AggregatedHookOutcome> {
    const outcome: AggregatedHookOutcome = {
      blocked: false,
      additionalContext: [],
      diagnostics: [],
    };

    const target = getMatcherTarget(event, payload);
    const matching = handlers.filter((h) => {
      if (!h.enabled || h.event !== event) return false;
      if (!h.matcherRegex) return true;
      if (target === null) return true;
      return h.matcherRegex.test(target);
    });

    if (matching.length === 0) return outcome;

    const wirePayload: Record<string, unknown> = {
      hook_event_name: event,
      ...payload,
    };
    const stdinJson = JSON.stringify(wirePayload);
    if (Buffer.byteLength(stdinJson, "utf8") > MAX_STDIN_BYTES) {
      outcome.diagnostics.push({
        severity: "warn",
        code: "HOOK_STDIN_TOO_LARGE",
        message: `Skipped ${event} hooks because stdin payload exceeded 1 MiB.`,
        source: "maxmini",
      });
      return outcome;
    }

    const budgetMs = event === "SessionEnd" ? SESSION_END_BUDGET_MS : ORDINARY_EVENT_BUDGET_MS;
    const deadlineMs = Date.now() + budgetMs;
    let totalContextChars = 0;
    const appendContext = (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const remaining = MAX_INJECTED_CONTEXT_CHARS - totalContextChars;
      if (remaining <= 0) return;
      const clipped = trimmed.slice(0, remaining);
      outcome.additionalContext.push(clipped);
      totalContextChars += clipped.length;
    };

    // Execute in bounded concurrency batches (max 8) within shared event budget
    for (let offset = 0; offset < matching.length; offset += MAX_CONCURRENT_HOOKS) {
      const batch = matching.slice(offset, offset + MAX_CONCURRENT_HOOKS);
      const results = await Promise.all(
        batch.map(async (handler) => {
          const remainingMs = deadlineMs - Date.now();
          if (remainingMs <= 0) {
            return { handler, res: { exitCode: null, stdout: "", stderr: "", timedOut: true, aborted: false, overflowed: false } as SingleHookExecResult };
          }
          const timeoutMs = Math.min(handler.timeoutSec * 1000, remainingMs);
          const res = await runCommandHookProcess(
            handler,
            stdinJson,
            payload.cwd,
            timeoutMs,
            this.minimaxHomeDir,
            this.extraEnv,
            signal
          );
          return { handler, res };
        })
      );

      for (const { handler, res } of results) {
        if (res.aborted) continue;
        if (res.timedOut || res.overflowed || res.spawnError) {
          outcome.diagnostics.push({
            severity: "warn",
            code: res.timedOut ? "HOOK_TIMEOUT" : res.overflowed ? "HOOK_OUTPUT_OVERFLOW" : "HOOK_SPAWN_ERROR",
            message: `Hook '${handler.pluginName}' (${event}) failed open: ${res.spawnError ?? (res.timedOut ? "timed out" : "output exceeded 64 KiB")}`,
            source: handler.source,
            path: handler.sourceFile,
            targetId: handler.pluginName,
          });
          continue;
        }

        const stdoutTrimmed = res.stdout.trim();
        const stderrTrimmed = res.stderr.trim();
        let parsedJson: Record<string, unknown> | null = null;
        if (stdoutTrimmed.startsWith("{") && stdoutTrimmed.endsWith("}")) {
          try {
            const parsed = JSON.parse(stdoutTrimmed) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              parsedJson = parsed as Record<string, unknown>;
            }
          } catch {
            // treat as non-JSON stdout
          }
        }

        const applyJson = (obj: Record<string, unknown>) => {
          if (obj.decision === "block") {
            if (event === "UserPromptSubmit" || event === "Stop" || event === "SubagentStop" || event === "PreCompact") {
              outcome.blocked = true;
              if (typeof obj.reason === "string" && obj.reason.trim()) {
                outcome.blockReason = obj.reason.trim();
              }
            }
          }
          const hso = obj.hookSpecificOutput;
          if (hso && typeof hso === "object" && !Array.isArray(hso)) {
            const spec = hso as Record<string, unknown>;
            if (spec.hookEventName === event) {
              if (typeof spec.additionalContext === "string" && spec.additionalContext.trim()) {
                if (event !== "SessionEnd" && event !== "PostCompact") {
                  appendContext(spec.additionalContext);
                }
              }
              if (event === "PreToolUse") {
                if (spec.updatedInput && typeof spec.updatedInput === "object" && !Array.isArray(spec.updatedInput)) {
                  outcome.updatedInput = spec.updatedInput as Record<string, unknown>;
                }
                if (spec.permissionDecision === "deny") {
                  outcome.permissionDecision = "deny";
                  outcome.blocked = true;
                  if (typeof spec.permissionDecisionReason === "string" && spec.permissionDecisionReason.trim()) {
                    outcome.permissionDecisionReason = spec.permissionDecisionReason.trim();
                    outcome.blockReason = outcome.permissionDecisionReason;
                  }
                } else if (spec.permissionDecision === "ask" && outcome.permissionDecision !== "deny") {
                  outcome.permissionDecision = "ask";
                  if (typeof spec.permissionDecisionReason === "string" && spec.permissionDecisionReason.trim()) {
                    outcome.permissionDecisionReason = spec.permissionDecisionReason.trim();
                  }
                } else if (spec.permissionDecision === "allow" && !outcome.permissionDecision) {
                  outcome.permissionDecision = "allow";
                }
              } else if (event === "PermissionRequest") {
                const dec = spec.decision;
                if (dec && typeof dec === "object" && !Array.isArray(dec)) {
                  const d = dec as Record<string, unknown>;
                  if (d.behavior === "deny") {
                    outcome.permissionDecision = "deny";
                    outcome.blocked = true;
                    if (typeof d.message === "string" && d.message.trim()) {
                      outcome.permissionDecisionReason = d.message.trim();
                      outcome.blockReason = outcome.permissionDecisionReason;
                    }
                    if (d.interrupt === true) {
                      outcome.interrupt = true;
                    }
                  } else if (d.behavior === "allow" && outcome.permissionDecision !== "deny") {
                    outcome.permissionDecision = "allow";
                    if (d.updatedInput && typeof d.updatedInput === "object" && !Array.isArray(d.updatedInput)) {
                      outcome.updatedInput = d.updatedInput as Record<string, unknown>;
                    }
                  }
                }
              }
            }
          }
        };

        if (res.exitCode === 2) {
          if (parsedJson) applyJson(parsedJson);
          const reason = outcome.blockReason || stderrTrimmed || `Blocked by plugin '${handler.pluginName}' ${event} hook.`;
          if (event === "PreToolUse" || event === "PermissionRequest") {
            outcome.permissionDecision = "deny";
            outcome.blocked = true;
            outcome.permissionDecisionReason = reason;
            outcome.blockReason = reason;
          } else if (event === "UserPromptSubmit" || event === "Stop" || event === "SubagentStop" || event === "PreCompact") {
            outcome.blocked = true;
            outcome.blockReason = reason;
          } else if (event === "PostToolUse") {
            appendContext(reason);
          } else {
            outcome.diagnostics.push({
              severity: "warn",
              code: "HOOK_EXIT2_UNSUPPORTED_EVENT",
              message: `Plugin '${handler.pluginName}' ${event} hook exited with code 2 (not supported for ${event}).`,
              source: handler.source,
              path: handler.sourceFile,
              targetId: handler.pluginName,
            });
          }
          continue;
        }

        if (res.exitCode === 0) {
          if (parsedJson) {
            applyJson(parsedJson);
          } else if (stdoutTrimmed && (event === "SessionStart" || event === "UserPromptSubmit")) {
            appendContext(stdoutTrimmed);
          }
          continue;
        }

        // Non-zero (not 2): JSON alone decides if valid, otherwise fail open with diagnostic
        if (parsedJson) {
          applyJson(parsedJson);
        } else {
          outcome.diagnostics.push({
            severity: "warn",
            code: "HOOK_NONZERO_EXIT",
            message: `Plugin '${handler.pluginName}' ${event} hook exited with code ${res.exitCode ?? "null"}${stderrTrimmed ? `: ${stderrTrimmed.slice(0, 200)}` : ""}.`,
            source: handler.source,
            path: handler.sourceFile,
            targetId: handler.pluginName,
          });
        }
      }
    }

    return outcome;
  }
}
