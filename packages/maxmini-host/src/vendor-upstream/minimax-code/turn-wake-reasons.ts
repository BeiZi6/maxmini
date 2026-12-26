/**
 * Adapted from MiniMax Code v0.8.5, packages/harness/src/agent-host/preparation/turn-wake-reasons.ts.
 * Copyright (c) 2026 MiniMax Code. MIT, see LICENSE and UPSTREAM_MANIFEST.json.
 * Sunny authenticates producers at admission, before passing typed reasons to this module.
 */
import type { TurnWakeReason } from '../../../../../protocol/types.js';

/** Rendering order of the `<wake reasons>` list. */
const WAKE_REASON_ORDER: readonly TurnWakeReason[] = [
  'user',
  'user_answer',
  'task_report',
  'cron',
  'self_reminder',
  'background_task',
  'peer',
];

/** System events a Turn may end on without saying anything. */
const SILENCEABLE_WAKE_REASONS: ReadonlySet<TurnWakeReason> = new Set([
  'task_report',
  'cron',
  'self_reminder',
  'background_task',
  'peer',
]);
/** True for input the person gave: a typed or steered message, or a questionnaire answer. */
export function isUserSourcedWakeReason(reason: TurnWakeReason | undefined): boolean {
  return reason === 'user' || reason === 'user_answer';
}

/** Spec 5.1 condition 1 (and 2, since the starting batch feeds the reasons). */
export function wakeReasonsAllowSilence(reasons: readonly TurnWakeReason[]): boolean {
  return reasons.length > 0 && reasons.every((reason) => SILENCEABLE_WAKE_REASONS.has(reason));
}

/**
 * A silent Turn: woken only by system events, never consumed user input,
 * finished normally and showed the user no text. Its finish event carries
 * `silent: true` so clients neither notify nor mark it unread.
 */
export function isSilentTurn(input: {
  readonly wakeReasons: readonly TurnWakeReason[] | undefined;
  readonly consumedUserInput: boolean;
  readonly status: 'completed' | 'failed' | 'aborted';
  readonly visibleText: boolean;
}): boolean {
  return (
    input.status === 'completed' &&
    !input.consumedUserInput &&
    !input.visibleText &&
    input.wakeReasons !== undefined &&
    wakeReasonsAllowSilence(input.wakeReasons)
  );
}
export function orderWakeReasons(reasons: readonly (TurnWakeReason | undefined)[]): TurnWakeReason[] {
  const present = new Set(reasons);
  return WAKE_REASON_ORDER.filter((reason) => present.has(reason));
}
