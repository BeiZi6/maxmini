/**
 * Vendored & adapted from MiniMax-AI/minimax-code@v0.8.5 (commit bafeb38276f881d152fbb17848f81f3b063cdc9a)
 * Upstream paths:
 *   - packages/agent-tools/src/send-to-user/index.ts
 *   - packages/agent-tools/src/desktop/local-assignment-tools.ts
 *   - packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts
 * License: MIT (MiniMax Code)
 */

export const SEND_TO_USER_TOOL_NAME = "send_to_user" as const;

export interface SendToUserDelivery {
  messages: string[];
  quoteQuestion: boolean;
  endTurn: boolean;
  linkedTaskIds: string[];
  silentClose: boolean;
}

export function readSendToUserDelivery(rawArgs: unknown): SendToUserDelivery | null {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return null;
  }
  const args = rawArgs as Record<string, unknown>;
  const endTurn = args.end_turn === true || args.endTurn === true;
  const quoteQuestion = args.quote_question === true || args.quoteQuestion === true;

  const linkedTaskIds: string[] = [];
  const rawLinked = args.linked_task_ids ?? args.linkedTaskIds;
  if (Array.isArray(rawLinked)) {
    for (const item of rawLinked) {
      if (typeof item === "string" && item.trim().length > 0) {
        linkedTaskIds.push(item.trim());
      }
    }
  }

  const rawContent = args.content ?? args.messages ?? args.message;
  const messages: string[] = [];
  if (typeof rawContent === "string") {
    const trimmed = rawContent.trim();
    if (trimmed.length > 0) {
      messages.push(trimmed);
    }
  } else if (Array.isArray(rawContent)) {
    for (const part of rawContent) {
      if (typeof part === "string" && part.trim().length > 0) {
        messages.push(part.trim());
      }
    }
  }

  if (messages.length === 0) {
    if (endTurn) {
      return { messages: [], quoteQuestion, endTurn: true, linkedTaskIds, silentClose: true };
    }
    return null;
  }

  return { messages, quoteQuestion, endTurn, linkedTaskIds, silentClose: false };
}

export interface CommittedSendToUserSegment {
  toolCallId: string;
  segmentIndex: number;
  markdown: string;
  quoteQuestion: boolean;
  endTurn: boolean;
  linkedTaskIds: string[];
}

/**
 * Tracks send_to_user delivery boundaries within a single turn so MaxminiRealtimeOutlet
 * delivers each segment immediately on Timing A and deduplicates precisely on Timing B
 * (main_turn_ended) without suppressing intentional repeated short confirmations.
 */
export class SendToUserDisplayProjector {
  private readonly committed: CommittedSendToUserSegment[] = [];
  private readonly seenToolCalls = new Set<string>();
  private closedByEndTurn = false;

  recordBoundary(toolCallId: string, delivery: SendToUserDelivery): CommittedSendToUserSegment[] {
    if (this.seenToolCalls.has(toolCallId)) {
      return [];
    }
    this.seenToolCalls.add(toolCallId);
    if (delivery.endTurn) {
      this.closedByEndTurn = true;
    }
    const added: CommittedSendToUserSegment[] = [];
    for (let i = 0; i < delivery.messages.length; i += 1) {
      const seg: CommittedSendToUserSegment = {
        toolCallId,
        segmentIndex: i,
        markdown: delivery.messages[i]!,
        quoteQuestion: delivery.quoteQuestion,
        endTurn: delivery.endTurn && i === delivery.messages.length - 1,
        linkedTaskIds: delivery.linkedTaskIds,
      };
      this.committed.push(seg);
      added.push(seg);
    }
    return added;
  }

  hasDeliveredMessages(): boolean {
    return this.committed.length > 0;
  }

  wasClosedByEndTurn(): boolean {
    return this.closedByEndTurn;
  }

  getCommittedSegments(): CommittedSendToUserSegment[] {
    return [...this.committed];
  }
}
