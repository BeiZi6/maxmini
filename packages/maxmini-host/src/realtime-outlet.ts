/**
 * MaxminiRealtimeOutlet: 3-dimensional outbound delivery state machine.
 * - Per-channel durable idempotency key: `${channelId}:${sessionId}:${turnId}:${toolCallId}:${segmentIndex}`
 * - Persisted tri-state in maxmini-host.sqlite: `pending | sent | failed`
 * - Strictly serialized `(sessionId, turnId, channelId)` TurnChannelQueue FIFO barrier:
 *     Timing A (`onSendToUserBoundary`) persists `pending` BEFORE network I/O, then sends immediately.
 *     Timing B (`onMainTurnEnded`) enqueues behind all in-flight Timing A ops, deduplicates by structural key
 *     (NEVER global contentHash), retries `failed` or missing segments, sends `__final__:0` fallback, and
 *     attaches `role="deliverable"` turn artifacts.
 * - Full `typing.{start, mid-turn renew, finally end}` lifecycle (`idle -> typing_active -> ended`),
 *   standardized on `endTurn`.
 */

import type {
  ArtifactRecord,
  MainTurnEndedEvent,
  SendToUserBoundaryEvent,
} from "../../../protocol/types.js";
import type { MaxminiHostStore } from "./db/host-store.js";

export interface OutboundMessageEnvelope {
  deliveryKey: string;
  channelId: string;
  sessionId: string;
  turnId: string;
  toolCallId: string;
  segmentIndex: number;
  markdown: string;
  quoteQuestion?: boolean;
  endTurn: boolean;
  linkedTaskIds?: string[];
}

export interface OutboundChannelAdapter {
  readonly channelId: string;
  readonly typingRenewIntervalMs?: number;
  sendMessage(msg: OutboundMessageEnvelope): Promise<void>;
  sendDeliverables?(input: {
    channelId: string;
    sessionId: string;
    turnId: string;
    deliverables: ArtifactRecord[];
  }): Promise<void>;
  typing?: {
    start(sessionId: string, turnId: string): Promise<void> | void;
    end(sessionId: string, turnId: string): Promise<void> | void;
  };
}

type TypingPhase = "idle" | "typing_active" | "ended";

interface TypingStateEntry {
  phase: TypingPhase;
  timer: ReturnType<typeof setInterval> | null;
}

export function makeDeliveryKey(
  channelId: string,
  sessionId: string,
  turnId: string,
  toolCallId: string,
  segmentIndex: number
): string {
  return `${channelId}:${sessionId}:${turnId}:${toolCallId}:${segmentIndex}`;
}

function queueId(sessionId: string, turnId: string, channelId: string): string {
  return `${sessionId}::${turnId}::${channelId}`;
}

export class MaxminiRealtimeOutlet {
  private readonly store: MaxminiHostStore;
  private readonly channels = new Map<string, OutboundChannelAdapter>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly typingStates = new Map<string, TypingStateEntry>();

  constructor(store: MaxminiHostStore) {
    this.store = store;
  }

  registerChannel(adapter: OutboundChannelAdapter): void {
    this.channels.set(adapter.channelId, adapter);
  }

  unregisterChannel(channelId: string): void {
    this.channels.delete(channelId);
    for (const [k, state] of this.typingStates.entries()) {
      if (k.endsWith(`::${channelId}`)) {
        if (state.timer) clearInterval(state.timer);
        this.typingStates.delete(k);
      }
    }
  }

  listChannels(): string[] {
    return [...this.channels.keys()];
  }

  getTypingPhase(sessionId: string, turnId: string, channelId: string): TypingPhase {
    return this.typingStates.get(queueId(sessionId, turnId, channelId))?.phase ?? "idle";
  }

  private enqueue(sessionId: string, turnId: string, channelId: string, work: () => Promise<void>): Promise<void> {
    const key = queueId(sessionId, turnId, channelId);
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(work);
    this.queues.set(key, next);
    void next.finally(() => {
      if (this.queues.get(key) === next) {
        this.queues.delete(key);
      }
    });
    return next;
  }

  private async startTypingForChannel(adapter: OutboundChannelAdapter, sessionId: string, turnId: string): Promise<void> {
    const key = queueId(sessionId, turnId, adapter.channelId);
    let state = this.typingStates.get(key);
    if (!state) {
      state = { phase: "idle", timer: null };
      this.typingStates.set(key, state);
    }
    if (state.phase === "ended") return;

    state.phase = "typing_active";
    if (adapter.typing) {
      await Promise.resolve(adapter.typing.start(sessionId, turnId)).catch(() => undefined);
      const renewMs = adapter.typingRenewIntervalMs ?? 0;
      if (renewMs > 0 && !state.timer) {
        state.timer = setInterval(() => {
          const cur = this.typingStates.get(key);
          if (!cur || cur.phase !== "typing_active") {
            if (state?.timer) clearInterval(state.timer);
            return;
          }
          void Promise.resolve(adapter.typing?.start(sessionId, turnId)).catch(() => undefined);
        }, renewMs);
        state.timer.unref?.();
      }
    }
  }

  private async endTypingForChannel(adapter: OutboundChannelAdapter, sessionId: string, turnId: string): Promise<void> {
    const key = queueId(sessionId, turnId, adapter.channelId);
    let state = this.typingStates.get(key);
    if (!state) {
      state = { phase: "ended", timer: null };
      this.typingStates.set(key, state);
      return;
    }
    if (state.phase === "ended") return;
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    state.phase = "ended";
    if (adapter.typing) {
      await Promise.resolve(adapter.typing.end(sessionId, turnId)).catch(() => undefined);
    }
  }

  async onTurnStarted(sessionId: string, turnId: string, targetChannelIds?: string[]): Promise<void> {
    const adapters = this.resolveAdapters(targetChannelIds);
    await Promise.all(
      adapters.map((adapter) =>
        this.enqueue(sessionId, turnId, adapter.channelId, async () => {
          await this.startTypingForChannel(adapter, sessionId, turnId);
        })
      )
    );
  }

  async onSendToUserBoundary(event: SendToUserBoundaryEvent, targetChannelIds?: string[]): Promise<void> {
    const adapters = this.resolveAdapters(targetChannelIds);
    await Promise.all(
      adapters.map((adapter) =>
        this.enqueue(event.sessionId, event.turnId, adapter.channelId, async () => {
          let anyDelivered = false;
          for (let segIdx = 0; segIdx < event.messages.length; segIdx += 1) {
            const markdown = event.messages[segIdx]!;
            const ok = await this.deliverSegmentOnce(adapter, {
              sessionId: event.sessionId,
              turnId: event.turnId,
              toolCallId: event.toolCallId,
              segmentIndex: segIdx,
              markdown,
              quoteQuestion: event.quoteQuestion,
              endTurn: event.endTurn,
              linkedTaskIds: event.linkedTaskIds,
            });
            if (ok) anyDelivered = true;
          }

          if (event.endTurn) {
            await this.endTypingForChannel(adapter, event.sessionId, event.turnId);
          } else if (anyDelivered && adapter.typing) {
            const state = this.typingStates.get(queueId(event.sessionId, event.turnId, adapter.channelId));
            if (state && state.phase === "typing_active") {
              await Promise.resolve(adapter.typing.start(event.sessionId, event.turnId)).catch(() => undefined);
            }
          }
        })
      )
    );
  }

  async onMainTurnEnded(event: MainTurnEndedEvent, targetChannelIds?: string[]): Promise<void> {
    const adapters = this.resolveAdapters(targetChannelIds);
    await Promise.all(
      adapters.map((adapter) =>
        this.enqueue(event.sessionId, event.turnId, adapter.channelId, async () => {
          try {
            for (const msg of event.committedMessages) {
              await this.deliverSegmentOnce(adapter, {
                sessionId: event.sessionId,
                turnId: event.turnId,
                toolCallId: msg.toolCallId,
                segmentIndex: msg.segmentIndex,
                markdown: msg.markdown,
                endTurn: msg.endTurn,
                linkedTaskIds: msg.linkedTaskIds,
              });
            }

            const fallbackText = event.plainTextEndingFollowUp?.trim() || event.terminalError?.trim() || "";
            if (fallbackText.length > 0 && event.committedMessages.length === 0) {
              await this.deliverSegmentOnce(adapter, {
                sessionId: event.sessionId,
                turnId: event.turnId,
                toolCallId: "__final__",
                segmentIndex: 0,
                markdown: fallbackText,
                endTurn: true,
              });
            } else if (event.terminalError?.trim() && event.committedMessages.length > 0) {
              await this.deliverSegmentOnce(adapter, {
                sessionId: event.sessionId,
                turnId: event.turnId,
                toolCallId: "__final__",
                segmentIndex: 0,
                markdown: event.terminalError.trim(),
                endTurn: true,
              });
            }

            const deliverables = event.turnDeliverables.filter((a) => a.role === "deliverable");
            if (deliverables.length > 0 && adapter.sendDeliverables) {
              const delivKey = makeDeliveryKey(adapter.channelId, event.sessionId, event.turnId, "__deliverables__", 0);
              const existing = this.store.getDelivery(delivKey);
              if (!existing || existing.status === "failed") {
                this.store.markDeliveryPending({
                  deliveryKey: delivKey,
                  channelId: adapter.channelId,
                  sessionId: event.sessionId,
                  turnId: event.turnId,
                  toolCallId: "__deliverables__",
                  segmentIndex: 0,
                  payloadJson: JSON.stringify(deliverables.map((d) => ({ id: d.id, name: d.name, path: d.path }))),
                });
                try {
                  await adapter.sendDeliverables({
                    channelId: adapter.channelId,
                    sessionId: event.sessionId,
                    turnId: event.turnId,
                    deliverables,
                  });
                  this.store.markDeliverySent(delivKey);
                } catch (err) {
                  this.store.markDeliveryFailed(delivKey, err instanceof Error ? err.message : String(err));
                }
              }
            }
          } finally {
            await this.endTypingForChannel(adapter, event.sessionId, event.turnId);
          }
        })
      )
    );
  }

  private async deliverSegmentOnce(
    adapter: OutboundChannelAdapter,
    input: {
      sessionId: string;
      turnId: string;
      toolCallId: string;
      segmentIndex: number;
      markdown: string;
      quoteQuestion?: boolean;
      endTurn: boolean;
      linkedTaskIds?: string[];
    }
  ): Promise<boolean> {
    const deliveryKey = makeDeliveryKey(
      adapter.channelId,
      input.sessionId,
      input.turnId,
      input.toolCallId,
      input.segmentIndex
    );
    const existing = this.store.getDelivery(deliveryKey);
    if (existing && existing.status === "sent") {
      return false;
    }

    const envelope: OutboundMessageEnvelope = {
      deliveryKey,
      channelId: adapter.channelId,
      ...input,
    };

    this.store.markDeliveryPending({
      deliveryKey,
      channelId: adapter.channelId,
      sessionId: input.sessionId,
      turnId: input.turnId,
      toolCallId: input.toolCallId,
      segmentIndex: input.segmentIndex,
      payloadJson: JSON.stringify(envelope),
    });

    try {
      await adapter.sendMessage(envelope);
      this.store.markDeliverySent(deliveryKey);
      return true;
    } catch (err) {
      this.store.markDeliveryFailed(deliveryKey, err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  private resolveAdapters(targetChannelIds?: string[]): OutboundChannelAdapter[] {
    if (!targetChannelIds) return [...this.channels.values()];
    const out: OutboundChannelAdapter[] = [];
    for (const id of targetChannelIds) {
      const found = this.channels.get(id);
      if (found) out.push(found);
    }
    return out;
  }

  dispose(): void {
    for (const state of this.typingStates.values()) {
      if (state.timer) clearInterval(state.timer);
    }
    this.typingStates.clear();
  }
}
