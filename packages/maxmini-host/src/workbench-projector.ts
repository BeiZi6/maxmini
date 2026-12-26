/**
 * WorkbenchProjector: aggregates bunny.sqlite + bilingual context.md + deliverable artifacts
 * into the hierarchical Sunny Workbench snapshot (`inProgressSpaces` vs `inactiveSpaces`).
 * Strictly separates completed vs failed / review_failed / stalled / stopped / cancelled / taken_over.
 */

import fs from "node:fs";
import { AssignmentStore, type AssignmentCompletion } from "./bunny/assignment-store.js";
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

export interface ProjectedTaskNode extends ActiveTaskNode {
  taskId?: string;
  generation?: number;
  revision?: number;
  completion?: AssignmentCompletion;
  reportPending?: boolean;
  reviewing?: boolean;
  verdictReviewing?: boolean;
  awaitingConclusion?: boolean;
  pendingQuestionCount?: number;
  stallReason?: string;
  stopResult?: string;
  errorMessage?: string;
  successorSessionId?: string;
  pendingStart?: boolean;
  awaitingSync?: boolean;
}

export interface ProjectedSpaceCard extends SpaceWorkbenchCard {
  activeTasks: ProjectedTaskNode[];
  endedTasks: ProjectedTaskNode[];
  stoppedCount: number;
  reviewPassedCount: number;
  releasedCount: number;
  reviewingCount: number;
  reportPendingCount: number;
}

export interface ProjectedWorkbench extends WorkbenchSnapshot {
  inProgressSpaces: ProjectedSpaceCard[];
  asOfMs: number;
  stale?: boolean;
  partial?: boolean;
}
const AWAITING_STATES = new Set<AssignmentState>(["waiting_approval", "waiting_answer"]);
const FAILED_STATES = new Set<AssignmentState>(["failed", "review_failed"]);
const ENDED_STATES = new Set<AssignmentState>(["completed", "failed", "review_failed", "stopped", "cancelled", "taken_over"]);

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
    case "stalled":
      return "error";
    case "stopped":
    case "cancelled":
    case "taken_over":
    default:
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
  private readonly assignments: AssignmentStore;
  private last?: ProjectedWorkbench;
  private readonly contextCache = new Map<string, CachedContextBrief>();

  constructor(bridge: LocalBunnyRuntimeBridge, hostStore: MaxminiHostStore, options?: { recentWindowMs?: number }) {
    this.bridge = bridge;
    this.hostStore = hostStore;
    this.assignments = new AssignmentStore(bridge, Date.now);
    this.recentWindowMs = options?.recentWindowMs ?? 7 * 24 * 60 * 60 * 1000;
  }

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

  projectTaskNode(task: AssignmentRecord): ProjectedTaskNode {
    const facts = this.assignments.get(task.sessionId);
    const state = facts?.state ?? task.state;
    const completion = facts?.completion;
    const reviewing = facts?.review === "reviewing";
    const verdictReviewing = facts?.review === "verdictReviewing";
    const awaitingConclusion = facts?.review === "awaitingConclusion";
    const reportPending = !!facts?.report && !facts.report.delivered;
    const awaitingSync = !["queued", "running", "stalled"].includes(state) && !AWAITING_STATES.has(state) && !ENDED_STATES.has(state)
      || (!!facts && state === "completed" && !completion && !reviewing && !verdictReviewing && !awaitingConclusion && !reportPending);
    const latestDeliverable = this.bridge.listArtifacts({
      sessionId: task.sessionId,
      role: "deliverable",
      limit: 1,
    })[0];
    return {
      sessionId: task.sessionId,
      assignerSessionId: task.assignerSessionId,
      title: task.title,
      state,
      orbState: completion?.reason === "stalled" ? "error" : awaitingConclusion ? "awaiting" :
        reviewing || verdictReviewing ? "thinking" : awaitingSync || (reportPending && !completion && state === "completed") ? "idle" : mapAssignmentStateToOrb(state),
      taskId: facts?.taskId, generation: facts?.generation, revision: facts?.revision, completion,
      review: facts?.review, verdictResult: facts?.verdict?.verdict, completionReason: completion?.reason,
      reportPending, reviewing, verdictReviewing, awaitingConclusion, awaitingSync,
      pendingStart: facts?.pendingStart, successorSessionId: facts?.successorSessionId,
      pendingQuestionCount: this.bridge.listPendingQuestionnaires().filter(q => q.sessionId === task.sessionId || (facts && q.originTaskId === facts.taskId)).length,
      stallReason: facts?.stallReason, stopResult: facts?.stopResult,
      errorMessage: facts?.error ?? facts?.reviewError ?? facts?.report?.lastError,
      model: task.model,
      workspaceDir: task.workspaceDir,
      latestDeliverableName: latestDeliverable?.name ?? null,
      updatedAtMs: task.updatedAtMs,
    };
  }

  projectSpaceCard(spaceId: string): ProjectedSpaceCard | null {
    const space = this.bridge.listSpaces().find((s) => s.id === spaceId);
    if (!space) return null;
    const tasks = this.bridge.listAssignments({ spaceId });
    const brief = this.extractBilingualContextBrief(space.id, space.name);
    const nodes = tasks.map(t => this.projectTaskNode(t));
    const activeTasks: ProjectedTaskNode[] = [], endedTasks: ProjectedTaskNode[] = [];
    for (const node of nodes) {
      // Legacy rows lack closure facts; retain their explicit end states without inventing a reason.
      const ended = node.completion || node.state === "stopped" || (!node.taskId && ENDED_STATES.has(node.state));
      (ended ? endedTasks : activeTasks).push(node);
    }
    const runningCount = activeTasks.filter(t => t.state === "running" || t.state === "queued").length;
    const awaitingCount = activeTasks.filter(t => AWAITING_STATES.has(t.state) || t.awaitingConclusion).length;
    const failedCount = nodes.filter(t => !t.completion && FAILED_STATES.has(t.state)).length;
    const stalledCount = nodes.filter(t => t.state === "stalled" || t.completion?.reason === "stalled").length;
    const endedCount = endedTasks.length;
    const latest = nodes.filter(n => n.taskId).sort((a, b) => b.updatedAtMs - a.updatedAtMs)[0];
    const progress = latest && latest.updatedAtMs >= space.updatedAtMs
      ? [latest.title, brief.latestProgress].filter(Boolean).join(" · ") : brief.latestProgress;
    const lastActivityAtMs = tasks.reduce((max, t) => Math.max(max, t.updatedAtMs), space.updatedAtMs);
    return {
      spaceId: space.id,
      name: space.name,
      goal: space.goal,
      uiColor: space.uiColor ?? null,
      latestProgress: progress || space.goal,
      suggestedNextSteps: brief.suggestedNextSteps,
      totalTaskCount: tasks.length,
      runningCount,
      awaitingCount,
      endedCount,
      failedCount,
      stalledCount,
      stoppedCount: endedTasks.filter(t => t.state === "stopped").length,
      releasedCount: endedTasks.filter(t => t.completion?.reason === "stalled").length,
      reviewPassedCount: endedTasks.filter(t => t.completion?.reason === "review_passed").length,
      reviewingCount: activeTasks.filter(t => t.reviewing || t.verdictReviewing).length,
      reportPendingCount: nodes.filter(t => t.reportPending).length,
      activeTasks,
      endedTasks,
      lastActivityAtMs,
    };
  }

  snapshot(asOfSeq: number, nowMs = Date.now()): ProjectedWorkbench {
    const spaces = this.bridge.listSpaces();
    const inProgressSpaces: ProjectedSpaceCard[] = [];
    const inactiveSpaces: SpaceCompactItem[] = [];

    for (const sp of spaces) {
      // Archived spaces hidden from default workbench list
      const archivedFlag = this.hostStore.getHostConfigValue<{ archived?: boolean }>(`space.archived.${sp.id}`);
      if (archivedFlag?.archived) continue;

      const card = this.projectSpaceCard(sp.id);
      if (!card) continue;
      const hasAttention = card.activeTasks.length > 0 || (card.failedCount ?? 0) > 0 || (card.stalledCount ?? 0) > 0;
      const isRecent = nowMs - card.lastActivityAtMs <= this.recentWindowMs;
      if (hasAttention || isRecent) {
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
      if ((b.awaitingCount > 0 ? 1 : 0) !== (a.awaitingCount > 0 ? 1 : 0)) {
        return (b.awaitingCount > 0 ? 1 : 0) - (a.awaitingCount > 0 ? 1 : 0);
      }
      if ((b.activeTasks.length > 0 ? 1 : 0) !== (a.activeTasks.length > 0 ? 1 : 0)) {
        return (b.activeTasks.length > 0 ? 1 : 0) - (a.activeTasks.length > 0 ? 1 : 0);
      }
      return b.lastActivityAtMs - a.lastActivityAtMs;
    });
    inactiveSpaces.sort((a, b) => b.lastActivityAtMs - a.lastActivityAtMs);

    return this.last = { inProgressSpaces, inactiveSpaces, asOfSeq, asOfMs: nowMs };
  }

  async readSnapshot(asOfSeq: number, refresh: () => Promise<ProjectedWorkbench> = async () => this.snapshot(asOfSeq), capMs = 200): Promise<ProjectedWorkbench> {
    const stale = (): ProjectedWorkbench => this.last ? { ...this.last, stale: true } :
      { inProgressSpaces: [], inactiveSpaces: [], asOfSeq: 0, asOfMs: 0, stale: true, partial: true };
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<ProjectedWorkbench>(resolve => { timer = setTimeout(() => resolve(stale()), capMs); });
      const fresh = Promise.resolve().then(refresh).then(value => {
        if (!value.stale && (!this.last || value.asOfSeq >= this.last.asOfSeq)) this.last = value;
        return value;
      });
      return await Promise.race([fresh, timeout]);
    } catch { return stale(); } finally { clearTimeout(timer); }
  }
}
