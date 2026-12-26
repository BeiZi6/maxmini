/**
 * Sunny's local digest and replay adapter for MiniMax-AI/minimax-code v0.8.5
 * (bafeb38276f881d152fbb17848f81f3b063cdc9a). The MIT-licensed rendering port
 * lives in ../governance/ledger-render.ts (working-state/render.ts:23-90,191-215
 * and context-manager/src/count-tokens-body.ts:183-201). Reuse its CJK estimator,
 * tier order and seven-day cutoff with the host's Entry shape and prompt wording.
 * Tool recovery follows local-runtime-v2/src/service/session-system/messages/
 * history/canonical-history-recovery.ts for execution reads, using Pi messages
 * instead of canonical envelopes. Copyright (c) 2026 MiniMax Code, MIT, see
 * ../vendor-upstream/minimax-code/{LICENSE,NOTICE}.
 */

import crypto from "node:crypto";
import type { AgentMessage } from "../vendor-upstream/minimax-code/index.js";
import type { ExtensionRegistry } from "../extensions/extension-registry.js";
import type { MaxminiHostStore } from "../db/host-store.js";
import type { LocalBunnyRuntimeBridge } from "../runtime-bridge.js";
import { renderWorkingStateHeader } from "../governance/ledger-render.js";

// working-state/contracts.ts:23-31. The two budgets are in tokens.
export const WORKING_STATE_ACTIVE_BUDGET = 2500;
export const WORKING_STATE_GLOBAL_CONSTRAINT_BUDGET = 500;
/** @deprecated Kept for callers of the old split budget. Closed entries share the full ledger. */
export const WORKING_STATE_CLOSED_7D_BUDGET = WORKING_STATE_GLOBAL_CONSTRAINT_BUDGET;
export const WORKING_STATE_CLOSED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface CompactionRecord {
  batchId: string;
  sessionId: string;
  coveredMessageCount: number;
  coveredRangeEndTs: number;
  summary: string;
  createdAtMs: number;
  // Optional for records created before structured checkpoints. Coverage is
  // cumulative, but only this batch's linked display IDs may source a delta.
  coveredRangeStartTs?: number;
  coveredDigest?: string;
  previousBatchId?: string;
  legacySource?: { digest: string; count: number };
  coveredMessageIds?: string[];
  baseRevision?: number;
  digestLength?: number;
}

/** Only the caller can link a model row to a display message. Never infer IDs from timestamps. */
type HistoryMessage = AgentMessage & { messageId?: string };

type SummaryMessage = Omit<Extract<AgentMessage, { role: "user" }>, "content"> & {
  content: string;
  historyCompaction: Pick<CompactionRecord, "sessionId" | "batchId" | "coveredMessageCount" |
    "coveredRangeStartTs" | "coveredDigest" | "digestLength">;
};

export interface CompactionResult {
  compacted: boolean;
  batchId?: string;
  messages: AgentMessage[];
  summary?: string;
  droppedCount: number;
}

/**
 * Extracts a concise text representation from an AgentMessage for compaction summary generation.
 */
function summarizeMessageLine(msg: AgentMessage): string {
  if (msg.role === "user") {
    const blocks = typeof msg.content === "string" ? [{ type: "text" as const, text: msg.content }] : msg.content;
    const text = blocks.filter(b => b.type === "text").map(b => b.text).join(" ");
    const images = blocks.filter(b => b.type === "image").map(b => `[image: ${b.name || b.mimeType}]`);
    return `User: ${[...images, text].join(" ").replace(/\s+/g, " ").trim().slice(0, 180)}`;
  }
  if (msg.role === "assistant") {
    const texts = msg.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join(" ").trim();
    const tools = msg.content.filter((b) => b.type === "toolCall").map((b) => (b as { name: string }).name);
    const parts: string[] = [];
    if (texts) parts.push(texts.replace(/\s+/g, " ").slice(0, 160));
    if (tools.length > 0) parts.push(`[tools: ${tools.join(", ").slice(0, 160)}]`);
    return `Sunny: ${parts.join(" ").replace(/\s+/g, " ") || "(turn)"}`;
  }
  const resTxt = msg.content.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim().slice(0, 120);
  return `Tool(${msg.toolName.slice(0, 120).replace(/\s+/g, " ")}${msg.isError ? ":error" : ""}): ${resTxt}`;
}

/**
 * Finds a safe split boundary so no assistant(toolCall) is ever separated from its toolResult(s),
 * and every retained suffix begins on a `user` turn boundary.
 */
export function findSafeCompactionSplitIndex(messages: AgentMessage[], keepTailCount: number): number {
  if (messages.length <= keepTailCount) return 0;
  const targetStart = Math.max(1, messages.length - keepTailCount);
  // Prefer starting the retained suffix at a `user` message at or after targetStart
  for (let i = targetStart; i < messages.length; i += 1) {
    if (messages[i]!.role === "user") {
      return i;
    }
  }
  // Otherwise walk backward to the nearest `user` boundary so tool pairs stay intact
  for (let i = targetStart - 1; i >= 1; i -= 1) {
    if (messages[i]!.role === "user") {
      return i;
    }
  }
  return 0;
}

/** The handoff and the regular prompt must use the same ledger selection. */
export function buildBoundedWorkingStateContext(
  bridge: LocalBunnyRuntimeBridge,
  nowMs = Date.now()
): { text: string; activeIncluded: number; closedIncluded: number; truncated: boolean } {
  const entries = bridge.listWorkingState("all");
  const section = renderWorkingStateHeader(entries, { nowMs, budgetTokens: WORKING_STATE_ACTIVE_BUDGET });
  const included = new Set(section.entryIds);
  const activeIncluded = entries.filter(e => e.status === "active" && included.has(e.id)).length;
  return {
    text: section.text,
    activeIncluded,
    closedIncluded: included.size - activeIncluded,
    truncated: section.truncated > 0,
  };
}

/** Buffer parallel calls until every ID and tool name has exactly one matching result.
 * A new non-result interrupts an incomplete round and is itself processed normally. */
function completeToolRounds(messages: HistoryMessage[]): HistoryMessage[] {
  const kept: HistoryMessage[] = [];
  const completed = new Set<string>();
  let pending: { calls: Map<string, string>; rows: HistoryMessage[] } | undefined;
  for (const message of messages) {
    if (message.role === "toolResult") {
      if (!pending || !pending.calls.has(message.toolCallId) || pending.calls.get(message.toolCallId) !== message.toolName ||
          !Array.isArray(message.content) || typeof message.isError !== "boolean") continue;
      pending.calls.delete(message.toolCallId);
      pending.rows.push(message);
      if (pending.calls.size === 0) {
        for (const row of pending.rows) if (row.role === "toolResult") completed.add(row.toolCallId);
        kept.push(...pending.rows);
        pending = undefined;
      }
      continue;
    }
    pending = undefined;
    if (message.role === "assistant") {
      if (!Array.isArray(message.content)) continue;
      const blocks = message.content.filter(b => b.type === "toolCall");
      if (blocks.length) {
        const calls = new Map(blocks.map(b => [b.id, b.name]));
        if (calls.size === blocks.length && blocks.every(b => !completed.has(b.id) && typeof b.id === "string" && b.id.trim() &&
            typeof b.name === "string" && b.name.trim() && b.arguments && typeof b.arguments === "object" && !Array.isArray(b.arguments))) {
          pending = { calls, rows: [message] };
        }
        continue;
      }
    }
    kept.push(message);
  }
  return kept.length === messages.length ? messages : kept;
}

function legacyDigest(timestamp: number, content: string): string {
  return crypto.createHash("sha256").update(JSON.stringify([timestamp, content])).digest("hex");
}

function summaryMessage(record: CompactionRecord): SummaryMessage {
  const { sessionId, batchId, coveredMessageCount, coveredRangeStartTs, coveredDigest, digestLength } = record;
  return {
    role: "user", content: record.summary, timestamp: record.coveredRangeEndTs,
    historyCompaction: { sessionId, batchId, coveredMessageCount, coveredRangeStartTs, digestLength,
      coveredDigest: coveredDigest ?? legacyDigest(record.coveredRangeEndTs, record.summary) },
  };
}

function isSummary(message: AgentMessage): message is SummaryMessage {
  return message.role === "user" && typeof message.content === "string" && "historyCompaction" in message &&
    !!message.historyCompaction && typeof message.historyCompaction === "object" &&
    "batchId" in message.historyCompaction && typeof message.historyCompaction.batchId === "string" &&
    "sessionId" in message.historyCompaction && typeof message.historyCompaction.sessionId === "string" &&
    "coveredMessageCount" in message.historyCompaction && Number.isSafeInteger(message.historyCompaction.coveredMessageCount);
}

// Hash complete, ordered rows including attachment bytes and tool identities. Chaining
// lets a raw prefix and its already compacted equivalent compare equal across restarts.
function coverageDigest(prior: SummaryMessage | undefined, messages: HistoryMessage[]): string {
  let digest = prior?.historyCompaction.coveredDigest ?? prior?.historyCompaction.batchId ?? "";
  for (const row of messages) {
    digest = crypto.createHash("sha256").update(digest).update(JSON.stringify(row)).digest("hex");
  }
  return digest;
}

type HistoryInput = {
  sessionId: string;
  messages: HistoryMessage[];
  hostStore: MaxminiHostStore;
};

// Older and standalone writers can leave raw rows after a crash. Verify exact prefix coverage.
function recoverHistory({ sessionId, messages, hostStore }: HistoryInput) {
  const latest = hostStore.getHostConfigValue<CompactionRecord>(`compaction.latest.${sessionId}`);
  let prior: SummaryMessage | undefined;
  let start = 0;
  for (const row of messages) {
    if (!isSummary(row)) break;
    if (row.historyCompaction.sessionId === sessionId && (!prior || row.historyCompaction.batchId === latest?.batchId)) {
      prior = row;
    }
    start++;
  }
  const first = messages[0];
  if (!start && latest?.sessionId === sessionId && first?.role === "user" &&
      !first.messageId && typeof first.content === "string") {
    // Only a persisted, exact leading row qualifies, including a retry during migration.
    if (!latest.coveredDigest && first.timestamp === latest.coveredRangeEndTs && first.content === latest.summary) {
      prior = summaryMessage(latest);
    } else if (latest.legacySource && latest.previousBatchId &&
        legacyDigest(first.timestamp, first.content) === latest.legacySource.digest) {
      prior = { role: "user", content: first.content, timestamp: first.timestamp, historyCompaction: {
        sessionId, batchId: latest.previousBatchId, coveredMessageCount: latest.legacySource.count,
        coveredDigest: latest.legacySource.digest,
      } };
    }
    if (prior) start = 1;
  }
  let rows = completeToolRounds(messages.slice(start).filter(m => !isSummary(m)));
  if (latest?.sessionId === sessionId && latest.coveredDigest) {
    const additional = latest.coveredMessageCount - (prior?.historyCompaction.coveredMessageCount ?? 0);
    if (additional > 0 && additional <= rows.length && coverageDigest(prior, rows.slice(0, additional)) === latest.coveredDigest) {
      prior = summaryMessage(latest);
      rows = rows.slice(additional);
    }
  }
  const droppedCount = messages.length - rows.length - (start && prior ? 1 : 0);
  const unchanged = droppedCount === 0 && (!prior || prior === first);
  return { messages: unchanged ? messages : prior ? [prior, ...rows] : rows, prior, rows, droppedCount };
}

function priorDigest(prior: SummaryMessage): string {
  const { digestLength } = prior.historyCompaction;
  if (digestLength !== undefined) {
    const start = prior.content.indexOf("\n\n") + 2;
    return prior.content.slice(start, start + digestLength);
  }
  // Legacy records mixed nested headers, digest rows and working-state sections.
  return prior.content.split("\n").filter(line => /^(User: |Sunny: |Tool\()/.test(line)).join("\n");
}

/** Read-only model projection. Inject today's ledger separately via
 * buildBoundedWorkingStateContext, never yesterday's archived snapshot. */
export function recoverSessionHistoryForExecution(input: HistoryInput): HistoryMessage[] {
  const { messages, prior, rows } = recoverHistory(input);
  if (!prior) return messages;
  const header = prior.content.split("\n", 1)[0];
  const content = [header, priorDigest(prior)].filter(Boolean).join("\n\n");
  return [{ ...prior, content }, ...rows];
}

function digestText(prior: SummaryMessage | undefined, head: HistoryMessage[]): string {
  const previous = prior ? priorDigest(prior) : "";
  const lines = [...(previous ? previous.split("\n") : []), ...head.map(summarizeMessageLine)];
  let remaining = 4800;
  let from = lines.length;
  while (from > 0 && lines[from - 1]!.length <= remaining) {
    remaining -= lines[--from]!.length + 1;
  }
  return lines.slice(from).join("\n");
}

export async function compactSessionHistoryIfNeeded(options: HistoryInput & {
  onPostCompactFailure?: (batchId: string) => void;
  /** Live turns store the checkpoint and the history together before PostCompact. */
  persist?: { turnId: string; queueMessageId?: string; turn?: Parameters<MaxminiHostStore["commitSessionHistory"]>[4] };
  maxMessages?: number;
  keepTailMessages?: number;
  bridge: LocalBunnyRuntimeBridge;
  extensionRegistry?: ExtensionRegistry;
  cwd: string;
  model: string;
  permissionMode: string;
  signal?: AbortSignal;
}): Promise<CompactionResult> {
  const { sessionId, bridge, hostStore } = options;
  const { messages: recovered, prior, rows, droppedCount } = recoverHistory(options);
  const split = recovered.length > (options.maxMessages ?? 60)
    ? findSafeCompactionSplitIndex(rows, options.keepTailMessages ?? 24) : 0;
  if (!split) {
    const changed = recovered !== options.messages;
    const pending = options.persist;
    if (pending && (changed || pending.turn)) {
      hostStore.commitSessionHistory(sessionId, pending.turnId, recovered, pending.queueMessageId, pending.turn);
    }
    return {
      compacted: changed, messages: recovered, droppedCount,
      ...(changed && prior ? { batchId: prior.historyCompaction.batchId, summary: prior.content } : {}),
    };
  }

  const hook = { session_id: sessionId, cwd: options.cwd, model: options.model, permission_mode: options.permissionMode };
  const baseRevision = bridge.workingStateRevision();
  await options.extensionRegistry?.runHooks("PreCompact", hook, options.signal);
  const head = rows.slice(0, split);
  const tail = rows.slice(split);
  const batchId = `cmp_${crypto.randomUUID()}`;
  const coveredMessageCount = (prior?.historyCompaction.coveredMessageCount ?? 0) + head.length;
  const digest = digestText(prior, head);
  const ledger = sessionId === bridge.mainSessionId ? buildBoundedWorkingStateContext(bridge).text
    : bridge.renderGlobalConstraintExcerpt(WORKING_STATE_GLOBAL_CONSTRAINT_BUDGET).join("\n");
  const summary = [
    `[Session Compaction Summary batch=${batchId} covered=${coveredMessageCount}]`, digest, ledger,
  ].filter(Boolean).join("\n\n");
  const record: CompactionRecord = {
    batchId, sessionId, coveredMessageCount, summary, createdAtMs: Date.now(),
    coveredRangeStartTs: prior ? prior.historyCompaction.coveredRangeStartTs : head[0]!.timestamp,
    coveredRangeEndTs: head[head.length - 1]!.timestamp,
    coveredDigest: coverageDigest(prior, head),
    coveredMessageIds: [...new Set(head.flatMap(row => row.messageId ? [row.messageId] : []))],
    previousBatchId: prior?.historyCompaction.batchId,
    baseRevision, digestLength: digest.length,
  };
  if (prior && prior.historyCompaction.digestLength === undefined && prior.historyCompaction.coveredDigest) {
    record.legacySource = { digest: prior.historyCompaction.coveredDigest, count: prior.historyCompaction.coveredMessageCount };
  }
  const messages = [summaryMessage(record), ...tail];
  const pending = options.persist;
  if (pending) {
    hostStore.commitSessionHistory(sessionId, pending.turnId, messages, pending.queueMessageId, pending.turn, record);
  } else {
    hostStore.setHostConfigValue(`compaction.latest.${sessionId}`, record);
  }
  try {
    await options.extensionRegistry?.runHooks("PostCompact", hook, options.signal);
  } catch {
    // A notification cannot roll back committed history. Diagnostics must not contain hook output.
    options.onPostCompactFailure?.(batchId);
  }
  return { compacted: true, batchId, messages, summary, droppedCount: droppedCount + head.length };
}
