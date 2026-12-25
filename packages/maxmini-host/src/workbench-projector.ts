/**
 * WorkbenchProjector: aggregates bunny.sqlite + bilingual context.md + deliverable artifacts
 * into the hierarchical Maxmini Workbench snapshot (`In progress` vs `No recent activity`)
 * and emits incremental `bunny.workbench.space_updated` / `bunny.workbench.task_updated` events.
 */

import fs from "node:fs";
import type {
  ActiveTaskNode,
  AssignmentRecord,
  AssignmentState,
  OrbState,
  SpaceCompactItem,
  SpaceWorkbenchCard,
  WorkbenchSnapshot,
} from "../../../protocol/types.js";
import type { MaxminiHostStore } from "./db/host-store.js";
import {
  type LocalBunnyRuntimeBridge,
  parseSpaceContextSections,
  spaceContextSection,
} from "./runtime-bridge.js";

const ACTIVE_STATES = new Set<AssignmentState>(["queued", "running", "waiting_approval", "waiting_answer"]);
const AWAITING_STATES = new Set<AssignmentState>(["waiting_approval", "waiting_answer"]);

export function mapAssignmentStateToOrb(state: AssignmentState): OrbState {
  switch (state) {
    case "queued":
      return "thinking";
    case "running":
      return "working";
    case "waiting_approval":
    case "waiting_answer":
      return "awaiting";
    case "completed":
      return "done";
    case "failed":
    case "review_failed":
      return "error";
    case "stopped":
      return "idle";
  }
}

function collapseSingleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

interface CachedContextBrief {
  mtimeMs: number;
  latestProgress: string;
  suggestedNextSteps: string;
}

export class WorkbenchProjector {
  private readonly bridge: LocalBunnyRuntimeBridge;
  private readonly hostStore: MaxminiHostStore;
  private readonly recentWindowMs: number;
  private readonly contextCache = new Map<string, CachedContextBrief>();

  constructor(bridge: LocalBunnyRuntimeBridge, hostStore: MaxminiHostStore, options?: { recentWindowMs?: number }) {
    this.bridge = bridge;
    this.hostStore = hostStore;
    this.recentWindowMs = options?.recentWindowMs ?? 7 * 24 * 60 * 60 * 1000;
  }

  /**
   * Bilingual context.md extraction with (spaceId, mtimeMs) cache:
   *   latestProgress     = 'Latest Progress' || '最新进展'
   *   suggestedNextSteps = 'Suggested Next Steps' || '推进建议'
   */
  extractBilingualContextBrief(spaceId: string, spaceName: string): { latestProgress: string; suggestedNextSteps: string } {
    const ctxPath = this.bridge.getSpaceContextPath(spaceId, spaceName);
    if (!fs.existsSync(ctxPath)) {
      return { latestProgress: "", suggestedNextSteps: "" };
    }
    const stat = fs.statSync(ctxPath);
    const cached = this.contextCache.get(spaceId);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return { latestProgress: cached.latestProgress, suggestedNextSteps: cached.suggestedNextSteps };
    }
    const raw = fs.readFileSync(ctxPath, "utf8");
    const sections = parseSpaceContextSections(raw);
    const latestRaw =
      spaceContextSection(sections, "Latest Progress") || spaceContextSection(sections, "最新进展");
    const nextRaw =
      spaceContextSection(sections, "Suggested Next Steps") || spaceContextSection(sections, "推进建议");
    const entry: CachedContextBrief = {
      mtimeMs: stat.mtimeMs,
      latestProgress: collapseSingleLine(latestRaw),
      suggestedNextSteps: collapseSingleLine(nextRaw),
    };
    this.contextCache.set(spaceId, entry);
    return { latestProgress: entry.latestProgress, suggestedNextSteps: entry.suggestedNextSteps };
  }

  projectTaskNode(task: AssignmentRecord): ActiveTaskNode {
    const latestDeliverable = this.bridge.listArtifacts({
      sessionId: task.sessionId,
      role: "deliverable",
      limit: 1,
    })[0];
    return {
      sessionId: task.sessionId,
      assignerSessionId: task.assignerSessionId,
      title: task.title,
      state: task.state,
      orbState: mapAssignmentStateToOrb(task.state),
      model: task.model,
      workspaceDir: task.workspaceDir,
      latestDeliverableName: latestDeliverable?.name ?? null,
      updatedAtMs: task.updatedAtMs,
    };
  }

  projectSpaceCard(spaceId: string): SpaceWorkbenchCard | null {
    const space = this.bridge.listSpaces().find((s) => s.id === spaceId);
    if (!space) return null;
    const tasks = this.bridge.listAssignments({ spaceId });
    const brief = this.extractBilingualContextBrief(space.id, space.name);

    const activeTasks = tasks
      .filter((t) => ACTIVE_STATES.has(t.state))
      .map((t) => this.projectTaskNode(t));
    const runningCount = tasks.filter((t) => t.state === "running" || t.state === "queued").length;
    const awaitingCount = tasks.filter((t) => AWAITING_STATES.has(t.state)).length;
    const endedCount = tasks.length - activeTasks.length;
    const latestTaskActivity = tasks.reduce((max, t) => Math.max(max, t.updatedAtMs), 0);
    const lastActivityAtMs = Math.max(space.updatedAtMs, latestTaskActivity);
    const uiColor = this.hostStore.getSpaceUiColor(space.id) ?? space.uiColor ?? null;

    return {
      spaceId: space.id,
      name: space.name,
      goal: space.goal,
      uiColor,
      latestProgress: brief.latestProgress,
      suggestedNextSteps: brief.suggestedNextSteps,
      totalTaskCount: tasks.length,
      runningCount,
      awaitingCount,
      endedCount,
      activeTasks,
      lastActivityAtMs,
    };
  }

  snapshot(asOfSeq: number, nowMs = Date.now()): WorkbenchSnapshot {
    const spaces = this.bridge.listSpaces();
    const inProgressSpaces: SpaceWorkbenchCard[] = [];
    const inactiveSpaces: SpaceCompactItem[] = [];

    for (const space of spaces) {
      const card = this.projectSpaceCard(space.id);
      if (!card) continue;
      const hasActiveWork = card.activeTasks.length > 0;
      const isRecent = nowMs - card.lastActivityAtMs <= this.recentWindowMs;
      if (hasActiveWork || (isRecent && card.latestProgress.length > 0)) {
        inProgressSpaces.push(card);
      } else {
        inactiveSpaces.push({
          spaceId: card.spaceId,
          name: card.name,
          uiColor: card.uiColor,
          latestProgress: card.latestProgress,
          totalTaskCount: card.totalTaskCount,
          endedCount: card.endedCount,
          lastActivityAtMs: card.lastActivityAtMs,
        });
      }
    }

    inProgressSpaces.sort((a, b) => {
      // Prioritize awaiting approvals/questions, then active running tasks, then most recent activity
      if ((b.awaitingCount > 0 ? 1 : 0) !== (a.awaitingCount > 0 ? 1 : 0)) {
        return (b.awaitingCount > 0 ? 1 : 0) - (a.awaitingCount > 0 ? 1 : 0);
      }
      if ((b.activeTasks.length > 0 ? 1 : 0) !== (a.activeTasks.length > 0 ? 1 : 0)) {
        return (b.activeTasks.length > 0 ? 1 : 0) - (a.activeTasks.length > 0 ? 1 : 0);
      }
      return b.lastActivityAtMs - a.lastActivityAtMs;
    });
    inactiveSpaces.sort((a, b) => b.lastActivityAtMs - a.lastActivityAtMs);

    return { inProgressSpaces, inactiveSpaces, asOfSeq };
  }
}
