/**
 * Adapted from MiniMax Code v0.8.5, packages/agent-core/src/pi-turn-runner/llm-preemption.ts.
 * Copyright (c) 2026 MiniMax Code. MIT, see LICENSE and UPSTREAM_MANIFEST.json.
 * Sunny injects the provider and never retains discarded drafts or private thinking.
 * Pi discards the sentinel by identity before executing tools or appending history.
 */
import type { AgentMessage, StreamFn, AssistantMessage, AssistantMessageEvent } from './pi-agent-types.js';
import type { AssistantMessageEventStream } from './event-stream.js';

/**
 * Host-triggered cancellation of the provider call in flight, without ending
 * the Turn.
 *
 * - `preempted`: a provider call was streaming. It ends at once as an empty,
 *   discarded response (partial text and half-written tool arguments are
 *   dropped, nothing of it runs or is saved) and the runner resends from the
 *   same transcript with the host's pending steering plus a notice from
 *   {@link llmCallPreemptedNotice}.
 * - `not-streaming`: no provider call can be cancelled (a tool is running, the
 *   step is between calls, or this call's output already reached the user).
 *   Nothing changes; steering joins the next call as it always did.
 */
export type LLMCallPreemptionResult = 'preempted' | 'not-streaming';

export interface LLMCallPreemptionTarget {
  preempt(): LLMCallPreemptionResult;
}

/** Created by the host, handed to `RunTurnInput.llmPreemption`, bound by the runner. */
export interface LLMCallPreemption {
  /** Host side. Throws only when the runner side failed; the host then keeps its queue. */
  request(): LLMCallPreemptionResult;
  /** Runner side. Returns the unbind function. */
  bind(target: LLMCallPreemptionTarget): () => void;
  /** Host side. Removes what was already streamed of a discarded response from display. */
  readonly onResponseDiscarded?: (messageId: string) => void | Promise<void>;
  /** Host side. The resend could not be prepared; the steering joins the next call the old way. */
  readonly onResendFallback?: () => void | Promise<void>;
  /** Host side. What the Turn has been woken by so far; read as each provider call starts. */
  readonly wakeReasons?: () => readonly string[];
  /** Host side. True when starting this top-level tool call shows its content to the user. */
  readonly deliversOnToolStart?: (toolName: string, args: unknown) => boolean;
}

export function createLLMCallPreemption(
  options?: Pick<
    LLMCallPreemption,
    | 'onResponseDiscarded'
    | 'onResendFallback'
    | 'wakeReasons'
    | 'deliversOnToolStart'
  >,
): LLMCallPreemption {
  let target: LLMCallPreemptionTarget | undefined;
  return {
    ...(options?.onResponseDiscarded ? { onResponseDiscarded: options.onResponseDiscarded } : {}),
    ...(options?.onResendFallback ? { onResendFallback: options.onResendFallback } : {}),
    ...(options?.wakeReasons ? { wakeReasons: options.wakeReasons } : {}),
    ...(options?.deliversOnToolStart ? { deliversOnToolStart: options.deliversOnToolStart } : {}),
    request: () => target?.preempt() ?? 'not-streaming',
    bind(next) {
      target = next;
      return () => {
        if (target === next) target = undefined;
      };
    },
  };
}
export const LLM_CALL_PREEMPTED_NOTICE =
  'Your previous response was interrupted by a new user message before it finished. ' +
  'It was discarded and not saved: none of its text was delivered and none of its tool ' +
  'calls ran. Anything it was about to write or change did not happen. Tool results that ' +
  'appear earlier in this conversation did complete.';
/** Per-Turn runner state shared by the stream wrapper and the event handlers. */
export interface LLMCallPreemptionState {
  /** The provider call currently streaming, if any. */
  active?: { preempt(): boolean };
  /** Final message object of the preempted call; discarded at its message_end. */
  discardMessage?: AgentMessage;
  /** The current call's output was shown to the user; such a call is not preempted. */
  deliveredInCall?: true;
}

const PREEMPTED: unique symbol = Symbol('llm-call-preempted');

/**
 * Wrap the main stream function so the host can end the call in flight.
 *
 * The inner request is aborted through a linked signal and released without
 * being awaited; the returned stream ends immediately with an empty `stop`
 * response, so Pi neither ends its loop (as it would on `aborted`) nor runs a
 * half-written tool call. The event handler discards that response by
 * identity and the next steering poll resends.
 */
export function withLLMCallPreemption(
  inner: StreamFn,
  state: LLMCallPreemptionState,
  nowMs: () => number,
): StreamFn {
  const base = inner;
  return (async (model, context, options) => {
    const controller = new AbortController();
    const callerSignal = options?.signal;
    const onCallerAbort = (): void => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) controller.abort(callerSignal.reason);
    else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    delete state.deliveredInCall;
    let finished = false;
    let preempted = false;
    let resolvePreempted!: (value: typeof PREEMPTED) => void;
    const preemptedSignal = new Promise<typeof PREEMPTED>((resolve) => {
      resolvePreempted = resolve;
    });
    const call = {
      preempt: (): boolean => {
        // Text the user already read is never retracted: steering waits for the next call.
        if (finished || preempted || controller.signal.aborted || state.deliveredInCall) {
          return false;
        }
        // Do not discard a live response if the provider cannot accept cancellation.
        controller.abort(new LLMCallPreemptedError());
        preempted = true;
        resolvePreempted(PREEMPTED);
        return true;
      },
    };
    const finish = (): void => {
      if (finished) return;
      finished = true;
      callerSignal?.removeEventListener('abort', onCallerAbort);
      if (state.active === call) delete state.active;
    };
    const preemptedMessage = (): AssistantMessage => {
      const message: AssistantMessage = {
        role: 'assistant',
        content: [],
        provider: model.provider,
        model: model.model,
        stopReason: 'stop',
        timestamp: nowMs(),
      };
      state.discardMessage = message;
      return message;
    };
    const preemptedStream = (): AssistantMessageEventStream => {
      finish();
      const message = preemptedMessage();
      const done: AssistantMessageEvent = { type: 'done', reason: 'stop', message };
      let sent = false;
      return {
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            if (sent) return { value: undefined, done: true };
            sent = true;
            return { value: done, done: false };
          },
        }),
        result: async () => message,
      } as unknown as AssistantMessageEventStream;
    };

    state.active = call;
    let opened: AssistantMessageEventStream | typeof PREEMPTED;
    try {
      const pending = Promise.resolve(
        base(model, context, { ...(options ?? {}), signal: controller.signal }),
      );
      pending.catch(() => undefined);
      opened = await Promise.race([preemptedSignal, pending]);
      if (opened === PREEMPTED) {
        void pending.then(
          (late) => releaseIterator(late[Symbol.asyncIterator]()),
          () => undefined,
        );
      }
    } catch (error) {
      if (preempted) return preemptedStream();
      finish();
      throw error;
    }
    if (opened === PREEMPTED) return preemptedStream();
    const stream = opened;
    let message: AssistantMessage | undefined;
    async function* read(): AsyncGenerator<AssistantMessageEvent> {
      const iterator = stream[Symbol.asyncIterator]();
      let completed = false;
      try {
        for (;;) {
          const next = await Promise.race([preemptedSignal, iterator.next()]);
          if (next === PREEMPTED) {
            finish();
            message = preemptedMessage();
            yield { type: 'done', reason: 'stop', message };
            return;
          }
          if (next.done) {
            completed = true;
            return;
          }
          if (next.value.type === 'done' || next.value.type === 'error') {
            completed = true;
            finish();
          }
          yield next.value;
        }
      } finally {
        finish();
        if (!completed) releaseIterator(iterator);
      }
    }
    const events = read();
    return {
      [Symbol.asyncIterator]: () => events,
      result: async () => {
        if (message) return message;
        const result = stream.result();
        result.catch(() => undefined);
        const final = await Promise.race([preemptedSignal, result]);
        if (final === PREEMPTED) {
          message ??= preemptedMessage();
          return message;
        }
        finish();
        return final;
      },
    } as unknown as AssistantMessageEventStream;
  }) as StreamFn;
}

/** True for the signal of a call this wrapper ended; its abort is not a Turn failure. */
export function isLLMCallPreempted(signal: AbortSignal | undefined): boolean {
  return signal?.reason instanceof LLMCallPreemptedError;
}

export class LLMCallPreemptedError extends Error {
  override readonly name = 'AbortError';
  constructor() {
    super('LLM call preempted by new user input');
  }
}

/** Ask the inner stream to stop without waiting on one that may never settle. */
function releaseIterator(iterator: AsyncIterator<AssistantMessageEvent>): void {
  void Promise.resolve()
    .then(() => iterator.return?.())
    .catch(() => undefined);
}
