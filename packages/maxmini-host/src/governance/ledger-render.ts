/* Adapted from MiniMax-AI/minimax-code: packages/local-runtime-v2/src/service/working-state/render.ts
 * and packages/agent-modules/context-manager/src/count-tokens-body.ts.
MIT License

Copyright (c) 2026 MiniMax Code

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import type { Entry as WorkingStateEntry } from "./ledger.js";
const CLOSED_ENTRY_INJECTION_MS = 7 * 24 * 60 * 60 * 1000;
const GLOBAL_CONSTRAINT_EXCERPT_TOKENS = 500;
const GLOBAL_CONSTRAINTS_TITLE = "## Global constraints";
type WorkingStateHeaderSection = { text: string; entryIds: string[]; truncated: number; tokens: number };
function globalConstraintLine(entry: WorkingStateEntry) { return `- ${entry.content}`; }
function ledgerHeaderText(entries: readonly WorkingStateEntry[], cut: number) {
  const lines = entries.map(e => `- [${e.status === 'active' ? '' : 'closed/'}${e.kind}:${e.scope}] ${e.content}${e.closeNote ? ` (${e.closeNote})` : ''}`);
  if (cut) lines.push(`… ${cut} omitted; working_state list`);
  return lines.join('\n');
}
const CJK_RE =
  /[\u{3000}-\u{303F}\u{3040}-\u{30FF}\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{F900}-\u{FAFF}\u{FF00}-\u{FFEF}\u{AC00}-\u{D7AF}\u{20000}-\u{2FA1F}]/u;

/**
 * CJK-aware char→token estimate. CJK / fullwidth code points consume roughly
 * one token each; other (mostly ASCII) text averages ~4 chars per token. This
 * is the fallback when the remote endpoint times out or fails — far closer to
 * truth for Chinese than the legacy `chars/4` which under-counts CJK 4-8x.
 */
export function estimateCharsToTokensCjkAware(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (CJK_RE.test(ch)) cjk += 1;
    else other += 1;
  }
  return cjk + Math.ceil(other / 4);
}
/**
 * Truncation tiers, cut first to last (13.4): closed entries, open questions, context gaps,
 * then corrections and constraints. Within a tier the oldest go first.
 */
const TRUNCATION_TIERS: readonly ((entry: WorkingStateEntry) => boolean)[] = [
  (entry) => entry.status !== 'active',
  (entry) => entry.kind === 'open_question',
  (entry) => entry.kind === 'context_gap',
  () => true,
];

/** @internal Exported only for focused tests. */
export function estimateWorkingStateTokens(text: string): number {
  return estimateCharsToTokensCjkAware(text);
}

/**
 * Entries the model still sees: active ones, and closed ones for 7 days after closing,
 * marked closed (13.3). Superseded entries are represented by the entry that replaced them.
 */
export function isInjectedWorkingStateEntry(entry: WorkingStateEntry, nowMs: number): boolean {
  if (entry.status === 'active') return true;
  if (entry.status === 'superseded') return false;
  return nowMs - (entry.closedAtMs ?? entry.updatedAtMs) < CLOSED_ENTRY_INJECTION_MS;
}

function byAge(left: WorkingStateEntry, right: WorkingStateEntry): number {
  return left.createdAtMs - right.createdAtMs || left.id.localeCompare(right.id);
}

/** Removes entries tier by tier, oldest first, until `fits` holds; returns the kept and cut count. */
function truncateByTiers(
  entries: readonly WorkingStateEntry[],
  fits: (kept: readonly WorkingStateEntry[], truncated: number) => boolean,
): { readonly kept: WorkingStateEntry[]; readonly truncated: number } {
  let kept = [...entries];
  let truncated = 0;
  for (const tier of TRUNCATION_TIERS) {
    for (const victim of kept.filter(tier)) {
      if (fits(kept, truncated)) break;
      kept = kept.filter((entry) => entry !== victim);
      truncated += 1;
    }
  }
  return { kept, truncated };
}

/**
 * The ledger part of a handoff header (12.9): injected entries in section order, cut to
 * `budgetTokens` by 13.4 with the cut count and the `working_state list` hint.
 */
export function renderWorkingStateHeader(
  entries: readonly WorkingStateEntry[],
  input: { readonly nowMs: number; readonly budgetTokens: number },
): WorkingStateHeaderSection {
  const { kept, truncated } = truncateByTiers(
    entries.filter((entry) => isInjectedWorkingStateEntry(entry, input.nowMs)).sort(byAge),
    (candidates, cut) =>
      estimateWorkingStateTokens(ledgerHeaderText(candidates, cut)) <= input.budgetTokens,
  );
  const candidate = ledgerHeaderText(kept, truncated);
  const text = estimateWorkingStateTokens(candidate) <= input.budgetTokens ? candidate : "";
  return {
    text,
    entryIds: kept.map((entry) => entry.id),
    truncated,
    tokens: estimateWorkingStateTokens(text),
  };
}

/**
 * The active global constraints a dispatched task follows (13.8), newest first, within the
 * token limit. Corrections, open questions and space-scoped entries stay with Bunny.
 */
export function renderGlobalConstraintExcerpt(
  entries: readonly WorkingStateEntry[],
  maxTokens = GLOBAL_CONSTRAINT_EXCERPT_TOKENS,
): string[] {
  const title = GLOBAL_CONSTRAINTS_TITLE;
  const lines: string[] = [];
  let tokens = estimateWorkingStateTokens(title);
  const candidates = entries
    .filter(
      (entry) =>
        entry.status === 'active' && entry.scope === 'global' && entry.kind === 'constraint',
    )
    .sort((left, right) => byAge(right, left));
  for (const entry of candidates) {
    const line = globalConstraintLine(entry);
    const cost = estimateWorkingStateTokens(`\n${line}`);
    if (tokens + cost > maxTokens) continue;
    tokens += cost;
    lines.push(line);
  }
  return lines.length ? [title, ...lines] : [];
}
