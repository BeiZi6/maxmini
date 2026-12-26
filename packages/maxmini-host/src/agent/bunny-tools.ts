/**
 * Full Sunny / Bunny Coordinator tool suite wired into the vendored MiniMax-AI/minimax-code Harness:
 *   - send_to_user (immediate mid-turn delivery via MaxminiRealtimeOutlet)
 *   - web_search & web_fetch (pluggable pi-style SearchPluginRegistry, Option 1 local MCP first, zero hosted 402)
 *   - read_file, write_file, search_files, run_command (workspace-scoped, permission.ask gated)
 *   - ask_user (genuine suspend/resume structured questionnaire)
 *   - manage_space, working_state, delegate_assignment, record_deliverable (live Bunny orchestration & Workbench sync)
 */

import { prepareCronJob } from "../runtime/cron-scheduler.js";
import { spawn } from "node:child_process";
import { commandLine, type CommandShell } from '../runtime/command-shell.js';
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ArtifactRecord,
  AskQuestionnaireReplyAnswer,
  QuestionnaireStep,
  WorkingStateKind,
} from "../../../../protocol/types.js";
import type { ExtensionRegistry } from "../extensions/extension-registry.js";
import type { BunnyOrchestrator, AssignmentDispatchReceipt } from "../bunny/bunny-orchestrator.js";
import type { MaxminiHostStore } from "../db/host-store.js";
import type { BackgroundSubagentManager } from "../runtime/background-subagent.js";
import type { WorktreeExecutionService } from "../runtime/worktree-service.js";
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";
import type { SearchPluginRegistry } from "../search/search-registry.js";
import {
  readSendToUserDelivery,
  SEND_TO_USER_TOOL_NAME,
  type AgentTool,
  type SendToUserDelivery,
} from "../vendor-upstream/minimax-code/index.js";

export interface AsyncDelegateRequest {
  requestId?: string;
  title: string;
  objective: string;
  spaceId: string | null;
  workspaceDir?: string;
  agentType?: string;
  worktree?: boolean;
  model?: string;
  attachments?: string[];
}

export interface DelegateSubtaskRequest {
  title: string;
  objective: string;
  spaceId: string | null;
  workspaceDir?: string;
  agentType?: string;
}

export interface DelegateSubtaskResult {
  sessionId: string;
  state: "completed" | "failed" | "stopped";
  verdict: string;
  deliverables: ArtifactRecord[];
}

export interface BunnyToolFactoryDeps {
  bridge: LocalBunnyRuntimeBridge;
  searchRegistry: SearchPluginRegistry;
  extensionRegistry?: ExtensionRegistry;
  workspaceRoot: string;
  allowedReadRoots?: string[];
  sessionId: string;
  turnId: string;
  spaceId: string | null;
  isSubtask?: boolean;
  onSendToUser?: (toolCallId: string, delivery: SendToUserDelivery) => Promise<void>;
  onDeliverableRecorded?: (artifact: ArtifactRecord) => void;
  hostStore?: MaxminiHostStore;
  orchestrator?: BunnyOrchestrator;
  worktreeService?: WorktreeExecutionService;
  subagentManager?: BackgroundSubagentManager;
  goalOwner?:string;
  goalScheduleKey?:string;
  onReminder?:()=>void;
  approvedShell?:(params:object)=>Promise<CommandShell>;
  goalAssetDir?:string;
  onGoalCommand?:(id:string)=>void;
  onSpawnSubagent?: (input: { title: string; objective: string; verifyPaths?: string[]; model?: string; maxSteps?: number; maxTokens?: number; timeoutMs?: number }) => ReturnType<BackgroundSubagentManager["spawnSubagent"]>;
  onAsyncDelegateSubtask?: (req: AsyncDelegateRequest) => Promise<AssignmentDispatchReceipt>;
  onSubmitVerdict?: (verdict: { passed: boolean; notes: string; evidencePaths?: string[] }) => void;
  onPtcInvokeTool?: (toolName: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: string; isError: boolean }>;
  onDelegateSubtask?: (req: DelegateSubtaskRequest, signal?: AbortSignal) => Promise<DelegateSubtaskResult>;
}

function resolveWorkspacePath(workspaceRoot: string, rawPath: string, allowedExtraRoots: string[] = []): string {
  const root = path.resolve(workspaceRoot);
  const candidate = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(root, rawPath || ".");
  const roots = [root, ...allowedExtraRoots.filter(Boolean).map((r) => path.resolve(r))];
  for (const allowed of roots) {
    const rel = path.relative(allowed, candidate);
    if (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
      const physicalRoot = fs.realpathSync(allowed);
      let cursor = allowed;
      for (const part of rel.split(path.sep).filter(Boolean)) {
        cursor = path.join(cursor, part);
        const entry = fs.lstatSync(cursor, { throwIfNoEntry: false });
        if (!entry) break;
        if (entry.isSymbolicLink()) throw new Error("Workspace link traversal is not permitted");
        const physical = path.relative(physicalRoot, fs.realpathSync(cursor));
        if (physical === ".." || physical.startsWith(`..${path.sep}`) || path.isAbsolute(physical)) throw new Error("Path outside workspace");
      }
      return candidate;
    }
  }
  throw new Error(`Path '${rawPath}' escapes workspace root '${root}'.`);
}

// Never serialize the approval snapshot in model-visible arguments or persisted events.
const writeChecks = new WeakMap<object, () => boolean>();
export function reviewWrite(root:string,args:Record<string,unknown>){
  const raw=String(args.path??''), file=resolveWorkspacePath(root,raw);
  const snapshot=()=>{
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat)return 'new';
    if(!stat.isFile()||stat.nlink!==1||stat.size>16*1024*1024)throw Error('write_review_unavailable');
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  };
  const before=snapshot(),data=String(args.content??'');
  const description=`${before==='new'?'新建':'覆盖'} ${raw} · ${Buffer.byteLength(data)} 字节\n${data.slice(0,1200)}${data.length>1200?'\n…仅显示前 1200 字符':''}`;
  const current=()=>String(args.content??'')===data && args.path===raw && resolveWorkspacePath(root,raw)===file && snapshot()===before;
  return {description,current,bind:()=>writeChecks.set(args,current)};
}

const SKIP_SEARCH_DIRS = new Set(["node_modules", ".git", "dist", "build", ".worktrees", ".venv"]);

function walkWorkspaceFiles(dir: string, out: string[], maxFiles = 500): void {
  if (out.length >= maxFiles || !fs.existsSync(dir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= maxFiles) break;
    if (SKIP_SEARCH_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkWorkspaceFiles(full, out, maxFiles);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
}

export function createBunnyAgentTools(deps: BunnyToolFactoryDeps): AgentTool[] {
  const privateDir=deps.goalAssetDir;
  const privatePath=(file:string)=>{
    if(!privateDir)return false;
    const rel=path.relative(privateDir,file);
    return rel!=='..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  const safePath=(raw:string,read=false)=>{
    const file=resolveWorkspacePath(deps.workspaceRoot,raw,read?deps.allowedReadRoots:[]);
    if(privatePath(file) && !(read && deps.goalOwner && deps.allowedReadRoots?.includes(file)))throw Error('private_goal_resource');
    if(read && deps.allowedReadRoots?.includes(file) && fs.lstatSync(file).isSymbolicLink())throw Error('invalid_read_root');
    return file;
  };
  const tools: AgentTool[] = [];

  if (!deps.isSubtask) {
    tools.push({
      name: SEND_TO_USER_TOOL_NAME,
      label: "Send to User",
      description:
        "Deliver an immediate progress update or final reply directly to the user in real time (streams immediately without waiting for turn end). Set end_turn=true when finished.",
      riskLevel: "low",
      parameters: {
        type: "object",
        properties: {
          content: {
            description: "Message text or array of message segments in Markdown.",
            oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
          },
          quote_question: { type: "boolean", description: "Whether to quote the user's question." },
          end_turn: { type: "boolean", description: "Set true to end the turn right after delivery." },
          linked_task_ids: {
            type: "array",
            items: { type: "string" },
            description: "Optional assignment session IDs referenced by this update.",
          },
        },
      },
      execute: async (toolCallId, params) => {
        const delivery = readSendToUserDelivery(params);
        if (!delivery) {
          return {
            content: [{ type: "text", text: "send_to_user requires non-empty content or end_turn=true." }],
            isError: true,
          };
        }
        if (deps.onSendToUser) {
          await deps.onSendToUser(toolCallId, delivery);
        }
        return {
          content: [
            {
              type: "text",
              text: delivery.silentClose
                ? "Turn closed silently."
                : `Delivered ${delivery.messages.length} segment(s) to user immediately.`,
            },
          ],
          details: {
            deliveredCount: delivery.messages.length,
            endTurn: delivery.endTurn,
          },
          terminate: delivery.endTurn,
        };
      },
    });
  }

  // Pluggable pi-style WebSearch (Option 1 local free MCP/Magpie priority + automatic 402 fallback)
  tools.push({
    name: "web_search",
    label: "Web Search (Pluggable)",
    description:
      "Search the public web via Maxmini's pluggable SearchPluginRegistry (local free MCP/Magpie first, automatic fallback on 402 or errors). Returns structured titles, URLs, snippets, and citations.",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query string." },
        max_results: { type: "number", description: "Maximum number of results (1-10)." },
        provider: { type: "string", description: "Optional specific plugin ID (default 'auto')." },
      },
      required: ["query"],
    },
    execute: async (_toolCallId, params, signal) => {
      const query = String(params.query ?? "").trim();
      const maxResults = typeof params.max_results === "number" ? params.max_results : undefined;
      const provider = typeof params.provider === "string" ? params.provider : undefined;
      const res = await deps.searchRegistry.search({ query, maxResults, provider, signal });
      if (!res.ok) {
        return {
          content: [{ type: "text", text: `web_search failed: ${res.error ?? "unknown error"}` }],
          details: res as unknown as Record<string, unknown>,
          isError: true,
        };
      }
      const lines: string[] = [
        `Search Provider: ${res.providerName} (${res.providerId}) [${res.durationMs}ms]`,
      ];
      if (res.answer) {
        lines.push(`Summary: ${res.answer}`);
      }
      res.results.forEach((item, i) => {
        lines.push(`${i + 1}. [${item.title}](${item.url}) — ${item.snippet}`);
      });
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: res as unknown as Record<string, unknown>,
      };
    },
  });

  // Safe SSRF-guarded web_fetch
  tools.push({
    name: "web_fetch",
    label: "Web Fetch (SSRF-Guarded)",
    description:
      "Fetch a public HTTP(S) web page safely (SSRF-protected against private/metadata IPs, byte-capped) and extract clean Markdown.",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public HTTP or HTTPS URL to fetch." },
        max_chars: { type: "number", description: "Optional max Markdown character length." },
      },
      required: ["url"],
    },
    execute: async (_toolCallId, params, signal) => {
      const url = String(params.url ?? "").trim();
      const maxMarkdownChars = typeof params.max_chars === "number" ? params.max_chars : undefined;
      const res = await deps.searchRegistry.fetchPage(url, { maxMarkdownChars, signal });
      if (!res.ok) {
        return {
          content: [{ type: "text", text: `web_fetch failed for ${url}: ${res.error ?? "unknown error"}` }],
          details: res as unknown as Record<string, unknown>,
          isError: true,
        };
      }
      const header = `# ${res.title || res.finalUrl}\nURL: ${res.finalUrl} (${res.mimeType}, ${res.byteLength} bytes)`;
      return {
        content: [{ type: "text", text: `${header}\n\n${res.markdown}` }],
        details: res as unknown as Record<string, unknown>,
      };
    },
  });

  tools.push({
    name: "read_file",
    label: "Read Workspace File",
    description: "Read a text file inside the active workspace directory with optional 1-based line range.",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        start_line: { type: "number", description: "1-based start line (inclusive)." },
        end_line: { type: "number", description: "1-based end line (inclusive)." },
      },
      required: ["path"],
    },
    execute: async (_toolCallId, params) => {
      const resolved = safePath(String(params.path ?? ""), true);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        return { content: [{ type: "text", text: `File not found: ${String(params.path)}` }], isError: true };
      }
      const raw = fs.readFileSync(resolved, "utf8");
      const lines = raw.split(/\r?\n/);
      const start = Math.max(1, typeof params.start_line === "number" ? Math.floor(params.start_line) : 1);
      const end = Math.min(
        lines.length,
        typeof params.end_line === "number" ? Math.floor(params.end_line) : Math.min(lines.length, start + 249)
      );
      const excerpt = lines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join("\n");
      return {
        content: [{ type: "text", text: excerpt }],
        details: { path: resolved, startLine: start, endLine: end, totalLines: lines.length },
      };
    },
  });

  tools.push({
    name: "write_file",
    label: "Write Workspace File",
    description: "Create or overwrite a file inside the active workspace directory. Requires user permission approval.",
    riskLevel: "medium",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path to write." },
        content: { type: "string", description: "UTF-8 file content." },
      },
      required: ["path", "content"],
    },
    execute: async (_toolCallId, params) => {
      const resolved = safePath(String(params.path ?? ""));
      const content = String(params.content ?? "");
      const check=writeChecks.get(params);
      if(check && !check())throw Error('review_outdated');
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      if(check && !check())throw Error('review_outdated');
      fs.writeFileSync(resolved, content, "utf8");
      return {
        content: [{ type: "text", text: `Wrote ${Buffer.byteLength(content, "utf8")} bytes to ${String(params.path)}.` }],
        details: { path: resolved, bytes: Buffer.byteLength(content, "utf8") },
      };
    },
  });

  tools.push({
    name: "search_files",
    label: "Search Workspace Files",
    description: "Search file names or file contents inside the active workspace directory.",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive substring in file contents or names (400 files, 512 KiB each, 40 content hits)." },
        dir: { type: "string", description: "Optional workspace-relative subdirectory." },
        mode: { type: "string", enum: ["content", "filename"], description: "Search mode (default content)." },
      },
      required: ["query"],
    },
    execute: async (_toolCallId, params) => {
      const baseDir = safePath(String(params.dir ?? "."));
      const query = String(params.query ?? "").trim();
      const mode = params.mode === "filename" ? "filename" : "content";
      const files: string[] = [];
      walkWorkspaceFiles(baseDir, files, 400);
      const matches: string[] = [];
      const lowerQ = query.toLowerCase();

      for (const file of files) {
        if(privatePath(file))continue;
        const rel = path.relative(deps.workspaceRoot, file).replace(/\\/g, "/");
        if (mode === "filename") {
          if (rel.toLowerCase().includes(lowerQ)) matches.push(rel);
          continue;
        }
        try {
          const stat = fs.statSync(file);
          if (stat.size > 512 * 1024) continue;
          const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            if (lines[i]!.toLowerCase().includes(lowerQ)) {
              matches.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 160)}`);
              if (matches.length >= 40) break;
            }
          }
        } catch {
          continue;
        }
        if (matches.length >= 40) break;
      }

      return {
        content: [{ type: "text", text: matches.length > 0 ? matches.join("\n") : "No matches found." }],
        details: { matchCount: matches.length },
      };
    },
  });

  tools.push({
    name: "run_command",
    label: "Run Shell Command",
    description:
      "Run a controlled shell command inside the workspace root. Always requires user permission approval before execution.",
    riskLevel: "high",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command line to execute." },
        timeout_ms: { type: "number", description: "Optional timeout in ms (default 30000)." },
        background: { type: "boolean", description: "Start a tracked background command and return its task ID." },
      },
      required: ["command"],
    },
    execute: async (_toolCallId, params, signal) => {
      const command = String(params.command ?? "").trim();
      if (!command) {
        return { content: [{ type: "text", text: "Command must not be empty." }], isError: true };
      }
      const timeoutMs = Math.min(120_000, Math.max(1000, Number(params.timeout_ms ?? 30_000)));
      const binding = await deps.approvedShell?.(params);
      signal?.throwIfAborted();
      if (params.background === true) {
        if (!deps.subagentManager || deps.isSubtask || signal?.aborted) return { isError: true, content: [{ type: "text", text: "Background execution unavailable" }] };
        const result = deps.subagentManager.spawnBackgroundCommand({ ownerSessionId: deps.sessionId, goalOwner:deps.goalOwner, command, binding, cwd: deps.workspaceRoot, timeoutMs });
        if(result.ok)deps.onGoalCommand?.(result.task.taskId);
        return { isError: !result.ok, content: [{ type: "text", text: JSON.stringify(result) }] };
      }
      const [shellCmd, shellArgs] = commandLine(command, binding);

      return new Promise((resolve) => {
        const child = spawn(shellCmd, shellArgs, {
          cwd: deps.workspaceRoot,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        let stdout = "";
        let stderr = "";
        let done = false;

        const finish = (code: number | null, errNote?: string) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          const combined = [stdout.trim(), stderr.trim(), errNote].filter(Boolean).join("\n--- stderr ---\n");
          resolve({
            content: [
              {
                type: "text",
                text: `Exit code: ${code ?? -1}\n${combined.slice(0, 12_000)}`,
              },
            ],
            details: { exitCode: code ?? -1, stdout: stdout.slice(0, 8000), stderr: stderr.slice(0, 4000) },
            isError: code !== 0,
          });
        };

        const onAbort = () => {
          try {
            child.kill("SIGTERM");
          } catch {
            // ignore
          }
          finish(-1, "Command aborted.");
        };
        signal?.addEventListener("abort", onAbort, { once: true });

        const timer = setTimeout(() => {
          try {
            child.kill("SIGTERM");
          } catch {
            // ignore
          }
          finish(-1, `Command timed out after ${timeoutMs}ms.`);
        }, timeoutMs);

        child.stdout.on("data", (c) => {
          stdout += String(c);
        });
        child.stderr.on("data", (c) => {
          stderr += String(c);
        });
        child.on("error", (err) => finish(-1, err.message));
        child.on("close", (code) => finish(code));
      });
    },
  });

  // Real ask_user questionnaire tool (genuinely suspends until user replies or dismisses)
  tools.push({
    name: "ask_user",
    label: "Ask User Questionnaire",
    description:
      "Present a structured multiple-choice questionnaire to the user and pause until the user submits answers or dismisses.",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        async: { type: "boolean", description: "Queue an answer for a later turn without suspending this one." },
        title: { type: "string", description: "Short questionnaire title." },
        steps: {
          type: "array",
          description: "Array of questionnaire steps with id, question, and options.",
          items: { type: "object" },
        },
      },
      required: ["steps"],
    },
    execute: async (_toolCallId, params, signal) => {
      const requestId = `ask_${crypto.randomUUID().slice(0, 10)}`;
      const rawSteps = Array.isArray(params.steps) ? (params.steps as Array<Record<string, unknown>>) : [];
      const steps: QuestionnaireStep[] = rawSteps.map((s, idx) => ({
        id: typeof s.id === "string" && s.id ? s.id : `step_${idx + 1}`,
        header: typeof s.header === "string" ? s.header : undefined,
        question: String(s.question ?? "Please choose an option:"),
        selectionMode: s.selectionMode === "multiple" ? "multiple" : "single",
        options: Array.isArray(s.options)
          ? (s.options as Array<Record<string, unknown>>).map((o, oi) => ({
              id: typeof o.id === "string" && o.id ? o.id : `opt_${oi + 1}`,
              label: String(o.label ?? `Option ${oi + 1}`),
              description: typeof o.description === "string" ? o.description : undefined,
              recommended: o.recommended === true,
            }))
          : [],
      }));

      if (!steps.length || steps.length > 4 || new Set(steps.map(s => s.id)).size !== steps.length ||
          steps.some(s => !s.question.trim() || s.options.length < 2 || new Set(s.options.map(o => o.id)).size !== s.options.length)) {
        return { content: [{ type: "text", text: "Invalid questionnaire steps or options." }], isError: true };
      }
      if (params.async === true) {
        deps.bridge.askQuestionnaire({ requestId, agentName: deps.bridge.internalAgentName,
          sessionId: deps.sessionId, spaceId: deps.spaceId, title: String(params.title || "Sunny"), steps,
          async: true, originTaskId: deps.isSubtask ? deps.sessionId : null });
        return { content: [{ type: "text", text: JSON.stringify({ requestId, pending: true }) }] };
      }
      const existingAssignment = deps.isSubtask ? deps.bridge.getAssignment(deps.sessionId) : null;
      if (existingAssignment && existingAssignment.state === "running") {
        deps.bridge.upsertAssignment({ ...existingAssignment, state: "waiting_answer", updatedAtMs: Date.now() });
      }

      const answerPromise = new Promise<{
        status: "answered" | "dismissed" | "aborted";
        answers?: AskQuestionnaireReplyAnswer[];
      }>((resolve) => {
        const onState = (evt: {
          requestId: string;
          status: string;
          answers?: AskQuestionnaireReplyAnswer[];
        }) => {
          if (evt.requestId !== requestId) return;
          cleanup();
          resolve({
            status: evt.status === "answered" ? "answered" : "dismissed",
            answers: evt.answers,
          });
        };
        const onAbort = () => {
          cleanup();
          deps.bridge.dismissQuestionnaire(requestId);
          resolve({ status: "aborted" });
        };
        const cleanup = () => {
          deps.bridge.off("questionnaire.state", onState);
          signal?.removeEventListener("abort", onAbort);
        };
        if (signal?.aborted) {
          resolve({ status: "aborted" });
          return;
        }
        deps.bridge.on("questionnaire.state", onState);
        signal?.addEventListener("abort", onAbort, { once: true });
      });

      deps.bridge.askQuestionnaire({
        requestId,
        agentName: deps.bridge.internalAgentName,
        sessionId: deps.sessionId,
        spaceId: deps.spaceId,
        title: typeof params.title === "string" && params.title.trim() ? params.title.trim() : "Question from Sunny",
        steps,
      });

      const outcome = await answerPromise;

      if (existingAssignment) {
        const latest = deps.bridge.getAssignment(existingAssignment.sessionId);
        if (latest && latest.state === "waiting_answer") {
          deps.bridge.upsertAssignment({
            ...latest,
            state: signal?.aborted ? "stopped" : "running",
            updatedAtMs: Date.now(),
          });
        }
      }

      if (outcome.status !== "answered") {
        return {
          content: [{ type: "text", text: `Questionnaire ${requestId} was ${outcome.status}.` }],
          details: { requestId, status: outcome.status },
          isError: outcome.status === "aborted",
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `User answered questionnaire ${requestId}: ${JSON.stringify(outcome.answers ?? [])}`,
          },
        ],
        details: { requestId, status: "answered", answers: outcome.answers ?? [] },
      };
    },
  });

  // Bunny Space & context.md orchestration (partial-section merge preserves untouched sections!)
  tools.push({
    name: "manage_space",
    label: "Manage Bunny Space",
    description:
      "List, read, create, update context.md (partial-section merge with 12-char SHA-256 optimistic concurrency), or govern (archive/restore/migrate/merge/split) a Bunny Space.",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "create", "context_read", "update_context", "govern"],
          description: "Operation to perform.",
        },
        space_id: { type: "string", description: "Target space ID." },
        target_space_id: { type: "string", description: "Target space ID for migrate/merge governance." },
        gov_op: { type: "string", enum: ["archive", "restore", "migrate", "merge", "split"] },
        operation_id: { type: "string" },
        force: { type: "boolean" },
        name: { type: "string", description: "Space name when creating." },
        goal: { type: "string", description: "Space goal when creating." },
        latest_progress: { type: "string", description: "Latest progress summary for context.md." },
        suggested_next_steps: { type: "string", description: "Suggested next steps for context.md." },
        sections: { type: "object", description: "Partial section map to merge without wiping untouched sections." },
        expected_revision: { type: "string", description: "Optional 12-char revision hash for optimistic concurrency." },
      },
      required: ["action"],
    },
    execute: async (_toolCallId, params) => {
      const action = String(params.action ?? "");
      if (action === "list") {
        const spaces = deps.bridge.listSpaces();
        return { content: [{ type: "text", text: JSON.stringify(spaces, null, 2) }], details: { count: spaces.length } };
      }
      if (action === "create") {
        const name = String(params.name ?? "Untitled Space").trim();
        const goal = String(params.goal ?? "").trim();
        const latest = String(params.latest_progress ?? "Initialized space.").trim();
        const next = String(params.suggested_next_steps ?? "").trim();
        const space = deps.bridge.createSpace({
          name,
          goal,
          initialContextMd: `# ${name}\n\n## Latest Progress\n${latest}\n\n## Suggested Next Steps\n${next}\n`,
        });
        return {
          content: [{ type: "text", text: `Created Space '${space.name}' (id=${space.id}).` }],
          details: { space },
        };
      }
      const targetId = String(params.space_id ?? deps.spaceId ?? "").trim();
      if (!targetId) {
        return { content: [{ type: "text", text: "space_id is required." }], isError: true };
      }
      if (action === "context_read") {
        const doc = deps.bridge.readSpaceContext(targetId);
        return { content: [{ type: "text", text: JSON.stringify(doc, null, 2) }], details: { revision: doc.revision } };
      }
      if (action === "govern" && deps.orchestrator) {
        const opKind = (params.gov_op as "archive" | "restore" | "migrate" | "merge" | "split") ?? "archive";
        const operationId = typeof params.operation_id === "string" && params.operation_id.trim()
          ? params.operation_id.trim()
          : `gov_${crypto.randomUUID().slice(0, 8)}`;
        const res = deps.orchestrator.governSpace({
          operationId,
          opKind,
          sourceSpaceId: targetId,
          targetSpaceId: typeof params.target_space_id === "string" ? params.target_space_id : null,
          force: params.force === true,
        });
        return { content: [{ type: "text", text: JSON.stringify(res) }], details: res as unknown as Record<string, unknown>, isError: !res.ok };
      }
      // Partial-section merge preserves all other sections in context.md!
      const current = deps.bridge.readSpaceContext(targetId);
      const expectedRev = typeof params.expected_revision === "string" && params.expected_revision.trim()
        ? params.expected_revision.trim()
        : current.revision;
      const patchSections: Record<string, string> = {};
      if (params.sections && typeof params.sections === "object" && !Array.isArray(params.sections)) {
        for (const [k, v] of Object.entries(params.sections as Record<string, unknown>)) {
          if (typeof v === "string") patchSections[k] = v;
        }
      }
      if (typeof params.latest_progress === "string") {
        patchSections["Latest Progress"] = params.latest_progress.trim();
      }
      if (typeof params.suggested_next_steps === "string") {
        patchSections["Suggested Next Steps"] = params.suggested_next_steps.trim();
      }
      const updated = deps.bridge.writeSpaceContext(targetId, { sections: patchSections }, expectedRev);
      return {
        content: [{ type: "text", text: `Updated context.md for Space ${targetId} (revision=${updated.revision}).` }],
        details: { spaceId: targetId, revision: updated.revision },
      };
    },
  });

  // Workers receive the bounded global excerpt, never direct access to the coordinator ledger.
  if (!deps.isSubtask && deps.sessionId === deps.bridge.mainSessionId) tools.push({
    name: "working_state",
    label: "Working State Ledger",
    description: "Manage durable working_state entries: add, list, history, supersede, withdraw, or close.",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["add", "close", "list", "history", "supersede", "withdraw"] },
        kind: { type: "string", enum: ["correction", "constraint", "open_question", "context_gap"] },
        content: { type: "string" },
        entry_id: { type: "string" },
        reason: { type: "string" },
      },
      required: ["action"],
    },
    execute: async (_toolCallId, params) => {
      const action = String(params.action ?? "list");
      if (action === "add") {
        const kind = (params.kind as WorkingStateKind) ?? "constraint";
        const content = String(params.content ?? "").trim();
        if (!content) return { content: [{ type: "text", text: "content is required." }], isError: true };
        const entry = deps.bridge.addWorkingState(kind, content);
        return { content: [{ type: "text", text: `Added working_state ${entry.id} (${entry.kind}).` }], details: { entry } };
      }
      if (action === "supersede") {
        const replacement = deps.bridge.supersedeWorkingState(
          String(params.entry_id ?? ""),
          String(params.content ?? "").trim(),
          params.kind as WorkingStateKind | undefined
        );
        return {
          content: [{ type: "text", text: replacement ? `Superseded with ${replacement.id}` : "Entry not found." }],
          details: replacement ? { replacement } : undefined,
          isError: !replacement,
        };
      }
      if (action === "withdraw") {
        const ok = deps.bridge.withdrawWorkingState(String(params.entry_id ?? ""), String(params.reason ?? "withdrawn"));
        return { content: [{ type: "text", text: ok ? "Withdrew working_state entry." : "Entry not found." }], isError: !ok };
      }
      if (action === "history") {
        const hist = deps.bridge.listWorkingStateHistory(50);
        return { content: [{ type: "text", text: JSON.stringify(hist, null, 2) }], details: { count: hist.length } };
      }
      if (action === "close") {
        const ok = deps.bridge.closeWorkingState(String(params.entry_id ?? ""));
        return { content: [{ type: "text", text: ok ? "Closed working_state entry." : "Entry not found." }], isError: !ok };
      }
      const list = deps.bridge.listWorkingState();
      return {
        content: [{ type: "text", text: JSON.stringify(list, null, 2) }],
        details: { count: list.length },
      };
    },
  });

  // Deliverable artifact registration tool
  tools.push({
    name: "record_deliverable",
    label: "Record Deliverable Artifact",
    description: "Register a created file in the Bunny deliverable library so Workbench cards and turn delivery include it.",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        name: { type: "string", description: "Display file name." },
        role: { type: "string", enum: ["deliverable", "evidence"], description: "Artifact role (default deliverable)." },
        mime_type: { type: "string", description: "Optional MIME type." },
      },
      required: ["path"],
    },
    execute: async (_toolCallId, params) => {
      const resolved = safePath(String(params.path ?? ""));
      const stat = fs.existsSync(resolved) ? fs.statSync(resolved) : null;
      if (!stat?.isFile()) return { content: [{ type: "text", text: "Artifact must be a readable file." }], isError: true };
      fs.accessSync(resolved, fs.constants.R_OK);
      const name = String(params.name ?? path.basename(resolved));
      const role = params.role === "evidence" ? "evidence" : "deliverable";
      const artifact = deps.bridge.captureArtifact({
        spaceId: deps.spaceId,
        sessionId: deps.sessionId,
        turnId: deps.turnId,
        name,
        path: resolved,
        role,
        mimeType: typeof params.mime_type === "string" ? params.mime_type : "text/plain",
        size: stat?.size ?? 0,
        deliveredAtMs: Date.now(),
      });
      deps.onDeliverableRecorded?.(artifact);
      return {
        content: [{ type: "text", text: `Recorded ${role} artifact '${artifact.name}' (id=${artifact.id}).` }],
        details: { artifact },
      };
    },
  });

  // On-demand SKILL.md loader (keeps coordinator system prompt lightweight while loading full instructions on demand)
  if (deps.extensionRegistry) {
    tools.push({
      name: "load_skill",
      label: "Load SKILL.md Instructions",
      description:
        "Load the complete SKILL.md instructions and bundled reference paths for an enabled skill (`<skillName>` or `<pluginName>:<skillName>`). Pass `reference_path` to read a specific bundled reference file inside the skill directory.",
      riskLevel: "low",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Exact skill ID from the Available Skills catalog (e.g. 'code-review' or 'my-plugin:my-skill')." },
          reference_path: {
            type: "string",
            description: "Optional package-relative path inside the skill directory (e.g. 'references/guide.md') to read alongside SKILL.md.",
          },
        },
        required: ["name"],
      },
      execute: async (_toolCallId, params) => {
        const name = String(params.name ?? "").trim();
        const refPath = typeof params.reference_path === "string" && params.reference_path.trim()
          ? params.reference_path.trim()
          : undefined;
        const loaded = deps.extensionRegistry!.loadEnabledSkillForAgent(name, refPath);
        if (!loaded.ok || !loaded.skill) {
          return {
            content: [{ type: "text", text: loaded.error ?? `Skill '${name}' could not be loaded.` }],
            isError: true,
          };
        }
        const sk = loaded.skill;
        const sections: string[] = [
          `# Skill: ${sk.id}`,
          `Source: ${sk.sourceLabel}${sk.readOnly ? " (read-only)" : ""}`,
          `Base Directory: ${sk.baseDir}`,
          `Description: ${sk.description}`,
        ];
        if (sk.referenceFiles.length > 0) {
          sections.push(`Bundled Reference Files:\n${sk.referenceFiles.map((f) => `- ${f}`).join("\n")}`);
        }
        sections.push(`---\n${sk.body}`);
        if (loaded.referenceContent !== undefined && refPath) {
          sections.push(`--- Reference: ${refPath} ---\n${loaded.referenceContent}`);
        }
        return {
          content: [{ type: "text", text: sections.join("\n\n").slice(0, 65_536) }],
          details: {
            skillId: sk.id,
            source: sk.source,
            baseDir: sk.baseDir,
            referenceFiles: sk.referenceFiles,
          },
        };
      },
    });
  }

  // Real Bunny coordinator async delegation tool (B2: non-blocking via BunnyOrchestrator + H8 worktree support)
  if (!deps.isSubtask && (deps.onAsyncDelegateSubtask || deps.onDelegateSubtask)) {
    tools.push({
      name: "delegate_assignment",
      label: "Delegate Bunny Sub-Task (Async)",
      description:
        "Asynchronously dispatch a delegated Bunny assignment under a Space. Returns immediately with assignment sessionId, state (running/queued), generation, and queuePosition so the root conversation can continue. Set worktree=true on Git repos for isolated execution.",
      riskLevel: "low",
      parameters: {
        type: "object",
        properties: {
          request_id: { type: "string", description: "Optional idempotency key for deduplicated dispatch." },
          title: { type: "string", description: "Concise assignment title shown in Workbench card." },
          objective: { type: "string", description: "Detailed instructions for the delegated sub-agent." },
          space_id: { type: "string", description: "Target Bunny Space ID (defaults to current space)." },
          agent_type: { type: "string", description: "Optional scoped Plugin V1 subagent ID (<pluginName>:<agentName>)." },
          worktree: { type: "boolean", description: "Create an isolated Git worktree (requires Git repo; default false)." },
          model: { type: "string", description: "Optional explicit model ref override for this assignment." },
          attachment_ids: { type: "array", items: { type: "string" }, description: "IDs of uploaded attachments from this conversation." },
        },
        required: ["title", "objective"],
      },
      execute: async (_toolCallId, params, signal) => {
        const title = String(params.title ?? "Delegated Task").trim();
        const objective = String(params.objective ?? "").trim();
        const targetSpaceId = typeof params.space_id === "string" && params.space_id.trim()
          ? params.space_id.trim()
          : deps.spaceId;
        const agentType = typeof params.agent_type === "string" && params.agent_type.trim()
          ? params.agent_type.trim()
          : undefined;
        const worktree = params.worktree === true;
        const model = typeof params.model === "string" && params.model.trim() ? params.model.trim() : undefined;
        const requestId = typeof params.request_id === "string" && params.request_id.trim() ? params.request_id.trim() : undefined;

        if (deps.onAsyncDelegateSubtask) {
          try {
            const ids = params.attachment_ids ?? [];
            if (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !id.trim())) throw new Error("invalid_attachment_ids");
            const receipt = await deps.onAsyncDelegateSubtask({
              attachments: [...new Set<string>(ids)],
              requestId: requestId ?? `${deps.turnId}:${_toolCallId}`,
              title,
              objective,
              spaceId: targetSpaceId,
              workspaceDir: deps.workspaceRoot,
              agentType,
              worktree,
              model,
            });
            return {
              content: [
                {
                  type: "text",
                  text: `Dispatched async assignment ${receipt.sessionId} (state=${receipt.state}, gen=${receipt.generation}, queuePos=${receipt.queuePosition}${receipt.deduplicated ? ", deduplicated" : ""}). Root conversation remains non-blocking.`,
                },
              ],
              details: receipt as unknown as Record<string, unknown>,
            };
          } catch (err) {
            return {
              content: [{ type: "text", text: `Failed to dispatch assignment: ${err instanceof Error ? err.message : String(err)}` }],
              isError: true,
            };
          }
        }

        const result = await deps.onDelegateSubtask!(
          { title, objective, spaceId: targetSpaceId, workspaceDir: deps.workspaceRoot, agentType },
          signal
        );
        return {
          content: [{ type: "text", text: `Assignment ${result.sessionId} finished with state=${result.state}. Verdict: ${result.verdict}` }],
          details: result as unknown as Record<string, unknown>,
          isError: result.state === "failed",
        };
      },
    });
  }

  // B3: Formal assignment lifecycle tools (append / takeover / cancel / stop)
  if (!deps.isSubtask && deps.orchestrator) {
    tools.push({
      name: "manage_assignment",
      label: "Manage Bunny Assignment Lifecycle",
      description: "Append instructions (rework/supplement/decision/next_turn), stop, cancel, or take over an existing Bunny assignment.",
      riskLevel: "low",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["append", "stop", "cancel", "takeover"] },
          assignment_id: { type: "string" },
          request_id: { type: "string" },
          attachment_ids: { type: "array", items: { type: "string" } },
          reason: { type: "string", enum: ["rework", "supplement", "decision", "next_turn"] },
          text: { type: "string" },
          title: { type: "string" },
        },
        required: ["action", "assignment_id"],
      },
      execute: async (_toolCallId, params) => {
        const action = String(params.action ?? "");
        const id = String(params.assignment_id ?? "").trim();
        if (action === "append") {
          const reason = (params.reason as "rework" | "supplement" | "decision" | "next_turn") ?? "supplement";
          const ids = params.attachment_ids ?? [];
          if (!Array.isArray(ids) || ids.some(a => typeof a !== "string" || !a.trim())) return { isError: true, content: [{ type: "text", text: "invalid_attachment_ids" }] };
          const requestId = typeof params.request_id === "string" && params.request_id.trim() ? params.request_id.trim() : `${deps.turnId}:${_toolCallId}`;
          const out = deps.orchestrator!.appendToAssignment(id, { assignerSessionId: deps.sessionId, requestId, attachments: [...new Set<string>(ids)], reason, text: String(params.text ?? "") });
          return { content: [{ type: "text", text: JSON.stringify(out) }], details: out as unknown as Record<string, unknown>, isError: !out.ok };
        }
        if (action === "cancel") {
          const out = deps.orchestrator!.cancelAssignment(id, deps.sessionId);
          return { content: [{ type: "text", text: JSON.stringify(out) }], details: out as unknown as Record<string, unknown>, isError: !out.ok };
        }
        if (action === "stop") {
          const stopped = deps.orchestrator!.stopAssignment(id, deps.sessionId).ok;
          return { content: [{ type: "text", text: stopped ? `Stopped ${id}` : "Assignment not found or terminal." }], isError: !stopped };
        }
        if (action === "takeover") {
          const prev = deps.bridge.getAssignment(id);
          const out = deps.orchestrator!.takeoverAssignment(id, {
            operationId: `${deps.turnId}:${_toolCallId}`,
            assignerSessionId: deps.sessionId,
            spaceId: prev?.spaceId ?? deps.spaceId,
            title: String(params.title ?? prev?.title ?? "Takeover Task"),
            objective: String(params.text ?? prev?.title ?? ""),
            model: prev?.model,
            workspaceDir: prev?.workspaceDir,
            modelRef: deps.orchestrator!.getAssignmentFacts(id)?.spec.modelRef,
          });
          return { content: [{ type: "text", text: JSON.stringify(out) }], details: out as unknown as Record<string, unknown>, isError: !out.ok };
        }
        return { content: [{ type: "text", text: `Unsupported action: ${action}` }], isError: true };
      },
    });
  }

  // B5: Structured Verdict submission tool for subtasks (prevents raw last text from substituting verdict)
  if (deps.isSubtask && deps.onSubmitVerdict) {
    tools.push({
      name: "submit_verdict",
      label: "Submit Structured Task Verdict",
      description: "Submit a structured verification verdict (passed/failed + notes + evidence paths) for independent review. This does not close the assignment.",
      riskLevel: "low",
      parameters: {
        type: "object",
        properties: {
          passed: { type: "boolean" },
          notes: { type: "string" },
          evidence_paths: { type: "array", items: { type: "string" } },
        },
        required: ["passed", "notes"],
      },
      execute: async (_toolCallId, params) => {
        const passed = params.passed === true;
        const notes = String(params.notes ?? "").trim();
        const evidencePaths = Array.isArray(params.evidence_paths) ? params.evidence_paths.map(String) : [];
        deps.onSubmitVerdict!({ passed, notes, evidencePaths });
        return {
          content: [{ type: "text", text: `Structured verdict recorded (passed=${passed}).` }],
          details: { passed, notes, evidencePaths },
        };
      },
    });
  }

  // B7 & B6: Formal Cron scheduling & Memory search/save tools
  if (deps.hostStore) {
    if(!deps.isSubtask) tools.push({
      name: "schedule_cron",
      label: "Schedule Cron / Reminder",
      description: "Create, list, or delete persistent cron jobs and one-shot self-reminders bound to the origin channel.",
      riskLevel: "low",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "create", "delete"] },
          name: { type: "string" },
          cron_expression: { type: "string" },
          run_at_ms: { type: "number" },
          prompt: { type: "string" },
          job_id: { type: "string" },
        },
        required: ["action"],
      },
      execute: async (_toolCallId, params) => {
        const action = String(params.action ?? "list");
        const prefix=deps.goalScheduleKey?`gcron_${deps.goalScheduleKey}_`:'cron_';
        const owned=deps.hostStore!.listCronJobs().filter(j=>j.sessionId===deps.sessionId && (deps.goalScheduleKey?j.jobId.startsWith(prefix):!j.jobId.startsWith('gcron_')));
        if (action === "list") {
          return { content: [{ type: "text", text: JSON.stringify(owned, null, 2) }] };
        }
        if (action === "delete") {
          const ok = owned.some(j => j.jobId === params.job_id) && deps.hostStore!.deleteCronJob(String(params.job_id ?? ""));
          return { content: [{ type: "text", text: ok ? "Deleted cron job." : "Job not found." }], isError: !ok };
        }
        if(action!=='create'||typeof params.prompt!=='string'||!params.prompt.trim()||params.prompt.length>4000)return {isError:true,content:[{type:'text',text:'invalid_schedule'}]};
        const nowMs = Date.now();
        const job = {
          jobId: prefix+crypto.randomUUID(),
          name: String(params.name ?? "定时任务"),
          cronExpression: typeof params.cron_expression === "string" ? params.cron_expression : null,
          runAtMs: typeof params.run_at_ms === "number" ? params.run_at_ms : null,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          sessionId: deps.sessionId,
          spaceId: deps.spaceId,
          prompt: String(params.prompt ?? ""),
          originChannel: "sunny",
          enabled: true,
          lastRunAtMs: null,
          nextRunAtMs: null,
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
        };
        const scheduled = prepareCronJob(job, nowMs);
        deps.hostStore!.upsertCronJob(scheduled);
        deps.onReminder?.();
        return { content: [{ type: "text", text: `Scheduled job ${job.jobId}` }], details: { job: scheduled } };
      },
    });

    tools.push({
      name: "memory_store",
      label: "Persistent Memory Store",
      description: "Propose a memory for user review or search approved memories. Default scope is this session.",
      riskLevel: "low",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["search", "save"] },
          query: { type: "string" },
          title: { type: "string" },
          content: { type: "string" },
          scope: { type: "string", enum: ["global", "space", "session"] },
          tags: { type: "array", items: { type: "string" } },
        },
        required: ["action"],
      },
      execute: async (_toolCallId, params) => {
        if (!deps.hostStore!.memoryPolicy().enabled) throw new Error("memory_disabled");
        if (params.action === "save") {
          const nowMs = Date.now();
          const entry = {
            id: `mem_${crypto.randomUUID()}`,
            scope: (params.scope as "global" | "space" | "session") ?? "session",
            spaceId: deps.spaceId,
            sessionId: deps.sessionId,
            title: String(params.title ?? "记忆"),
            content: String(params.content ?? ""),
            sourceSessionId: deps.sessionId,
            tags: Array.isArray(params.tags) ? params.tags.map(String) : [],
            createdAtMs: nowMs,
            updatedAtMs: nowMs,
          };
          deps.hostStore!.proposeMemory(entry);
          return { content: [{ type: "text", text: `Pending user review: ${entry.id}` }], details: { entry } };
        }
        const hits = deps.hostStore!.searchMemoryEntries(String(params.query ?? ""), deps.spaceId, deps.sessionId);
        return { content: [{ type: "text", text: JSON.stringify(hits, null, 2) }], details: { count: hits.length } };
      },
    });
  }

  // H9: Independent subagent / background command management tools (distinct sub_ / bg_ namespaces)
  if (deps.subagentManager) {
    tools.push({
      name: "task_manage",
      label: "Manage Background Tasks & Subagents",
      description: "Spawn a bounded read-only subagent for an objective or use verify_goal with evidence_paths for independent verification (only completed means verified); list, query, read output (from_offset), append text with a stable request_id, or stop an owned sub_ / bg_ task. Use delegate_assignment for tracked work or edits.",
      riskLevel: "low",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...(deps.onSpawnSubagent ? ["spawn", "verify_goal"] : []), "list", "query", "output", "append", "stop"] },
          title: { type: "string" }, objective: { type: "string" }, model: { type: "string" },
          request_id: { type: "string" },
          evidence_paths: { type: "array", items: { type: "string" }, maxItems: 16 },
          max_steps: { type: "integer", minimum: 1, maximum: 12 },
          max_tokens: { type: "integer", minimum: 1, maximum: 120000 },
          timeout_ms: { type: "integer", minimum: 1, maximum: 600000 },
          task_id: { type: "string" },
          from_offset: { type: "number" },
          text: { type: "string" },
        },
        required: ["action"],
      },
      execute: async (_toolCallId, params, signal) => {
        const action = String(params.action ?? "list");
        const id = String(params.task_id ?? "");
        const requestId = typeof params.request_id === "string" && params.request_id.trim()
          ? params.request_id.trim() : `${deps.turnId}:${_toolCallId}`;
        if ((action === "spawn" || action === "verify_goal") && deps.onSpawnSubagent && !signal?.aborted) {
          const objective = typeof params.objective === "string" ? params.objective.trim() : "";
          const title = typeof params.title === "string" ? params.title.trim() : "";
          const model = typeof params.model === "string" ? params.model.trim() : undefined;
          const budget = (value: unknown, max: number) => value === undefined ? max :
            typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= max ? value : 0;
          const maxSteps = budget(params.max_steps, 12), maxTokens = budget(params.max_tokens, 120000), timeoutMs = budget(params.timeout_ms, 600000);
          if (!objective || !title || !maxSteps || !maxTokens || !timeoutMs || (params.model != null && !model)) {
            return { isError: true, content: [{ type: "text", text: "invalid_subagent_request" }] };
          }
          let verifyPaths: string[] | undefined;
          if (action === 'verify_goal') {
            const paths = params.evidence_paths;
            if (!Array.isArray(paths) || !paths.length || paths.length > 16 || paths.some(p => typeof p !== 'string' || !p.trim())) {
              return { isError: true, content: [{ type: 'text', text: 'missing_goal_evidence' }] };
            }
            verifyPaths = [...new Set<string>(paths)];
          }
          const r = deps.onSpawnSubagent({ title, objective, model, maxSteps, maxTokens, timeoutMs, verifyPaths });
          return { content: [{ type: "text", text: JSON.stringify(r) }], isError: !r.ok };
        }
        if (action === "list") {
          return { content: [{ type: "text", text: JSON.stringify(deps.subagentManager!.listTasks(deps.sessionId)) }] };
        }
        if (action === "query") {
          const r = deps.subagentManager!.queryTask(id, deps.sessionId);
          return { content: [{ type: "text", text: JSON.stringify(r) }], isError: !r.ok };
        }
        if (action === "output") {
          const r = deps.subagentManager!.readOutputIncremental(id, deps.sessionId, Number(params.from_offset ?? 0));
          return { content: [{ type: "text", text: JSON.stringify(r) }], isError: !r.ok };
        }
        if (action === "append") {
          const r = deps.subagentManager!.appendToTask(id, deps.sessionId, String(params.text ?? ""), requestId);
          return { content: [{ type: "text", text: JSON.stringify(r) }], isError: !r.ok };
        }
        if (action === "stop") {
          const r = deps.subagentManager!.stopTask(id, deps.sessionId);
          return { content: [{ type: "text", text: JSON.stringify(r) }], isError: !r.ok };
        }
        return { content: [{ type: "text", text: "unknown_action" }], isError: true };
      },
    });
  }

  // H6: Bounded Programmatic Tool Calling (PTC) batch executor: every inner call traverses the exact same permission gate & budget
  if (deps.onPtcInvokeTool) {
    tools.push({
      name: "run_ptc_batch",
      label: "Run Programmatic Tool Call Batch",
      description: "Execute a bounded batch of tool calls programmatically; every call enforces the exact same permission gate and max-call budget (<= 20).",
      riskLevel: "medium",
      parameters: {
        type: "object",
        properties: {
          calls: {
            type: "array",
            items: {
              type: "object",
              properties: {
                tool: { type: "string" },
                args: { type: "object" },
              },
              required: ["tool"],
            },
          },
        },
        required: ["calls"],
      },
      execute: async (_toolCallId, params, signal) => {
        const calls = Array.isArray(params.calls) ? (params.calls as Array<{ tool: string; args?: Record<string, unknown> }>) : [];
        const MAX_PTC_CALLS = 20;
        if (!calls.length || calls.some(c=>!c || typeof c.tool !== 'string' || !c.tool.trim() ||
            (c.args !== undefined && (!c.args || typeof c.args !== 'object' || Array.isArray(c.args))))) {
          return {content:[{type:'text',text:'PTC_INVALID_BATCH'}],isError:true};
        }
        if (calls.length > MAX_PTC_CALLS) {
          return {
            content: [{ type: "text", text: `PTC_TOOL_CALL_LIMIT_EXCEEDED: max ${MAX_PTC_CALLS} calls per batch (got ${calls.length}).` }],
            isError: true,
          };
        }
        const results: Array<{ tool: string; ok: boolean; output: string }> = [];
        for (const call of calls) {
          signal?.throwIfAborted();
          if (call.tool === "run_ptc_batch") {
            results.push({ tool: call.tool, ok: false, output: "PTC_NESTING_FORBIDDEN" });
            continue;
          }
          const r = await deps.onPtcInvokeTool!(call.tool, call.args ?? {}, signal);
          results.push({ tool: call.tool, ok: !r.isError, output: r.content });
        }
        const anyErr = results.some((r) => !r.ok);
        return {
          content: [{ type: "text", text: JSON.stringify(results, null, 2) }],
          details: { count: results.length, anyErr },
          isError: anyErr,
        };
      },
    });
  }

  return tools;
}
