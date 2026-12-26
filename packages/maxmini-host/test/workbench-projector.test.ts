import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BUNNY_SQLITE_TABLES } from "../src/db/bunny-schema.js";
import { MaxminiHostStore } from "../src/db/host-store.js";
import { LocalBunnyRuntimeBridge, SpaceContextConflictError } from "../src/runtime-bridge.js";
import { WorkbenchProjector } from "../src/workbench-projector.js";

test("bunny.sqlite initializes all 15 contract tables in isolated dir and WorkbenchProjector handles bilingual context.md", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxmini-wb-"));
  const bridge = new LocalBunnyRuntimeBridge({ bunnyDataDir: path.join(tmpDir, "bunny") });
  const store = new MaxminiHostStore(path.join(tmpDir, "host"));
  const projector = new WorkbenchProjector(bridge, store, { recentWindowMs: 60_000 });

  try {
    // Verify all 15 upstream bunny.sqlite tables exist
    const tableRows = bridge.bunnyDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`) 
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tableRows.map((r) => r.name));
    for (const expected of BUNNY_SQLITE_TABLES) {
      assert.ok(tableNames.has(expected), `Missing bunny.sqlite table: ${expected}`);
    }
    assert.equal(BUNNY_SQLITE_TABLES.length, 15);

    const now = Date.now();

    // 1. English context.md space with active + awaiting + ended tasks
    const enSpace = bridge.createSpace({
      id: "sp-en",
      name: "Maxmini Architecture",
      goal: "Ship M1 host and relay",
      initialContextMd: [
        "# Maxmini Architecture",
        "## Latest Progress",
        "Host daemon and dual relay   implemented.\nReady for loopback test.",
        "## Suggested Next Steps",
        "Run compliance gate and start M2 iOS client.",
      ].join("\n"),
      nowMs: now,
    });

    // 2. Chinese context.md space using 最新进展 & 推进建议 fallback headings
    const zhSpace = bridge.createSpace({
      id: "sp-zh",
      name: "数学和英语学习系统",
      goal: "合并分支并启动联调",
      initialContextMd: [
        "# 数学和英语学习系统",
        "## 最新进展",
        "主分支合并进行中，等待最终审批。",
        "## 推进建议",
        "验收合并测试后启动错题本联调",
      ].join("\n"),
      nowMs: now,
    });

    // 3. Old inactive space -> No recent activity
    bridge.createSpace({
      id: "sp-old",
      name: "Archived Research",
      goal: "Done months ago",
      initialContextMd: "# Archived\n## Latest Progress\nCompleted.",
      nowMs: now - 3_600_000,
    });

    // Add tasks to English space
    bridge.upsertAssignment({
      sessionId: "sub-en-1",
      spaceId: enSpace.id,
      title: "Implement MaxminiRealtimeOutlet",
      state: "running",
      model: "gemini-4-neon",
      updatedAtMs: now,
    });
    bridge.upsertAssignment({
      sessionId: "sub-en-2",
      spaceId: enSpace.id,
      title: "Legacy architecture audit",
      state: "completed",
      updatedAtMs: now - 500,
    });

    // Record both evidence and deliverable artifacts; projector must pick deliverable only
    bridge.recordArtifact({
      spaceId: enSpace.id,
      sessionId: "sub-en-1",
      name: "ARCHITECTURE_PLAN.md",
      path: path.join(tmpDir, "ARCHITECTURE_PLAN.md"),
      role: "deliverable",
      mimeType: "text/markdown",
      size: 1024,
      deliveredAtMs: now - 100,
    });
    bridge.recordArtifact({
      spaceId: enSpace.id,
      sessionId: "sub-en-1",
      name: "verify-screenshot.png",
      path: path.join(tmpDir, "verify-screenshot.png"),
      role: "evidence",
      mimeType: "image/png",
      size: 2048,
      deliveredAtMs: now,
    });

    // Add waiting_approval task to Chinese space -> should sort FIRST in In progress
    bridge.upsertAssignment({
      sessionId: "sub-zh-1",
      spaceId: zhSpace.id,
      title: "英语学习系统 main 分支合并",
      state: "waiting_approval",
      updatedAtMs: now,
    });
    for (let i = 0; i < 3; i += 1) {
      bridge.upsertAssignment({
        sessionId: `sub-zh-done-${i}`,
        spaceId: zhSpace.id,
        title: `Completed task ${i}`,
        state: "completed",
        updatedAtMs: now - 1000,
      });
    }

    const snap = projector.snapshot(42, now);
    assert.equal(snap.asOfSeq, 42);
    assert.equal(snap.inProgressSpaces.length, 2);
    assert.equal(snap.inactiveSpaces.length, 1);
    assert.equal(snap.inactiveSpaces[0]?.spaceId, "sp-old");

    // Chinese space has waiting_approval -> prioritized first
    const first = snap.inProgressSpaces[0]!;
    assert.equal(first.spaceId, "sp-zh");
    assert.equal(first.latestProgress, "主分支合并进行中，等待最终审批。");
    assert.equal(first.suggestedNextSteps, "验收合并测试后启动错题本联调");
    assert.equal(first.awaitingCount, 1);
    assert.equal(first.endedCount, 3);
    assert.equal(first.totalTaskCount, 4);
    assert.equal(first.activeTasks[0]?.orbState, "awaiting");

    // English space checks single-line progress collapse + deliverable extraction
    const second = snap.inProgressSpaces[1]!;
    assert.equal(second.spaceId, "sp-en");
    assert.equal(second.latestProgress, "Host daemon and dual relay implemented. Ready for loopback test.");
    assert.equal(second.suggestedNextSteps, "Run compliance gate and start M2 iOS client.");
    assert.equal(second.runningCount, 1);
    assert.equal(second.endedCount, 1);
    assert.equal(second.activeTasks[0]?.latestDeliverableName, "ARCHITECTURE_PLAN.md");
    assert.equal(second.activeTasks[0]?.orbState, "working");

    // Verify optimistic concurrency on context.md write
    const ctx = bridge.readSpaceContext(enSpace.id);
    assert.match(String(ctx.revision), /^[0-9a-f]{12}$/);
    assert.throws(
      () => bridge.writeSpaceContext(enSpace.id, "# Stale", "000000000000"),
      SpaceContextConflictError
    );
    const updated = bridge.writeSpaceContext(
      enSpace.id,
      "# Maxmini\n## Latest Progress\nUpdated progress.\n## Suggested Next Steps\nProceed to M2.",
      ctx.revision
    );
    assert.match(String(updated.revision), /^[0-9a-f]{12}$/);
    assert.notEqual(updated.revision, ctx.revision);
  } finally {
    store.close();
    bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
