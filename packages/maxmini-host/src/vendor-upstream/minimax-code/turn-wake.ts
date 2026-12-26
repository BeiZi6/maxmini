// Copyright (c) 2026 MiniMax Code. MIT, see LICENSE and MINIMAX_CHANGES.md.
import type { QueuedTurnMessage, TurnWakeReason, SteerOutcome } from '../../../../../protocol/types.js';
type PickedUpOutcome = Exclude<SteerOutcome, 'turn_ended'>;
export { orderWakeReasons, isSilentTurn, wakeReasonsAllowSilence, isUserSourcedWakeReason } from "./turn-wake-reasons.js";
function preemptionOutcome(
  result: 'preempted' | 'not-streaming' | 'failed',
  preemptPending: boolean,
): Exclude<PickedUpOutcome, 'handed_back'> {
  if (result === 'preempted') return 'preempted';
  if (result === 'failed') return 'preempt_failed';
  return preemptPending ? 'merged' : 'waited';
}

import { withLLMCallPreemption, createLLMCallPreemption, LLM_CALL_PREEMPTED_NOTICE, type LLMCallPreemptionState } from './llm-preemption.js';
import type { StreamFn, AgentMessage } from './pi-agent-types.js';

export class TurnSteering {
  private readonly state: LLMCallPreemptionState = {};
  private readonly preemption = createLLMCallPreemption();
  private resend = false;
  readonly pending: QueuedTurnMessage[] = [];
  readonly context: string[] = [];
  sealed = false;
  pickedUp = false;
  constructor(readonly space: string | null, readonly turnId: string, readonly effort: string | undefined, private readonly discarded: () => void) {
    this.preemption.bind({preempt: () => this.state.active?.preempt() ? 'preempted' : 'not-streaming'});
  }
  admit(row: QueuedTurnMessage): SteerOutcome {
    this.pending.push(row);
    if (row.origin !== 'user') return 'waited';
    try {
      const result = this.preemption.request();
      const outcome = preemptionOutcome(result, this.resend);
      if (result === 'preempted') this.resend = true;
      return outcome;
    } catch { return preemptionOutcome('failed', false); }
  }
  wrap(base: StreamFn, reasons: () => TurnWakeReason[]): StreamFn {
    return withLLMCallPreemption((model, ctx, opts)=>{
      const systemPrompt = [ctx.systemPrompt, `Current wake reasons: ${reasons().join(' ')}`, ...this.context,
        this.resend ? LLM_CALL_PREEMPTED_NOTICE : ''].filter(Boolean).join('\n');
      this.resend = false;
      return base(model,{...ctx,systemPrompt},opts);
    },this.state,Date.now);
  }
  discard(message: AgentMessage) {
    if (message !== this.state.discardMessage) return false;
    delete this.state.discardMessage;
    this.discarded();
    return true;
  }
}
