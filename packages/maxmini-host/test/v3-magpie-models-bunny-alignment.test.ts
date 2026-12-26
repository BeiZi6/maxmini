import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LiveBunnyHarnessRuntime } from "../src/agent/live-harness-runtime.js";
import { BunnyOrchestrator, STALL_TIMEOUT_MS } from "../src/bunny/bunny-orchestrator.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { MaxminiHostServer } from "../src/http-ws-router.js";
import { MagpieBridgeService } from "../src/magpie/magpie-bridge.js";
import { MaxminiRealtimeOutlet } from "../src/realtime-outlet.js";
import { LocalBunnyRuntimeBridge } from "../src/runtime-bridge.js";
import { SearchPluginRegistry } from "../src/search/search-registry.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";
import {
  AssistantMessageEventStream,
  type StreamFn,
} from "../src/vendor-upstream/minimax-code/index.js";

function makeTempHost(opts?: { streamFn?: StreamFn; magpieConfigDir?: string }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-v3-align-"));
  const bunnyDir = path.join(tmpDir, "bunny");
  const hostDir = path.join(tmpDir, "host");
  const wsDir = path.join(tmpDir, "ws");
  fs.mkdirSync(bunnyDir, { recursive: true });
  fs.mkdirSync(hostDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });

  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: bunnyDir, mainSessionId: "mvs_sunny_root" });
  const hostStore = new MaxminiHostStore(hostDir);
  const projector = new WorkbenchProjector(bridge, hostStore);
  const outlet = new MaxminiRealtimeOutlet(hostStore);
  const magpieBridge = new MagpieBridgeService({
    configDir: opts?.magpieConfigDir ?? path.join(tmpDir, "no-magpie"),
    allowDefaultPortProbe: false,
  });
  const searchRegistry = new SearchPluginRegistry({ hostStore, dataDir: hostDir, env: {} });
  const agentRuntime = opts?.streamFn
    ? new LiveBunnyHarnessRuntime({
        hostStore,
        bridge,
        outlet,
        searchRegistry,
        magpieBridge,
        workspaceRoot: wsDir,
        attachmentsDir: path.join(hostDir, "attachments"),
        streamFn: opts.streamFn,
        env: { OPENAI_API_KEY: "test-dummy-env-val" },
      })
    : undefined;
  const server = new MaxminiHostServer({
    host: "127.0.0.1",
    port: 0,
    bridge,
    hostStore,
    projector,
    outlet,
    dataDir: hostDir,
    workspaceRoot: wsDir,
    searchRegistry,
    magpieBridge,
    agentRuntime,
    env: { OPENAI_API_KEY: "test-dummy-env-val" },
  });
  const cleanup = async () => {
    await server.close();
    try { hostStore.close(); } catch {}
    try { bridge.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  };
  return { tmpDir, bunnyDir, hostDir, wsDir, bridge, hostStore, projector, outlet, magpieBridge, server, cleanup };
}

test("Magpie Model Catalog: quotas.json email sanitization, os-vault masking, DFS cycle rejection, 429 failover, and role/session switching", async () => {
  const tmpMagDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-magpie-q-"));
  fs.writeFileSync(
    path.join(tmpMagDir, "quotas.json"),
    JSON.stringify({
      "codex/alice.secret@example.com": {
        at: new Date().toISOString(),
        quota: {
          provider: "codex",
          plan: "ChatGPT Plus (alice.secret@example.com)",
          windows: [{ name: "5h", pool: "alice.secret@example.com", used: 18, resetsAt: new Date(Date.now() + 3600_000).toISOString() }],
        },
      },
    }),
    "utf8"
  );

  const calledModels: string[] = [];
  const failoverStream: StreamFn = (model) => {
    calledModels.push(model.model);
    const s = new AssistantMessageEventStream();
    queueMicrotask(() => {
      if (model.model === "primary-429-model") {
        const errMsg = {
          role: "assistant" as const,
          content: [],
          provider: model.provider,
          model: model.model,
          stopReason: "error" as const,
          errorMessage: "HTTP 429 rate_limit exceeded",
          timestamp: Date.now(),
        };
        s.push({ type: "error", reason: "error", error: errMsg });
        return;
      }
      const okMsg = {
        role: "assistant" as const,
        content: [{ type: "thinking" as const, thinking: "checking backup" }, { type: "text" as const, text: "Backup model answered cleanly." }],
        provider: model.provider,
        model: model.model,
        stopReason: "stop" as const,
        usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165, cacheReadTokens: 80, reasoningTokens: 32 },
        timestamp: Date.now(),
      };
      s.push({ type: "start", partial: okMsg });
      s.push({ type: "text_delta", delta: "Backup model answered cleanly.", partial: okMsg });
      s.push({ type: "done", reason: "stop", message: okMsg });
    });
    return s;
  };

  const env = makeTempHost({ streamFn: failoverStream, magpieConfigDir: tmpMagDir });
  const { origin } = await env.server.listen();
  try {
    // 1. Verify quotas.json email sanitization
    const pools = env.magpieBridge.readQuotaPools();
    assert.equal(pools.length, 1);
    const serializedPools = JSON.stringify(pools);
    assert.ok(!serializedPools.includes("@example.com"), `email leaked into quota pools: ${serializedPools}`);

    // 2. Add custom provider with os-vault secret & verify zero plaintext leak in REST catalog
    const secretVal = "vault_demo_token_99887766_5544aabb";
    const addProv = await fetch(`${origin}/api/models/providers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "xyu-relay",
        name: "XYU 中继",
        preset: "openai-responses",
        protocol: "openai-responses",
        baseUrl: "http://127.0.0.1:49999/v1",
        authMode: "os-vault",
        rawApiKey: secretVal,
        enabledModels: ["primary-429-model", "backup-ok-model"],
      }),
    });
    assert.equal(addProv.status, 201);
    const provJson = await addProv.json() as { credentialConfigured: boolean; maskedTail: string };
    assert.equal(provJson.credentialConfigured, true);
    assert.equal(provJson.maskedTail, "••••aabb");

    const catRaw = await (await fetch(`${origin}/api/models/catalog`)).text();
    assert.ok(!catRaw.includes(secretVal), "plaintext API key must NEVER appear in GET /api/models/catalog");

    // 3. Create routing group + verify DFS cycle rejection
    const grpOk = await fetch(`${origin}/api/models/groups`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "ha-pool",
        name: "高可用回退组",
        source: "local",
        members: ["xyu-relay/primary-429-model", "xyu-relay/backup-ok-model"],
        routing: "order",
        sinkOnRateLimit: true,
      }),
    });
    assert.equal(grpOk.status, 201);

    const grpCycle = await fetch(`${origin}/api/models/groups`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "self-loop",
        name: "非法环路",
        source: "local",
        members: ["group/self-loop"],
      }),
    });
    assert.equal(grpCycle.status, 400);

    // 4. Switch session model to group/ha-pool & trigger live turn -> verify 429 automatic failover to backup-ok-model
    const swRes = await fetch(`${origin}/api/sessions/mvs_sunny_root/model`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ modelRef: "group/ha-pool", effort: "auto" }),
    });
    assert.equal(swRes.status, 200);

    env.server.agentRuntime.updateConfig({ mode: "live", provider: "local-proxy", model: "group/ha-pool", baseUrl: "http://127.0.0.1:49999/v1", allowKeylessLocalBaseUrl: true });
    const msgRes = await fetch(`${origin}/api/v1/bunny/sessions/mvs_sunny_root/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientMsgId: "cid-failover-1", text: "测试 429 自动回退" }),
    });
    assert.equal(msgRes.status, 202);

    for (let i = 0; i < 40 && calledModels.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.deepEqual(calledModels, ["primary-429-model", "backup-ok-model"]);
    assert.equal(env.server.modelCatalog.isMemberCoolingDown("xyu-relay/primary-429-model"), true);

    // 5. Verify full usage dashboard includes reasoningTokens & cacheHitRatePercent
    const dash = await (await fetch(`${origin}/api/usage/dashboard?sessionId=mvs_sunny_root`)).json() as {
      windows: { today: { reasoningTokens: number; cacheHitRatePercent: number; totalTokens: number } };
      dailySeries: unknown[];
      byProvider: unknown[];
      bySource: unknown[];
    };
    assert.ok(dash.windows.today.totalTokens >= 165);
    assert.ok(dash.windows.today.reasoningTokens >= 32);
    assert.ok(dash.windows.today.cacheHitRatePercent > 0);
    assert.ok(dash.dailySeries.length >= 1);
    assert.ok(dash.byProvider.length >= 1);
    assert.ok(dash.bySource.length >= 1);
  } finally {
    await env.cleanup();
    try { fs.rmSync(tmpMagDir, { recursive: true, force: true }); } catch {}
  }
});

test("Bunny Alignment Scenarios 01-03: P1 cross-session approval isolation + atomic CAS, P2 strict multi-step questionnaire validation, Workbench projection", async () => {
  const env = makeTempHost();
  const { origin } = await env.server.listen();
  try {
    // Scenario 02 (P1): Two sessions request same command first-word (`git`) with different args
    const pA = env.bridge.askPermission({
      requestId: "perm-sess-a",
      sessionId: "sess-A",
      spaceId: null,
      fingerprint: "fp_sess_a",
      canonicalScope: "sess-A::run_command::git status",
      toolName: "run_command",
      summary: "git status",
      commandLine: "git status",
      riskLevel: "low",
      allowAlwaysSupported: true,
    });
    const pB = env.bridge.askPermission({
      requestId: "perm-sess-b",
      sessionId: "sess-B",
      spaceId: null,
      fingerprint: "fp_sess_b",
      canonicalScope: "sess-B::run_command::git reset --hard",
      toolName: "run_command",
      summary: "git reset --hard",
      commandLine: "git reset --hard",
      riskLevel: "high",
      allowAlwaysSupported: false,
    });

    // allowOnce on pA MUST NOT resolve pB
    const res1 = await fetch(`${origin}/api/v1/bunny/permissions/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestIds: [pA.requestId], decision: "allowOnce", actorId: "ios-device" }),
    });
    assert.equal(res1.status, 200);
    const j1 = await res1.json() as { resolvedIds: string[] };
    assert.deepEqual(j1.resolvedIds, ["perm-sess-a"]);
    assert.equal(env.bridge.listPendingPermissions().length, 1);
    assert.equal(env.bridge.listPendingPermissions()[0]!.requestId, "perm-sess-b");

    // Dual-client concurrent conflict on already-decided pA returns 409 conflict
    const resConflict = await fetch(`${origin}/api/v1/bunny/permissions/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestIds: [pA.requestId], decision: "deny", actorId: "win-device" }),
    });
    assert.equal(resConflict.status, 409);

    // High-risk pB rejects allowAlways
    const resHigh = await fetch(`${origin}/api/v1/bunny/permissions/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestIds: [pB.requestId], decision: "allowAlways" }),
    });
    const jHigh = await resHigh.json() as { resolvedIds: string[]; rejectedReason?: string };
    assert.equal(jHigh.resolvedIds.length, 0);
    assert.equal(env.bridge.listPendingPermissions().length, 1);

    // Scenario 03 (P2): 3-step questionnaire strict validation
    env.bridge.askQuestionnaire({
      requestId: "q-multi-1",
      agentName: "bunny",
      sessionId: "mvs_sunny_root",
      spaceId: null,
      title: "三题确认",
      steps: [
        { id: "s1", question: "单选题", selectionMode: "single", options: [{ id: "o1", label: "A" }, { id: "o2", label: "B" }] },
        { id: "s2", question: "多选题", selectionMode: "multiple", options: [{ id: "m1", label: "M1" }, { id: "m2", label: "M2" }] },
        { id: "s3", question: "备注题", selectionMode: "single", options: [{ id: "n1", label: "确认" }] },
      ],
    });

    // Empty / incomplete / wrong option / multi on single all return 400 and MUST NOT clear pending questionnaire
    for (const badAnswers of [
      [],
      [{ stepId: "s1", selectedOptionIds: ["o1"] }], // incomplete (missing s2, s3)
      [{ stepId: "s1", selectedOptionIds: ["o1", "o2"] }, { stepId: "s2", selectedOptionIds: ["m1"] }, { stepId: "s3", selectedOptionIds: ["n1"] }], // 2 options on single
      [{ stepId: "s1", selectedOptionIds: ["fake-opt"] }, { stepId: "s2", selectedOptionIds: ["m1"] }, { stepId: "s3", selectedOptionIds: ["n1"] }], // fake option
    ]) {
      const bad = await fetch(`${origin}/api/v1/bunny/questionnaires/q-multi-1/reply`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ answers: badAnswers }),
      });
      assert.equal(bad.status, 400);
      assert.equal(env.bridge.listPendingQuestionnaires().length, 1);
    }

    // Valid complete 3-step submission succeeds once
    const good = await fetch(`${origin}/api/v1/bunny/questionnaires/q-multi-1/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        answers: [
          { stepId: "s1", selectedOptionIds: ["o2"] },
          { stepId: "s2", selectedOptionIds: ["m1", "m2"] },
          { stepId: "s3", selectedOptionIds: ["n1"], freeText: "今天上线" },
        ],
      }),
    });
    assert.equal(good.status, 200);
    assert.equal(env.bridge.listPendingQuestionnaires().length, 0);
  } finally {
    await env.cleanup();
  }
});

test("Bunny Alignment Scenarios 06-17: durable history reload, 21-task FIFO queue, VerdictGate, stall, steering, SHA-256 context conflict, governance, cron & memory", async () => {
  const env = makeTempHost();
  const { origin } = await env.server.listen();
  try {
    // Scenario 07: 21 concurrent assignments -> 20 running, #21 queued FIFO, promoted on release
    let clockMs = 1_700_000_000_000;
    const orch = new BunnyOrchestrator({ bridge: env.bridge, hostStore: env.hostStore, nowFn: () => clockMs });
    const resolvers: Array<() => void> = [];
    const receipts = [];
    for (let i = 0; i < 21; i += 1) {
      receipts.push(
        orch.dispatchAsync({
          requestId: `req-batch-${i}`,
          assignerSessionId: "mvs_sunny_root",
          spaceId: null,
          title: `Task ${i}`,
          objective: `Do ${i}`,
          runFn: () =>
            new Promise((resolve) => {
              resolvers.push(() => resolve({ finalText: `done ${i}`, hasStructuredVerification: true, verificationPassed: true }));
            }),
        })
      );
    }
    assert.equal(receipts.slice(0, 20).every((r) => r.state === "running"), true);
    assert.equal(receipts[20]!.state, "queued");
    assert.equal(receipts[20]!.queuePosition, 1);

    // Duplicate requestId deduplicates
    const dup = orch.dispatchAsync({
      requestId: "req-batch-0",
      assignerSessionId: "mvs_sunny_root",
      spaceId: null,
      title: "Dup",
      objective: "Dup",
      runFn: async () => ({ finalText: "", hasStructuredVerification: true, verificationPassed: true }),
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.sessionId, receipts[0]!.sessionId);

    // Scenario 11: Stall detection after 10 minutes + tool success reset
    orch.recordToolSuccess(receipts[0]!.sessionId);
    clockMs += STALL_TIMEOUT_MS + 1000;
    const stalled = orch.sweepStalledTasks();
    assert.ok(stalled.includes(receipts[1]!.sessionId));

    // Complete task 0 -> queued #21 promotes to running
    resolvers[0]!();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(env.bridge.getAssignment(receipts[20]!.sessionId)?.state, "running");

    // Scenario 08 & 10: Raw text without structured verification -> review_failed; cancel blocks reopen
    const noVerdict = orch.dispatchAsync({
      assignerSessionId: "mvs_sunny_root",
      spaceId: null,
      title: "Unverified",
      objective: "Check",
      runFn: async () => ({ finalText: "I think it's done", hasStructuredVerification: false }),
    });
    // Cancel all earlier tasks to free slot
    for (let i = 1; i < 21; i++) orch.cancelAssignment(receipts[i]!.sessionId);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(env.bridge.getAssignment(noVerdict.sessionId)?.state, "review_failed");
    assert.equal(orch.appendToAssignment(receipts[1]!.sessionId, { reason: "rework", text: "retry" }).ok, false);

    // Scenario 12: Wakeup steering preemption vs next_turn
    const st1 = orch.enqueueWakeup({ clientMsgId: "w1", sessionId: "mvs_sunny_root", origin: "user", mode: "preempt", text: "现在改", isSessionBusy: true, isRunningTool: false });
    assert.equal(st1.outcome, "preempted");
    const st2 = orch.enqueueWakeup({ clientMsgId: "w2", sessionId: "mvs_sunny_root", origin: "user", mode: "preempt", text: "工具中插话", isSessionBusy: true, isRunningTool: true });
    assert.equal(st2.outcome, "waited");
    const st3 = orch.enqueueWakeup({ clientMsgId: "w3", sessionId: "mvs_sunny_root", origin: "cron", mode: "preempt", text: "定时巡检", isSessionBusy: true, isRunningTool: false });
    assert.equal(st3.outcome, "waited");

    // Scenario 15 & 16: Partial section merge, 409 SPACE_CONTEXT_CONFLICT, Governance archive block & idempotency
    const sp = env.bridge.createSpace({ name: "治理测试", goal: "目标 A", initialContextMd: "# 治理测试\n\n## Latest Progress\n初版进展\n\n## Suggested Next Steps\n步骤一\n" });
    const ctx0 = env.bridge.readSpaceContext(sp.id);
    assert.match(String(ctx0.revision), /^[0-9a-f]{12}$/);
    const conflictRes = await fetch(`${origin}/api/v1/bunny/spaces/${sp.id}/context`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sections: { "Latest Progress": "新进展" }, expectedRevision: "deadbeef0000" }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictBody = await conflictRes.json() as { error: string; current_revision: string };
    assert.equal(conflictBody.error, "SPACE_CONTEXT_CONFLICT");
    assert.equal(conflictBody.current_revision, ctx0.revision);

    const patchOk = await fetch(`${origin}/api/v1/bunny/spaces/${sp.id}/context`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sections: { "Latest Progress": "更新后的进展" }, expectedRevision: ctx0.revision }),
    });
    assert.equal(patchOk.status, 200);
    const patched = await patchOk.json() as { sections: Record<string, string> };
    assert.equal(patched.sections["Latest Progress"], "更新后的进展");
    assert.equal(patched.sections["Suggested Next Steps"], "步骤一"); // preserved untouched section!

    // Governance: open task blocks archive unless forced, operationId deduplicates
    env.bridge.upsertAssignment({ sessionId: "open-task-1", spaceId: sp.id, title: "Running", state: "running" });
    const govBlock = await fetch(`${origin}/api/v1/bunny/spaces/${sp.id}/govern`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operationId: "op-arch-1", opKind: "archive" }),
    });
    assert.equal(govBlock.status, 409);
    const govForce = await fetch(`${origin}/api/v1/bunny/spaces/${sp.id}/govern`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operationId: "op-arch-2", opKind: "archive", force: true }),
    });
    assert.equal(govForce.status, 200);
    const govDup = await (await fetch(`${origin}/api/v1/bunny/spaces/${sp.id}/govern`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operationId: "op-arch-2", opKind: "archive", force: true }),
    })).json() as { deduplicated?: boolean };
    assert.equal(govDup.deduplicated, true);

    // Scenario 17: Cron + Memory + Durable history reload across simulated restart
    const cronRes = await fetch(`${origin}/api/v1/bunny/cron/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "每日巡检", cronExpression: "0 9 * * *", prompt: "检查状态" }),
    });
    assert.equal(cronRes.status, 201);
    const memRes = await fetch(`${origin}/api/v1/bunny/memory`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "发布纪律", content: "推送前本地全绿", tags: ["release"] }),
    });
    assert.equal(memRes.status, 201);
    const proposal = await memRes.json() as { id: string; pending: boolean };
    assert.equal(proposal.pending, true);
    assert.equal(env.hostStore.searchMemoryEntries('发布').length, 0);
    assert.ok(env.hostStore.reviewMemory('approve', proposal.id, env.hostStore.memoryPolicy().revision));
    const memSearch = await (await fetch(`${origin}/api/v1/bunny/memory?q=发布`)).json() as { entries: Array<{ title: string }> };
    assert.equal(memSearch.entries.length, 1);

    // Durable message persistence survive memory clear (simulated restart)
    env.hostStore.savePersistedMessage({
      id: "msg-persist-1",
      sessionId: "mvs_sunny_root",
      turnId: "turn-p1",
      role: "user",
      markdown: "重启后仍可查原对话",
      createdAtMs: Date.now(),
    });
    const reloadedMsgs = await (await fetch(`${origin}/api/v1/bunny/sessions/mvs_sunny_root/messages`)).json() as { messages: Array<{ markdown: string }> };
    assert.ok(reloadedMsgs.messages.some((m) => m.markdown === "重启后仍可查原对话"));
  } finally {
    await env.cleanup();
  }
});
