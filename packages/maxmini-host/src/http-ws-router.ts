/**
 * Maxmini Host HTTP REST + WebSocket Router (bound strictly to 127.0.0.1 by default).
 * Exposes:
 *   - Direct Sunny / Bunny APIs (`/api/v1/bunny/*`)
 *   - Native mobile route mapping (`/api/v1/host/routes`, files, terminal stub)
 *   - Unified incremental event stream (`WS /ws/bunny/events?afterSeq=` with 4,096 ring buffer)
 *   - Screen control contract proxy (`WS /ws/screen` with `epochId` geometry guard & `InputAckLane`)
 */

import { exec as cpExec } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execAsync = promisify(cpExec);
import { WebSocketServer, WebSocket } from "ws";
import {
  MAXMINI_BONJOUR_SERVICE_TYPE,
  MAXMINI_HOST_VERSION,
  MAXMINI_MIN_CLIENT_PROTOCOL_VERSION,
  MAXMINI_PROTOCOL_VERSION,
  MAXMINI_STEWARD_NAME,
  type AskQuestionnaireReplyAnswer,
  type AssignmentState,
  type BunnyEventFrame,
  type ChatSessionSummary,
  type HostTerminalExecResult,
  type MessageAttachmentRecord,
  type PermissionDecision,
  type ReleaseTracksInfo,
  type ScreenInputAckFrame,
  type ScreenStatusFrame,
  type FullUsageDashboardResponse,
  type ModelCapabilityOverride,
  type ModelProviderUpsertInput,
  type ModelRoutingGroup,
  type RoleModelBindings,
  type ThinkingEffortPreference,
  type UsageSummaryResponse,
  type WorkingStateKind,
} from "../../../protocol/types.js";
import { DecisionConfigError } from "./agent/decision-model-service.js";
import { LiveBunnyHarnessRuntime } from "./agent/live-harness-runtime.js";
import { AgentRuntimeConfigError } from "./agent/runtime-config.js";
import { BunnyOrchestrator } from "./bunny/bunny-orchestrator.js";
import { ControlError } from './runtime/session-controls.js';
import { governanceInput, ids, permissionVersions, replyOwner, reviewIdentity } from "./governance/http-input.js";
import { ArtifactCatalogError } from "./governance/space-context.js";
import type { BackgroundSubagentManager } from "./runtime/background-subagent.js";
import { prepareCronJob, type CronSchedulerService } from "./runtime/cron-scheduler.js";
import type { WorktreeExecutionService } from "./runtime/worktree-service.js";
import { MagpieBridgeService, type MagpieBindResult } from "./magpie/magpie-bridge.js";
import { ModelCatalogService, ModelCatalogValidationError } from "./models/model-catalog-service.js";
import { AGENT_SETUP_PROMPT_VERSION, getAgentSetupPrompt, mintPairingBundle, runDoctor } from "./cli-commands.js";
import type { MaxminiHostStore } from "./db/host-store.js";
import { DynamicModuleError, DynamicModuleRegistry } from "./dynamic-modules.js";
import {
  ExtensionNotFoundError,
  ExtensionRegistry,
  ExtensionValidationError,
} from "./extensions/extension-registry.js";
import { detectLanIpv4Addresses } from "./lan-discovery.js";
import { normalizeShortCode } from "./qr-ascii.js";
import type { MaxminiRealtimeOutlet, OutboundChannelAdapter, OutboundMessageEnvelope } from "./realtime-outlet.js";
import { LocalBunnyRuntimeBridge, SpaceContextConflictError } from "./runtime-bridge.js";
import type { MaxminiRelayAgent } from "./relay-agent.js";
import type { ScreenSupervisor } from "./screen-supervisor.js";
import { SearchPluginRegistry } from "./search/search-registry.js";
import { SearchConfigValidationError } from "./search/types.js";
import {
  UtilityConfigValidationError,
  UtilityFeatureDisabledError,
  UtilityModelService,
} from "./utility-model-service.js";
import { WorkbenchProjector } from "./workbench-projector.js";

export const HOST_CAPABILITIES: readonly string[] = [
  "sunny.direct",
  "workbench.hierarchy",
  "agent.live_harness",
  "agent.thread_goal",
  "agent.thread_goal.resources.v1",
  "agent.bunny_coordinator",
  "search.pluggable_pi",
  "search.mcp_bridge",
  "search.web_fetch_ssrf_guard",
  "extensions.skills_v1",
  "extensions.plugins_v1",
  "extensions.plugin_mcp",
  "extensions.plugin_subagents",
  "extensions.plugin_hooks",
  "utility.models",
  "pairing.qr",
  "pairing.short_code",
  "pairing.lan_discovery",
  "agent.setup_prompt",
  "dynamic.modules.v1",
  "protocol.forward_compat",
  "relay.dual_e2e",
  "relay.plain_direct",
  "devices.whitelist_revoke",
  "im.wechat_fallback",
  "screen.remote_desktop",
  "screen.single_window",
  "screen.privacy_curtain",
  "magpie.auto_bridge",
  "usage.t3_ledger",
  "agent.effort_auto",
  "agent.decision_model",
  "terminal.exec_v1",
];

const RING_BUFFER_CAPACITY = 4096;

export interface MaxminiHostServerOptions {
  host?: string;
  port?: number;
  hostName?: string;
  dataDir?: string;
  bridge: LocalBunnyRuntimeBridge;
  hostStore: MaxminiHostStore;
  projector: WorkbenchProjector;
  outlet: MaxminiRealtimeOutlet;
  utilityModel?: UtilityModelService;
  searchRegistry?: SearchPluginRegistry;
  extensionRegistry?: ExtensionRegistry;
  minimaxHomeDir?: string;
  compatSkillDirs?: string[];
  agentRuntime?: LiveBunnyHarnessRuntime;
  magpieBridge?: MagpieBridgeService;
  modelCatalog?: ModelCatalogService;
  orchestrator?: BunnyOrchestrator;
  worktreeService?: WorktreeExecutionService;
  subagentManager?: BackgroundSubagentManager;
  cronScheduler?: CronSchedulerService;
  allowMagpieDefaultPortProbe?: boolean;
  runtimeMode?: "live" | "contract";
  env?: Record<string, string | undefined>;
  allowLoopbackFetchForTests?: boolean;
  dynamicModules?: DynamicModuleRegistry;
  screenSupervisor?: ScreenSupervisor;
  relayAgent?: MaxminiRelayAgent;
  ownScreenSupervisor?: boolean;
  workspaceRoot?: string;
  protocolVersion?: number;
  minClientProtocolVersion?: number;
  hostVersion?: string;
  /** Optional 32-byte loopback-only token authorizing POST /internal/shutdown from the desktop shell. */
  internalShutdownToken?: string;
  /** Callback invoked after POST /internal/shutdown authenticates and responds 200. */
  onShutdownRequested?: () => void | Promise<void>;
}

function withinRoots(file: string, roots: string[]): boolean {
  const inside = (base: string, target: string) => {
    const rel = path.relative(base, target);
    return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  return roots.some(root => {
    if (!inside(root, file)) return false;
    if (!fs.existsSync(file)) return true;
    return fs.existsSync(root) && inside(fs.realpathSync(root), fs.realpathSync(file));
  });
}

export class MaxminiHostServer {
  readonly bridge: LocalBunnyRuntimeBridge;
  readonly hostStore: MaxminiHostStore;
  readonly projector: WorkbenchProjector;
  readonly outlet: MaxminiRealtimeOutlet;
  readonly utilityModel: UtilityModelService;
  readonly searchRegistry: SearchPluginRegistry;
  readonly extensionRegistry: ExtensionRegistry;
  readonly magpieBridge: MagpieBridgeService;
  readonly modelCatalog: ModelCatalogService;
  readonly orchestrator: BunnyOrchestrator;
  readonly worktreeService?: WorktreeExecutionService;
  readonly subagentManager?: BackgroundSubagentManager;
  readonly cronScheduler?: CronSchedulerService;
  readonly serverEpoch: string = `ep_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`;
  readonly agentRuntime: LiveBunnyHarnessRuntime;
  readonly dynamicModules: DynamicModuleRegistry;

  private readonly hostBind: string;
  private readonly portBind: number;
  private readonly hostName: string;
  private readonly dataDir?: string;
  private readonly workspaceRoot: string;
  private readonly protocolVersion: number;
  private readonly minClientProtocolVersion: number;
  private readonly hostVersion: string;
  private actualListenPort: number | null = null;
  private readonly server: http.Server;
  private readonly eventsWss: WebSocketServer;
  private readonly screenWss: WebSocketServer;
  private readonly screenSupervisor?: ScreenSupervisor;
  private relayAgent?: MaxminiRelayAgent;
  private readonly ownScreenSupervisor: boolean;
  private readonly upstreamScreenSockets = new Set<WebSocket>();
  private readonly internalShutdownToken?: string;
  private readonly onShutdownRequested?: () => void | Promise<void>;
  private shutdownScheduled = false;

  private seq = 0;
  private readonly ringBuffer: BunnyEventFrame[] = [];
  private screenEpochId = 1;
  private screenStatus: ScreenStatusFrame = {
    type: "status",
    epochId: 1,
    target: { kind: "display", id: 0, appName: "Desktop", title: "Primary Display" },
    sourceSize: { w: 1920, h: 1080, scale: 1.0 },
    secureDesktop: false,
    cursorHiddenInStream: true,
    codecs: ["video/H265", "video/H264", "image/jpeg"],
  };

  constructor(options: MaxminiHostServerOptions) {
    this.hostBind = options.host ?? "127.0.0.1";
    this.portBind = options.port ?? 0;
    this.bridge = options.bridge;
    this.hostStore = options.hostStore;
    this.projector = options.projector;
    this.outlet = options.outlet;
    this.hostName = options.hostName ?? os.hostname();
    this.dataDir = options.dataDir;
    this.protocolVersion = options.protocolVersion ?? MAXMINI_PROTOCOL_VERSION;
    this.minClientProtocolVersion = options.minClientProtocolVersion ?? MAXMINI_MIN_CLIENT_PROTOCOL_VERSION;
    this.hostVersion = options.hostVersion ?? MAXMINI_HOST_VERSION;
    this.utilityModel =
      options.utilityModel ??
      new UtilityModelService({
        hostStore: options.hostStore,
        env: options.env,
        onUsageRecorded: (sessionId) => {
          this.publishEvent("bunny.usage.updated", { sessionId, sourceKind: "utility" });
        },
      });
    this.screenSupervisor = options.screenSupervisor;
    this.relayAgent = options.relayAgent;
    this.ownScreenSupervisor = Boolean(options.ownScreenSupervisor);
    this.internalShutdownToken = options.internalShutdownToken?.trim() || undefined;
    this.onShutdownRequested = options.onShutdownRequested;
    this.workspaceRoot = options.workspaceRoot ?? process.cwd();
    this.searchRegistry =
      options.searchRegistry ??
      new SearchPluginRegistry({
        hostStore: this.hostStore,
        dataDir: this.dataDir,
        env: options.env,
        allowLoopbackFetchForTests: options.allowLoopbackFetchForTests,
      });
    this.extensionRegistry =
      options.extensionRegistry ??
      new ExtensionRegistry({
        hostStore: this.hostStore,
        dataDir: this.dataDir ?? path.dirname(this.hostStore.dbPath),
        workspaceRoot: this.workspaceRoot,
        minimaxHomeDir: options.minimaxHomeDir,
        compatSkillDirs: options.compatSkillDirs,
        env: options.env,
      });
    this.magpieBridge =
      options.magpieBridge ??
      new MagpieBridgeService({
        env: options.env,
        allowDefaultPortProbe: options.allowMagpieDefaultPortProbe ?? false,
      });
    this.worktreeService = options.worktreeService;
    this.subagentManager = options.subagentManager;
    this.cronScheduler = options.cronScheduler;
    this.orchestrator = options.orchestrator ?? new BunnyOrchestrator({
      bridge: this.bridge,
      hostStore: this.hostStore,
      onEvent: (type, payload) => this.publishEvent(type, payload),
    });
    this.agentRuntime =
      options.agentRuntime ??
      new LiveBunnyHarnessRuntime({
        bridge: this.bridge,
        hostStore: this.hostStore,
        outlet: this.outlet,
        searchRegistry: this.searchRegistry,
        extensionRegistry: this.extensionRegistry,
        magpieBridge: this.magpieBridge,
        subagentManager: this.subagentManager,
        worktreeService: this.worktreeService,
        workspaceRoot: this.workspaceRoot,
        attachmentsDir: path.join(this.dataDir ?? path.dirname(this.hostStore.dbPath), "attachments"),
        env: options.env,
        defaultMode: options.runtimeMode ?? "live",
        onMessageDelta: (sessionId, turnId, delta) => {
          this.publishMessageDelta(sessionId, turnId, delta);
        },
        onRuntimeEvent: (type, payload) => {
          this.publishEvent(type, payload);
        },
      });
    this.modelCatalog = options.modelCatalog ?? new ModelCatalogService({
      hostStore: this.hostStore,
      magpieBridge: this.magpieBridge,
      dataDir: this.dataDir ?? path.dirname(this.hostStore.dbPath),
      env: options.env,
      runtimeConfigService: this.agentRuntime.getConfigService(),
      utilityService: this.utilityModel,
      decisionService: this.agentRuntime.getDecisionService(),
    });
    this.agentRuntime.attachServices(this.modelCatalog, this.orchestrator);
    this.dynamicModules =
      options.dynamicModules ??
      new DynamicModuleRegistry({
        hostStore: this.hostStore,
        utilityModel: this.utilityModel,
        agentRuntime: this.agentRuntime,
        searchRegistry: this.searchRegistry,
        extensionRegistry: this.extensionRegistry,
        onRunDoctor: async () => {
          const report = await runDoctor({
            dataDir: this.dataDir ?? path.dirname(this.hostStore.dbPath),
            workspaceRoot: this.workspaceRoot,
            port: this.actualListenPort ?? (this.portBind || 18788),
            hostStore: this.hostStore,
            extensionRegistry: this.extensionRegistry,
            skipRelayProbe: true,
            skipPortProbe: true,
          });
          return report as unknown as Record<string, unknown>;
        },
        onMintPairingCode: async () => {
          const bundle = mintPairingBundle(this.hostStore, {
            hostName: this.hostName,
            lanAddress: this.computeLanAddress(),
          });
          return {
            code: bundle.code,
            formattedCode: bundle.formattedCode,
            expiresAtMs: bundle.expiresAtMs,
            ttlSeconds: bundle.ttlSeconds,
            lanAddress: bundle.lanAddress,
          };
        },
        onGetSetupPromptMeta: () => {
          const p = getAgentSetupPrompt();
          return { version: p.version, length: p.promptText.length, available: true };
        },
      });

    this.server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.eventsWss = new WebSocketServer({ noServer: true });
    this.screenWss = new WebSocketServer({ noServer: true });

    this.server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/ws/bunny/events") {
        this.eventsWss.handleUpgrade(req, socket, head, (ws) => this.handleEventsWs(ws, url));
      } else if (url.pathname === "/ws/screen") {
        this.screenWss.handleUpgrade(req, socket, head, (ws) => this.handleScreenWs(ws));
      } else {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
      }
    });

    this.outlet.registerChannel(this.createIosStreamAdapter());
    this.wireRuntimeEvents();
  }

  get currentSeq(): number {
    return this.seq;
  }

  async probeAndBindMagpie(options?: { autoBind?: boolean; force?: boolean }): Promise<MagpieBindResult> {
    const autoBind = options?.autoBind ?? true;
    if (!autoBind) {
      const status = await this.magpieBridge.probe();
      this.publishEvent("bunny.magpie.status", { status });
      return {
        status,
        boundPrimaryModel: null,
        boundUtilityModel: null,
        boundDecisionModel: null,
        boundMcpSearch: false,
      };
    }
    const res = await this.magpieBridge.probeAndBind({
      runtimeConfigService: this.agentRuntime.configService,
      utilityService: this.utilityModel,
      decisionService: this.agentRuntime.decisionService,
      searchRegistry: this.searchRegistry,
      force: options?.force,
    });
    this.publishEvent("bunny.magpie.status", { status: res.status });
    return res;
  }

  private resolveActiveModels(): string[] {
    const list = new Set<string>();
    const rtModel = this.agentRuntime.configService.getConfig().model.trim();
    if (rtModel) list.add(rtModel);
    for (const m of this.bridge.activeModels) {
      if (m.trim()) list.add(m.trim());
    }
    const magpieStatus = this.magpieBridge.getStatus();
    if (magpieStatus.online) {
      for (const m of magpieStatus.models.slice(0, 12)) {
        if (m.id.trim()) list.add(m.id.trim());
      }
    }
    return [...list];
  }

  private buildUsageSummary(sessionId: string): UsageSummaryResponse {
    const rtModel = this.agentRuntime.configService.getConfig().model.trim();
    const modelMeta = rtModel ? this.magpieBridge.getModelMetadata(rtModel) : null;
    const quotaPools = this.magpieBridge.readQuotaPools();
    return this.hostStore.getUsageSummary({
      sessionId,
      quotaPools,
      defaultContextLimit: modelMeta?.contextWindow ?? 0,
    });
  }

  private buildFullUsageDashboard(sessionId: string): FullUsageDashboardResponse {
    const runtimeCfg = this.agentRuntime.getConfigView();
    const meta = this.magpieBridge.getModelMetadata(runtimeCfg.model);
    const pools = this.magpieBridge.readQuotaPools();
    return this.hostStore.getFullUsageDashboard({
      sessionId,
      quotaPools: pools,
      defaultContextLimit: meta?.contextWindow ?? 128_000,
    });
  }

  private createIosStreamAdapter(): OutboundChannelAdapter {
    return {
      channelId: "ios_stream",
      sendMessage: async (msg: OutboundMessageEnvelope) => {
        this.bridge.appendMessage({
          id: `msg_${msg.toolCallId}_${msg.segmentIndex}`,
          sessionId: msg.sessionId,
          turnId: msg.turnId,
          role: "assistant",
          stewardName: MAXMINI_STEWARD_NAME,
          markdown: msg.markdown,
          createdAtMs: Date.now(),
        });
        this.publishEvent(
          "bunny.message.committed",
          {
            sessionId: msg.sessionId,
            turnId: msg.turnId,
            toolCallId: msg.toolCallId,
            segmentIndex: msg.segmentIndex,
            role: "assistant",
            stewardName: MAXMINI_STEWARD_NAME,
            markdown: msg.markdown,
            quoteQuestion: msg.quoteQuestion ?? false,
            endTurn: msg.endTurn,
            linkedTaskIds: msg.linkedTaskIds ?? [],
          },
          `${msg.sessionId}:${msg.turnId}:${msg.toolCallId}:${msg.segmentIndex}`
        );
      },
      sendDeliverables: async ({ sessionId, turnId, deliverables }) => {
        this.publishEvent("bunny.deliverables.attached", {
          sessionId,
          turnId,
          deliverables,
        });
      },
      typing: {
        start: (sessionId, turnId) => {
          this.publishEvent("bunny.typing", { sessionId, turnId, active: true });
        },
        end: (sessionId, turnId) => {
          this.publishEvent("bunny.typing", { sessionId, turnId, active: false });
        },
      },
    };
  }

  private wireRuntimeEvents(): void {
    this.bridge.on("workline.updated", ({ spaceId }: { spaceId: string }) => {
      const card = this.projector.projectSpaceCard(spaceId);
      if (card) {
        this.publishEvent("bunny.workbench.space_updated", { space: card });
      }
    });
    this.bridge.on("assignment.updated", (task) => {
      const node = this.projector.projectTaskNode(task);
      this.publishEvent("bunny.workbench.task_updated", { spaceId: task.spaceId, task: node });
      if (task.spaceId) {
        const card = this.projector.projectSpaceCard(task.spaceId);
        if (card) this.publishEvent("bunny.workbench.space_updated", { space: card });
      }
    });
    this.bridge.on("artifact.changed", (id: string) => {
      const artifact = this.bridge.getArtifact(id);
      if (artifact) this.bridge.emit('artifact.recorded', artifact);
    });
    this.bridge.on("artifact.recorded", (artifact) => {
      this.publishEvent('bunny.deliverables.attached', {
        sessionId: artifact.sessionId, turnId: artifact.turnId, deliverables: [], refresh: true,
      });
      const task = this.bridge.getAssignment(artifact.sessionId);
      if (task) {
        this.publishEvent("bunny.workbench.task_updated", {
          spaceId: task.spaceId,
          task: this.projector.projectTaskNode(task),
        });
      }
    });
    this.bridge.on("permission.ask", (req) => {
      this.publishEvent("bunny.permission.ask", req);
    });
    this.bridge.on("permission.resolved", (res) => {
      this.publishEvent("bunny.permission.resolved", res);
    });
    this.bridge.on("questionnaire.ask", (q) => {
      this.publishEvent("bunny.questionnaire.ask", q);
    });
    this.bridge.on("questionnaire.state", (state) => {
      this.publishEvent("bunny.questionnaire.state", state);
    });
  }

  publishEvent<T extends Record<string, unknown>>(
    type: BunnyEventFrame<T>["type"],
    payload: T,
    idempotencyKey?: string
  ): BunnyEventFrame<T> {
    this.seq += 1;
    const frame: BunnyEventFrame<T> = {
      seq: this.seq,
      ts: Date.now(),
      type,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      payload,
    };
    this.ringBuffer.push(frame as BunnyEventFrame);
    if (this.ringBuffer.length > RING_BUFFER_CAPACITY) {
      this.ringBuffer.shift();
    }
    const raw = JSON.stringify(frame);
    for (const ws of this.eventsWss.clients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
    return frame;
  }

  publishMessageDelta(sessionId: string, turnId: string, deltaText: string): BunnyEventFrame {
    return this.publishEvent("bunny.message.delta", {
      sessionId,
      turnId,
      stewardName: MAXMINI_STEWARD_NAME,
      deltaText,
    });
  }

  bumpScreenEpoch(next: Partial<Omit<ScreenStatusFrame, "type" | "epochId">>): ScreenStatusFrame {
    this.screenEpochId += 1;
    this.screenStatus = {
      ...this.screenStatus,
      ...next,
      type: "status",
      epochId: this.screenEpochId,
    };
    const raw = JSON.stringify(this.screenStatus);
    for (const ws of this.screenWss.clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(raw);
    }
    return this.screenStatus;
  }

  private handleEventsWs(ws: WebSocket, url: URL): void {
    const afterSeqParam = url.searchParams.get("afterSeq");
    if (afterSeqParam !== null) {
      const afterSeq = Number(afterSeqParam);
      const epoch = url.searchParams.get("serverEpoch");
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || afterSeq > this.seq || (epoch && epoch !== this.serverEpoch)) {
        ws.send(JSON.stringify({ seq: this.seq, ts: Date.now(), type: "bunny.seq_expired",
          payload: { currentSeq: this.seq, serverEpoch: this.serverEpoch, reason: "snapshot_required" } }));
        return;
      }
      if (afterSeq < this.seq) {
        const oldestSeq = this.ringBuffer[0]?.seq ?? this.seq;
        if (afterSeq < oldestSeq - 1) {
          ws.send(
            JSON.stringify({
              seq: this.seq,
              ts: Date.now(),
              type: "bunny.seq_expired",
              payload: { requestedAfterSeq: afterSeq, oldestAvailableSeq: oldestSeq, currentSeq: this.seq, serverEpoch: this.serverEpoch, reason: "snapshot_required" },
            })
          );
        } else {
          for (const frame of this.ringBuffer) {
            if (frame.seq > afterSeq) {
              ws.send(JSON.stringify(frame));
            }
          }
        }
      }
    }
  }

  private handleScreenWs(ws: WebSocket): void {
    const sup = this.screenSupervisor;
    if (sup && sup.isRunning()) {
      const upstream = new WebSocket(sup.wsScreenUrl, {
        headers: sup.getAuthHeaders(),
      });
      this.upstreamScreenSockets.add(upstream);
      const pendingFromClient: Array<{ data: Buffer | string; isBinary: boolean }> = [];
      let upstreamOpen = false;
      let fallbackActivated = false;

      const activateFallback = () => {
        if (fallbackActivated || ws.readyState !== WebSocket.OPEN) return;
        fallbackActivated = true;
        this.upstreamScreenSockets.delete(upstream);
        this.attachLocalScreenContract(ws);
      };

      upstream.on("open", () => {
        upstreamOpen = true;
        for (const item of pendingFromClient.splice(0)) {
          if (upstream.readyState === WebSocket.OPEN) {
            upstream.send(item.data, { binary: item.isBinary });
          }
        }
      });

      upstream.on("message", (data, isBinary) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(data, { binary: isBinary });
        }
      });

      upstream.on("close", () => {
        this.upstreamScreenSockets.delete(upstream);
        if (!upstreamOpen) {
          activateFallback();
        } else if (ws.readyState === WebSocket.OPEN) {
          ws.close(1001, "screen_sidecar_closed");
        }
      });

      upstream.on("error", () => {
        this.upstreamScreenSockets.delete(upstream);
        if (!upstreamOpen) {
          activateFallback();
        } else if (ws.readyState === WebSocket.OPEN) {
          ws.close(1011, "screen_sidecar_error");
        }
      });

      ws.on("message", (data, isBinary) => {
        if (fallbackActivated) return;
        const payload = Buffer.isBuffer(data) ? data : isBinary ? Buffer.from(data as ArrayBuffer) : String(data);
        if (upstreamOpen && upstream.readyState === WebSocket.OPEN) {
          upstream.send(payload, { binary: isBinary });
        } else {
          pendingFromClient.push({ data: payload, isBinary });
        }
      });

      ws.on("close", () => {
        this.upstreamScreenSockets.delete(upstream);
        if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
          upstream.close(1000, "client_closed");
        }
      });
      return;
    }

    this.attachLocalScreenContract(ws);
  }

  private attachLocalScreenContract(ws: WebSocket): void {
    ws.send(JSON.stringify(this.screenStatus));
    ws.on("message", (raw) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong", t: msg.t ?? Date.now() }));
        return;
      }
      if (msg.type === "list_targets") {
        ws.send(
          JSON.stringify({
            type: "targets",
            displays: [this.screenStatus.target],
            windows: [],
          })
        );
        return;
      }
      if (msg.type === "select_target") {
        const kind = msg.kind === "window" ? "window" : "display";
        const id = Number(msg.id ?? 0);
        this.bumpScreenEpoch({
          target: { kind, id, appName: kind === "window" ? "Window" : "Desktop", title: `${kind}:${id}` },
        });
        return;
      }
      if (msg.type === "webrtc_offer") {
        ws.send(
          JSON.stringify({
            type: "webrtc_answer",
            accepted: false,
            codec: "image/jpeg",
            fallback: "jpeg-ws",
            reason: "local_contract_standby",
            epochId: this.screenEpochId,
          })
        );
        return;
      }
      if (msg.type === "pointer" || msg.type === "text_commit" || msg.type === "key_chord") {
        const seq = Number(msg.seq ?? 0);
        const epochId = Number(msg.epochId ?? -1);
        if (epochId !== this.screenEpochId) {
          const ack: ScreenInputAckFrame = {
            type: "input_ack",
            seq,
            dropped: "epoch_mismatch",
            currentEpochId: this.screenEpochId,
          };
          ws.send(JSON.stringify(ack));
          return;
        }
        const ack: ScreenInputAckFrame = { type: "input_ack", seq };
        ws.send(JSON.stringify(ack));
      }
    });
  }

  private staleAssignment(id: string, body: Record<string, unknown>): boolean {
    if (body.sessionId !== undefined && body.sessionId !== id) return true;
    // Legacy clients send no dispatch snapshot. Never accept a partial or stale one.
    if (!['taskId', 'generation', 'assignedAt', 'reportKey', 'revision'].some(k => body[k] !== undefined)) return false;
    const task = this.orchestrator.getAssignmentFacts(id);
    return !task || task.spec.assignerSessionId !== body.assignerSessionId || task.taskId !== body.taskId ||
      task.generation !== body.generation || task.assignedAt !== body.assignedAt || task.reportKey !== body.reportKey ||
      (body.revision !== undefined && task.verdict?.revision !== body.revision);
  }

  private assignmentView<T extends {sessionId: string}>(row: T) {
    const f = this.orchestrator.getAssignmentFacts(row.sessionId);
    if (!f) return row;
    return {...row, taskId:f.taskId, generation:f.generation, assignedAt:f.assignedAt, assignerSessionId:f.spec.assignerSessionId,
      reportKey:f.reportKey, review:f.review, verdictRevision:f.verdict?.revision, verdictClaim:f.verdictClaim,
      verdictResult:f.verdict?.verdict, completion:f.completion, completionReason:f.completion?.reason,
      reportId:f.report?.reportId, reportPending:!!f.report && !f.report.delivered, reportAttempts:f.report?.attempts};
  }

  private async readJsonBody(req: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
    const raw = await this.readRawBody(req, maxBytes);
    if (raw.length === 0) return {};
    const text = raw.toString("utf8").trim();
    if (!text) return {};
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  }

  private readRawBody(req: http.IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on("data", (chunk: Buffer | string) => {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        total += buf.length;
        if (total > maxBytes) {
          req.destroy();
          reject(new Error(`payload_too_large_max_${maxBytes}`));
          return;
        }
        chunks.push(buf);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  private listSessionSummaries(): ChatSessionSummary[] {
    const primaryId = this.bridge.mainSessionId;
    const stored = this.hostStore.listChatSessions();
    const byId = new Map<string, ChatSessionSummary>();
    const now = Date.now();
    byId.set(primaryId, {
      sessionId: primaryId,
      title: "Sunny",
      spaceId: null,
      isPrimary: true,
      messageCount: this.bridge.listMessages(primaryId).length,
      createdAtMs: now,
      updatedAtMs: now,
    });
    for (const s of stored) {
      byId.set(s.sessionId, {
        sessionId: s.sessionId,
        title: s.isPrimary ? (s.title || "Sunny") : s.title,
        spaceId: s.spaceId,
        isPrimary: s.isPrimary || s.sessionId === primaryId,
        messageCount: this.bridge.listMessages(s.sessionId).length,
        createdAtMs: s.createdAtMs,
        updatedAtMs: s.updatedAtMs,
      });
    }
    for (const summary of byId.values()) {
      const override = this.modelCatalog.getSessionModelOverride(summary.sessionId);
      if (override) Object.assign(summary, { modelRef: override.modelRef, effort: override.effort });
    }
    return [...byId.values()].sort((a, b) => (a.isPrimary === b.isPrimary ? a.createdAtMs - b.createdAtMs : a.isPrimary ? -1 : 1));
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    try {
      if (method === "POST" && pathname === "/internal/shutdown") {
        const remote = req.socket.remoteAddress ?? "";
        const isLoopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
        const hasProxyHeader = Boolean(req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
        const expected = this.internalShutdownToken;
        const headerVal = req.headers["x-maxmini-internal-token"];
        const supplied = Array.isArray(headerVal) ? headerVal[0] : (headerVal ?? "");

        let tokenMatches = false;
        if (expected && supplied) {
          const expectedBuf = Buffer.from(expected, "utf8");
          const suppliedBuf = Buffer.from(supplied, "utf8");
          if (expectedBuf.byteLength === suppliedBuf.byteLength) {
            tokenMatches = crypto.timingSafeEqual(expectedBuf, suppliedBuf);
          }
        }

        if (!isLoopback || hasProxyHeader || !expected || !tokenMatches) {
          this.sendJson(res, 403, { error: "forbidden" });
          return;
        }

        this.sendJson(res, 200, { ok: true, shuttingDown: true });
        if (!this.shutdownScheduled) {
          this.shutdownScheduled = true;
          setImmediate(() => {
            if (this.onShutdownRequested) {
              void this.onShutdownRequested();
            } else {
              void this.close();
            }
          });
        }
        return;
      }

      if (method === "GET" && (pathname === "/healthz" || pathname === "/api/v1/health")) {
        const rtView = this.agentRuntime.getConfigView();
        const searchView = this.searchRegistry.getConfigView();
        this.sendJson(res, 200, {
          ok: true,
          service: "maxmini-host",
          stewardName: MAXMINI_STEWARD_NAME,
          hostName: this.hostName,
          deviceId: this.hostStore.listPairedDevices()[0]?.deviceId ?? null,
          lanAddress: this.computeLanAddress(),
          pairingCodeActive: this.hostStore.hasActivePairingCode(),
          ...this.getProtocolMeta(),
          runtime: {
            mode: rtView.effectiveMode,
            ready: rtView.ready,
            provider: rtView.provider,
            model: rtView.model,
            apiKeyEnvVar: rtView.apiKeyEnvVar,
            apiKeyConfigured: rtView.apiKeyConfigured,
            missingReason: rtView.missingReason ?? null,
            loadedTools: rtView.loadedTools,
            upstreamHarness: rtView.upstreamHarness,
          },
          search: {
            enabled: searchView.enabled,
            ready: searchView.ready,
            defaultPlugin: searchView.defaultPlugin,
            availablePlugins: searchView.availablePlugins,
          },
          extensions: this.extensionRegistry.getHealthSummary(),
          channels: this.outlet.listChannels(),
          cursorSeq: this.seq,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/host/version") {
        this.sendJson(res, 200, {
          ...this.getProtocolMeta(),
          updateStatus: "up-to-date",
          checkedAtMs: Date.now(),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/host/setup-prompt") {
        const promptInfo = getAgentSetupPrompt();
        this.sendJson(res, 200, {
          version: promptInfo.version,
          promptText: promptInfo.promptText,
          markdown: promptInfo.markdown,
          hostVersion: this.hostVersion,
          protocolVersion: this.protocolVersion,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/discovery/beacon") {
        this.sendJson(res, 200, {
          service: MAXMINI_BONJOUR_SERVICE_TYPE,
          hostName: this.hostName,
          deviceId: this.hostStore.listPairedDevices()[0]?.deviceId ?? null,
          lanAddress: this.computeLanAddress(),
          hostVersion: this.hostVersion,
          protocolVersion: this.protocolVersion,
          minClientProtocolVersion: this.minClientProtocolVersion,
          pairingReady: true,
          pairingCodeActive: this.hostStore.hasActivePairingCode(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/v1/pairing/short-code") {
        const body = await this.readJsonBody(req);
        const ttlSeconds = typeof body.ttlSeconds === "number" ? body.ttlSeconds : 600;
        const bundle = mintPairingBundle(this.hostStore, {
          hostName: this.hostName,
          lanAddress: typeof body.lanAddress === "string" ? body.lanAddress : this.computeLanAddress(),
          primaryRelayOrigin: typeof body.primaryRelayOrigin === "string" ? body.primaryRelayOrigin : undefined,
          backupRelayOrigin: typeof body.backupRelayOrigin === "string" ? body.backupRelayOrigin : undefined,
          ttlSeconds,
        });
        this.sendJson(res, 200, {
          code: bundle.code,
          formattedCode: bundle.formattedCode,
          deviceId: bundle.deviceId,
          hostName: bundle.hostName,
          pairingUri: bundle.pairingUri,
          primaryRelayOrigin: bundle.primaryRelayOrigin,
          backupRelayOrigin: bundle.backupRelayOrigin ?? null,
          lanAddress: bundle.lanAddress ?? null,
          expiresAtMs: bundle.expiresAtMs,
          ttlSeconds: bundle.ttlSeconds,
        });
        return;
      }

      if (method === "POST" && pathname === "/api/v1/pairing/redeem") {
        const body = await this.readJsonBody(req);
        const rawCode = String(body.code ?? "");
        const normalized = normalizeShortCode(rawCode);
        if (normalized.length !== 6) {
          this.sendJson(res, 400, { error: "invalid_short_code", message: "A 6-character pairing short code is required." });
          return;
        }
        const redeemed = this.hostStore.redeemPairingCode(normalized);
        if (!redeemed) {
          this.sendJson(res, 404, { error: "pairing_code_invalid_or_expired", message: "Pairing code is invalid, expired, or already used." });
          return;
        }
        this.sendJson(res, 200, {
          hostDeviceId: redeemed.deviceId,
          hostName: redeemed.hostName,
          primaryRelayOrigin: redeemed.primaryRelay,
          backupRelayOrigin: redeemed.backupRelay,
          lanAddress: redeemed.lanAddress ?? this.computeLanAddress(),
          pairingSecretB64Url: redeemed.pairingSecretB64Url,
          pairingUri: redeemed.pairingUri,
          protocolVersion: this.protocolVersion,
          hostVersion: this.hostVersion,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/devices") {
        const rows = this.hostStore.listClientPairedDevices();
        const devices = rows.map((row) => ({
          clientDeviceId: row.clientDeviceId,
          clientName: row.clientName,
          createdAtMs: row.createdAtMs,
          lastSeenAtMs: row.lastSeenAtMs,
          revokedAtMs: row.revokedAtMs,
          status: row.revokedAtMs === null ? "active" : "revoked",
        }));
        const activeCount = devices.filter((d) => d.status === "active").length;
        const revokedCount = devices.length - activeCount;
        this.sendJson(res, 200, { devices, activeCount, revokedCount });
        return;
      }

      const revokeMatch = /^\/api\/v1\/devices\/([^/]+)\/revoke$/.exec(pathname);
      if (method === "POST" && revokeMatch) {
        const targetId = decodeURIComponent(revokeMatch[1]!);
        const revoked = this.relayAgent
          ? this.relayAgent.revokeClientDevice(targetId)
          : this.hostStore.revokeClientPairedDevice(targetId);
        if (!revoked) {
          this.sendJson(res, 404, { ok: false, error: "device_not_found", clientDeviceId: targetId });
          return;
        }
        this.publishEvent("bunny.device.revoked", {
          clientDeviceId: revoked.clientDeviceId,
          clientName: revoked.clientName,
          revokedAtMs: revoked.revokedAtMs,
        });
        this.sendJson(res, 200, {
          ok: true,
          device: {
            clientDeviceId: revoked.clientDeviceId,
            clientName: revoked.clientName,
            createdAtMs: revoked.createdAtMs,
            lastSeenAtMs: revoked.lastSeenAtMs,
            revokedAtMs: revoked.revokedAtMs,
            status: "revoked",
          },
        });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/dynamic/modules") {
        this.sendJson(res, 200, {
          ...this.getProtocolMeta(),
          modules: this.dynamicModules.listModules(),
        });
        return;
      }

      const dynConfigMatch = pathname.match(/^\/api\/v1\/dynamic\/config\/([^/]+)$/);
      if (method === "PUT" && dynConfigMatch && dynConfigMatch[1]) {
        const moduleId = decodeURIComponent(dynConfigMatch[1]);
        const body = await this.readJsonBody(req);
        const patch =
          body.values && typeof body.values === "object" && !Array.isArray(body.values)
            ? (body.values as Record<string, unknown>)
            : body;
        const updated = this.dynamicModules.updateModuleConfig(moduleId, patch);
        this.publishEvent("bunny.dynamic.modules_updated", {
          moduleId,
          module: updated,
          modules: this.dynamicModules.listModules(),
        });
        this.sendJson(res, 200, updated);
        return;
      }

      const dynActionMatch = pathname.match(/^\/api\/v1\/dynamic\/actions\/([^/]+)$/);
      if (method === "POST" && dynActionMatch && dynActionMatch[1]) {
        const actionId = decodeURIComponent(dynActionMatch[1]);
        const result = await this.dynamicModules.executeAction(actionId);
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "GET" && pathname === "/api/v1/host/routes") {
        this.sendJson(res, 200, {
          stewardName: MAXMINI_STEWARD_NAME,
          directChannelPrimary: true,
          fallbackChannels: this.outlet.listChannels().filter((c) => c !== "ios_stream"),
          ...this.getProtocolMeta(),
          routes: {
            health: "/healthz",
            healthAlias: "/api/v1/health",
            bootstrap: "/api/v1/bunny/bootstrap",
            hostVersion: "/api/v1/host/version",
            setupPrompt: "/api/v1/host/setup-prompt",
            discoveryBeacon: "/api/v1/discovery/beacon",
            pairingShortCode: "/api/v1/pairing/short-code",
            pairingRedeem: "/api/v1/pairing/redeem",
            dynamicModules: "/api/v1/dynamic/modules",
            dynamicConfig: "/api/v1/dynamic/config/:moduleId",
            dynamicActions: "/api/v1/dynamic/actions/:actionId",
            extensions: "/api/v1/extensions",
            extensionsPlugins: "/api/v1/extensions/plugins",
            extensionsSkills: "/api/v1/extensions/skills",
            extensionsConfig: "/api/v1/extensions/config",
            extensionsReload: "/api/v1/extensions/reload",
            workbench: "/api/v1/bunny/workbench",
            spaces: "/api/v1/bunny/spaces",
            workingState: "/api/v1/bunny/working-state",
            assignments: "/api/v1/bunny/assignments",
            messages: "/api/v1/bunny/sessions/:sessionId/messages",
            permissionsReply: "/api/v1/bunny/permissions/reply",
            questionnaireReply: "/api/v1/bunny/questionnaires/:requestId/reply",
            artifacts: "/api/v1/bunny/artifacts",
            files: "/api/v1/host/files",
            terminal: "/api/v1/host/terminal/exec",
            terminalSessions: "/api/v1/host/terminal/sessions",
            magpieStatus: "/api/v1/magpie/status",
            magpieProbe: "/api/v1/magpie/probe",
            usageSummary: "/api/v1/usage/summary",
            agentDecision: "/api/v1/agent/decision",
            attachments: "/api/v1/bunny/attachments",
            sessions: "/api/v1/bunny/sessions",
            hostFile: "/api/v1/host/file",
            utilityConfig: "/api/v1/utility/config",
            utilityTest: "/api/v1/utility/test",
            utilityTitle: "/api/v1/utility/title",
            utilityPromptOptimize: "/api/v1/utility/prompt/optimize",
            utilityPromptGenerate: "/api/v1/utility/prompt/generate",
            utilitySuggestions: "/api/v1/utility/suggestions",
            utilitySummarize: "/api/v1/utility/summarize",
            utilityDictationPolish: "/api/v1/utility/dictation/polish",
            utilityTranslate: "/api/v1/utility/translate",
            utilityToolGroupSummary: "/api/v1/utility/tool-group-summary",
            utilityGitCommit: "/api/v1/utility/git-commit",
            utilitySlug: "/api/v1/utility/slug",
            utilityExtract: "/api/v1/utility/extract",
            eventsWs: "/ws/bunny/events",
            screenWs: "/ws/screen",
            screenStatus: "/api/v1/screen/status",
            screenTargets: "/api/v1/screen/targets",
            screenCurtain: "/api/v1/screen/curtain",
            devices: "/api/v1/devices",
          },
          utilityModel: this.utilityModel.getConfigView(),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/screen/status") {
        if (this.screenSupervisor?.isRunning()) {
          try {
            const st = await this.screenSupervisor.fetchJson<Record<string, unknown>>("/api/v1/screen/status");
            this.sendJson(res, 200, st);
            return;
          } catch {
            // fallback to local screenStatus
          }
        }
        this.sendJson(res, 200, this.screenStatus);
        return;
      }

      if (method === "GET" && pathname === "/api/v1/screen/targets") {
        if (this.screenSupervisor?.isRunning()) {
          try {
            const targets = await this.screenSupervisor.fetchJson<Record<string, unknown>>("/api/v1/screen/targets");
            this.sendJson(res, 200, targets);
            return;
          } catch {
            // fallback below
          }
        }
        this.sendJson(res, 200, { type: "targets", displays: [this.screenStatus.target], windows: [] });
        return;
      }

      if (method === "POST" && pathname === "/api/v1/screen/curtain") {
        const body = await this.readJsonBody(req);
        const enabled = Boolean(body.enabled);
        if (this.screenSupervisor?.isRunning()) {
          try {
            const out = await this.screenSupervisor.fetchJson<Record<string, unknown>>("/api/v1/screen/curtain", {
              method: "POST",
              body: { type: "set_curtain", enabled },
            });
            this.sendJson(res, 200, out);
            return;
          } catch (err) {
            this.sendJson(res, 502, { ok: false, error: err instanceof Error ? err.message : String(err) });
            return;
          }
        }
        this.sendJson(res, 200, { ok: true, curtainActive: enabled, mode: "local-standby" });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/host/files") {
        const rel = url.searchParams.get("dir") ?? "";
        const resolved = path.resolve(this.workspaceRoot, rel);
        const privateDir=path.resolve(this.dataDir??path.dirname(this.hostStore.dbPath),'goal-assets');
        if (!withinRoots(resolved,[this.workspaceRoot]) || withinRoots(resolved,[privateDir]) || (fs.existsSync(resolved)&&withinRoots(fs.realpathSync(resolved),[privateDir]))) {
          this.sendJson(res, 403, { error: "path_outside_workspace" });
          return;
        }
        const entries = fs.existsSync(resolved)
          ? fs.readdirSync(resolved, { withFileTypes: true }).filter(e=>!e.isSymbolicLink() && !withinRoots(path.join(resolved,e.name),[privateDir])).map((e) => ({
              name: e.name,
              kind: e.isDirectory() ? "dir" : "file",
            }))
          : [];
        this.sendJson(res, 200, { dir: rel, entries });
        return;
      }

      // Safe file download for QuickLook / preview (scoped strictly to workspaceRoot or isolated attachmentsDir)
      if (method === "GET" && pathname === "/api/v1/host/file") {
        const rawPath = url.searchParams.get("path") ?? "";
        if (!rawPath.trim()) {
          this.sendJson(res, 400, { error: "path_required" });
          return;
        }
        const wsRoot = path.resolve(this.workspaceRoot);
        const attRoot = path.resolve(path.join(this.dataDir ?? path.dirname(this.hostStore.dbPath), "attachments"));
        const candidate = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(wsRoot, rawPath);
        const privateAssets=path.resolve(this.dataDir??path.dirname(this.hostStore.dbPath),'goal-assets');
        if (withinRoots(candidate,[privateAssets]) || (fs.existsSync(candidate)&&withinRoots(fs.realpathSync(candidate),[privateAssets])) || !withinRoots(candidate, [wsRoot, attRoot])) {
          this.sendJson(res, 403, { error: "path_outside_allowed_roots" });
          return;
        }
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
          this.sendJson(res, 404, { error: "file_not_found" });
          return;
        }
        const ext = path.extname(candidate).toLowerCase();
        const mimeMap: Record<string, string> = {
          ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
          ".pdf": "application/pdf", ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8",
          ".json": "application/json; charset=utf-8", ".ts": "text/plain; charset=utf-8", ".swift": "text/plain; charset=utf-8",
          ".go": "text/plain; charset=utf-8", ".py": "text/plain; charset=utf-8", ".zip": "application/zip",
        };
        const data = fs.readFileSync(candidate);
        res.writeHead(200, {
          "Content-Type": mimeMap[ext] ?? "application/octet-stream",
          "Content-Length": String(data.length),
          "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(path.basename(candidate))}`,
        });
        res.end(data);
        return;
      }

      // Real Attachment Upload & Retrieval (V3 · isolated <dataDir>/attachments/, max 20 MiB)
      const resourceMatch=/^\/api\/v1\/bunny\/sessions\/([^/]+)\/goal\/resources$/.exec(pathname);
      if (method === "POST" && (pathname === "/api/v1/bunny/attachments" || resourceMatch)) {
        const owner=resourceMatch?decodeURIComponent(resourceMatch[1]!):undefined;
        if(owner && owner!==this.bridge.mainSessionId && !this.hostStore.listChatSessions().some(s=>s.sessionId===owner))return this.sendJson(res,404,{error:'session_not_found'});
        const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
        const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
        let rawName = "attachment.bin";
        let mimeType = "application/octet-stream";
        let fileBytes: Buffer;
        if (contentType.includes("application/json")) {
          const body = await this.readJsonBody(req, 30 * 1024 * 1024);
          rawName = typeof body.name === "string" && body.name.trim() ? body.name.trim() : "attachment.bin";
          mimeType = typeof body.mimeType === "string" && body.mimeType.trim() ? body.mimeType.trim() : "application/octet-stream";
          const b64 = typeof body.dataBase64 === "string" ? body.dataBase64.replace(/^data:[^;]+;base64,/, "") : "";
          if (!b64) {
            this.sendJson(res, 400, { error: "dataBase64_required" });
            return;
          }
          fileBytes = Buffer.from(b64, "base64");
        } else {
          const hdrName = req.headers["x-filename"];
          rawName = typeof hdrName === "string" && hdrName.trim() ? decodeURIComponent(hdrName.trim()) : "attachment.bin";
          mimeType = contentType.split(";")[0]?.trim() || "application/octet-stream";
          fileBytes = await this.readRawBody(req, MAX_ATTACHMENT_BYTES + 1024);
        }
        if (fileBytes.length === 0) {
          this.sendJson(res, 400, { error: "empty_attachment" });
          return;
        }
        if (fileBytes.length > MAX_ATTACHMENT_BYTES) {
          this.sendJson(res, 413, { error: "attachment_too_large", maxBytes: MAX_ATTACHMENT_BYTES });
          return;
        }
        const baseName = path.basename(rawName).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 120) || "attachment.bin";
        const ext = path.extname(baseName).toLowerCase();
        if (mimeType === "application/octet-stream") {
          const inferred: Record<string, string> = {
            ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".heic": "image/heic",
            ".pdf": "application/pdf", ".md": "text/markdown", ".txt": "text/plain", ".json": "application/json",
            ".ts": "text/typescript", ".swift": "text/x-swift", ".go": "text/x-go", ".py": "text/x-python", ".log": "text/plain", ".csv": "text/csv",
          };
          mimeType = inferred[ext] ?? mimeType;
        }
        const isImage = mimeType.startsWith("image/") || [".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic"].includes(ext);
        const attachmentId = `att_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const attDir = path.join(this.dataDir ?? path.dirname(this.hostStore.dbPath), owner ? 'goal-assets' : 'attachments');
        fs.mkdirSync(attDir, { recursive: true });
        const localPath = path.join(attDir, `${attachmentId}-${baseName}`);
        if(owner && fs.lstatSync(attDir).isSymbolicLink())return this.sendJson(res,403,{error:'invalid_asset_directory'});
        if(owner && owner!==this.bridge.mainSessionId && !this.hostStore.listChatSessions().some(s=>s.sessionId===owner))return this.sendJson(res,404,{error:'session_not_found'});
        fs.writeFileSync(localPath, fileBytes,{flag:'wx'});
        const record: MessageAttachmentRecord = {
          attachmentId,
          name: baseName,
          mimeType,
          sizeBytes: fileBytes.length,
          localPath,
          isImage,
          uploadedAtMs: Date.now(),
        };
        try{
          if(owner)this.agentRuntime.goals.registerResource(owner,attachmentId,fileBytes,()=>this.hostStore.saveAttachment(record));
          else this.hostStore.saveAttachment(record);
        }catch(err){fs.rmSync(localPath,{force:true});throw err;}
        this.sendJson(res, 201, owner ? {...record,localPath:''} : record);
        return;
      }

      const attGetMatch = /^\/api\/v1\/bunny\/attachments\/([^/]+)$/.exec(pathname);
      if (method === "GET" && attGetMatch) {
        const attId = decodeURIComponent(attGetMatch[1]!);
        if(this.agentRuntime.goals.resourceOwner(attId))return this.sendJson(res,404,{error:'attachment_not_found'});
        const rec = this.hostStore.getAttachment(attId);
        if (!rec || !fs.existsSync(rec.localPath)) {
          this.sendJson(res, 404, { error: "attachment_not_found" });
          return;
        }
        const bytes = fs.readFileSync(rec.localPath);
        res.writeHead(200, {
          "Content-Type": rec.mimeType || "application/octet-stream",
          "Content-Length": String(bytes.length),
          "Content-Disposition": `inline; filename="${rec.name.replace(/"/g, "")}"`,
        });
        res.end(bytes);
        return;
      }

      // Real Multi-Session Chat Tab Management (V3)
      if (method === "GET" && pathname === "/api/v1/bunny/sessions") {
        this.sendJson(res, 200, { sessions: this.listSessionSummaries(), mainSessionId: this.bridge.mainSessionId });
        return;
      }
      if (method === "POST" && pathname === "/api/v1/bunny/sessions") {
        const body = await this.readJsonBody(req);
        const rawTitle = typeof body.title === "string" ? body.title.trim() : "";
        const spaceId = typeof body.spaceId === "string" && body.spaceId.trim() ? body.spaceId.trim() : null;
        const existing = this.listSessionSummaries();
        const title = rawTitle || `新对话 ${existing.length}`;
        const sessionId = typeof body.sessionId === "string" && body.sessionId.trim()
          ? body.sessionId.trim()
          : `mvs_chat_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
        const saved = this.hostStore.upsertChatSession({
          sessionId,
          title,
          spaceId,
          isPrimary: sessionId === this.bridge.mainSessionId,
        });
        const summary: ChatSessionSummary = {
          ...saved,
          messageCount: this.bridge.listMessages(sessionId).length,
        };
        this.publishEvent("bunny.sessions.updated", { sessions: this.listSessionSummaries() });
        this.sendJson(res, 201, summary);
        return;
      }
      const cancelTurnMatch = /^\/api\/v1\/bunny\/sessions\/([^/]+)\/turns\/([^/]+)\/cancel$/.exec(pathname);
      if (method === "POST" && cancelTurnMatch) {
        const sessionId = decodeURIComponent(cancelTurnMatch[1]!);
        const turnId = decodeURIComponent(cancelTurnMatch[2]!);
        const accepted = this.agentRuntime.cancelTurn(sessionId, turnId);
        this.sendJson(res, accepted ? 202 : 409, accepted ? { accepted, sessionId, turnId } : { error: "turn_not_active" });
        return;
      }
      const sessDelMatch = /^\/api\/v1\/bunny\/sessions\/([^/]+)$/.exec(pathname);
      if (method === "DELETE" && sessDelMatch) {
        const targetId = decodeURIComponent(sessDelMatch[1]!);
        if (targetId === this.bridge.mainSessionId) {
          this.sendJson(res, 400, { error: "cannot_delete_primary_session" });
          return;
        }
        const ownedGoal = this.agentRuntime.goals.read(targetId);
        if (ownedGoal) this.agentRuntime.goals.change(targetId,{action:'stop',goalId:ownedGoal.goalId,revision:ownedGoal.revision});
        this.agentRuntime.goals.retire(targetId);
        this.agentRuntime.abortSession(targetId);
        const deleted = this.hostStore.deleteChatSession(targetId);
        if(deleted)this.agentRuntime.controls.forget(targetId);
        this.publishEvent("bunny.sessions.updated", { sessions: this.listSessionSummaries() });
        this.sendJson(res, deleted ? 200 : 404, { deleted, sessionId: targetId });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/bunny/bootstrap") {
        // Do not advance the event cursor across the asynchronous projection read.
        const cursorSeq = this.seq;
        const workbench = await this.projector.readSnapshot(cursorSeq);
        this.sendJson(res, 200, {
          stewardName: MAXMINI_STEWARD_NAME,
          hostName: this.hostName,
          ...this.getProtocolMeta(),
          agentSetupPromptVersion: AGENT_SETUP_PROMPT_VERSION,
          dynamicModules: this.dynamicModules.listModules(),
          mainSessionId: this.bridge.mainSessionId,
          sessions: this.listSessionSummaries(),
          permissionMode: this.bridge.permissionMode,
          activeModels: this.resolveActiveModels(),
          runtime: this.agentRuntime.getConfigView(),
          decision: this.agentRuntime.getDecisionConfig(),
          magpie: this.magpieBridge.getStatus(),
          serverEpoch: this.serverEpoch,
          modelCatalog: this.modelCatalog.getCatalogSnapshot(),
          usageSummary: this.buildUsageSummary(this.bridge.mainSessionId),
          usageDashboard: this.buildFullUsageDashboard(this.bridge.mainSessionId),
          search: this.searchRegistry.getConfigView(),
          extensions: this.extensionRegistry.getSnapshot(),
          utilityModel: this.utilityModel.getConfigView(),
          workbench,
          pendingPermissions: this.bridge.listPendingPermissions(),
          pendingQuestionnaires: this.bridge.listPendingQuestionnaires(),
          cursorSeq,
        });
        return;
      }

      // Native Local Magpie Read-Only Bridge Routes (V3)
      if (method === "GET" && pathname === "/api/v1/magpie/status") {
        this.sendJson(res, 200, this.magpieBridge.getStatus());
        return;
      }

      if (method === "POST" && pathname === "/api/v1/magpie/probe") {
        const body = await this.readJsonBody(req);
        const autoBind = body.autoBind !== false;
        const force = body.force === true;
        const result = await this.probeAndBindMagpie({ autoBind, force });
        this.sendJson(res, 200, {
          ...result,
          runtime: this.agentRuntime.getConfigView(),
          utilityModel: this.utilityModel.getConfigView(),
          decision: this.agentRuntime.getDecisionConfig(),
        });
        return;
      }

      // T3-Style Usage & Quota Summary Route (V3)
      if (method === "GET" && pathname === "/api/v1/usage/summary") {
        const sessionId = url.searchParams.get("sessionId")?.trim() || this.bridge.mainSessionId;
        this.sendJson(res, 200, this.buildUsageSummary(sessionId));
        return;
      }

      // Full Usage & Quota Dashboard (V3 Token Usage Tab · /api/usage/dashboard + /api/v1/usage/dashboard)
      if (method === "GET" && (pathname === "/api/usage/dashboard" || pathname === "/api/v1/usage/dashboard")) {
        const sessionId = url.searchParams.get("sessionId")?.trim() || this.bridge.mainSessionId;
        this.sendJson(res, 200, this.buildFullUsageDashboard(sessionId));
        return;
      }

      // ==================== Magpie-Faithful Model & Provider Management Routes (V3) ====================
      if (method === "GET" && (pathname === "/api/models/catalog" || pathname === "/api/v1/models/catalog")) {
          this.sendJson(res, 200, this.modelCatalog.getCatalogSnapshot());
        return;
      }

      if (method === "PUT" && (pathname === "/api/models/roles" || pathname === "/api/v1/models/roles")) {
        const body = await this.readJsonBody(req);
        const roleBindings = this.modelCatalog.updateRoleBindings(body as Partial<RoleModelBindings>);
        this.agentRuntime.resumePendingTurns();
        const catalog = this.modelCatalog.getCatalogSnapshot();
        this.publishEvent("bunny.models.updated", { roleBindings, updatedAtMs: catalog.updatedAtMs });
        this.sendJson(res, 200, { roleBindings, runtimeConfig: this.agentRuntime.getConfigView(), catalog });
        return;
      }

      const sessModelMatch = /^\/api(?:\/v1)?\/sessions\/([^/]+)\/model$/.exec(pathname);
      if (method === "PATCH" && sessModelMatch) {
        const targetSessionId = decodeURIComponent(sessModelMatch[1]!);
        const body = await this.readJsonBody(req);
        const modelRef = typeof body.modelRef === "string" ? body.modelRef.trim() : "";
        if (!modelRef) {
          this.sendJson(res, 400, { error: "modelRef_required" });
          return;
        }
        const effort = typeof body.effort === "string" ? (body.effort as ThinkingEffortPreference) : undefined;
        const setAsPrimary = body.setAsPrimary === true;
        const result = this.modelCatalog.setSessionModelOverride(targetSessionId, { modelRef, effort, applyGlobally: setAsPrimary });
        this.agentRuntime.resumePendingTurns();
        this.publishEvent("bunny.models.updated", { sessionId: targetSessionId, modelRef: result.modelRef, effort: result.effort });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && (pathname === "/api/magpie/sync" || pathname === "/api/v1/magpie/sync")) {
        const body = await this.readJsonBody(req);
        const autoBindIfEmpty = body.autoBindIfEmpty !== false;
        const result = await this.modelCatalog.syncMagpie({ autoBindIfEmpty });
        this.publishEvent("bunny.magpie.status", { status: result.catalog.magpieStatus });
        this.publishEvent("bunny.models.updated", { updatedAtMs: result.catalog.updatedAtMs });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && (pathname === "/api/models/providers" || pathname === "/api/v1/models/providers")) {
        const body = await this.readJsonBody(req);
        const created = this.modelCatalog.upsertProvider(body as unknown as ModelProviderUpsertInput);
        this.publishEvent("bunny.models.updated", { providerId: created.id });
        this.sendJson(res, 201, created);
        return;
      }

      const provFetchMatch = /^\/api(?:\/v1)?\/models\/providers\/([^/]+)\/fetch-models$/.exec(pathname);
      if (method === "POST" && provFetchMatch) {
        const providerId = decodeURIComponent(provFetchMatch[1]!);
        const result = await this.modelCatalog.fetchProviderModels(providerId);
        this.publishEvent("bunny.models.updated", { providerId });
        this.sendJson(res, 200, result);
        return;
      }

      const provTestMatch = /^\/api(?:\/v1)?\/models\/providers\/([^/]+)\/test$/.exec(pathname);
      if (method === "POST" && provTestMatch) {
        const providerId = decodeURIComponent(provTestMatch[1]!);
        const body = await this.readJsonBody(req);
        const modelId = typeof body.modelId === "string" ? body.modelId : undefined;
        const result = await this.modelCatalog.testProviderConnectivity(providerId);
        this.sendJson(res, 200, result);
        return;
      }

      const provIdMatch = /^\/api(?:\/v1)?\/models\/providers\/([^/]+)$/.exec(pathname);
      if (provIdMatch) {
        const providerId = decodeURIComponent(provIdMatch[1]!);
        if (method === "PATCH") {
          const body = await this.readJsonBody(req);
          if (Array.isArray(body.enabledModels) && typeof body.baseUrl !== "string") {
            const updated = this.modelCatalog.updateProviderEnabledModels(
              providerId,
              body.enabledModels.map(String),
              Array.isArray(body.customAdditions) ? body.customAdditions.map(String) : []
            );
            this.publishEvent("bunny.models.updated", { providerId: updated.id });
            this.sendJson(res, 200, updated);
            return;
          }
          const updated = this.modelCatalog.upsertProvider({ ...(body as unknown as ModelProviderUpsertInput), id: providerId });
          this.publishEvent("bunny.models.updated", { providerId: updated.id });
          this.sendJson(res, 200, updated);
          return;
        }
        if (method === "GET") {
          this.sendJson(res, 200, this.modelCatalog.getProviderSheet(providerId));
          return;
        }
        if (method === "DELETE") {
          const deletedRes = this.modelCatalog.deleteProvider(providerId);
          this.publishEvent("bunny.models.updated", { providerId, deleted: true });
          this.sendJson(res, 200, { deleted: true, ...deletedRes });
          return;
        }
      }

      if (pathname === "/api/models/overrides" || pathname === "/api/v1/models/overrides") {
        if (method === "PUT") {
          const body = await this.readJsonBody(req);
          const saved = this.modelCatalog.upsertOverride(body as unknown as Omit<ModelCapabilityOverride, "updatedAtMs">);
          this.publishEvent("bunny.models.updated", { providerId: saved.providerId, modelId: saved.modelId });
          this.sendJson(res, 200, saved);
          return;
        }
        if (method === "DELETE") {
          const providerId = url.searchParams.get("providerId")?.trim() ?? "";
          const modelId = url.searchParams.get("modelId")?.trim() ?? "";
          const deleted = this.modelCatalog.deleteOverride(providerId, modelId);
          this.publishEvent("bunny.models.updated", { providerId, modelId, deleted });
          this.sendJson(res, deleted ? 200 : 404, { deleted });
          return;
        }
      }

      if (pathname === "/api/models/groups" || pathname === "/api/v1/models/groups") {
        if (method === "GET") {
          this.sendJson(res, 200, { groups: this.modelCatalog.getCatalogSnapshot().groups });
          return;
        }
        if (method === "POST" || method === "PUT") {
          const body = await this.readJsonBody(req);
          const saved = this.modelCatalog.saveRoutingGroup({
            id: String(body.id ?? ""),
            name: String(body.name ?? body.id ?? "自建路由组"),
            source: (body.source as "magpie" | "local") ?? "local",
            members: Array.isArray(body.members) ? body.members.map(String) : [],
            disabledMembers: Array.isArray(body.disabledMembers) ? body.disabledMembers.map(String) : [],
            routing: (body.routing as "order" | "smart" | "manual") ?? "order",
            manualPick: typeof body.manualPick === "string" ? body.manualPick : null,
            affinity: (body.affinity as "auto" | "session" | "turn" | "off") ?? "auto",
            sinkOnRateLimit: body.sinkOnRateLimit !== false,
            defaultEffort: (body.defaultEffort as ThinkingEffortPreference) ?? "auto",
            note: typeof body.note === "string" ? body.note : null,
          });
          this.publishEvent("bunny.models.updated", { groupId: saved.id });
          this.sendJson(res, method === "POST" ? 201 : 200, saved);
          return;
        }
      }

      const groupIdMatch = /^\/api(?:\/v1)?\/models\/groups\/([^/]+)$/.exec(pathname);
      if (groupIdMatch) {
        const groupId = decodeURIComponent(groupIdMatch[1]!);
        if (method === "PUT" || method === "PATCH") {
          const body = await this.readJsonBody(req);
          const saved = this.modelCatalog.saveRoutingGroup({
            id: groupId,
            name: String(body.name ?? groupId),
            source: (body.source as "magpie" | "local") ?? "local",
            members: Array.isArray(body.members) ? body.members.map(String) : [],
            disabledMembers: Array.isArray(body.disabledMembers) ? body.disabledMembers.map(String) : [],
            routing: (body.routing as "order" | "smart" | "manual") ?? "order",
            manualPick: typeof body.manualPick === "string" ? body.manualPick : null,
            affinity: (body.affinity as "auto" | "session" | "turn" | "off") ?? "auto",
            sinkOnRateLimit: body.sinkOnRateLimit !== false,
            defaultEffort: (body.defaultEffort as ThinkingEffortPreference) ?? "auto",
            note: typeof body.note === "string" ? body.note : null,
          });
          this.publishEvent("bunny.models.updated", { groupId: saved.id });
          this.sendJson(res, 200, saved);
          return;
        }
        if (method === "DELETE") {
          const deleted = this.modelCatalog.deleteRoutingGroup(groupId);
          this.publishEvent("bunny.models.updated", { groupId, deleted });
          this.sendJson(res, deleted ? 200 : 404, { deleted, id: groupId });
          return;
        }
      }

      // ==================== Bunny Alignment Routes (Orchestrator, Governance, Cron, Memory, Artifacts) ====================
      const assignAppendMatch = /^\/api\/v1\/bunny\/assignments\/([^/]+)\/append$/.exec(pathname);
      if (method === "POST" && assignAppendMatch) {
        const targetId = decodeURIComponent(assignAppendMatch[1]!);
        const body = await this.readJsonBody(req);
        const owner = body.assignerSessionId ?? body.ownerSessionId ?? this.bridge.mainSessionId;
        const ids = body.attachments ?? body.attachmentIds ?? [];
        const key = body.requestId ?? body.request_id;
        if (typeof owner !== "string" || !owner || !Array.isArray(ids) || ids.some(id => typeof id !== "string" || !id.trim()) ||
            (key !== undefined && (typeof key !== "string" || !key.trim()))) {
          this.sendJson(res, 400, { error: "invalid_append" });
          return;
        }
        const snapshot = this.orchestrator.getAssignmentFacts(targetId);
        if (this.staleAssignment(targetId, body) &&
            !snapshot?.appendReceipts.some(row => key && row.requestId === key && snapshot.spec.assignerSessionId === owner)) {
          this.sendJson(res, 409, {error:'stale_assignment'}); return;
        }
        const out = this.orchestrator.appendToAssignment(targetId, {
          assignerSessionId: owner, requestId: typeof key === "string" ? key.trim() : undefined, attachments: [...new Set<string>(ids)],
          reason: (body.reason as "rework" | "supplement" | "decision" | "next_turn") ?? "supplement",
          text: typeof body.prompt === "string" ? body.prompt : String(body.text ?? ""),
        });
        this.sendJson(res, out.ok ? 200 : 400, out);
        return;
      }

      const assignCancelMatch = /^\/api\/v1\/bunny\/assignments\/([^/]+)\/cancel$/.exec(pathname);
      if (method === "POST" && assignCancelMatch) {
        const targetId = decodeURIComponent(assignCancelMatch[1]!);
        const body = await this.readJsonBody(req);
        if (this.staleAssignment(targetId, body)) { this.sendJson(res, 409, {error:'stale_assignment'}); return; }
        const out = this.orchestrator.cancelAssignment(targetId, String(body.assignerSessionId ?? this.bridge.mainSessionId));
        this.sendJson(res, out.ok ? 200 : 400, out);
        return;
      }

      const assignTakeoverMatch = /^\/api\/v1\/bunny\/assignments\/([^/]+)\/takeover$/.exec(pathname);
      if (method === "POST" && assignTakeoverMatch) {
        const targetId = decodeURIComponent(assignTakeoverMatch[1]!);
        const body = await this.readJsonBody(req);
        if (this.staleAssignment(targetId, body)) { this.sendJson(res, 409, {error:'stale_assignment'}); return; }
        const prevRec = this.bridge.getAssignment(targetId);
        const out = this.orchestrator.takeoverAssignment(targetId, {
          assignerSessionId: String(body.assignerSessionId ?? this.bridge.mainSessionId),
          spaceId: prevRec?.spaceId ?? null,
          title: (typeof body.title === "string" && body.title.trim()) || prevRec?.title || "接手任务",
          objective: typeof body.objective === "string" ? body.objective : (prevRec?.title ?? ""),
          model: typeof body.model === "string" ? body.model : prevRec?.model,
          modelRef: this.orchestrator.getAssignmentFacts(targetId)?.spec.modelRef,
          workspaceDir: prevRec?.workspaceDir,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
        });
        this.sendJson(res, out.ok ? 200 : 400, out);
        return;
      }

      const reviewMatch = /^\/api\/v1\/bunny\/assignments\/([^/]+)\/(retry-review|claim-verdict|conclude|retry-report)$/.exec(pathname);
      if (method === "POST" && reviewMatch) {
        const sessionId = decodeURIComponent(reviewMatch[1]!);
        const action = reviewMatch[2];
        const body = await this.readJsonBody(req);
        const expected = reviewIdentity(body);
        if (!expected || (body.sessionId !== undefined && body.sessionId !== sessionId)) {
          this.sendJson(res, 400, { error: "invalid_review_identity" });
          return;
        }
        if (!this.orchestrator.getAssignmentFacts(sessionId)) {
          this.sendJson(res, 404, { error: "assignment_not_found" });
          return;
        }
        if (action === 'retry-report') {
          const facts = this.orchestrator.getAssignmentFacts(sessionId)!;
          if (expected.assignerSessionId !== facts.spec.assignerSessionId || expected.taskId !== facts.taskId || expected.assignedAt !== facts.assignedAt ||
              expected.generation !== facts.generation || expected.reportKey !== facts.reportKey || !facts.report || facts.report.reportId !== body.reportId) {
            this.sendJson(res,409,{error:'stale_report'}); return;
          }
          const out = this.orchestrator.retryReport(sessionId, facts.report.reportId);
          this.sendJson(res,out.ok ? 200 : 409,out); return;
        }
        if (action === "retry-review") {
          const out = this.orchestrator.retryReview(sessionId, expected, body.userRequested === undefined || body.userRequested === true);
          this.sendJson(res, out.ok ? 200 : 409, out);
          return;
        }
        const revision = body.revision;
        if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
          this.sendJson(res, 400, { error: "invalid_verdict_revision" });
          return;
        }
        const out = action === "claim-verdict"
          ? this.orchestrator.claimVerdict(sessionId, expected, revision)
          : this.orchestrator.concludeAssignment(sessionId, expected, revision);
        this.sendJson(res, out.ok ? 200 : 409, out);
        return;
      }

      const spaceGovernMatch = /^\/api\/v1\/bunny\/spaces\/([^/]+)\/govern$/.exec(pathname);
      // A distinct endpoint lets newer clients preview safely against hosts that ignore preview flags.
      const previewOnly = pathname === "/api/v1/bunny/spaces/governance/preview";
      if (method === "POST" && (spaceGovernMatch || previewOnly)) {
        const body = await this.readJsonBody(req);
        const source = spaceGovernMatch ? decodeURIComponent(spaceGovernMatch[1]!) : body.sourceSpaceId;
        const input = typeof source === "string" && source.trim()
          ? governanceInput(source, previewOnly ? { ...body, preview: true } : body) : undefined;
        if (!input) {
          this.sendJson(res, 400, { error: "invalid_governance_input" });
          return;
        }
        const out = this.orchestrator.governSpace(input);
        this.sendJson(res, out.ok ? 200 : 409, out);
        return;
      }

      if (pathname === "/api/v1/bunny/cron/jobs") {
        if (method === "GET") {
          this.sendJson(res, 200, { jobs: this.hostStore.listCronJobs() });
          return;
        }
        if (method === "POST") {
          const body = await this.readJsonBody(req);
          const nowMs = Date.now();
          const job = {
            jobId: typeof body.jobId === "string" && body.jobId.trim() ? body.jobId.trim() : `cron_${crypto.randomUUID().slice(0, 8)}`,
            name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : "定时任务",
            cronExpression: typeof body.cronExpression === "string" ? body.cronExpression : null,
            runAtMs: typeof body.runAtMs === "number" ? body.runAtMs : null,
            timezone: typeof body.timezone === "string" ? body.timezone : "UTC",
            sessionId: typeof body.sessionId === "string" ? body.sessionId : this.bridge.mainSessionId,
            spaceId: typeof body.spaceId === "string" ? body.spaceId : null,
            prompt: typeof body.prompt === "string" ? body.prompt : "",
            originChannel: typeof body.originChannel === "string" ? body.originChannel : "desktop",
            enabled: body.enabled !== false,
            lastRunAtMs: null,
            nextRunAtMs: null,
            createdAtMs: nowMs,
            updatedAtMs: nowMs,
          };
          if(job.jobId.startsWith('gcron_'))return this.sendJson(res,409,{error:'goal_schedule_owned'});
          try {
            const scheduled = this.cronScheduler?.upsertJob(job) ?? prepareCronJob(job, nowMs);
            if (!this.cronScheduler) this.hostStore.upsertCronJob(scheduled);
            this.sendJson(res, 201, scheduled);
          } catch {
            this.sendJson(res, 400, { error: "invalid_schedule" });
          }
          return;
        }
      }

      if (method === "GET" && pathname === "/api/v1/bunny/cron/runs") {
        const jobId = url.searchParams.get("jobId") ?? undefined;
        this.sendJson(res, 200, { runs: this.hostStore.listCronRuns(jobId) });
        return;
      }

      const cronDelMatch = /^\/api\/v1\/bunny\/cron\/jobs\/([^/]+)$/.exec(pathname);
      if (method === "DELETE" && cronDelMatch) {
        const ok = this.hostStore.deleteCronJob(decodeURIComponent(cronDelMatch[1]!));
        this.sendJson(res, ok ? 200 : 404, { deleted: ok });
        return;
      }

      const controlsRoute=/^\/api\/v1\/bunny\/sessions\/([^/]+)\/controls$/.exec(pathname);
      if(controlsRoute && (method==='GET'||method==='POST')){
        const sid=decodeURIComponent(controlsRoute[1]!);
        const body=method==='POST'?await this.readJsonBody(req):undefined;
        if(sid!==this.bridge.mainSessionId&&!this.hostStore.listChatSessions().some(s=>s.sessionId===sid))return this.sendJson(res,404,{error:'session_not_found'});
        const controls=this.agentRuntime.controls;
        try{
          if(body){
            controls.change(sid,body,this.agentRuntime.isSessionBusy(sid)||this.agentRuntime.goals.read(sid)?.status==='active');
            if(['reset','flag','shell'].includes(String(body.action)))this.agentRuntime.getPermissionGate().revokeSessionGrants(sid);
          }
          return this.sendJson(res,200,controls.snapshot(sid,this.outlet.listChannels()));
        }catch(error){if(error instanceof ControlError)return this.sendJson(res,error.status,{error:error.message});throw error;}
      }
      const goalRoute = /^\/api\/v1\/bunny\/sessions\/([^/]+)\/goal$/.exec(pathname);
      if (goalRoute && (method === 'GET' || method === 'POST')) {
        const sid = decodeURIComponent(goalRoute[1]!);
        if (sid !== this.bridge.mainSessionId && !this.hostStore.listChatSessions().some(s => s.sessionId === sid)) {
          return this.sendJson(res,404,{error:'session_not_found'});
        }
        const goals = this.agentRuntime.goals;
        if (method === 'POST') {
          const body=await this.readJsonBody(req);
          if(sid!==this.bridge.mainSessionId&&!this.hostStore.listChatSessions().some(s=>s.sessionId===sid))return this.sendJson(res,404,{error:'session_not_found'});
          const error = goals.change(sid, body);
          if (error) return this.sendJson(res,error === 'invalid_goal' ? 400 : 409,{error});
        }
        return this.sendJson(res,200,{goal:goals.wire(sid)});
      }
      if (pathname === '/api/v1/bunny/memory/review') {
        if (method === 'POST') {
          const body = await this.readJsonBody(req);
          if (typeof body.action !== 'string' || typeof body.baseRevision !== 'number'
            || !this.hostStore.reviewMemory(body.action, String(body.id ?? ''), body.baseRevision)) {
            return this.sendJson(res,409,{error:'memory_review_stale'});
          }
        }
        if (method === 'GET' || method === 'POST') return this.sendJson(res,200,this.hostStore.memoryReview());
      }
      if (pathname === '/api/v1/bunny/memory') {
        if (method === 'GET') {
          const entries = this.hostStore.searchMemoryEntries(url.searchParams.get('q') ?? '',
            url.searchParams.get('spaceId'), url.searchParams.get('sessionId'));
          return this.sendJson(res,200,{ ...this.hostStore.memoryPolicy(), entries });
        }
        if (method === 'POST') {
          const body = await this.readJsonBody(req);
          if (!this.hostStore.memoryPolicy().enabled) return this.sendJson(res,403,{error:'memory_disabled'});
          const now = Date.now();
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() || null : null;
          const entry = {
            id: `mem_${crypto.randomUUID()}`, scope: (body.scope ?? (sessionId ? 'session' : 'global')) as 'global'|'space'|'session',
            spaceId: typeof body.spaceId === 'string' ? body.spaceId.trim() || null : null, sessionId,
            title: typeof body.title === 'string' ? body.title : '记忆条目',
            content: typeof body.content === 'string' ? body.content : '', sourceSessionId: sessionId,
            tags: Array.isArray(body.tags) ? body.tags.map(String) : [], createdAtMs: now, updatedAtMs: now,
          };
          try { this.hostStore.proposeMemory(entry); }
          catch (err) {
            if (err instanceof Error && err.message === 'invalid_memory') return this.sendJson(res,400,{error:err.message});
            throw err;
          }
          return this.sendJson(res,201,{ ...entry, pending: true });
        }
      }

      // Durable Session Queue Inspection / Edit / Cancel (H4 / §6)
      const sessQueueMatch = /^\/api\/v1\/bunny\/sessions\/([^/]+)\/queue$/.exec(pathname);
      if (sessQueueMatch && method === "GET") {
        const sid = decodeURIComponent(sessQueueMatch[1]!);
        this.sendJson(res, 200, { sessionId: sid, queue: this.hostStore.listPendingTurnQueue(sid) });
        return;
      }
      const sessQueueItemMatch = /^\/api\/v1\/bunny\/sessions\/([^/]+)\/queue\/([^/]+)$/.exec(pathname);
      if (sessQueueItemMatch) {
        const msgId = decodeURIComponent(sessQueueItemMatch[2]!);
        const sid = decodeURIComponent(sessQueueItemMatch[1]!);
        if (!this.hostStore.listPendingTurnQueue(sid).some(m => m.messageId === msgId && m.origin === "user")) {
          this.sendJson(res, 404, { error: "queued_message_not_found" });
          return;
        }
        if (method === "PATCH") {
          const body = await this.readJsonBody(req);
          const ok = this.hostStore.updateQueuedTurnMessage(msgId, {
            text: typeof body.text === "string" ? body.text : undefined,
            mode: body.mode === "preempt" || body.mode === "next_turn" ? body.mode : undefined,
          });
          this.sendJson(res, ok ? 200 : 409, { ok, messageId: msgId });
          return;
        }
        if (method === "DELETE") {
          const ok = this.hostStore.cancelQueuedTurnMessage(msgId);
          this.sendJson(res, ok ? 200 : 409, { cancelled: ok, messageId: msgId });
          return;
        }
      }

      // Session Fork (H5): freezes history boundary and NEVER inherits session permission grants
      const sessForkMatch = /^\/api\/v1\/bunny\/sessions\/([^/]+)\/fork$/.exec(pathname);
      if (sessForkMatch && method === "POST") {
        const sourceSessionId = decodeURIComponent(sessForkMatch[1]!);
        const body = await this.readJsonBody(req);
        const newSessionId = `mvs_fork_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
        const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : `分叉会话 · ${sourceSessionId.slice(-4)}`;
        const upToMessageId = typeof body.upToMessageId === "string" ? body.upToMessageId : undefined;
        if (body.upToMessageId !== undefined && (upToMessageId === undefined || this.hostStore.messageTime(sourceSessionId, upToMessageId) === undefined)) {
          this.sendJson(res, 400, { error: "invalid_fork_boundary" });
          return;
        }
        const copiedCount = this.hostStore.forkSessionMessages(sourceSessionId, newSessionId, upToMessageId);
        const forked = this.hostStore.upsertChatSession({
          sessionId: newSessionId,
          title,
          spaceId: typeof body.spaceId === "string" ? body.spaceId : null,
          isPrimary: false,
        });
        // Hydrate bridge memory & guarantee zero permission inheritance
        const copiedMsgs = this.hostStore.listPersistedMessages(newSessionId);
        this.bridge.hydrateMessages(newSessionId, copiedMsgs);
        this.agentRuntime.getPermissionGate().clearSessionGrants(newSessionId);
        this.publishEvent("bunny.sessions.updated", { sessions: this.listSessionSummaries() });
        this.sendJson(res, 201, { ...forked, copiedMessages: copiedCount, inheritedPermissions: false });
        return;
      }

      // Frozen Turn Model Audit Trail (H2 / Scenario 05)
      if (method === "GET" && pathname === "/api/v1/runtime/turn-audits") {
        const sid = url.searchParams.get("sessionId") ?? undefined;
        const limit = Number(url.searchParams.get("limit") ?? 50) || 50;
        this.sendJson(res, 200, { audits: this.hostStore.listTurnModelAudits(sid, limit) });
        return;
      }

      // Working-State History / Supersede / Withdraw (§7.3)
      if (method === "GET" && pathname === "/api/v1/bunny/working-state/history") {
        this.sendJson(res, 200, { events: this.bridge.listWorkingStateHistory(100) });
        return;
      }
      const wsSupMatch = /^\/api\/v1\/bunny\/working-state\/([^/]+)\/supersede$/.exec(pathname);
      if (method === "POST" && wsSupMatch) {
        const body = await this.readJsonBody(req);
        const rep = this.bridge.supersedeWorkingState(
          decodeURIComponent(wsSupMatch[1]!),
          String(body.content ?? "").trim(),
          body.kind as WorkingStateKind | undefined
        );
        this.sendJson(res, rep ? 200 : 404, rep ?? { error: "entry_not_found" });
        return;
      }
      const wsWdrMatch = /^\/api\/v1\/bunny\/working-state\/([^/]+)\/withdraw$/.exec(pathname);
      if (method === "POST" && wsWdrMatch) {
        const body = await this.readJsonBody(req);
        const ok = this.bridge.withdrawWorkingState(
          decodeURIComponent(wsWdrMatch[1]!),
          typeof body.reason === "string" ? body.reason : "withdrawn"
        );
        this.sendJson(res, ok ? 200 : 404, { withdrawn: ok });
        return;
      }

      // H8 Worktree inspection & cleanup
      if (method === "GET" && pathname === "/api/v1/bunny/worktrees") {
        this.sendJson(res, 200, { worktrees: this.worktreeService?.listAllocations() ?? [] });
        return;
      }
      const wtDiffMatch = /^\/api\/v1\/bunny\/worktrees\/([^/]+)\/diff$/.exec(pathname);
      if (method === "GET" && wtDiffMatch) {
        const report = await this.worktreeService?.getDiff(decodeURIComponent(wtDiffMatch[1]!));
        this.sendJson(res, report ? 200 : 404, report ?? { error: "worktree_not_found" });
        return;
      }
      const wtDelMatch = /^\/api\/v1\/bunny\/worktrees\/([^/]+)$/.exec(pathname);
      if (method === "DELETE" && wtDelMatch) {
        const out = await this.worktreeService?.cleanup(decodeURIComponent(wtDelMatch[1]!));
        this.sendJson(res, out?.cleaned ? 200 : 404, out ?? { cleaned: false });
        return;
      }

      // B7 Manual / deterministic Cron tick
      if (method === "POST" && pathname === "/api/v1/bunny/cron/tick") {
        const body = await this.readJsonBody(req);
        const nowMs = typeof body.nowMs === "number" ? body.nowMs : undefined;
        const out = (await this.cronScheduler?.tick(nowMs)) ?? { triggered: [], skipped: 0 };
        this.sendJson(res, 200, out);
        return;
      }

      // A grant narrows the paired transport's scope; it never exempts the caller from authentication.
      const linkRoute = /^\/api\/v1\/bunny\/artifact-links\/([a-f0-9-]{36})$/.exec(pathname);
      const linked = method === 'GET' && linkRoute ? this.bridge.resolveArtifactGrant(linkRoute[1]!) : undefined;
      if (linkRoute && !linked) return this.sendJson(res,410,{error:'artifact_grant_revoked'});
      const artDlMatch = linked ? ['',linked.id,'download'] : /^\/api\/v1\/bunny\/artifacts\/([^/]+)\/(download|content|read|revoke|grant|revoke-link)$/.exec(pathname);
      if (artDlMatch && method === (["read", "revoke", "grant", "revoke-link"].includes(artDlMatch[2]!) ? "POST" : "GET")) {
        const art = this.bridge.getArtifact(decodeURIComponent(artDlMatch[1]!));
        if (!art) return this.sendJson(res, 404, { error: "artifact_not_found" });
        if (artDlMatch[2] === "revoke") {
          const body = await this.readJsonBody(req);
          if (body.sessionId !== art.sessionId) return this.sendJson(res, 403, { error: "wrong_artifact_owner" });
          if (body.version !== undefined && body.version !== this.bridge.artifactAccess(art.id).version) {
            return this.sendJson(res,409,{error:'stale_artifact_version'});
          }
          this.bridge.revokeArtifact(art.id);
          return this.sendJson(res, 200, { revoked: true });
        }
        if (artDlMatch[2] === 'grant' || artDlMatch[2] === 'revoke-link') {
          const body = await this.readJsonBody(req);
          if (body.sessionId !== art.sessionId) return this.sendJson(res,403,{error:'wrong_artifact_owner'});
          if (artDlMatch[2] === 'revoke-link') {
            if (body.version !== undefined && body.version !== this.bridge.artifactAccess(art.id).version) return this.sendJson(res,409,{error:'stale_artifact_version'});
            const revoked = typeof body.grantId === 'string' && this.bridge.revokeArtifactGrant(art.id,body.grantId);
            return this.sendJson(res,revoked?200:404,{revoked});
          }
          const ttl = body.ttlMs ?? 3600000;
          if (typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl<1 || ttl>86400000 || typeof body.version !== 'string') return this.sendJson(res,400,{error:'invalid_grant'});
          const grant = this.bridge.createArtifactGrant(art.id,body.version,ttl);
          return this.sendJson(res,grant?201:409,grant ?? {error:'stale_artifact_version'});
        }
        const access = this.bridge.artifactAccess(art.id);
        if (access.revoked) return this.sendJson(res, 410, { error: "artifact_revoked" });
        const resolved = access.version ? this.bridge.artifactSnapshot(art.id) : path.resolve(this.workspaceRoot, art.path);
        const roots = access.version ? [path.dirname(resolved)] : [this.workspaceRoot, path.resolve(this.dataDir ?? path.dirname(this.hostStore.dbPath), "attachments")];
        if (!withinRoots(resolved, roots)) return this.sendJson(res, 403, { error: "artifact_path_forbidden" });
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          this.sendJson(res, 404, { error: "artifact_file_missing" });
          return;
        }
        const bytes = fs.readFileSync(resolved);
        const versionHash = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16);
        if (access.version && access.version !== versionHash) return this.sendJson(res, 409, { error: "artifact_snapshot_changed" });
        if (artDlMatch[2] === "read") {
          const body = await this.readJsonBody(req);
          if (body.version !== versionHash || !Number.isSafeInteger(body.baseRevision) || !this.bridge.markArtifactRead(art.id, versionHash, Number(body.baseRevision))) {
            return this.sendJson(res, 409, { error: "stale_artifact_read", ...this.bridge.artifactAccess(art.id) });
          }
          return this.sendJson(res, 200, this.bridge.artifactAccess(art.id));
        }
        if (linked && linked.version !== versionHash) return this.sendJson(res,409,{error:"stale_link_version"});
        const expectedVer = (url.searchParams.get("expectedVersion") ?? String(req.headers["if-match"] ?? "").replace(/"/g, "")).trim();
        if (expectedVer && expectedVer !== versionHash) {
          this.sendJson(res, 409, {
            error: "ARTIFACT_CHANGED",
            artifactId: art.id,
            expectedVersion: expectedVer,
            currentVersion: versionHash,
          });
          return;
        }
        if (url.searchParams.get('format') === 'chunk') {
          // JSON-only relay. Bind every bounded part to the same snapshot, never to a mutable source path.
          const offset = Number(url.searchParams.get('offset') ?? 0);
          if (!access.version || !expectedVer || !Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length) {
            return this.sendJson(res,400,{error:'invalid_artifact_range'});
          }
          res.setHeader('Cache-Control','no-store');
          return this.sendJson(res,200,{id:art.id,version:versionHash,offset,total:bytes.length,
            data:bytes.subarray(offset,offset+192*1024).toString('base64')});
        }
        res.writeHead(200, {
          "Content-Type": art.mimeType || "application/octet-stream",
          "Content-Length": String(bytes.length),
          "ETag": `"${versionHash}"`,
          "X-Artifact-Version": versionHash,
          "X-Artifact-Read-Revision": String(access.revision),
          "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(art.name)}`,
        });
        res.end(bytes);
        return;
      }

      // Decision Model Config Routes (V3)
      if (method === "GET" && pathname === "/api/v1/agent/decision") {
        this.sendJson(res, 200, this.agentRuntime.getDecisionConfig());
        return;
      }

      if (method === "PUT" && pathname === "/api/v1/agent/decision") {
        const body = await this.readJsonBody(req);
        const updated = this.agentRuntime.updateDecisionConfig(body);
        this.sendJson(res, 200, updated);
        return;
      }

      // Bounded Workspace Host Terminal Exec (V3 · replaces empty stub)
      if (method === "POST" && pathname === "/api/v1/host/terminal/exec") {
        const body = await this.readJsonBody(req);
        const command = typeof body.command === "string" ? body.command.trim() : "";
        if (!command) {
          this.sendJson(res, 400, { error: "command_required" });
          return;
        }
        if (/(?:\brm\s+-rf\s+\/(?:\s|$)|\bformat\s+[a-z]:|\bshutdown\b|\bmkfs\b)/i.test(command)) {
          this.sendJson(res, 403, { error: "dangerous_command_blocked" });
          return;
        }
        const relCwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
        const rootAbs = path.resolve(this.workspaceRoot);
        const targetCwd = relCwd ? path.resolve(rootAbs, relCwd) : rootAbs;
        if (!targetCwd.startsWith(rootAbs) || !fs.existsSync(targetCwd)) {
          this.sendJson(res, 403, { error: "cwd_outside_workspace_or_missing" });
          return;
        }
        const timeoutMs = Math.min(30_000, Math.max(1000, Number(body.timeoutMs ?? 15_000) || 15_000));
        const started = Date.now();
        const MAX_CAP = 32_768;
        try {
          const { stdout, stderr } = await execAsync(command, {
            cwd: targetCwd,
            timeout: timeoutMs,
            maxBuffer: MAX_CAP * 4,
            windowsHide: true,
          });
          const outStr = String(stdout ?? "");
          const errStr = String(stderr ?? "");
          const truncated = outStr.length > MAX_CAP || errStr.length > MAX_CAP;
          const payload: HostTerminalExecResult = {
            ok: true,
            command,
            cwd: targetCwd,
            exitCode: 0,
            stdout: outStr.slice(0, MAX_CAP),
            stderr: errStr.slice(0, MAX_CAP),
            timedOut: false,
            truncated,
            durationMs: Math.max(0, Date.now() - started),
          };
          this.sendJson(res, 200, payload);
        } catch (err) {
          const e = err as { code?: number | string; killed?: boolean; stdout?: string; stderr?: string; message?: string };
          const outStr = String(e.stdout ?? "");
          const errStr = String(e.stderr ?? e.message ?? "");
          const payload: HostTerminalExecResult = {
            ok: false,
            command,
            cwd: targetCwd,
            exitCode: typeof e.code === "number" ? e.code : 1,
            stdout: outStr.slice(0, MAX_CAP),
            stderr: errStr.slice(0, MAX_CAP),
            timedOut: Boolean(e.killed),
            truncated: outStr.length > MAX_CAP || errStr.length > MAX_CAP,
            durationMs: Math.max(0, Date.now() - started),
          };
          this.sendJson(res, 200, payload);
        }
        return;
      }

      // Live Agent Runtime Configuration & Probe Routes
      if (method === "GET" && pathname === "/api/v1/runtime/config") {
        this.sendJson(res, 200, this.agentRuntime.getConfigView());
        return;
      }

      if (method === "PUT" && pathname === "/api/v1/runtime/config") {
        const body = await this.readJsonBody(req);
        const updated = this.agentRuntime.updateConfig(body);
        this.publishEvent("bunny.runtime.config_updated", { config: updated });
        this.sendJson(res, 200, updated);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/runtime/test") {
        const result = await this.agentRuntime.testConnection();
        this.sendJson(res, 200, result);
        return;
      }

      // Pluggable pi-style WebSearch & Safe web_fetch Routes
      if (method === "GET" && pathname === "/api/v1/search/config") {
        this.sendJson(res, 200, this.searchRegistry.getConfigView());
        return;
      }

      if (method === "PUT" && pathname === "/api/v1/search/config") {
        const body = await this.readJsonBody(req);
        const updated = this.searchRegistry.updateConfig(body);
        this.publishEvent("bunny.search.config_updated", { config: updated });
        this.sendJson(res, 200, updated);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/search/test") {
        const body = await this.readJsonBody(req);
        const query = typeof body.query === "string" && body.query.trim() ? body.query.trim() : "Maxmini agent harness";
        const provider = typeof body.provider === "string" ? body.provider : undefined;
        const maxResults = typeof body.maxResults === "number" ? body.maxResults : undefined;
        const result = await this.searchRegistry.search({ query, provider, maxResults });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/search/fetch") {
        const body = await this.readJsonBody(req);
        const targetUrl = typeof body.url === "string" ? body.url.trim() : "";
        if (!targetUrl) {
          this.sendJson(res, 400, { error: "url_required" });
          return;
        }
        const maxMarkdownChars = typeof body.maxChars === "number" ? body.maxChars : undefined;
        const result = await this.searchRegistry.fetchPage(targetUrl, { maxMarkdownChars });
        this.sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      // MiniMax Code Plugin V1 & SKILL.md Native Extension Routes
      if (method === "GET" && pathname === "/api/v1/extensions") {
        this.sendJson(res, 200, this.extensionRegistry.getSnapshot());
        return;
      }

      if (method === "GET" && pathname === "/api/v1/extensions/plugins") {
        const snap = this.extensionRegistry.getSnapshot();
        this.sendJson(res, 200, {
          plugins: snap.plugins,
          mcpServers: snap.mcpServers,
          subagents: snap.subagents,
          hooks: snap.hooks,
          diagnostics: snap.diagnostics,
          stats: snap.stats,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/extensions/skills") {
        const snap = this.extensionRegistry.getSnapshot();
        this.sendJson(res, 200, {
          skills: snap.skills,
          diagnostics: snap.diagnostics,
          stats: snap.stats,
        });
        return;
      }

      const skillDetailMatch = /^\/api\/v1\/extensions\/skills\/([^/]+)$/.exec(pathname);
      if (method === "GET" && skillDetailMatch) {
        const id = decodeURIComponent(skillDetailMatch[1]!);
        const detail = this.extensionRegistry.getSkillDetail(id);
        if (!detail) {
          this.sendJson(res, 404, { error: "skill_not_found", id });
          return;
        }
        this.sendJson(res, 200, detail);
        return;
      }

      if (method === "PUT" && pathname === "/api/v1/extensions/config") {
        const body = await this.readJsonBody(req);
        const updated = this.extensionRegistry.updateConfig({
          compatibilityReadOnlyEnabled:
            typeof body.compatibilityReadOnlyEnabled === "boolean" ? body.compatibilityReadOnlyEnabled : undefined,
          includeCompatSkillDirs:
            typeof body.includeCompatSkillDirs === "boolean" ? body.includeCompatSkillDirs : undefined,
          mcpEnabled: typeof body.mcpEnabled === "boolean" ? body.mcpEnabled : undefined,
          hooksEnabled: typeof body.hooksEnabled === "boolean" ? body.hooksEnabled : undefined,
          allowReadOnlyPluginHooks:
            typeof body.allowReadOnlyPluginHooks === "boolean" ? body.allowReadOnlyPluginHooks : undefined,
        });
        this.publishEvent("bunny.extensions.updated", { stats: updated.stats, config: updated.config });
        this.sendJson(res, 200, updated);
        return;
      }

      const pluginToggleMatch = /^\/api\/v1\/extensions\/plugins\/([^/]+)\/toggle$/.exec(pathname);
      if (method === "POST" && pluginToggleMatch) {
        const id = decodeURIComponent(pluginToggleMatch[1]!);
        const body = await this.readJsonBody(req);
        if (typeof body.enabled !== "boolean") {
          throw new ExtensionValidationError("Field 'enabled' must be boolean.");
        }
        const updated = this.extensionRegistry.setPluginEnabled(id, body.enabled);
        this.publishEvent("bunny.extensions.updated", { pluginId: id, enabled: body.enabled, stats: updated.stats });
        this.sendJson(res, 200, updated);
        return;
      }

      const skillToggleMatch = /^\/api\/v1\/extensions\/skills\/([^/]+)\/toggle$/.exec(pathname);
      if (method === "POST" && skillToggleMatch) {
        const id = decodeURIComponent(skillToggleMatch[1]!);
        const body = await this.readJsonBody(req);
        if (typeof body.enabled !== "boolean") {
          throw new ExtensionValidationError("Field 'enabled' must be boolean.");
        }
        const updated = this.extensionRegistry.setSkillEnabled(id, body.enabled);
        this.publishEvent("bunny.extensions.updated", { skillId: id, enabled: body.enabled, stats: updated.stats });
        this.sendJson(res, 200, updated);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/extensions/reload") {
        const body = await this.readJsonBody(req);
        const discoverMcp = body.discoverMcp !== false;
        const updated = await this.extensionRegistry.reload({ discoverMcp });
        this.publishEvent("bunny.extensions.reloaded", { stats: updated.stats, loadedAtMs: updated.loadedAtMs });
        this.sendJson(res, 200, updated);
        return;
      }

      // Utility / Helper Model Routes (Alma full utility capability mapping)
      if (method === "GET" && pathname === "/api/v1/utility/config") {
        this.sendJson(res, 200, this.utilityModel.getConfigView());
        return;
      }

      if (method === "PUT" && pathname === "/api/v1/utility/config") {
        const body = await this.readJsonBody(req);
        const updated = this.utilityModel.updateConfig(body as Record<string, unknown>);
        this.publishEvent("bunny.utility.config_updated", { config: updated });
        this.sendJson(res, 200, updated);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/test") {
        const result = await this.utilityModel.testConnection();
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/title") {
        const body = await this.readJsonBody(req);
        const messages = Array.isArray(body.messages)
          ? (body.messages as Array<{ role: "user" | "assistant"; content: string }>)
          : [];
        const result = await this.utilityModel.generateTitle({
          sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
          spaceId: typeof body.spaceId === "string" ? body.spaceId : undefined,
          messages,
          maxLength: typeof body.maxLength === "number" ? body.maxLength : undefined,
          language: typeof body.language === "string" ? body.language : undefined,
          customInstructions: typeof body.customInstructions === "string" ? body.customInstructions : undefined,
        });
        if (result.sessionId || result.spaceId) {
          this.publishEvent("bunny.thread.title_updated", {
            sessionId: result.sessionId ?? null,
            spaceId: result.spaceId ?? null,
            title: result.title,
            source: result.source,
          });
        }
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/prompt/optimize") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.optimizePrompt({
          draft: typeof body.draft === "string" ? body.draft : "",
          mode: (body.mode as "chat" | "task" | "remote" | undefined) ?? "chat",
          language: typeof body.language === "string" ? body.language : undefined,
          contextSummary: typeof body.contextSummary === "string" ? body.contextSummary : undefined,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/prompt/generate") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.generatePrompt({
          goal: typeof body.goal === "string" ? body.goal : "",
          kind: (body.kind as "task" | "code" | "research" | "image" | undefined) ?? "task",
          constraints: Array.isArray(body.constraints) ? body.constraints.map(String) : undefined,
          audience: typeof body.audience === "string" ? body.audience : undefined,
          language: typeof body.language === "string" ? body.language : undefined,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/suggestions") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.generateSuggestions({
          assistantMessage: typeof body.assistantMessage === "string" ? body.assistantMessage : "",
          recentUserMessage: typeof body.recentUserMessage === "string" ? body.recentUserMessage : undefined,
          maxSuggestions: typeof body.maxSuggestions === "number" ? body.maxSuggestions : undefined,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/summarize") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.summarizeSession({
          sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
          messages: Array.isArray(body.messages)
            ? (body.messages as Array<{ role: "user" | "assistant"; content: string }>)
            : [],
          mode: (body.mode as "progress" | "compact" | "daily" | undefined) ?? "progress",
          maxBullets: typeof body.maxBullets === "number" ? body.maxBullets : undefined,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/dictation/polish") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.polishDictation({
          transcript: typeof body.transcript === "string" ? body.transcript : "",
          language: typeof body.language === "string" ? body.language : undefined,
          contextHint: typeof body.contextHint === "string" ? body.contextHint : undefined,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/translate") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.liveTranslate({
          blocks: Array.isArray(body.blocks) ? body.blocks.map(String) : [],
          targetLanguage: typeof body.targetLanguage === "string" ? body.targetLanguage : "zh-CN",
          sourceLanguage: typeof body.sourceLanguage === "string" ? body.sourceLanguage : undefined,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/tool-group-summary") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.summarizeToolGroup({
          tools: Array.isArray(body.tools)
            ? (body.tools as Array<{ name: string; target?: string; status?: "running" | "done" | "error" }>)
            : [],
          language: typeof body.language === "string" ? body.language : undefined,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/git-commit") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.generateGitCommit({
          diffSummary: typeof body.diffSummary === "string" ? body.diffSummary : "",
          files: Array.isArray(body.files) ? body.files.map(String) : undefined,
          language: body.language as "en" | "zh" | "zh-TW" | "ja" | "ko" | undefined,
          conventional: typeof body.conventional === "boolean" ? body.conventional : true,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/slug") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.generateSlugAndGoal({
          text: typeof body.text === "string" ? body.text : "",
          prefix: typeof body.prefix === "string" ? body.prefix : undefined,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/utility/extract") {
        const body = await this.readJsonBody(req);
        const result = await this.utilityModel.extractMemoryAndSkills({
          messages: Array.isArray(body.messages)
            ? (body.messages as Array<{ role: "user" | "assistant"; content: string }>)
            : [],
          bashCommand: typeof body.bashCommand === "string" ? body.bashCommand : undefined,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/host/terminal/sessions") {
        const body = await this.readJsonBody(req);
        const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd : this.workspaceRoot;
        this.sendJson(res, 201, {
          sessionId: `term_${Date.now().toString(36)}`,
          shell: process.platform === "win32" ? "pwsh" : "zsh",
          cwd,
          status: "ready",
        });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/bunny/workbench") {
        this.sendJson(res, 200, await this.projector.readSnapshot(this.seq));
        return;
      }

      if (method === "GET" && pathname === "/api/v1/bunny/spaces") {
        this.sendJson(res, 200, { spaces: this.bridge.listSpaces({ includeArchived: url.searchParams.get("includeArchived") === "true" }) });
        return;
      }

      if (method === "POST" && pathname === "/api/v1/bunny/spaces") {
        const body = await this.readJsonBody(req);
        if (typeof body.name !== "string" || !body.name.trim()) {
          this.sendJson(res, 400, { error: "name_required" });
          return;
        }
        const space = this.bridge.createSpace({
          name: body.name.trim(),
          goal: typeof body.goal === "string" ? body.goal : "",
          uiColor: typeof body.uiColor === "string" ? body.uiColor : null,
          projects: Array.isArray(body.projects) ? (body.projects as string[]) : [],
          initialContextMd: typeof body.initialContextMd === "string" ? body.initialContextMd : undefined,
        });
        this.sendJson(res, 201, space);
        return;
      }

      const spacePatchMatch = /^\/api\/v1\/bunny\/spaces\/([^/]+)$/.exec(pathname);
      if (method === "PATCH" && spacePatchMatch) {
        const body = await this.readJsonBody(req);
        if (body.expectedRevision !== undefined && !Number.isSafeInteger(body.expectedRevision)) {
          this.sendJson(res, 400, { error: "invalid_space_revision" });
          return;
        }
        const updated = this.bridge.updateSpace(decodeURIComponent(spacePatchMatch[1]!), {
          expectedRevision: body.expectedRevision as number | undefined,
          name: typeof body.name === "string" ? body.name : undefined,
          goal: typeof body.goal === "string" ? body.goal : undefined,
          uiColor: body.uiColor === null || typeof body.uiColor === "string" ? body.uiColor : undefined,
          projects: Array.isArray(body.projects) ? (body.projects as string[]) : undefined,
        });
        if (!updated) {
          this.sendJson(res, 404, { error: "space_not_found" });
          return;
        }
        this.sendJson(res, 200, updated);
        return;
      }

      const ctxMatch = /^\/api\/v1\/bunny\/spaces\/([^/]+)\/context$/.exec(pathname);
      if (ctxMatch) {
        const spaceId = decodeURIComponent(ctxMatch[1]!);
        if (method === "GET") {
          this.sendJson(res, 200, this.bridge.readSpaceContext(spaceId));
          return;
        }
        if (method === "PUT") {
          const body = await this.readJsonBody(req);
          const { expectedRevision, sections, tidy } = body;
          if(tidy===true&&!this.agentRuntime.controls.enabled('tidy'))return this.sendJson(res,403,{error:'tidy_disabled'});
          const summary = body.summary ?? body.content;
          const actor = body.actorSessionId ?? body.sessionId;
          if ((body.actorSessionId !== undefined && body.actorSessionId !== this.bridge.mainSessionId)
            || (body.sessionId !== undefined && body.sessionId !== this.bridge.mainSessionId)) {
            this.sendJson(res, 403, { error: "space_context_read_only" });
            return;
          }
          if ((typeof expectedRevision !== "string" && typeof expectedRevision !== "number")
            || (body.content !== undefined && body.summary !== undefined)
            || (tidy !== undefined && typeof tidy !== "boolean")
            || (sections === undefined ? typeof summary !== "string" : summary !== undefined || !sections || typeof sections !== "object"
              || (Array.isArray(sections) && sections.some(s => !s || typeof s !== "object")))) {
            this.sendJson(res, 400, { error: "content_or_sections_and_expectedRevision_required" });
            return;
          }
          const updated = this.bridge.writeSpaceContext(spaceId,
            { summary: summary as string | undefined, sections: sections as Record<string, string> | undefined, tidy },
            expectedRevision, actor as string | undefined);
          this.sendJson(res, 200, updated);
          return;
        }
      }

      if (method === "GET" && pathname === "/api/v1/bunny/working-state") {
        this.sendJson(res, 200, { entries: this.bridge.listWorkingState() });
        return;
      }
      if (method === "POST" && pathname === "/api/v1/bunny/working-state") {
        const body = await this.readJsonBody(req);
        const entry = this.bridge.addWorkingState(
          (body.kind as WorkingStateKind) ?? "constraint",
          String(body.content ?? "")
        );
        this.sendJson(res, 201, entry);
        return;
      }
      const wsDelMatch = /^\/api\/v1\/bunny\/working-state\/([^/]+)$/.exec(pathname);
      if (method === "DELETE" && wsDelMatch) {
        const closed = this.bridge.closeWorkingState(decodeURIComponent(wsDelMatch[1]!));
        this.sendJson(res, closed ? 200 : 404, { closed });
        return;
      }

      if (method === "GET" && pathname === "/api/v1/bunny/assignments") {
        const spaceId = url.searchParams.get("spaceId") ?? undefined;
        const state = (url.searchParams.get("state") ?? undefined) as AssignmentState | undefined;
        this.sendJson(res, 200, { assignments: this.bridge.listAssignments({ spaceId, state }).map(row=>this.assignmentView(row)) });
        return;
      }

      const assignStopMatch = /^\/api\/v1\/bunny\/assignments\/([^/]+)\/stop$/.exec(pathname);
      if (method === "POST" && assignStopMatch) {
        const targetId = decodeURIComponent(assignStopMatch[1]!);
        if (this.orchestrator.getAssignmentFacts(targetId)) {
          const body = await this.readJsonBody(req);
          if (this.staleAssignment(targetId, body)) { this.sendJson(res, 409, {error:'stale_assignment'}); return; }
          const result = this.orchestrator.stopAssignment(targetId, String(body.assignerSessionId ?? this.bridge.mainSessionId));
          this.sendJson(res, result.ok ? 200 : 409, result.ok ? this.bridge.getAssignment(targetId) : result);
          return;
        }
        const stopped = this.bridge.stopAssignment(targetId);
        this.sendJson(res, stopped ? 200 : 404, stopped ?? { error: "assignment_not_found" });
        return;
      }

      const assignGetMatch = /^\/api\/v1\/bunny\/assignments\/([^/]+)$/.exec(pathname);
      if (method === "GET" && assignGetMatch) {
        const found = this.bridge.getAssignment(decodeURIComponent(assignGetMatch[1]!));
        this.sendJson(res, found ? 200 : 404, found ? this.assignmentView(found) : {error:'assignment_not_found'});
        return;
      }

      const sessMsgMatch = /^\/api\/v1\/bunny\/sessions\/([^/]+)\/messages$/.exec(pathname);
      if (sessMsgMatch) {
        const sessionId = decodeURIComponent(sessMsgMatch[1]!);
        if (method === "GET") {
          const persisted = this.hostStore.listPersistedMessages(sessionId);
          const committed = new Set(persisted.map(m => `${m.turnId}:${m.role}`));
          const live = this.bridge.listMessages(sessionId).filter(m => !committed.has(`${m.turnId}:${m.role}`));
          const msgs = [...persisted, ...live].sort((a, b) => a.createdAtMs - b.createdAtMs);
          this.sendJson(res, 200, { sessionId, messages: msgs });
          return;
        }
        if (method === "POST") {
          const body = await this.readJsonBody(req);
          const clientMsgId = typeof body.clientMsgId === "string" ? body.clientMsgId : "";
          const text = typeof body.text === "string" ? body.text : "";
          const rawAtts = Array.isArray(body.attachments) ? (body.attachments as Array<Record<string, unknown>>) : [];
          const resolvedAttachments: MessageAttachmentRecord[] = [];
          for (const raw of rawAtts) {
            const attId = typeof raw.attachmentId === "string" ? raw.attachmentId.trim() : "";
            if (attId) {
              const found = !this.agentRuntime.goals.resourceOwner(attId) && this.hostStore.getAttachment(attId);
              if (found) {
                resolvedAttachments.push(found);
                continue;
              }
            }
            this.sendJson(res, 400, { error: "uploaded_attachment_required" });
            return;
          }
          if (/^(?:background_(?:bg|sub)_|report_rep_|answer_|cron_)/.test(clientMsgId)) {
            this.sendJson(res, 400, { error: "reserved_client_message_id" });
            return;
          }
          if (!clientMsgId || (!text.trim() && resolvedAttachments.length === 0)) {
            this.sendJson(res, 400, { error: "clientMsgId_and_content_required" });
            return;
          }
          const cached = this.hostStore.getClientMessageIdempotency(clientMsgId);
          if (cached) {
            if ((cached.userMessage as {sessionId?: string} | undefined)?.sessionId !== sessionId) {
              this.sendJson(res, 409, { error: "client_message_session_conflict" });
              return;
            }
            this.sendJson(res, 200, { ...cached, deduplicated: true });
            return;
          }
          if (sessionId !== this.bridge.mainSessionId) {
            const existingSess = this.hostStore.listChatSessions().find((s) => s.sessionId === sessionId);
            if (!existingSess) {
              this.hostStore.upsertChatSession({
                sessionId,
                title: text.trim().slice(0, 24) || (resolvedAttachments[0]?.name ?? "新对话"),
                spaceId: typeof body.spaceId === "string" ? body.spaceId : null,
                isPrimary: false,
              });
            }
          }
          if(this.agentRuntime.controls.prohibited(text))return this.sendJson(res,403,{error:'content_blocked'});
          const existingCount = this.bridge.listMessages(sessionId).length;
          const result = this.bridge.enqueueUserMessage({
            sessionId,
            clientMsgId,
            text,
            spaceId: typeof body.spaceId === "string" ? body.spaceId : undefined,
            attachments: resolvedAttachments.length > 0 ? resolvedAttachments : undefined,
          });
          this.hostStore.savePersistedMessage({
            id: result.userMessage.id,
            sessionId,
            turnId: result.turnId,
            role: "user",
            markdown: text,
            attachments: resolvedAttachments.length > 0 ? resolvedAttachments : undefined,
            createdAtMs: result.userMessage.createdAtMs,
          });
          let suggestedTitle: string | null = null;
          const steerMode = body.mode === "next_turn" ? "next_turn" : "preempt";
          const admitted = this.agentRuntime.admitQueuedTurn({
            clientMsgId,
            sessionId,
            turnId: result.turnId,
            text,
            spaceId: typeof body.spaceId === "string" ? body.spaceId : undefined,
            origin: "user",
            mode: steerMode,
            effort: typeof body.effort === "string" ? (body.effort as ThinkingEffortPreference) : undefined,
            attachments: resolvedAttachments.length > 0 ? resolvedAttachments : undefined,
          });
          const receipt = admitted.receipt;
          const responsePayload = {
            accepted: true,
            deduplicated: false,
            suggestedTitle,
            runtimeMode: receipt.runtimeMode,
            runtimeStatus: receipt.runtimeStatus,
            missingReason: receipt.missingReason ?? null,
            ...result,
            queueMessageId: admitted.queueMessageId,
            steerOutcome: admitted.steerOutcome,
          };
          this.hostStore.saveClientMessageIdempotency(clientMsgId, sessionId, responsePayload);
          if (
            existingCount === 0 &&
            body.autoGenerateTitle !== false &&
            this.utilityModel.getConfig().features.autoTitle
          ) {
            try {
              const titleRes = await this.utilityModel.generateTitle({
                sessionId,
                spaceId: typeof body.spaceId === "string" ? body.spaceId : undefined,
                messages: [{ role: "user", content: text }],
              });
              suggestedTitle = titleRes.title;
              this.publishEvent("bunny.thread.title_updated", {
                sessionId,
                spaceId: typeof body.spaceId === "string" ? body.spaceId : null,
                title: titleRes.title,
                source: titleRes.source,
              });
            } catch {
              // Non-blocking auto-title
            }
          }
          this.sendJson(res, 202, { ...responsePayload, suggestedTitle });
          return;
        }
      }

      if (method === "POST" && pathname === "/api/v1/bunny/permissions/reply") {
        const body = await this.readJsonBody(req);
        const { requestIds } = body;
        const decision = body.decision as PermissionDecision;
        const versionMap = typeof body.version === "object";
        const versions = versionMap ? body.version : body.versions;
        const owner = replyOwner(versionMap ? { ...body, version: undefined } : body);
        if (!ids(requestIds) || !["allowOnce", "allowAlways", "deny"].includes(decision) || !owner
          || (body.versions !== undefined && body.version !== undefined)
          || (versions !== undefined && (!permissionVersions(versions) || owner.version !== undefined))) {
          this.sendJson(res, 400, { error: "invalid_permission_reply" });
          return;
        }
        const result = this.bridge.replyPermissions(requestIds, decision,
          typeof body.actorId === "string" ? body.actorId : "user", versions ?? owner.version, owner);
        if (result.conflict) {
          this.sendJson(res, 409, result);
          return;
        }
        this.sendJson(res, 200, result);
        return;
      }

      const questionnaireMatch = /^\/api\/v1\/bunny\/questionnaires\/([^/]+)\/(reply|dismiss)$/.exec(pathname);
      if (method === "POST" && questionnaireMatch) {
        const requestId = decodeURIComponent(questionnaireMatch[1]!);
        const body = await this.readJsonBody(req);
        const owner = replyOwner(body);
        if (!owner || (body.requestId !== undefined && body.requestId !== requestId)) {
          this.sendJson(res, 400, { error: "invalid_questionnaire_owner" });
          return;
        }
        const result = questionnaireMatch[2] === "dismiss"
          ? this.bridge.dismissQuestionnaireResult(requestId, owner)
          : this.bridge.validateAndReplyQuestionnaire(requestId, body.answers as AskQuestionnaireReplyAnswer[],
            typeof body.submittedAt === "number" ? body.submittedAt : undefined, owner);
        this.sendJson(res, result.statusCode, result);
        return;
      }

      if (method === "GET" && pathname === "/api/v1/bunny/artifacts") {
        const spaceId = url.searchParams.get("spaceId") ?? undefined;
        const sessionId = url.searchParams.get("sessionId") ?? undefined;
        const artifacts = this.bridge.listArtifacts({ spaceId, sessionId, includeRevoked:url.searchParams.get('includeRevoked') === '1' });
        res.setHeader('Cache-Control','no-store');
        this.sendJson(res, 200, { artifacts, nextCursor: null });
        return;
      }

      this.sendJson(res, 404, { error: "not_found", path: pathname });
    } catch (err) {
      if (err instanceof ModelCatalogValidationError) {
        this.sendJson(res, err.statusCode, {
          error: "MODEL_CATALOG_INVALID",
          message: err.message,
        });
        return;
      }
      if (err instanceof SpaceContextConflictError) {
        this.sendJson(res, 409, {
          error: "SPACE_CONTEXT_CONFLICT",
          message: err.message,
          ...err.modelDetails,
        });
        return;
      }
      if (err instanceof Error && (err.message === "stale_space_revision" || err.message === "space_archived")) {
        this.sendJson(res, 409, { error: err.message });
        return;
      }
      if (err instanceof Error && err.message === "space_not_found") {
        this.sendJson(res, 404, { error: err.message });
        return;
      }
      if (err instanceof Error && (err instanceof ArtifactCatalogError || ["invalid_context_patch", "invalid_section",
        "duplicate_section", "invalid_space_id", "invalid_summary_markup"].includes(err.message))) {
        this.sendJson(res, 400, { error: err.message });
        return;
      }

      if (err instanceof UtilityFeatureDisabledError) {
        this.sendJson(res, 409, {
          error: "utility_feature_disabled",
          feature: err.feature,
          message: err.message,
        });
        return;
      }
      if (err instanceof UtilityConfigValidationError) {
        this.sendJson(res, 400, {
          error: "utility_validation_error",
          message: err.message,
        });
        return;
      }
      if (err instanceof DecisionConfigError) {
        this.sendJson(res, err.statusCode, {
          error: "DECISION_CONFIG_INVALID",
          message: err.message,
        });
        return;
      }
      if (
        err instanceof AgentRuntimeConfigError ||
        err instanceof SearchConfigValidationError ||
        err instanceof ExtensionNotFoundError ||
        err instanceof ExtensionValidationError
      ) {
        this.sendJson(res, err.statusCode, {
          error: err.code,
          message: err.message,
        });
        return;
      }
      if (err instanceof DynamicModuleError) {
        this.sendJson(res, err.statusCode, {
          error: err.code,
          message: err.message,
        });
        return;
      }
      this.sendJson(res, 500, { error: err instanceof Error ? err.message : "internal_error" });
    }
  }

  private computeLanAddress(): string {
    const port = this.actualListenPort ?? (this.portBind || 18788);
    const ip =
      this.hostBind === "0.0.0.0" || this.hostBind === "::"
        ? (detectLanIpv4Addresses()[0] ?? "127.0.0.1")
        : this.hostBind;
    return `${ip}:${port}`;
  }

  setRelayAgent(agent: MaxminiRelayAgent | null): void {
    this.relayAgent = agent ?? undefined;
  }

  private getProtocolMeta(): {
    protocolVersion: number;
    minClientProtocolVersion: number;
    hostVersion: string;
    capabilities: string[];
    releaseTracks: ReleaseTracksInfo;
  } {
    return {
      protocolVersion: this.protocolVersion,
      minClientProtocolVersion: this.minClientProtocolVersion,
      hostVersion: this.hostVersion,
      capabilities: [...HOST_CAPABILITIES],
      releaseTracks: {
        hostTrack: "host-v*",
        iosTrack: "ios-v*",
        hostVersion: this.hostVersion,
        iosMinVersion: "0.2.0",
        decoupledUpdates: true,
      },
    };
  }

  async listen(): Promise<{ host: string; port: number; origin: string; wsOrigin: string }> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.portBind, this.hostBind, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    const addr = this.server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : this.portBind;
    this.actualListenPort = actualPort;
    return {
      host: this.hostBind,
      port: actualPort,
      origin: `http://${this.hostBind}:${actualPort}`,
      wsOrigin: `ws://${this.hostBind}:${actualPort}`,
    };
  }

  async close(): Promise<void> {
    this.orchestrator.dispose();
    await this.agentRuntime.close();
    this.extensionRegistry.dispose();
    for (const ws of this.eventsWss.clients) {
      try {
        ws.close(1001, "host_shutdown");
      } catch {
        // ignore
      }
    }
    for (const upstream of this.upstreamScreenSockets) {
      try {
        upstream.close(1001, "host_shutdown");
      } catch {
        // ignore
      }
    }
    this.upstreamScreenSockets.clear();
    for (const ws of this.screenWss.clients) {
      try {
        ws.close(1001, "host_shutdown");
      } catch {
        // ignore
      }
    }
    await new Promise<void>((resolve) => this.eventsWss.close(() => resolve()));
    await new Promise<void>((resolve) => this.screenWss.close(() => resolve()));
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    if (this.ownScreenSupervisor && this.screenSupervisor) {
      await this.screenSupervisor.stop();
    }
  }
}
