/** Sunny embedded host. The composition and LiveBunnyHarnessRuntime are local
 * implementations; this is not the upstream createHarness / LocalAgentHost.
 * File-level imports and provenance: vendor-upstream/minimax-code/UPSTREAM_MANIFEST.json.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PendingQuestionnaire } from "../../../../protocol/types.js";
export { buildLocalToolRegistry } from "../agent/tool-registry.js";
import { LiveBunnyHarnessRuntime, type LiveHarnessRuntimeOptions } from "../agent/live-harness-runtime.js";
import { BunnyOrchestrator } from "../bunny/bunny-orchestrator.js";
import { resolveIsolatedDataDir, runSetup } from "../cli-commands.js";
import { MaxminiHostStore } from "../db/host-store.js";
import { ExtensionRegistry } from "../extensions/extension-registry.js";
import { MaxminiHostServer, type MaxminiHostServerOptions } from "../http-ws-router.js";
import { MagpieBridgeService } from "../magpie/magpie-bridge.js";
import { ModelCatalogService } from "../models/model-catalog-service.js";
import { MaxminiRealtimeOutlet } from "../realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";
import { SearchPluginRegistry } from "../search/search-registry.js";
import { UtilityModelService } from "../utility-model-service.js";
import { WorkbenchProjector } from "../workbench-projector.js";
import type { StreamFn } from "../vendor-upstream/minimax-code/index.js";
import { BackgroundSubagentManager, type ManagedSubagentTask } from "./background-subagent.js";
import { CronSchedulerService } from "./cron-scheduler.js";
import { WorktreeExecutionService } from "./worktree-service.js";

export class RuntimeOwnerLockError extends Error {
  readonly lockPath: string;
  constructor(lockPath: string, holderPid: number | null) {
    super(`Runtime dataDir is already owned by active process (pid=${holderPid ?? "unknown"}, lock=${lockPath}).`);
    this.name = "RuntimeOwnerLockError";
    this.lockPath = lockPath;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

export interface LocalRuntimeHostV2Options {
  sessionDevices?: LiveHarnessRuntimeOptions['sessionDevices'];
  mcpOAuthTokenProvider?: (serverId: string, forceRefresh: boolean) => Promise<string | null>;
  dataDir?: string;
  workspaceRoot?: string;
  host?: string;
  port?: number;
  hostName?: string;
  primaryRelay?: string;
  backupRelay?: string;
  deviceId?: string;
  env?: Record<string, string | undefined>;
  streamFn?: StreamFn;
  allowMagpieDefaultPortProbe?: boolean;
  allowLoopbackFetchForTests?: boolean;
  minimaxHomeDir?: string;
  compatSkillDirs?: string[];
  enableCronLoop?: boolean;
  /** Explicitly bound channels only. Transport must deduplicate the durable delivery key. */
  originReceipts?: ReadonlyMap<string, (input: {channel: string; sessionId: string; key: string; text: string}) => {channel: string; sessionId: string; key: string; accepted: boolean}>;
  enableReportSweepLoop?: boolean;
  nowFn?: () => number;
  extraServerOptions?: Partial<MaxminiHostServerOptions>;
}

export interface RuntimeRecoveryReport {
  interruptedAssignmentsMarked: number;
  releasedStaleQueueClaims: number;
  restoredSessions: number;
  restoredPendingQuestionnaires: number;
  reloadedCronJobs: number;
}

export interface LocalRuntimeHostV2 {
  readonly dataDir: string;
  readonly workspaceRoot: string;
  readonly lockPath: string;
  readonly setup: Awaited<ReturnType<typeof runSetup>>;
  readonly bridge: LocalBunnyRuntimeBridge;
  readonly hostStore: MaxminiHostStore;
  readonly projector: WorkbenchProjector;
  readonly outlet: MaxminiRealtimeOutlet;
  readonly magpieBridge: MagpieBridgeService;
  readonly modelCatalog: ModelCatalogService;
  readonly utilityModel: UtilityModelService;
  readonly searchRegistry: SearchPluginRegistry;
  readonly extensionRegistry: ExtensionRegistry;
  readonly worktreeService: WorktreeExecutionService;
  readonly subagentManager: BackgroundSubagentManager;
  readonly orchestrator: BunnyOrchestrator;
  readonly cronScheduler: CronSchedulerService;
  readonly harness: LiveBunnyHarnessRuntime;
  readonly server: MaxminiHostServer;
  readonly recovery: RuntimeRecoveryReport;
  start(): Promise<{ host: string; port: number; origin: string; wsOrigin: string }>;
  stop(): Promise<void>;
}

/**
 * Sunny embedded runtime composition root (createLocalRuntimeHostV2).
 * Acquires exclusive owner lock, initializes all services in deterministic order,
 * performs crash/restart recovery, and wires cron + report sweep + clean shutdown.
 */
export async function createLocalRuntimeHostV2(options: LocalRuntimeHostV2Options = {}): Promise<LocalRuntimeHostV2> {
  const dataDir = resolveIsolatedDataDir(options.dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
  const lockPath = path.join(dataDir, "host.lock");

  // Exclusive creation also rejects a second composition root in the same process.
  // Never unlink a live, malformed or changing owner's file.
  const owner = `${process.pid}:${crypto.randomUUID()}`;
  const acquire = () => fs.writeFileSync(lockPath, JSON.stringify({ owner, pid: process.pid, startedAtMs: Date.now() }), { flag: "wx", mode: 0o600 });
  try { acquire(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    let pid: number | null = null;
    try { pid = JSON.parse(fs.readFileSync(lockPath, "utf8")).pid; } catch { /* fail closed */ }
    if (!pid || !Number.isSafeInteger(pid) || pid < 1 || isProcessAlive(pid)) throw new RuntimeOwnerLockError(lockPath, pid);
    // Serialize stale-owner reclamation. A concurrent starter can only win the wx race.
    const claim = `${lockPath}.reclaim`;
    const fd = fs.openSync(claim, "wx");
    try {
      const current = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (current.pid !== pid || isProcessAlive(pid)) throw new RuntimeOwnerLockError(lockPath, current.pid);
      fs.unlinkSync(lockPath);
      acquire();
    } finally { fs.closeSync(fd); fs.unlinkSync(claim); }
  }
  const releaseLock = () => {
    if (fs.existsSync(lockPath) && JSON.parse(fs.readFileSync(lockPath, "utf8")).owner === owner) fs.unlinkSync(lockPath);
  };

  try {
    const setupRes = await runSetup({
      dataDir,
      host: options.host,
      port: options.port,
      primaryRelayOrigin: options.primaryRelay,
      backupRelayOrigin: options.backupRelay,
      skipRelayProbe: true,
      skipPortProbe: true,
      skipMagpieProbe: true,
      workspaceRoot,
      minimaxHomeDir: options.minimaxHomeDir,
      compatSkillDirs: options.compatSkillDirs,
    });

    const host = options.host ?? setupRes.host;
    const port = options.port ?? setupRes.port;
    const hostName = options.hostName ?? setupRes.hostName ?? os.hostname();

    // Step 1b: Isolated SQLite stores & core bridge/projector/outlet
    const bridge = new LocalBunnyRuntimeBridge({
      bunnyDataDir: path.join(dataDir, "bunny-data"),
      mainSessionId: "mvs_sunny_root",
    });
    const hostStore = new MaxminiHostStore(path.join(dataDir, "host-data"));
    const projector = new WorkbenchProjector(bridge, hostStore);
    const outlet = new MaxminiRealtimeOutlet(hostStore);

    // Step 2: Extensions, Search, Magpie, Utility, ModelCatalog, Worktree, Subagents
    const env = options.env ?? process.env;
    const searchRegistry = new SearchPluginRegistry({
      hostStore,
      dataDir,
      env,
      allowLoopbackFetchForTests: options.allowLoopbackFetchForTests,
    });
    const extensionRegistry = new ExtensionRegistry({
      mcpOAuthTokenProvider: options.mcpOAuthTokenProvider,
      hostStore,
      dataDir,
      workspaceRoot,
      minimaxHomeDir: options.minimaxHomeDir,
      compatSkillDirs: options.compatSkillDirs,
      env,
    });
    const magpieBridge = new MagpieBridgeService({
      env,
      allowDefaultPortProbe: options.allowMagpieDefaultPortProbe ?? false,
    });
    const utilityModel = new UtilityModelService({ hostStore, env });
    const worktreeService = new WorktreeExecutionService({ dataDir, workspaceRoot });
    let stopped = false;
    // Terminal task rows are a durable outbox. A crash may occur after finish() and
    // before onComplete, or after enqueue and before the model consumes the wake.
    let started = false;
    const deliverBackground = (task: ManagedSubagentTask, recovering = false) => {
      if (stopped || !started || task.status === "running") return;
      if(task.goalOwner){
        if(!recovering)serverRef?.publishEvent('bunny.subagent.completed',{taskId:task.taskId,ownerSessionId:task.ownerSessionId,status:task.status,goalId:task.goalOwner.split(':')[0]});
        return; // The owning goal joins this result; never enqueue an unmetered chat turn.
      }
      const owner = task.ownerSessionId;
      if (owner !== bridge.mainSessionId && !hostStore.listChatSessions().some(s => s.sessionId === owner)) return;
      const key = `background_${task.taskId}`;
      if (hostStore.hasBackgroundReceipt(owner, key)) return;
      harness.admitQueuedTurn({ sessionId: owner, clientMsgId: key,
        turnId: `turn_${task.taskId}`, origin: "background_task", mode: "next_turn",
        text: `Background task ${task.taskId} ${task.status}. Use task_manage to inspect its output.` });
      serverRef?.publishEvent("bunny.subagent.completed", { taskId: task.taskId, ownerSessionId: owner,
        status: task.status, error: task.error ?? null });
    };
    const subagentManager = new BackgroundSubagentManager({ dataDir, nowFn: options.nowFn, onComplete: deliverBackground });
    const reconcileBackground = () => {
      for (const task of subagentManager.listTasks()) deliverBackground(task,true);
    };

    let serverRef: MaxminiHostServer | null = null;
    const orchestrator = new BunnyOrchestrator({
      verdictGate:env.SUNNY_ASSIGNMENT_VERDICT_GATE==='1',
      bridge,
      hostStore,
      nowFn: options.nowFn,
      onEvent: (type, payload) => serverRef?.publishEvent(type, payload),
    });

    // Step 3: Harness + ModelCatalog + HTTP/WS server
    const modelCatalog = new ModelCatalogService({
      hostStore,
      dataDir,
      magpieBridge,
      utilityService: utilityModel,
      env,
    });

    const harness = new LiveBunnyHarnessRuntime({
      bridge,
      hostStore,
      outlet,
      searchRegistry,
      extensionRegistry,
      magpieBridge,
      modelCatalog,
      orchestrator,
      worktreeService,
      subagentManager,
      workspaceRoot,
      attachmentsDir: path.join(dataDir, "attachments"),
      env,
      sessionDevices:options.sessionDevices,
      streamFn: options.streamFn,
      defaultMode: "live",
      onMessageDelta: (sessionId, turnId, delta) => serverRef?.publishMessageDelta(sessionId, turnId, delta),
      onRuntimeEvent: (type, payload) => serverRef?.publishEvent(type, payload),
    });

    // Bind harness config/decision services back to ModelCatalogService so role changes sync both ways
    modelCatalog.attachRuntimeServices(harness.getConfigService(), harness.getDecisionService());

    // Persist pending questionnaires automatically so restarts preserve unanswered prompts
    bridge.on("questionnaire.ask", (q: PendingQuestionnaire) => {
      hostStore.savePendingQuestionnaire(q.requestId, q.sessionId, q, q.createdAtMs);
    });
    const restoredQuestions = new Set<string>();
    const resumeAnswer = (q: PendingQuestionnaire) => {
      const answer = bridge.getQuestionnaireAnswer(q.requestId);
      if (!answer) return false;
      const text = `Questionnaire ${q.requestId}: ${JSON.stringify(answer.answers)}`;
      const identity = `answer_${q.requestId}`;
      const task = orchestrator.getAssignmentFacts(q.sessionId);
      if (task) {
        const result = orchestrator.appendToAssignment(q.sessionId, { assignerSessionId: task.spec.assignerSessionId,
          requestId: identity, reason: "decision", mode: "next_turn", text });
        if (!result.ok && !task.completion) return false;
        if (result.ok) return true;
      }
      harness.admitQueuedTurn({ sessionId: task?.spec.assignerSessionId ?? q.sessionId,
        turnId: `turn_${identity}`, clientMsgId: identity, spaceId: q.spaceId ?? undefined, origin: "user_answer", mode: "next_turn", text });
      return true;
    };
    bridge.on("questionnaire.state", (evt: { requestId?: string; status?: string; async?: boolean }) => {
      if (!evt.requestId || !["answered", "dismissed", "expired"].includes(evt.status ?? "")) return;
      if (evt.status === "answered" && (evt.async || restoredQuestions.has(evt.requestId))) {
        const q = hostStore.listPersistedPendingQuestionnaires<PendingQuestionnaire>().find(row => row.requestId === evt.requestId);
        if (q && !resumeAnswer(q)) return;
      }
      restoredQuestions.delete(evt.requestId);
      hostStore.deletePendingQuestionnaire(evt.requestId);
    });

    const cronScheduler = new CronSchedulerService({
      hostStore,
      nowFn: options.nowFn,
      canDeliver: job => (["root", "ios", "desktop", "sunny", "local"].includes(job.originChannel) || options.originReceipts?.has(job.originChannel) === true) &&
        (job.sessionId === bridge.mainSessionId || hostStore.listChatSessions().some(s => s.sessionId === job.sessionId)),
      onTrigger: async ({ job, run, origin }) => {
        if(job.jobId.startsWith('gcron_')) {
          harness.goals.deliverReminder(job.sessionId,job.jobId,job.prompt);
          serverRef?.publishEvent('bunny.cron.triggered',{jobId:job.jobId,runId:run.runId,sessionId:job.sessionId,origin});
          return;
        }
        const turnId = `cron_${run.runId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
        serverRef?.publishEvent("bunny.cron.triggered", {
          jobId: job.jobId,
          runId: run.runId,
          sessionId: job.sessionId,
          origin,
          originChannel: job.originChannel,
          prompt: job.prompt,
        });
        if (job.originChannel && !["root", "ios", "desktop", "sunny", "local"].includes(job.originChannel)) {
          const ack = options.originReceipts?.get(job.originChannel)?.({channel:job.originChannel,sessionId:job.sessionId,key:run.runId,text:job.prompt});
          if (!ack?.accepted || ack.sessionId!==job.sessionId || ack.key!==run.runId || ack.channel!==job.originChannel) throw new Error('origin_channel_unconfirmed');
          return;
        }
        if (!harness.getConfigView().ready) throw new Error("model_not_configured");
        harness.admitQueuedTurn({ turnId, clientMsgId: `cron_${run.runId}`, sessionId: job.sessionId,
          origin, text: job.prompt, mode: "next_turn", spaceId: job.spaceId ?? undefined });
      },
    });

    const server = new MaxminiHostServer({
      host,
      port,
      hostName,
      dataDir,
      workspaceRoot,
      bridge,
      hostStore,
      projector,
      outlet,
      utilityModel,
      searchRegistry,
      extensionRegistry,
      magpieBridge,
      agentRuntime: harness,
      modelCatalog,
      orchestrator,
      worktreeService,
      subagentManager,
      cronScheduler,
      env,
      allowLoopbackFetchForTests: options.allowLoopbackFetchForTests,
      ...(options.extraServerOptions ?? {}),
    });
    serverRef = server;

    // Step 4: Crash/Restart Recovery
    const releasedStaleQueueClaims = hostStore.releaseAllStaleQueueClaims();

    let restoredSessions = 0;
    const allSessIds = new Set<string>([bridge.mainSessionId, ...hostStore.listChatSessions().map((s) => s.sessionId)]);
    for (const sid of allSessIds) {
      const persisted = hostStore.listPersistedMessages(sid);
      if (persisted.length > 0) {
        bridge.hydrateMessages(
          sid,
          persisted.map((m) => ({
            id: m.id,
            sessionId: m.sessionId,
            turnId: m.turnId,
            role: m.role,
            stewardName: m.stewardName,
            markdown: m.markdown,
            attachments: m.attachments,
            createdAtMs: m.createdAtMs,
          }))
        );
        restoredSessions += 1;
      }
    }

    const persistedQs = hostStore.listPersistedPendingQuestionnaires<PendingQuestionnaire>();
    for (const q of persistedQs) { restoredQuestions.add(q.requestId); bridge.restorePendingQuestionnaire(q); }
    const reloadedCronJobs = hostStore.listCronJobs().filter((j) => j.enabled).length;

    const recovery: RuntimeRecoveryReport = {
      interruptedAssignmentsMarked: 0,
      releasedStaleQueueClaims,
      restoredSessions,
      restoredPendingQuestionnaires: persistedQs.length,
      reloadedCronJobs,
    };

    const deliverReport = (item: import("../bunny/assignment-store.js").ReportQueueItem) => {
      if (!["root", "ios", "desktop", "sunny", "local"].includes(item.originChannel)) {
        const send = options.originReceipts?.get(item.originChannel);
        if (!send) throw new Error('origin_channel_unavailable');
        const ack = send({channel:item.originChannel, sessionId:item.assignerSessionId, key:item.reportId, text:item.summary});
        return ack.accepted === true && ack.channel === item.originChannel && ack.sessionId === item.assignerSessionId && ack.key === item.reportId;
      }
      if (!harness.getConfigView().ready) return false;
      const clientMsgId = `report_${item.reportId}`;
      if (hostStore.prepareReportReceipt(item.assignerSessionId, clientMsgId)) return true;
      harness.admitQueuedTurn({ sessionId: item.assignerSessionId, clientMsgId,
        turnId: `turn_${item.reportId}`, origin: "task_report", mode: "next_turn",
        text: `Assignment ${item.assignmentSessionId}, generation ${item.generation}: ${item.summary}` });
      harness.resumePendingTurns();
      server.publishEvent("bunny.assignment.report", { ...item, attempt: item.attempts });
      return "pending" as const;
    };
    let reportSweepTimer: NodeJS.Timeout | null = null;

    const hostRuntime: LocalRuntimeHostV2 = {
      dataDir,
      workspaceRoot,
      lockPath,
      setup: setupRes,
      bridge,
      hostStore,
      projector,
      outlet,
      magpieBridge,
      modelCatalog,
      utilityModel,
      searchRegistry,
      extensionRegistry,
      worktreeService,
      subagentManager,
      orchestrator,
      cronScheduler,
      harness,
      server,
      recovery,
      async start() {
        let listening;
        try { listening = await server.listen(); } catch (error) { await this.stop(); throw error; }
        orchestrator.setReportDelivery(deliverReport);
        recovery.interruptedAssignmentsMarked = orchestrator.recover().interruptedAssignmentsMarked;
        for (const q of persistedQs) {
          if (resumeAnswer(q)) hostStore.deletePendingQuestionnaire(q.requestId);
        }
        started = true;
        reconcileBackground();
        harness.resumePendingTurns();
        harness.goals.recover();
        if (options.enableCronLoop !== false) {
          cronScheduler.start(15_000);
        }
        if (options.enableReportSweepLoop !== false) {
          reportSweepTimer = setInterval(() => {
            reconcileBackground();
            harness.goals.sweepResources();
            orchestrator.sweepReports(deliverReport);
            orchestrator.sweepStalledTasks();
          }, 5 * 60 * 1000);
          if (typeof reportSweepTimer.unref === "function") reportSweepTimer.unref();
        }
        return listening;
      },
      async stop() {
        if (stopped) return;
        stopped = true;
        cronScheduler.stop();
        if (reportSweepTimer) {
          clearInterval(reportSweepTimer);
          reportSweepTimer = null;
        }
        try {
          await extensionRegistry.runHooks("SessionEnd", {
            session_id: bridge.mainSessionId,
            cwd: workspaceRoot,
            reason: "host_shutdown",
          });
        } catch {
          // ignore shutdown hook error
        }
        subagentManager.dispose();
        await server.close();
        await worktreeService.disposeAll();
        outlet.dispose();
        hostStore.close();
        bridge.close();
        releaseLock();
      },
    };
    return hostRuntime;
  } catch (err) {
    releaseLock();
    throw err;
  }
}
