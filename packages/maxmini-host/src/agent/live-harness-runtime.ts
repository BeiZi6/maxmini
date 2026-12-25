/**
 * LiveBunnyHarnessRuntime: connects Maxmini Host directly to the vendored MiniMax-AI/minimax-code
 * pi-agent multi-turn Harness + Bunny coordinator + pluggable WebSearch + MaxminiRealtimeOutlet.
 *
 * Default mode is "live" (never fakes AI responses with echo).
 * "contract" mode is retained strictly for pure DB/protocol unit tests.
 */

import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import {
  MAXMINI_STEWARD_NAME,
  type AgentRuntimeConfigView,
  type ArtifactRecord,
} from "../../../../protocol/types.js";
import type { MaxminiHostStore } from "../db/host-store.js";
import type { MaxminiRealtimeOutlet } from "../realtime-outlet.js";
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";
import type { SearchPluginRegistry } from "../search/search-registry.js";
import {
  runAgentLoop,
  SendToUserDisplayProjector,
  type AgentEvent,
  type AgentMessage,
  type AssistantMessage,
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
  workspaceRoot: string;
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
}

export interface DispatchTurnReceipt {
  runtimeMode: "live-harness" | "contract";
  runtimeStatus: "running" | "not_configured" | "contract";
  missingReason?: string;
  completion: Promise<void>;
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
  // Prefer the earliest clean user-turn boundary inside the target window
  for (let i = minStart; i < messages.length; i += 1) {
    if (messages[i]!.role === "user") {
      return messages.slice(i);
    }
  }
  // If a single long turn exceeds maxMessages, step back to its starting user turn
  // instead of slicing mid-turn and breaking toolCall/toolResult pairing.
  for (let i = minStart - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === "user") {
      return messages.slice(i);
    }
  }
  return [...messages];
}

/**
 * Update only the `## Latest Progress` (or `## 最新进展`) section in a Space's context.md
 * while preserving every other existing section (Conventions, Decisions, Progress,
 * Open Questions, Suggested Next Steps, Next Steps, etc.) intact.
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

  // No existing Latest Progress section: insert cleanly before the first `## ` heading (preserving preamble + all sections)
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

export class LiveBunnyHarnessRuntime extends EventEmitter {
  readonly configService: AgentRuntimeConfigService;
  private readonly bridge: LocalBunnyRuntimeBridge;
  private readonly outlet: MaxminiRealtimeOutlet;
  private readonly searchRegistry: SearchPluginRegistry;
  private readonly workspaceRoot: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly streamFn: StreamFn;
  private readonly permissionGate: AgentPermissionGate;
  private readonly onMessageDelta?: (sessionId: string, turnId: string, delta: string) => void;
  private readonly onRuntimeEvent?: (type: string, payload: Record<string, unknown>) => void;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly sessionHistory = new Map<string, AgentMessage[]>();

  constructor(options: LiveHarnessRuntimeOptions) {
    super();
    this.bridge = options.bridge;
    this.outlet = options.outlet;
    this.searchRegistry = options.searchRegistry;
    this.workspaceRoot = options.workspaceRoot;
    this.fetchImpl = options.fetchImpl;
    this.streamFn = options.streamFn ?? createMultiProviderStreamFn({ fetchImpl: options.fetchImpl });
    this.configService = new AgentRuntimeConfigService({
      hostStore: options.hostStore,
      env: options.env,
      defaultMode: options.defaultMode ?? "live",
    });
    this.permissionGate = new AgentPermissionGate(this.bridge);
    this.onMessageDelta = options.onMessageDelta;
    this.onRuntimeEvent = options.onRuntimeEvent;
  }

  listRegisteredToolNames(): string[] {
    return createBunnyAgentTools({
      bridge: this.bridge,
      searchRegistry: this.searchRegistry,
      workspaceRoot: this.workspaceRoot,
      sessionId: this.bridge.mainSessionId,
      turnId: "introspect",
      spaceId: null,
      onDelegateSubtask: async () => ({ sessionId: "", state: "completed", verdict: "", deliverables: [] }),
    }).map((t) => t.name);
  }

  getConfigView(): AgentRuntimeConfigView {
    return this.configService.getConfigView(this.listRegisteredToolNames());
  }

  updateConfig(patch: Record<string, unknown>): AgentRuntimeConfigView {
    return this.configService.updateConfig(patch, this.listRegisteredToolNames());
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

  abortSession(sessionId: string): boolean {
    const ctrl = this.activeControllers.get(sessionId);
    if (!ctrl) return false;
    ctrl.abort();
    this.activeControllers.delete(sessionId);
    return true;
  }

  private buildCoordinatorSystemPrompt(spaceId: string | null): string {
    const spaces = this.bridge.listSpaces();
    const activeSpace = spaceId ? spaces.find((s) => s.id === spaceId) : spaces[0];
    const workingState = this.bridge.listWorkingState();
    const assignments = this.bridge.listAssignments(activeSpace ? { spaceId: activeSpace.id } : undefined).slice(0, 8);
    const searchStatus = this.searchRegistry.getConfigView();

    const parts: string[] = [
      `You are ${MAXMINI_STEWARD_NAME} (internal coordinator agent: ${this.bridge.internalAgentName}), powered by the MiniMax Code open-source Agent Harness inside Maxmini Host.`,
      "Use send_to_user to communicate progress updates and final responses cleanly to the user in real time (set end_turn=true when finished), or reply directly in concise Markdown.",
      "Use web_search (powered by Maxmini's pluggable local MCP/pi-style SearchPluginRegistry) and web_fetch when external web verification is needed.",
      "Use delegate_assignment when a bounded sub-task should run and appear in the Workbench 'My items' hierarchy.",
      `Workspace root: ${this.workspaceRoot}`,
      `Available search plugins: ${searchStatus.availablePlugins.join(", ") || "none configured yet"}`,
    ];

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

    return parts.join("\n\n");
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
        "**Sunny Live Harness 尚未配置主模型密钥**（当前线路：" + creds.config.provider + " / " + creds.config.model + "）。",
        "",
        "- 原因：" + missingReason,
        "- 命令行配置示例：maxmini config set runtime.provider openai-compatible / runtime.model <model> / runtime.apiKeyEnvVar " + creds.config.apiKeyEnvVar,
        "- 或通过 PUT /api/v1/runtime/config 与动态能力面板完成配置，并在环境变量中注入 " + creds.config.apiKeyEnvVar + " 后即可真机实聊。",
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
      const tools = createBunnyAgentTools({
        bridge: this.bridge,
        searchRegistry: this.searchRegistry,
        workspaceRoot: this.workspaceRoot,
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

      const priorHistory = this.sessionHistory.get(input.sessionId) ?? [];
      const userPrompt: AgentMessage = {
        role: "user",
        content: input.text,
        timestamp: Date.now(),
      };

      const newMessages = await runAgentLoop(
        [userPrompt],
        {
          systemPrompt: this.buildCoordinatorSystemPrompt(spaceId),
          messages: priorHistory,
          tools,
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
          maxTurns: cfg.maxTurns,
          toolExecution: "sequential",
          beforeToolCall: async (hookCtx, signal) =>
            this.permissionGate.checkToolCall(
              hookCtx,
              {
                sessionId: input.sessionId,
                spaceId,
                permissionMode: cfg.permissionMode,
              },
              signal
            ),
        },
        (event) => this.handleAgentEvent(input.sessionId, input.turnId, event, (msg) => {
          const txt = msg.content
            .filter((b) => b.type === "text")
            .map((b) => (b as { text: string }).text)
            .join("")
            .trim();
          if (txt) lastAssistantText = txt;
          if (msg.stopReason === "error" && msg.errorMessage) {
            terminalError = msg.errorMessage;
          }
        }),
        this.streamFn,
        controller.signal
      );

      this.sessionHistory.set(input.sessionId, trimSessionHistoryToTurnBoundary([...priorHistory, ...newMessages], 60));
    } catch (err) {
      terminalError = err instanceof Error ? err.message : String(err);
    } finally {
      this.activeControllers.delete(input.sessionId);
      const committed = projector.getCommittedSegments();
      const plainTextEndingFollowUp =
        !projector.hasDeliveredMessages() && !projector.wasClosedByEndTurn() && lastAssistantText
          ? lastAssistantText
          : null;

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

    this.bridge.upsertAssignment({
      sessionId: subSessionId,
      assignerSessionId: this.bridge.mainSessionId,
      spaceId: req.spaceId,
      title: req.title,
      state: "running",
      model: cfg.model,
      workspaceDir: req.workspaceDir ?? this.workspaceRoot,
    });

    try {
      const subTools = createBunnyAgentTools({
        bridge: this.bridge,
        searchRegistry: this.searchRegistry,
        workspaceRoot: req.workspaceDir ?? this.workspaceRoot,
        sessionId: subSessionId,
        turnId: subTurnId,
        spaceId: req.spaceId,
        isSubtask: true,
        onDeliverableRecorded: (artifact) => {
          if (artifact.role === "deliverable") deliverables.push(artifact);
        },
      });

      await runAgentLoop(
        [{ role: "user", content: req.objective, timestamp: Date.now() }],
        {
          systemPrompt: `You are a delegated Maxmini worker executing assignment "${req.title}" under workspace ${req.workspaceDir ?? this.workspaceRoot}. Complete the task concisely, record deliverables with record_deliverable when creating files, and return a clear final summary.`,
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
          beforeToolCall: async (hookCtx, signal) =>
            this.permissionGate.checkToolCall(
              hookCtx,
              {
                sessionId: subSessionId,
                spaceId: req.spaceId,
                permissionMode: cfg.permissionMode,
                assignmentSessionId: subSessionId,
              },
              signal
            ),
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
      title: req.title,
      state: finalState,
      model: cfg.model,
      workspaceDir: req.workspaceDir ?? this.workspaceRoot,
      verdict: verdictText.slice(0, 500) || (finalState === "completed" ? "Completed" : finalState),
    });

    // Sync Space context.md Latest Progress in-place while preserving all other sections
    if (req.spaceId) {
      try {
        const ctx = this.bridge.readSpaceContext(req.spaceId);
        const space = this.bridge.listSpaces().find((s) => s.id === req.spaceId);
        const summaryLine = `[${updatedAssignment.state}] ${req.title}: ${(verdictText || "Finished").replace(/\s+/g, " ").slice(0, 180)}`;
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
      }
    } else if (event.type === "tool_execution_start") {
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
