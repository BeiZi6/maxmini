/**
 * High-availability parallel WeChat fallback channel (`im-outlets/wechat`).
 * Remains active as an independent backup path to operate Sunny when relays are unavailable.
 *
 * Incorporates all 4 verified inbound fixes + outbound streaming deduplication:
 *   1. Per-`chatId` strict serial FIFO queue preserving inbound ordering.
 *   2. CDN media download with 8s `AbortController` timeout + bounded retry with backoff.
 *   3. 1.5-2.5s (default 2000ms) short-window aggregation merging a pure image message with
 *      an immediately following text message from the same `chatId`/`senderId`.
 *   4. Real sanitized error passthrough (redacts tokens/keys/paths/IPs instead of silent drop).
 *   5. Outbound adapter compatible with `MaxminiRealtimeOutlet` (`wechat:<botId>:<chatId>`).
 */

import type { ArtifactRecord } from "../../../../protocol/types.js";
import type { OutboundChannelAdapter, OutboundMessageEnvelope } from "../realtime-outlet.js";

export interface WechatInboundRawEvent {
  msgId: string;
  botId: string;
  chatId: string;
  senderId: string;
  kind: "text" | "image" | "file";
  text?: string;
  mediaUrl?: string;
  fileName?: string;
  receivedAtMs?: number;
}

export interface WechatDispatchPayload {
  chatId: string;
  senderId: string;
  msgIds: string[];
  text: string;
  attachments: Array<{ kind: "image" | "file"; fileName: string; bytes: Uint8Array; mediaUrl: string }>;
}

export interface WechatTransport {
  downloadMedia(url: string, signal: AbortSignal): Promise<Uint8Array>;
  sendText(chatId: string, text: string): Promise<void>;
  sendTyping?(chatId: string, active: boolean): Promise<void>;
  sendAttachment?(chatId: string, artifact: ArtifactRecord): Promise<void>;
}

export interface WechatFallbackOptions {
  botId: string;
  transport: WechatTransport;
  onDispatchToSunny: (payload: WechatDispatchPayload) => Promise<void>;
  cdnTimeoutMs?: number;
  cdnMaxAttempts?: number;
  cdnRetryDelayMs?: number;
  imageMergeWindowMs?: number;
  typingRenewIntervalMs?: number;
}

export function sanitizeWechatError(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return raw
    .replace(/(?:Bearer\s+|token=|api[_-]?key=|secret=)[A-Za-z0-9._~+/-]+/gi, "[REDACTED_TOKEN]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_KEY]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[REDACTED_IP]")
    .replace(/[A-Za-z]:\\[^\s"']+/g, "[REDACTED_PATH]")
    .replace(/\/(?:Users|home|var|etc)\/[^\s"']+/g, "[REDACTED_PATH]")
    .slice(0, 320);
}

interface PendingImageHold {
  raw: WechatInboundRawEvent;
  bytes: Uint8Array;
  timer: ReturnType<typeof setTimeout>;
}

export class WechatFallbackOutlet {
  readonly botId: string;
  private readonly transport: WechatTransport;
  private readonly onDispatchToSunny: (payload: WechatDispatchPayload) => Promise<void>;
  private readonly cdnTimeoutMs: number;
  private readonly cdnMaxAttempts: number;
  private readonly cdnRetryDelayMs: number;
  private readonly imageMergeWindowMs: number;
  private readonly typingRenewIntervalMs: number;

  private readonly chatQueues = new Map<string, Promise<void>>();
  private readonly pendingImages = new Map<string, PendingImageHold>();

  constructor(options: WechatFallbackOptions) {
    this.botId = options.botId;
    this.transport = options.transport;
    this.onDispatchToSunny = options.onDispatchToSunny;
    this.cdnTimeoutMs = options.cdnTimeoutMs ?? 8000;
    this.cdnMaxAttempts = Math.max(1, options.cdnMaxAttempts ?? 3);
    this.cdnRetryDelayMs = options.cdnRetryDelayMs ?? 200;
    this.imageMergeWindowMs = options.imageMergeWindowMs ?? 2000;
    this.typingRenewIntervalMs = options.typingRenewIntervalMs ?? 6000;
  }

  createOutboundAdapter(chatId: string): OutboundChannelAdapter {
    const channelId = `wechat:${this.botId}:${chatId}`;
    return {
      channelId,
      typingRenewIntervalMs: this.typingRenewIntervalMs,
      sendMessage: async (msg: OutboundMessageEnvelope) => {
        await this.transport.sendText(chatId, msg.markdown);
      },
      sendDeliverables: async ({ deliverables }) => {
        for (const item of deliverables) {
          if (this.transport.sendAttachment) {
            await this.transport.sendAttachment(chatId, item);
          } else {
            await this.transport.sendText(chatId, `[Deliverable] ${item.name}`);
          }
        }
      },
      typing: this.transport.sendTyping
        ? {
            start: () => this.transport.sendTyping?.(chatId, true),
            end: () => this.transport.sendTyping?.(chatId, false),
          }
        : undefined,
    };
  }

  async downloadMediaWithTimeout(url: string): Promise<Uint8Array> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= this.cdnMaxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new Error(`CDN download timeout after ${this.cdnTimeoutMs}ms`)),
        this.cdnTimeoutMs
      );
      try {
        const data = await this.transport.downloadMedia(url, controller.signal);
        clearTimeout(timer);
        return data;
      } catch (err) {
        clearTimeout(timer);
        lastErr = err;
        if (attempt < this.cdnMaxAttempts) {
          await new Promise((r) => setTimeout(r, this.cdnRetryDelayMs * attempt));
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  handleInbound(event: WechatInboundRawEvent): Promise<void> {
    const prev = this.chatQueues.get(event.chatId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.processEvent(event));
    this.chatQueues.set(event.chatId, next);
    void next.finally(() => {
      if (this.chatQueues.get(event.chatId) === next) {
        this.chatQueues.delete(event.chatId);
      }
    });
    return next;
  }

  private pendingKey(chatId: string, senderId: string): string {
    return `${chatId}::${senderId}`;
  }

  private async processEvent(event: WechatInboundRawEvent): Promise<void> {
    const pKey = this.pendingKey(event.chatId, event.senderId);

    try {
      if (event.kind === "image" && !event.text?.trim() && event.mediaUrl) {
        const existingHold = this.pendingImages.get(pKey);
        if (existingHold) {
          clearTimeout(existingHold.timer);
          this.pendingImages.delete(pKey);
          await this.onDispatchToSunny({
            chatId: existingHold.raw.chatId,
            senderId: existingHold.raw.senderId,
            msgIds: [existingHold.raw.msgId],
            text: "",
            attachments: [
              {
                kind: "image",
                fileName: existingHold.raw.fileName ?? "image.jpg",
                bytes: existingHold.bytes,
                mediaUrl: existingHold.raw.mediaUrl!,
              },
            ],
          });
        }

        const bytes = await this.downloadMediaWithTimeout(event.mediaUrl);
        const timer = setTimeout(() => {
          const current = this.pendingImages.get(pKey);
          if (current && current.raw.msgId === event.msgId) {
            this.pendingImages.delete(pKey);
            void this.enqueueImageFlush(current);
          }
        }, this.imageMergeWindowMs);
        timer.unref?.();
        this.pendingImages.set(pKey, { raw: event, bytes, timer });
        return;
      }

      if (event.kind === "text") {
        const pending = this.pendingImages.get(pKey);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingImages.delete(pKey);
          await this.onDispatchToSunny({
            chatId: event.chatId,
            senderId: event.senderId,
            msgIds: [pending.raw.msgId, event.msgId],
            text: event.text ?? "",
            attachments: [
              {
                kind: "image",
                fileName: pending.raw.fileName ?? "image.jpg",
                bytes: pending.bytes,
                mediaUrl: pending.raw.mediaUrl!,
              },
            ],
          });
          return;
        }

        await this.onDispatchToSunny({
          chatId: event.chatId,
          senderId: event.senderId,
          msgIds: [event.msgId],
          text: event.text ?? "",
          attachments: [],
        });
        return;
      }

      const attachments: WechatDispatchPayload["attachments"] = [];
      if (event.mediaUrl) {
        const bytes = await this.downloadMediaWithTimeout(event.mediaUrl);
        attachments.push({
          kind: event.kind === "image" ? "image" : "file",
          fileName: event.fileName ?? (event.kind === "image" ? "image.jpg" : "attachment.bin"),
          bytes,
          mediaUrl: event.mediaUrl,
        });
      }
      await this.onDispatchToSunny({
        chatId: event.chatId,
        senderId: event.senderId,
        msgIds: [event.msgId],
        text: event.text ?? "",
        attachments,
      });
    } catch (err) {
      const safeMsg = sanitizeWechatError(err);
      await this.transport.sendText(event.chatId, `[Maxmini WeChat Fallback Error] ${safeMsg}`);
    }
  }

  private enqueueImageFlush(hold: PendingImageHold): Promise<void> {
    const prev = this.chatQueues.get(hold.raw.chatId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(async () => {
      try {
        await this.onDispatchToSunny({
          chatId: hold.raw.chatId,
          senderId: hold.raw.senderId,
          msgIds: [hold.raw.msgId],
          text: "",
          attachments: [
            {
              kind: "image",
              fileName: hold.raw.fileName ?? "image.jpg",
              bytes: hold.bytes,
              mediaUrl: hold.raw.mediaUrl!,
            },
          ],
        });
      } catch (err) {
        const safeMsg = sanitizeWechatError(err);
        await this.transport.sendText(hold.raw.chatId, `[Maxmini WeChat Fallback Error] ${safeMsg}`);
      }
    });
    this.chatQueues.set(hold.raw.chatId, next);
    return next;
  }

  dispose(): void {
    for (const hold of this.pendingImages.values()) {
      clearTimeout(hold.timer);
    }
    this.pendingImages.clear();
  }
}
