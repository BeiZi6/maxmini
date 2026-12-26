/**
 * Full Sunny / Bunny Coordinator tool suite wired into the vendored MiniMax-AI/minimax-code Harness:
 *   - send_to_user (immediate mid-turn delivery via MaxminiRealtimeOutlet)
 *   - web_search & web_fetch (pluggable pi-style SearchPluginRegistry, Option 1 local MCP first, zero hosted 402)
 *   - read_file, write_file, search_files, run_command (workspace-scoped, permission.ask gated)
 *   - ask_user (genuine suspend/resume structured questionnaire)
 *   - manage_space, working_state, delegate_assignment, record_deliverable (live Bunny orchestration & Workbench sync)
 */

import { spawn } from "node:child_process";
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
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";
import type { SearchPluginRegistry } from "../search/search-registry.js";
import {
  readSendToUserDelivery,
  SEND_TO_USER_TOOL_NAME,
  type AgentTool,
  type SendToUserDelivery,
} from "../vendor-upstream/minimax-code/index.js";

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
  onDelegateSubtask?: (req: DelegateSubtaskRequest, signal?: AbortSignal) => Promise<DelegateSubtaskResult>;
}

function resolveWorkspacePath(workspaceRoot: string, rawPath: string, allowedExtraRoots: string[] = []): string {
  const root = path.resolve(workspaceRoot);
  const candidate = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(root, rawPath || ".");
  const roots = [root, ...allowedExtraRoots.filter(Boolean).map((r) => path.resolve(r))];
  for (const allowed of roots) {
    const rel = path.relative(allowed, candidate);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      return candidate;
    }
  }
  throw new Error(`Path '${rawPath}' escapes workspace root '${root}'.`);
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
      const resolved = resolveWorkspacePath(deps.workspaceRoot, String(params.path ?? ""), deps.allowedReadRoots ?? []);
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
      const resolved = resolveWorkspacePath(deps.workspaceRoot, String(params.path ?? ""));
      const content = String(params.content ?? "");
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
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
        query: { type: "string", description: "Substring or regex to search for in file contents or names." },
        dir: { type: "string", description: "Optional workspace-relative subdirectory." },
        mode: { type: "string", enum: ["content", "filename"], description: "Search mode (default content)." },
      },
      required: ["query"],
    },
    execute: async (_toolCallId, params) => {
      const baseDir = resolveWorkspacePath(deps.workspaceRoot, String(params.dir ?? "."));
      const query = String(params.query ?? "").trim();
      const mode = params.mode === "filename" ? "filename" : "content";
      const files: string[] = [];
      walkWorkspaceFiles(baseDir, files, 400);
      const matches: string[] = [];
      const lowerQ = query.toLowerCase();

      for (const file of files) {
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
      },
      required: ["command"],
    },
    execute: async (_toolCallId, params, signal) => {
      const command = String(params.command ?? "").trim();
      if (!command) {
        return { content: [{ type: "text", text: "Command must not be empty." }], isError: true };
      }
      const timeoutMs = Math.min(120_000, Math.max(1000, Number(params.timeout_ms ?? 30_000)));
      const shellCmd = process.platform === "win32" ? "powershell.exe" : "/bin/sh";
      const shellArgs =
        process.platform === "win32"
          ? ["-NoProfile", "-NonInteractive", "-Command", command]
          : ["-lc", command];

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

  // Bunny Space & context.md orchestration
  tools.push({
    name: "manage_space",
    label: "Manage Bunny Space",
    description: "Create a Bunny task Space or update a Space's context.md (drives Workbench cards in real time).",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "update_context"], description: "Operation to perform." },
        space_id: { type: "string", description: "Target space ID for update_context." },
        name: { type: "string", description: "Space name when creating." },
        goal: { type: "string", description: "Space goal when creating." },
        latest_progress: { type: "string", description: "Latest progress summary for context.md." },
        suggested_next_steps: { type: "string", description: "Suggested next steps for context.md." },
      },
      required: ["action"],
    },
    execute: async (_toolCallId, params) => {
      const action = String(params.action ?? "");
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
        return { content: [{ type: "text", text: "space_id is required for update_context." }], isError: true };
      }
      const current = deps.bridge.readSpaceContext(targetId);
      const space = deps.bridge.listSpaces().find((s) => s.id === targetId);
      const title = space?.name ?? targetId;
      const latest = String(params.latest_progress ?? current.sections["Latest Progress"] ?? current.sections["最新进展"] ?? "").trim();
      const next = String(params.suggested_next_steps ?? current.sections["Suggested Next Steps"] ?? current.sections["推进建议"] ?? "").trim();
      const updated = deps.bridge.writeSpaceContext(
        targetId,
        `# ${title}\n\n## Latest Progress\n${latest}\n\n## Suggested Next Steps\n${next}\n`,
        current.revision
      );
      return {
        content: [{ type: "text", text: `Updated context.md for Space ${targetId} (revision=${updated.revision}).` }],
        details: { spaceId: targetId, revision: updated.revision },
      };
    },
  });

  // Bunny working_state ledger tool
  tools.push({
    name: "working_state",
    label: "Working State Ledger",
    description: "Add or close a durable working_state entry (correction, constraint, open_question, context_gap).",
    riskLevel: "low",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["add", "close", "list"] },
        kind: { type: "string", enum: ["correction", "constraint", "open_question", "context_gap"] },
        content: { type: "string" },
        entry_id: { type: "string" },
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
      const resolved = resolveWorkspacePath(deps.workspaceRoot, String(params.path ?? ""));
      const stat = fs.existsSync(resolved) ? fs.statSync(resolved) : null;
      const name = String(params.name ?? path.basename(resolved));
      const role = params.role === "evidence" ? "evidence" : "deliverable";
      const artifact = deps.bridge.recordArtifact({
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

  // Real Bunny coordinator delegation tool (spawns real sub-agent turn & updates Workbench tree!)
  if (!deps.isSubtask && deps.onDelegateSubtask) {
    tools.push({
      name: "delegate_assignment",
      label: "Delegate Bunny Sub-Task",
      description:
        "Create and execute a real delegated Bunny assignment under a Space. Optionally pass `agent_type` (`<pluginName>:<agentName>`) to invoke a specialized Plugin V1 subagent.",
      riskLevel: "low",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Concise assignment title shown in Workbench card." },
          objective: { type: "string", description: "Detailed instructions for the delegated sub-agent." },
          space_id: { type: "string", description: "Target Bunny Space ID (defaults to current space)." },
          agent_type: {
            type: "string",
            description: "Optional scoped Plugin V1 subagent ID (`<pluginName>:<agentName>`) from Available Plugin Subagents.",
          },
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
        const result = await deps.onDelegateSubtask!(
          {
            title,
            objective,
            spaceId: targetSpaceId,
            workspaceDir: deps.workspaceRoot,
            agentType,
          },
          signal
        );
        return {
          content: [
            {
              type: "text",
              text: `Assignment ${result.sessionId} finished with state=${result.state}. Verdict: ${result.verdict}`,
            },
          ],
          details: result as unknown as Record<string, unknown>,
          isError: result.state === "failed",
        };
      },
    });
  }

  return tools;
}
