/**
 * LiveBunnyHarnessRuntime: connects Maxmini Host directly to the vendored MiniMax-AI/minimax-code
 * pi-agent multi-turn Harness + Bunny coordinator + pluggable WebSearch + MiniMax Code Plugin V1 &
 * SKILL.md Native Engine + MaxminiRealtimeOutlet.
 *
 * Default mode is "live" (never fakes AI responses with echo).
 * "contract" mode is retained strictly for pure DB/protocol unit tests.
 */

import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import {
  MAXMINI_STEWARD_NAME,
  type AgentRuntimeConfigView,
  type ArtifactRecord,
  type MessageAttachmentRecord,
  type DecisionModelConfig,
  type ThinkingEffortPreference,
  type UsageSourceKind,
} from "../../../../protocol/types.js";
import type { BunnyOrchestrator } from "../bunny/bunny-orchestrator.js";
import type { MagpieBridgeService } from "../magpie/magpie-bridge.js";
import type { ModelCatalogService } from "../models/model-catalog-service.js";
import {
  DecisionModelService,
  normalizeThinkingEffortPreference,
  resolveModelEffortCapability,
} from "./decision-model-service.js";
import type { MaxminiHostStore } from "../db/host-store.js";
import type { ExtensionRegistry, LoadedPluginSubagent } from "../extensions/extension-registry.js";
import type { MaxminiRealtimeOutlet } from "../realtime-outlet.js";
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";
import type { SearchPluginRegistry } from "../search/search-registry.js";
import {
  runAgentLoop,
  SendToUserDisplayProjector,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
  type UserContentBlock,
  type AssistantMessage,
  type BeforeToolCallContext,
  type BeforeToolCallResult,
  type AfterToolCallContext,
  type AfterToolCallResult,
  type StreamFn,
} from "../vendor-upstream/minimax-code/index.js";
import { createBunnyAgentTools, type DelegateSubtaskRequest, type DelegateSubtaskResult } from "./bunny-tools.js";
import { createMultiProviderStreamFn, probeRuntimeConnection } from "./llm-stream-adapter.js";
import { AgentPermissionGate } from "./permission-gate.js";
import { AgentRuntimeConfigService } from "./runtime-config.js";

export interface LiveHarnessRuntimeOptions {
  bridge: LocalBunnyRuntimeBridge;
  hostStore: MaxminiHostStore;
  outlet: MaxminiRealtimeOutlet;
  searchRegistry: SearchPluginRegistry;
  extensionRegistry?: ExtensionRegistry;
  magpieBridge?: MagpieBridgeService;
  modelCatalog?: ModelCatalogService;
  orchestrator?: BunnyOrchestrator;
  decisionService?: DecisionModelService;
  workspaceRoot: string;
  attachmentsDir?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  streamFn?: StreamFn;
  defaultMode?: "live" | "contract";
  onMessageDelta?: (sessionId: string, turnId: string, delta: string) => void;
  onRuntimeEvent?: (type: string, payload: Record<string, unknown>) => void;
}

export interface DispatchTurnInput {
  sessionId: string;
  turnId: string;
  text: string;
  spaceId?: string;
  effort?: ThinkingEffortPreference;
  attachmentCount?: number;
  attachments?: MessageAttachmentRecord[];
}

export interface DispatchTurnReceipt {
  runtimeMode: "live-harness" | "contract";
  runtimeStatus: "running" | "not_configured" | "contract";
  missingReason?: string;
  completion: Promise<void>;
}

const MINIMAX_NATIVE_TOOL_ALIASES: Record<string, string[]> = {
  read: ["read_file"],
  write: ["write_file"],
  edit: ["write_file"],
  grep: ["search_files"],
  glob: ["search_files"],
  bash: ["run_command"],
  web_fetch: ["web_fetch"],
  web_search: ["web_search"],
  skill: ["load_skill"],
};

function filterToolsForSubagent(
  nativeTools: AgentTool[],
  mcpTools: AgentTool[],
  subagent: LoadedPluginSubagent
): AgentTool[] {
  const disallowed = new Set(subagent.summary.disallowedTools ?? []);
  let filteredNative = nativeTools;

  if (Array.isArray(subagent.summary.tools)) {
    if (subagent.summary.tools.length === 0) {
      filteredNative = [];
    } else {
      const allowedNative = new Set<string>();
      for (const t of subagent.summary.tools) {
        allowedNative.add(t);
        for (const mapped of MINIMAX_NATIVE_TOOL_ALIASES[t] ?? []) {
          allowedNative.add(mapped);
        }
      }
      // Keep load_skill and record_deliverable unless explicitly disallowed
      allowedNative.add("load_skill");
      allowedNative.add("record_deliverable");
      filteredNative = nativeTools.filter((t) => allowedNative.has(t.name));
    }
  }

  filteredNative = filteredNative.filter((t) => !disallowed.has(t.name));
  const seen = new Set(filteredNative.map((t) => t.name));
  const combined = [...filteredNative];
  for (const mt of mcpTools) {
    if (!seen.has(mt.name) && !disallowed.has(mt.name)) { 
      seen.add(mt.name);
      combined.push(mt);
    }
  }
  return combined;
}

/**
 * Trim session conversation history to at most `maxMessages` while aligning to a clean
 * user-turn boundary so an assistant `toolCall` is never separated from its subsequent
 * `toolResult` messages.
 */
export function trimSessionHistoryToTurnBoundary(
  messages: AgentMessage[],
  maxMessages = 60
): AgentMessage[] {
  if (messages.length <= maxMessages) {
    return [...messages];
  }
  const minStart = messages.length - maxMessages;
  for (let i = minStart; i < messages.length; i += 1) {
    if (messages[i]!.role === "user") {
      return messages.slice(i);
    }
  }
  for (let i = minStart - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === "user") {
      return messages.slice(i);
    }
  }
  return [...messages];
}

/**
 * Update only the `## Latest Progress` (or `## 最新进展`) section in a Space's context.md
 * while preserving every other existing section intact.
 */
export function updateSpaceContextLatestProgress(
  existingMarkdown: string,
  spaceTitle: string,
  summaryLine: string
): string {
  const normalized = existingMarkdown.replace(/\r\n/g, "\n");
  if (!normalized.trim()) {
    return `# ${spaceTitle}\n\n## Latest Progress\n${summaryLine}\n`;
  }

  const lines = normalized.split("\n");
  let targetIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^##\s+(?:Latest Progress|最新进展)\s*$/i.test(lines[i]!)) {
      targetIdx = i;
      break;
    }
  }

  if (targetIdx >= 0) {
    let nextSectionIdx = lines.length;
    for (let i = targetIdx + 1; i < lines.length; i += 1) {
      if (/^##\s+/.test(lines[i]!)) {
        nextSectionIdx = i;
        break;
      }
    }
    const before = lines.slice(0, targetIdx + 1);
    const after = lines.slice(nextSectionIdx);
    if (after.length > 0) {
      return [...before, summaryLine, "", ...after].join("\n").replace(/\n+$/, "\n");
    }
    return [...before, summaryLine].join("\n") + "\n";
  }

  const firstHeadingIdx = lines.findIndex((line) => /^##\s+/.test(line));
  if (firstHeadingIdx >= 0) {
    const before = lines.slice(0, firstHeadingIdx);
    while (before.length > 0 && before[before.length - 1]!.trim() === "") {
      before.pop();
    }
    const after = lines.slice(firstHeadingIdx);
    const prefix = before.length > 0 ? [...before, ""] : [`# ${spaceTitle}`, ""];
    return [...prefix, "## Latest Progress", summaryLine, "", ...after].join("\n").replace(/\n+$/, "\n");
  }

  return `${normalized.replace(/\n+$/, "")}\n\n## Latest Progress\n${summaryLine}\n`;
}

function formatLocalDayKey(tsMs: number): string {
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function summarizeToolProgress(toolName: string): string {
  const map: Record<string, string> = {
    read_file: "读取文件",
    write_file: "写入文件",
    search_files: "搜索代码",
    run_command: "执行命令",
    web_search: "检索信息",
    web_fetch: "读取网页",
    load_skill: "加载技能",
    delegate_assignment: "委派子任务",
    record_deliverable: "登记交付物",
    send_to_user: "同步进展",
    ask_user: "等待确认",
  };
  return map[toolName] ?? `调用工具 ${toolName}`;
}

export class LiveBunnyHarnessRuntime extends EventEmitter {
  readonly configService: AgentRuntimeConfigService;
  readonly decisionService: DecisionModelService;
  private readonly hostStore: MaxminiHostStore;
  private readonly bridge: LocalBunnyRuntimeBridge;
  private readonly outlet: MaxminiRealtimeOutlet;
  private readonly searchRegistry: SearchPluginRegistry;
  private readonly extensionRegistry?: ExtensionRegistry;
  private readonly magpieBridge?: MagpieBridgeService;
  private readonly modelCatalog?: ModelCatalogService;
  private readonly orchestrator?: BunnyOrchestrator;
  private readonly workspaceRoot: string;
  private readonly attachmentsDir?: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly streamFn: StreamFn;
  private readonly permissionGate: AgentPermissionGate;
  private readonly onMessageDelta?: (sessionId: string, turnId: string, delta: string) => void;
  private readonly onRuntimeEvent?: (type: string, payload: Record<string, unknown>) => void;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly sessionHistory = new Map<string, AgentMessage[]>();
  private readonly startedHookSessions = new Set<string>();
  private readonly sessionTurnMeta = new Map<string, { usedTools: boolean; hadError: boolean }>();

  constructor(options: LiveHarnessRuntimeOptions) {
    super();
    this.hostStore = options.hostStore;
    this.bridge = options.bridge;
    this.outlet = options.outlet;
    this.searchRegistry = options.searchRegistry;
    this.extensionRegistry = options.extensionRegistry;
    this.magpieBridge = options.magpieBridge;
    this.modelCatalog = options.modelCatalog;
    this.orchestrator = options.orchestrator;
    this.workspaceRoot = options.workspaceRoot;
    this.attachmentsDir = options.attachmentsDir;
    this.fetchImpl = options.fetchImpl;
    this.streamFn = options.streamFn ?? createMultiProviderStreamFn({ fetchImpl: options.fetchImpl });
    this.configService = new AgentRuntimeConfigService({
      hostStore: options.hostStore,
      env: options.env,
      defaultMode: options.defaultMode ?? "live",
    });
    this.decisionService =
      options.decisionService ??
      new DecisionModelService({
        hostStore: options.hostStore,
        env: options.env,
        fetchImpl: options.fetchImpl,
        onDecisionUsage: (u) => {
          this.recordTurnUsage({
            sessionId: u.sessionId,
            spaceId: null,
            turnId: null,
            sourceKind: "decision",
            provider: u.provider,
            model: u.model,
            inputTokens: u.inputTokens,
            outputTokens: u.outputTokens,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            latencyMs: u.latencyMs,
            estimated: false,
          });
        },
      });
    this.permissionGate = new AgentPermissionGate(this.bridge);
    this.onMessageDelta = options.onMessageDelta;
    this.onRuntimeEvent = options.onRuntimeEvent;
  }

  private recordTurnUsage(params: {
    sessionId: string;
    spaceId: string | null;
    turnId: string | null;
    sourceKind: UsageSourceKind;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens?: number;
    latencyMs: number;
    estimated?: boolean;
  }): void {
    const nowMs = Date.now();
    const meta = this.magpieBridge?.getModelMetadata(params.model) ?? null;
    const contextWindowLimit = meta?.contextWindow ?? 0;
    const contextFillTokens =
      params.sourceKind === "chat" || params.sourceKind === "subtask"
        ? params.inputTokens + params.cacheReadTokens + params.cacheWriteTokens + params.outputTokens
        : 0;
    let estimatedCostUsd = 0;
    if (meta?.pricing) {
      estimatedCostUsd =
        params.inputTokens * (meta.pricing.prompt ?? 0) +
        params.outputTokens * (meta.pricing.completion ?? 0) +
        params.cacheReadTokens * (meta.pricing.cacheRead ?? 0) +
        params.cacheWriteTokens * (meta.pricing.cacheWrite ?? 0);
    }
    try {
      this.hostStore.recordUsageEvent({
        eventId: `usg_${nowMs}_${crypto.randomUUID().slice(0, 8)}`,
        tsMs: nowMs,
        dayKey: formatLocalDayKey(nowMs),
        sessionId: params.sessionId,
        spaceId: params.spaceId,
        turnId: params.turnId,
        sourceKind: params.sourceKind,
        provider: params.provider,
        model: params.model,
        inputTokens: params.inputTokens,
        outputTokens: params.outputTokens,
        cacheReadTokens: params.cacheReadTokens,
        cacheWriteTokens: params.cacheWriteTokens,
        estimatedCostUsd,
        contextFillTokens,
        contextWindowLimit,
        reasoningTokens: params.reasoningTokens ?? 0,
        latencyMs: params.latencyMs,
        estimated: params.estimated,
      });
      this.onRuntimeEvent?.("bunny.usage.updated", {
        sessionId: params.sessionId,
        sourceKind: params.sourceKind,
        model: params.model,
        totalTokens: params.inputTokens + params.outputTokens + params.cacheReadTokens + params.cacheWriteTokens,
        contextFillTokens,
        contextWindowLimit,
      });
    } catch {
      // Usage ledger error must never break live agent turn
    }
  }

  listRegisteredToolNames(): string[] {
    const base = createBunnyAgentTools({
      bridge: this.bridge,
      searchRegistry: this.searchRegistry,
      extensionRegistry: this.extensionRegistry,
      workspaceRoot: this.workspaceRoot,
      sessionId: this.bridge.mainSessionId,
      turnId: "introspect",
      spaceId: null,
      onDelegateSubtask: async () => ({ sessionId: "", state: "completed", verdict: "", deliverables: [] }),
    }).map((t) => t.name);
    const mcpNames = this.extensionRegistry?.listCachedMcpToolNames() ?? [];
    return Array.from(new Set([...base, ...mcpNames]));
  }

  getConfigView(): AgentRuntimeConfigView {
    const cur = this.configService.getConfig();
    const magpieMeta = this.magpieBridge?.getModelMetadata(cur.model) ?? null;
    return this.configService.getConfigView(this.listRegisteredToolNames(), magpieMeta);
  }

  updateConfig(patch: Record<string, unknown>): AgentRuntimeConfigView {
    const view = this.configService.updateConfig(patch, this.listRegisteredToolNames());
    const magpieMeta = this.magpieBridge?.getModelMetadata(view.model) ?? null;
    return this.configService.getConfigView(this.listRegisteredToolNames(), magpieMeta);
  }

  getDecisionConfig(): DecisionModelConfig {
    return this.decisionService.getConfig();
  }

  updateDecisionConfig(patch: Record<string, unknown>): DecisionModelConfig {
    return this.decisionService.updateConfig(patch);
  }

  async testConnection(): Promise<{ ok: boolean; latencyMs: number; message: string; sampleReply?: string }> {
    const creds = this.configService.resolveCredentials();
    if (creds.config.mode === "contract") {
      return {
        ok: true,
        latencyMs: 0,
        message: "Runtime is currently in contract-only mode (no external LLM calls).",
      };
    }
    if (!creds.ready) {
      return {
        ok: false,
        latencyMs: 0,
        message: creds.missingReason ?? "Main model credentials are not configured.",
      };
    }
    return probeRuntimeConnection({
      model: {
        provider: creds.config.provider,
        model: creds.config.model,
        baseUrl: creds.config.baseUrl,
        apiFormat: creds.config.apiFormat,
      },
      apiKey: creds.apiKey,
      timeoutMs: creds.config.timeoutMs,
      fetchImpl: this.fetchImpl,
    });
  }

  isSessionBusy(sessionId: string): boolean {
    return this.activeControllers.has(sessionId);
  }

  getConfigService(): AgentRuntimeConfigService {
    return this.configService;
  }

  getDecisionService(): DecisionModelService {
    return this.decisionService;
  }

  getPermissionGate(): AgentPermissionGate {
    return this.permissionGate;
  }

  abortSession(sessionId: string): boolean {
    const ctrl = this.activeControllers.get(sessionId);
    if (!ctrl) return false;
    ctrl.abort();
    this.activeControllers.delete(sessionId);
    return true;
  }

  private modelLikelySupportsVision(modelId: string): boolean {
    const id = modelId.toLowerCase();
    if (/\b(text-only|deepseek-r1|o1-mini|qwen2\.5-coder|codellama|nomic-embed)\b/i.test(id)) {
      return false;
    }
    return true;
  }

  private buildMultimodalUserContent(
    rawText: string,
    attachments: MessageAttachmentRecord[] | undefined,
    modelId: string
  ): string | UserContentBlock[] {
    const list = attachments ?? [];
    if (list.length === 0) {
      return rawText;
    }
    const visionReady = this.modelLikelySupportsVision(modelId);
    const blocks: UserContentBlock[] = [];
    const metaLines: string[] = [];
    const textPreviews: string[] = [];
    const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;
    const MAX_TEXT_PREVIEW_CHARS = 8000;

    for (const att of list) {
      const sizeKB = Math.max(1, Math.round(att.sizeBytes / 1024));
      metaLines.push(`- ${att.name} (${att.mimeType}, ${sizeKB} KB, localPath: ${att.localPath})`);
      const exists = Boolean(att.localPath && fs.existsSync(att.localPath) && fs.statSync(att.localPath).isFile());

      if (att.isImage && exists) {
        if (visionReady && att.sizeBytes <= MAX_INLINE_IMAGE_BYTES) {
          try {
            const bytes = fs.readFileSync(att.localPath);
            blocks.push({
              type: "image",
              mimeType: att.mimeType || "image/png",
              dataBase64: bytes.toString("base64"),
              name: att.name,
            });
          } catch {
            textPreviews.push(`[Attachment image unreadable: ${att.name} at ${att.localPath}]`);
          }
        } else {
          textPreviews.push(
            `[Image attachment not inlined (${visionReady ? "exceeds 10MB" : "current model may not support vision"}): ${att.name} · localPath: ${att.localPath}]`
          );
        }
      } else if (exists) {
        const lower = att.name.toLowerCase();
        const isTextLike =
          att.mimeType.startsWith("text/") ||
          /(json|xml|yaml|yml|javascript|typescript|markdown|csv|svg|sh|sql)/.test(att.mimeType) ||
          /\.(md|txt|json|ts|tsx|js|jsx|mjs|cjs|py|go|swift|rs|java|c|cpp|h|hpp|css|scss|html|xml|yaml|yml|toml|ini|env|log|csv|sql|sh|ps1|bat|gradle|metal)$/i.test(lower);
        if (isTextLike) {
          try {
            const raw = fs.readFileSync(att.localPath, "utf8");
            const clipped = raw.length > MAX_TEXT_PREVIEW_CHARS
              ? raw.slice(0, MAX_TEXT_PREVIEW_CHARS) + `\n... [truncated; use read_file on ${att.localPath} for full content]`
              : raw;
            textPreviews.push(`[Attached File: ${att.name} | path: ${att.localPath}]\n${clipped}`);
          } catch {
            textPreviews.push(`[Attached File: ${att.name} | path: ${att.localPath} (use read_file tool to inspect)]`);
          }
        } else {
          textPreviews.push(
            `[Attached Binary/Document: ${att.name} (${att.mimeType}, ${sizeKB} KB) | path: ${att.localPath} — inspect with available tools or scripts]`
          );
        }
      }
    }

    const baseText = rawText.trim() || "请查看并处理我发送的附件。";
    const textSections = [
      baseText,
      "",
      "[User Attachments]",
      ...metaLines,
      ...(textPreviews.length > 0 ? ["", ...textPreviews] : []),
    ];
    const combinedText = textSections.join("\n");
    if (blocks.length === 0) {
      return combinedText;
    }
    return [{ type: "text", text: combinedText }, ...blocks];
  }

  private buildCoordinatorSystemPrompt(spaceId: string | null, hookContextLines: string[] = []): string {
    const spaces = this.bridge.listSpaces();
    const activeSpace = spaceId ? spaces.find((s) => s.id === spaceId) : spaces[0];
    const workingState = this.bridge.listWorkingState();
    const assignments = this.bridge.listAssignments(activeSpace ? { spaceId: activeSpace.id } : undefined).slice(0, 8);
    const searchStatus = this.searchRegistry.getConfigView();

    const parts: string[] = [
      `You are ${MAXMINI_STEWARD_NAME} (internal coordinator agent: ${this.bridge.internalAgentName}), powered by the MiniMax Code open-source Agent Harness inside Maxmini Host.`,
      "Use send_to_user to communicate progress updates and final responses cleanly to the user in real time (set end_turn=true when finished), or reply directly in concise Markdown.",
      "Use web_search (powered by Maxmini's pluggable local MCP/pi-style SearchPluginRegistry) and web_fetch when external web verification is needed.",
      "Use delegate_assignment when a bounded sub-task should run and appear in the Workbench 'My items' hierarchy (optionally specify `agent_type` for a Plugin V1 subagent).",
      `Workspace root: ${this.workspaceRoot}`,
      `Available search plugins: ${searchStatus.availablePlugins.join(", ") || "none configured yet"}`,
    ];

    if (this.extensionRegistry) {
      const skillsCatalog = this.extensionRegistry.buildEnabledSkillsCatalogSummary();
      if (skillsCatalog) parts.push(skillsCatalog);
      const subagentsCatalog = this.extensionRegistry.buildEnabledSubagentsCatalogSummary();
      if (subagentsCatalog) parts.push(subagentsCatalog);
    }

    if (activeSpace) {
      const ctx = this.bridge.readSpaceContext(activeSpace.id);
      parts.push(`Active Space: ${activeSpace.name} (id=${activeSpace.id}, goal=${activeSpace.goal})`);
      if (ctx.content.trim()) {
        parts.push(`Active Space context.md:\n${ctx.content.slice(0, 2000)}`);
      }
    }

    if (workingState.length > 0) {
      parts.push(
        "Active working_state constraints:\n" +
          workingState.map((w) => `- [${w.kind}] ${w.content}`).join("\n")
      );
    }

    if (assignments.length > 0) {
      parts.push(
        "Recent assignments:\n" +
          assignments.map((a) => `- ${a.sessionId} [${a.state}] ${a.title}`).join("\n")
      );
    }

    if (hookContextLines.length > 0) {
      parts.push(`Plugin Hook Context:\n${hookContextLines.join("\n\n")}`);
    }

    return parts.join("\n\n");
  }

  private createToolHookCallbacks(
    meta: {
      sessionId: string;
      turnId: string;
      spaceId: string | null;
      cwd: string;
      cfg: ReturnType<AgentRuntimeConfigService["getConfig"]>;
      assignmentSessionId?: string;
    }
  ): {
    beforeToolCall: (hookCtx: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;
    afterToolCall: (hookCtx: AfterToolCallContext, signal?: AbortSignal) => Promise<AfterToolCallResult | undefined>;
  } {
    const preHookContextByCallId = new Map<string, string[]>();

    const beforeToolCall = async (
      hookCtx: BeforeToolCallContext,
      signal?: AbortSignal
    ): Promise<BeforeToolCallResult | undefined> => {
      let effectiveArgs = hookCtx.args;
      let allowHintFromHook = false;

      if (this.extensionRegistry) {
        const preOutcome = await this.extensionRegistry.runHooks(
          "PreToolUse",
          {
            session_id: meta.sessionId,
            cwd: meta.cwd,
            turn_id: meta.turnId,
            model: meta.cfg.model,
            permission_mode: meta.cfg.permissionMode,
            tool_name: hookCtx.toolCall.name,
            tool_input: effectiveArgs,
            tool_use_id: hookCtx.toolCall.id,
          },
          signal
        );
        if (preOutcome.additionalContext.length > 0) {
          preHookContextByCallId.set(hookCtx.toolCall.id, preOutcome.additionalContext);
        }
        if (preOutcome.blocked || preOutcome.permissionDecision === "deny") {
          return {
            block: true,
            reason: preOutcome.permissionDecisionReason ?? preOutcome.blockReason ?? `Tool '${hookCtx.toolCall.name}' denied by plugin PreToolUse hook.`,
          };
        }
        if (preOutcome.updatedInput) {
          effectiveArgs = preOutcome.updatedInput;
        }
        if (preOutcome.permissionDecision === "allow") {
          allowHintFromHook = true;
        }
      }

      // Evaluate product permission gate (Hook 'allow' cannot override strict mode)
      const effectiveTool = hookCtx.context.tools.find((t) => t.name === hookCtx.toolCall.name);
      const isOrdinaryAutoApprovable =
        allowHintFromHook &&
        meta.cfg.permissionMode !== "strict" &&
        effectiveTool?.riskLevel !== "high";

      if (!isOrdinaryAutoApprovable) {
        const gate = await this.permissionGate.checkToolCall(
          { ...hookCtx, args: effectiveArgs },
          {
            sessionId: meta.sessionId,
            spaceId: meta.spaceId,
            permissionMode: meta.cfg.permissionMode,
            turnId: meta.turnId,
            toolCallId: hookCtx.toolCall.id,
            workspaceRoot: meta.cwd,
            assignmentSessionId: meta.assignmentSessionId,
          },
          signal
        );
        if (gate?.block) {
          return gate;
        }
      }

      return effectiveArgs !== hookCtx.args ? { updatedArgs: effectiveArgs } : undefined;
    };

    const afterToolCall = async (
      hookCtx: AfterToolCallContext,
      signal?: AbortSignal
    ): Promise<AfterToolCallResult | undefined> => {
      const extraContexts: string[] = [...(preHookContextByCallId.get(hookCtx.toolCall.id) ?? [])];
      preHookContextByCallId.delete(hookCtx.toolCall.id);

      if (this.extensionRegistry) {
        const postOutcome = await this.extensionRegistry.runHooks(
          "PostToolUse",
          {
            session_id: meta.sessionId,
            cwd: meta.cwd,
            turn_id: meta.turnId,
            model: meta.cfg.model,
            permission_mode: meta.cfg.permissionMode,
            tool_name: hookCtx.toolCall.name,
            tool_input: hookCtx.args,
            tool_response: {
              content: hookCtx.result.content,
              details: hookCtx.result.details,
              isError: hookCtx.isError,
            },
            tool_use_id: hookCtx.toolCall.id,
          },
          signal
        );
        extraContexts.push(...postOutcome.additionalContext);
      }

      if (extraContexts.length === 0) return undefined;
      // Append hook context without replacing the original tool result
      return {
        content: [
          ...hookCtx.result.content,
          { type: "text", text: `\n[Plugin Hook Context]\n${extraContexts.join("\n")}` },
        ],
      };
    };

    return { beforeToolCall, afterToolCall };
  }

  dispatchUserTurn(input: DispatchTurnInput): DispatchTurnReceipt {
    const creds = this.configService.resolveCredentials();
    if (creds.config.mode === "contract") {
      return {
        runtimeMode: "contract",
        runtimeStatus: "contract",
        completion: Promise.resolve(),
      };
    }

    if (!creds.ready) {
      const missingReason =
        creds.missingReason ??
        `Main model credentials (${creds.config.apiKeyEnvVar}) are not configured.`;
      const guideMarkdown = [
        "**Sunny 尚未绑定可用模型线路**",
        "",
        "- 原因：" + missingReason,
        "- 推荐：启动本机 Magpie 后在设置页点击「重新探测」，或复制「Agent 自动配置指令」交给电脑端 Agent 执行 `maxmini config auto --json` 即可一键自动配好。",
      ].join("\n");

      const completion = (async () => {
        await this.outlet.onTurnStarted(input.sessionId, input.turnId);
        this.onRuntimeEvent?.("bunny.runtime.not_configured", {
          sessionId: input.sessionId,
          turnId: input.turnId,
          provider: creds.config.provider,
          model: creds.config.model,
          apiKeyEnvVar: creds.config.apiKeyEnvVar,
          missingReason,
        });
        await this.outlet.onSendToUserBoundary({
          sessionId: input.sessionId,
          turnId: input.turnId,
          toolCallId: "__runtime_setup_guide__",
          messages: [guideMarkdown],
          endTurn: true,
        });
      })();

      return {
        runtimeMode: "live-harness",
        runtimeStatus: "not_configured",
        missingReason,
        completion,
      };
    }

    const completion = this.executeLiveTurn(input, creds.config, creds.apiKey);
    return {
      runtimeMode: "live-harness",
      runtimeStatus: "running",
      completion,
    };
  }

  private async executeLiveTurn(
    input: DispatchTurnInput,
    cfg: ReturnType<AgentRuntimeConfigService["getConfig"]>,
    apiKey: string | null
  ): Promise<void> {
    const controller = new AbortController();
    this.activeControllers.set(input.sessionId, controller);

    const projector = new SendToUserDisplayProjector();
    const turnDeliverables: ArtifactRecord[] = [];
    let lastAssistantText = "";
    let terminalError: string | null = null;
    const spaceId = input.spaceId ?? null;

    await this.outlet.onTurnStarted(input.sessionId, input.turnId);
    this.onRuntimeEvent?.("bunny.turn.started", {
      sessionId: input.sessionId,
      turnId: input.turnId,
      spaceId,
      provider: cfg.provider,
      model: cfg.model,
      mode: "live-harness",
    });

    try {
      const hookContextLines: string[] = [];
      if (this.extensionRegistry) {
        if (!this.startedHookSessions.has(input.sessionId)) {
          this.startedHookSessions.add(input.sessionId);
          const startOutcome = await this.extensionRegistry.runHooks(
            "SessionStart",
            {
              session_id: input.sessionId,
              cwd: this.workspaceRoot,
              turn_id: input.turnId,
              model: cfg.model,
              permission_mode: cfg.permissionMode,
              source: "startup",
            },
            controller.signal
          );
          hookContextLines.push(...startOutcome.additionalContext);
        }

        const promptOutcome = await this.extensionRegistry.runHooks(
          "UserPromptSubmit",
          {
            session_id: input.sessionId,
            cwd: this.workspaceRoot,
            turn_id: input.turnId,
            model: cfg.model,
            permission_mode: cfg.permissionMode,
            prompt: input.text,
          },
          controller.signal
        );
        if (promptOutcome.blocked) {
          const reason = promptOutcome.blockReason ?? "Prompt blocked by plugin UserPromptSubmit hook.";
          await this.outlet.onSendToUserBoundary({
            sessionId: input.sessionId,
            turnId: input.turnId,
            toolCallId: "__hook_prompt_blocked__",
            messages: [`[Blocked by Plugin Hook] ${reason}`],
            endTurn: true,
          });
          return;
        }
        hookContextLines.push(...promptOutcome.additionalContext);
      }

      const builtinTools = createBunnyAgentTools({
        bridge: this.bridge,
        searchRegistry: this.searchRegistry,
        extensionRegistry: this.extensionRegistry,
        workspaceRoot: this.workspaceRoot,
        allowedReadRoots: this.attachmentsDir ? [this.attachmentsDir] : [],
        sessionId: input.sessionId,
        turnId: input.turnId,
        spaceId,
        onSendToUser: async (toolCallId, delivery) => {
          const added = projector.recordBoundary(toolCallId, delivery);
          if (added.length > 0) {
            await this.outlet.onSendToUserBoundary({
              sessionId: input.sessionId,
              turnId: input.turnId,
              toolCallId,
              messages: added.map((s) => s.markdown),
              quoteQuestion: delivery.quoteQuestion,
              endTurn: delivery.endTurn,
              linkedTaskIds: delivery.linkedTaskIds,
            });
          } else if (delivery.silentClose && delivery.endTurn) {
            await this.outlet.onMainTurnEnded({
              sessionId: input.sessionId,
              turnId: input.turnId,
              status: "completed",
              committedMessages: projector.getCommittedSegments(),
              turnDeliverables,
            });
          }
        },
        onDeliverableRecorded: (artifact) => {
          if (artifact.role === "deliverable") {
            turnDeliverables.push(artifact);
          }
        },
        onDelegateSubtask: async (req, signal) => this.executeDelegatedSubtask(req, cfg, apiKey, signal),
      });

      const mcpTools = this.extensionRegistry
        ? await this.extensionRegistry.getMcpAgentTools({ signal: controller.signal })
        : [];
      const builtinNames = new Set(builtinTools.map((t) => t.name));
      const tools = [...builtinTools, ...mcpTools.filter((t) => !builtinNames.has(t.name))];

      const { beforeToolCall, afterToolCall } = this.createToolHookCallbacks({
        sessionId: input.sessionId,
        turnId: input.turnId,
        spaceId,
        cwd: this.workspaceRoot,
        cfg,
      });

      let priorHistory = this.sessionHistory.get(input.sessionId);
      if (!priorHistory || priorHistory.length === 0) {
        const persisted = this.hostStore.listPersistedMessages(input.sessionId).filter((m) => m.turnId !== input.turnId);
        if (persisted.length > 0) {
          priorHistory = persisted.slice(-40).map((m): AgentMessage => (
            m.role === "user"
              ? { role: "user", content: m.markdown, timestamp: m.createdAtMs }
              : { role: "assistant", content: [{ type: "text", text: m.markdown }], provider: cfg.provider, model: cfg.model, stopReason: "stop", timestamp: m.createdAtMs }
          ));
        } else {
          priorHistory = [];
        }
      }
      const userPrompt: AgentMessage = {
        role: "user",
        content: this.buildMultimodalUserContent(input.text, input.attachments, cfg.model),
        timestamp: Date.now(),
      };

      const magpieMeta = this.magpieBridge?.getModelMetadata(cfg.model) ?? null;
      const capability = resolveModelEffortCapability(cfg.model, magpieMeta);
      const effortPref = normalizeThinkingEffortPreference(input.effort ?? cfg.effort ?? "auto");
      const prevMeta = this.sessionTurnMeta.get(input.sessionId) ?? { usedTools: false, hadError: false };
      const decision = await this.decisionService.decideTurnEffort({
        sessionId: input.sessionId,
        targetModel: cfg.model,
        preference: effortPref,
        prompt: input.text,
        attachmentCount: input.attachmentCount ?? 0,
        historyTurns: priorHistory.length,
        toolCountInContext: tools.length,
        lastTurnUsedTools: prevMeta.usedTools,
        lastTurnHadError: prevMeta.hadError,
        magpieModelInfo: magpieMeta,
      });
      this.onRuntimeEvent?.("bunny.turn.effort_decided", {
        sessionId: input.sessionId,
        turnId: input.turnId,
        mode: decision.mode,
        wantedEffort: decision.wantedEffort,
        resolvedEffort: decision.resolvedEffort,
        source: decision.source,
        decisionModel: decision.decisionModel,
        latencyMs: decision.latencyMs,
        reason: decision.reason,
      });

      const turnStartedAt = Date.now();
      let usedToolsThisTurn = false;
      const systemPrompt = this.buildCoordinatorSystemPrompt(spaceId, hookContextLines);
      const loopConfig = {
        model: {
          provider: cfg.provider,
          model: cfg.model,
          baseUrl: cfg.baseUrl,
          apiFormat: cfg.apiFormat,
          resolvedEffort: decision.resolvedEffort,
          effortCapabilityKind: capability.kind,
        },
        apiKey,
        timeoutMs: cfg.timeoutMs,
        maxTurns: cfg.maxTurns,
        toolExecution: "sequential" as const,
        beforeToolCall,
        afterToolCall,
      };

      const onEvent = (event: AgentEvent) => {
        if (event.type === "tool_execution_start") usedToolsThisTurn = true;
        this.handleAgentEvent(input.sessionId, input.turnId, event, (msg) => {
          if (msg.usage) {
            this.recordTurnUsage({
              sessionId: input.sessionId,
              spaceId,
              turnId: input.turnId,
              sourceKind: "chat",
              provider: msg.provider,
              model: msg.model,
              inputTokens: msg.usage.inputTokens,
              outputTokens: msg.usage.outputTokens,
              cacheReadTokens: msg.usage.cacheReadTokens ?? 0,
              cacheWriteTokens: msg.usage.cacheWriteTokens ?? 0,
              reasoningTokens: msg.usage.reasoningTokens ?? 0,
              latencyMs: Math.max(0, Date.now() - turnStartedAt),
              estimated: msg.usage.estimated,
            });
          }
          const txt = msg.content
            .filter((b) => b.type === "text")
            .map((b) => (b as { text: string }).text)
            .join("")
            .trim();
          if (txt) lastAssistantText = txt;
          if (msg.stopReason === "error" && msg.errorMessage) {
            terminalError = msg.errorMessage;
          }
        });
      };

            const hasSessionOverride = Boolean(this.modelCatalog?.getSessionModelOverride(input.sessionId));
      const catalogCandidates = this.modelCatalog
        ? this.modelCatalog.resolveExecutionCandidates(input.sessionId, "primary")
        : [];
      const useCatalog =
        hasSessionOverride ||
        (catalogCandidates.length > 0 &&
          (catalogCandidates[0]!.groupId !== null ||
            (catalogCandidates[0]!.model === cfg.model && (!cfg.baseUrl || catalogCandidates[0]!.baseUrl === cfg.baseUrl))));
      const candidates = useCatalog
        ? catalogCandidates
        : [{ ref: cfg.model, providerId: cfg.provider, provider: cfg.provider, apiFormat: cfg.apiFormat, model: cfg.model, baseUrl: cfg.baseUrl, apiKey, groupId: null, sinkOnRateLimit: true }];
      const effectiveCandidates = candidates.length > 0
        ? candidates
        : [{ ref: cfg.model, providerId: cfg.provider, provider: cfg.provider, apiFormat: cfg.apiFormat, model: cfg.model, baseUrl: cfg.baseUrl, apiKey, groupId: null, sinkOnRateLimit: true }];

      let newMessages: AgentMessage[] = [];
      for (let ci = 0; ci < effectiveCandidates.length; ci += 1) {
        const cand = effectiveCandidates[ci]!;
        terminalError = null;
        const attemptConfig = {
          ...loopConfig,
          model: {
            ...loopConfig.model,
            provider: cand.provider,
            model: cand.model,
            baseUrl: cand.baseUrl,
            apiFormat: cand.apiFormat,
          },
          apiKey: cand.apiKey ?? apiKey,
        };
        newMessages = await runAgentLoop(
          [userPrompt],
          { systemPrompt, messages: priorHistory, tools },
          attemptConfig,
          onEvent,
          this.streamFn,
          controller.signal
        );
        const isRetryableFailover =
          Boolean(terminalError) &&
          !lastAssistantText &&
          !usedToolsThisTurn &&
          /(?:429|502|503|504|rate[_\s-]?limit|quota|overloaded|timeout)/i.test(String(terminalError));
        if (isRetryableFailover && ci + 1 < effectiveCandidates.length) {
          if (cand.sinkOnRateLimit) {
            this.modelCatalog?.markMemberCooldown(cand.ref, cand.groupId);
          }
          const nextCand = effectiveCandidates[ci + 1]!;
          this.onRuntimeEvent?.("bunny.turn.failover_notice", {
            sessionId: input.sessionId,
            turnId: input.turnId,
            fromRef: cand.ref,
            toRef: nextCand.ref,
            groupId: cand.groupId,
            reason: terminalError,
          });
          continue;
        }
        break;
      }

      // Stop Hook (only on normal completion, with one-shot stop_hook_active guard)
      if (this.extensionRegistry && !controller.signal.aborted && !terminalError) {
        const stopOutcome = await this.extensionRegistry.runHooks(
          "Stop",
          {
            session_id: input.sessionId,
            cwd: this.workspaceRoot,
            turn_id: input.turnId,
            model: cfg.model,
            permission_mode: cfg.permissionMode,
            stop_hook_active: false,
            last_assistant_message: lastAssistantText,
          },
          controller.signal
        );
        if (stopOutcome.blocked && stopOutcome.blockReason) {
          const followUp: AgentMessage = {
            role: "user",
            content: `[Stop Hook Continuation Required] ${stopOutcome.blockReason}`,
            timestamp: Date.now(),
          };
          const extraMessages = await runAgentLoop(
            [followUp],
            { systemPrompt, messages: [...priorHistory, ...newMessages], tools },
            { ...loopConfig, maxTurns: Math.min(cfg.maxTurns, 4) },
            onEvent,
            this.streamFn,
            controller.signal
          );
          newMessages = [...newMessages, ...extraMessages];
        }
      }

      this.sessionHistory.set(input.sessionId, trimSessionHistoryToTurnBoundary([...priorHistory, ...newMessages], 60));
      this.sessionTurnMeta.set(input.sessionId, { usedTools: usedToolsThisTurn, hadError: Boolean(terminalError) });
    } catch (err) {
      terminalError = err instanceof Error ? err.message : String(err);
    } finally {
      if (this.activeControllers.get(input.sessionId) === controller) {
        this.activeControllers.delete(input.sessionId);
      }
      const committed = projector.getCommittedSegments();
      const plainTextEndingFollowUp =
        !projector.hasDeliveredMessages() && !projector.wasClosedByEndTurn() && lastAssistantText
          ? lastAssistantText
          : null;

      const finalToPersist = committed.map((s) => s.markdown).join("\n\n") || plainTextEndingFollowUp || "";
      if (finalToPersist.trim()) {
        this.hostStore.savePersistedMessage({
          id: `msg_asst_${input.turnId}`,
          sessionId: input.sessionId,
          turnId: input.turnId,
          role: "assistant",
          stewardName: "Sunny",
          markdown: finalToPersist,
          createdAtMs: Date.now(),
        });
      }
      await this.outlet.onMainTurnEnded({
        sessionId: input.sessionId,
        turnId: input.turnId,
        status: controller.signal.aborted ? "cancelled" : terminalError ? "failed" : "completed",
        committedMessages: committed,
        plainTextEndingFollowUp,
        terminalError,
        turnDeliverables,
      });

      this.onRuntimeEvent?.("bunny.turn.ended", {
        sessionId: input.sessionId,
        turnId: input.turnId,
        spaceId,
        deliveredSegments: committed.length,
        deliverableCount: turnDeliverables.length,
        error: terminalError,
      });
    }
  }

  private async executeDelegatedSubtask(
    req: DelegateSubtaskRequest,
    cfg: ReturnType<AgentRuntimeConfigService["getConfig"]>,
    apiKey: string | null,
    parentSignal?: AbortSignal
  ): Promise<DelegateSubtaskResult> {
    const subSessionId = `mvs_sub_${crypto.randomUUID().slice(0, 8)}`;
    const subTurnId = `turn_${crypto.randomUUID().slice(0, 8)}`;
    const subController = new AbortController();
    this.activeControllers.set(subSessionId, subController);
    const onParentAbort = () => subController.abort();
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });

    const deliverables: ArtifactRecord[] = [];
    let verdictText = "";
    let finalState: DelegateSubtaskResult["state"] = "completed";
    const subWorkspace = req.workspaceDir ?? this.workspaceRoot;
    const agentType = req.agentType?.trim() || undefined;

    // Resolve Plugin V1 Subagent if agentType was requested
    let pluginSubagent: LoadedPluginSubagent | null = null;
    if (agentType) {
      pluginSubagent = this.extensionRegistry?.getEnabledSubagent(agentType) ?? null;
      if (!pluginSubagent) {
        this.activeControllers.delete(subSessionId);
        parentSignal?.removeEventListener("abort", onParentAbort);
        return {
          sessionId: subSessionId,
          state: "failed",
          verdict: `Plugin subagent '${agentType}' is not registered or is currently disabled.`,
          deliverables: [],
        };
      }
    }

    const assignmentTitle = pluginSubagent?.summary.displayName
      ? `[${pluginSubagent.summary.displayName}] ${req.title}`
      : req.title;

    this.bridge.upsertAssignment({
      sessionId: subSessionId,
      assignerSessionId: this.bridge.mainSessionId,
      spaceId: req.spaceId,
      title: assignmentTitle,
      state: "running",
      model: pluginSubagent?.summary.model ?? cfg.model,
      workspaceDir: subWorkspace,
    });

    try {
      const hookContextLines: string[] = [];
      if (this.extensionRegistry) {
        const subStart = await this.extensionRegistry.runHooks(
          "SubagentStart",
          {
            session_id: subSessionId,
            cwd: subWorkspace,
            turn_id: subTurnId,
            model: cfg.model,
            permission_mode: cfg.permissionMode,
            agent_id: subSessionId,
            agent_type: agentType ?? "default",
          },
          subController.signal
        );
        hookContextLines.push(...subStart.additionalContext);
      }

      const nativeSubTools = createBunnyAgentTools({
        bridge: this.bridge,
        searchRegistry: this.searchRegistry,
        extensionRegistry: this.extensionRegistry,
        workspaceRoot: subWorkspace,
        sessionId: subSessionId,
        turnId: subTurnId,
        spaceId: req.spaceId,
        isSubtask: true,
        onDeliverableRecorded: (artifact) => {
          if (artifact.role === "deliverable") deliverables.push(artifact);
        },
      });

      let mcpSubTools: AgentTool[] = [];
      if (this.extensionRegistry) {
        const allowServers = pluginSubagent?.summary.mcpServers;
        if (allowServers === undefined || allowServers.length > 0) {
          mcpSubTools = await this.extensionRegistry.getMcpAgentTools({
            allowServers,
            disallowedTools: pluginSubagent?.summary.disallowedTools,
            signal: subController.signal,
          });
        }
      }

      const subTools = pluginSubagent
        ? filterToolsForSubagent(nativeSubTools, mcpSubTools, pluginSubagent)
        : [...nativeSubTools, ...mcpSubTools.filter((t) => !nativeSubTools.some((n) => n.name === t.name))];

      const preloadedSkills: string[] = [];
      if (pluginSubagent?.summary.skills && this.extensionRegistry) {
        for (const skName of pluginSubagent.summary.skills) {
          const samePlugin = this.extensionRegistry.loadEnabledSkillForAgent(`${pluginSubagent.summary.pluginName}:${skName}`);
          const resolved = samePlugin.ok ? samePlugin : this.extensionRegistry.loadEnabledSkillForAgent(skName);
          if (resolved.ok && resolved.skill) {
            preloadedSkills.push(`## Preloaded Skill: ${resolved.skill.id}\n${resolved.skill.body}`);
          }
        }
      }

      const systemPromptParts: string[] = pluginSubagent
        ? [
            pluginSubagent.promptBody,
            `Assigned Task: "${req.title}" (agent_type=${pluginSubagent.summary.id}, workspace=${subWorkspace}). Record deliverables with record_deliverable when creating files, and return a clear final summary.`,
          ]
        : [
            `You are a delegated Maxmini worker executing assignment "${req.title}" under workspace ${subWorkspace}. Complete the task concisely, record deliverables with record_deliverable when creating files, and return a clear final summary.`,
          ];
      if (preloadedSkills.length > 0) {
        systemPromptParts.push(preloadedSkills.join("\n\n"));
      }
      if (hookContextLines.length > 0) {
        systemPromptParts.push(`Plugin Hook Context:\n${hookContextLines.join("\n\n")}`);
      }

      const { beforeToolCall, afterToolCall } = this.createToolHookCallbacks({
        sessionId: subSessionId,
        turnId: subTurnId,
        spaceId: req.spaceId,
        cwd: subWorkspace,
        cfg,
        assignmentSessionId: subSessionId,
      });

      await runAgentLoop(
        [{ role: "user", content: req.objective, timestamp: Date.now() }],
        {
          systemPrompt: systemPromptParts.join("\n\n"),
          messages: [],
          tools: subTools,
        },
        {
          model: {
            provider: cfg.provider,
            model: cfg.model,
            baseUrl: cfg.baseUrl,
            apiFormat: cfg.apiFormat,
          },
          apiKey,
          timeoutMs: cfg.timeoutMs,
          maxTurns: Math.min(cfg.maxTurns, 8),
          toolExecution: "sequential",
          beforeToolCall,
          afterToolCall,
        },
        (event) => {
          if (event.type === "turn_end") {
            const txt = event.message.content
              .filter((b) => b.type === "text")
              .map((b) => (b as { text: string }).text)
              .join("")
              .trim();
            if (txt) verdictText = txt;
            if (event.message.stopReason === "error") {
              finalState = "failed";
              verdictText = event.message.errorMessage || "Subtask failed";
            } else if (event.message.stopReason === "aborted") {
              finalState = "stopped";
              verdictText = "Subtask stopped";
            }
          }
        },
        this.streamFn,
        subController.signal
      );

      if (this.extensionRegistry && finalState === "completed" && !subController.signal.aborted) {
        await this.extensionRegistry.runHooks(
          "SubagentStop",
          {
            session_id: subSessionId,
            cwd: subWorkspace,
            turn_id: subTurnId,
            model: cfg.model,
            permission_mode: cfg.permissionMode,
            agent_id: subSessionId,
            agent_type: agentType ?? "default",
            stop_hook_active: false,
            last_assistant_message: verdictText,
          },
          subController.signal
        );
      }
    } catch (err) {
      finalState = subController.signal.aborted ? "stopped" : "failed";
      verdictText = err instanceof Error ? err.message : String(err);
    } finally {
      parentSignal?.removeEventListener("abort", onParentAbort);
      this.activeControllers.delete(subSessionId);
    }

    if (subController.signal.aborted) {
      finalState = "stopped";
    }

    const updatedAssignment = this.bridge.upsertAssignment({
      sessionId: subSessionId,
      assignerSessionId: this.bridge.mainSessionId,
      spaceId: req.spaceId,
      title: assignmentTitle,
      state: finalState,
      model: pluginSubagent?.summary.model ?? cfg.model,
      workspaceDir: subWorkspace,
      verdict: verdictText.slice(0, 500) || (finalState === "completed" ? "Completed" : finalState),
    });

    if (req.spaceId) {
      try {
        const ctx = this.bridge.readSpaceContext(req.spaceId);
        const space = this.bridge.listSpaces().find((s) => s.id === req.spaceId);
        const summaryLine = `[${updatedAssignment.state}] ${assignmentTitle}: ${(verdictText || "Finished").replace(/\s+/g, " ").slice(0, 180)}`;
        const updatedMarkdown = updateSpaceContextLatestProgress(
          ctx.content,
          space?.name ?? req.spaceId,
          summaryLine
        );
        this.bridge.writeSpaceContext(req.spaceId, updatedMarkdown, ctx.revision);
      } catch {
        // Ignore optimistic conflict if concurrently edited
      }
    }

    return {
      sessionId: subSessionId,
      state: finalState,
      verdict: updatedAssignment.verdict ?? "",
      deliverables,
    };
  }

  private handleAgentEvent(
    sessionId: string,
    turnId: string,
    event: AgentEvent,
    onAssistantTurnEnd: (msg: AssistantMessage) => void
  ): void {
    if (event.type === "message_update") {
      if (event.assistantMessageEvent.type === "text_delta" && event.assistantMessageEvent.delta) {
        this.onMessageDelta?.(sessionId, turnId, event.assistantMessageEvent.delta);
      } else if (event.assistantMessageEvent.type === "thinking_delta" && event.assistantMessageEvent.delta) {
        this.onRuntimeEvent?.("bunny.turn.thinking_delta", {
          sessionId,
          turnId,
          delta: event.assistantMessageEvent.delta,
        });
      }
    } else if (event.type === "tool_execution_start") {
      this.onRuntimeEvent?.("bunny.turn.tool_progress", {
        sessionId,
        turnId,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        phase: "start",
        summary: summarizeToolProgress(event.toolName),
      });
      this.onRuntimeEvent?.("bunny.tool.start", {
        sessionId,
        turnId,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
      });
    } else if (event.type === "tool_execution_end") {
      this.onRuntimeEvent?.("bunny.tool.end", {
        sessionId,
        turnId,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        isError: event.isError,
      });
    } else if (event.type === "turn_end") {
      onAssistantTurnEnd(event.message);
    }
  }

  dispose(): void {
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort();
    }
    this.activeControllers.clear();
    this.permissionGate.dispose();
  }
}
