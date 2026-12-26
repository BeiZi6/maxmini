// Copyright (c) 2026 yetone. MIT, see LICENSE in this directory.
// Go -> TypeScript port of yetone/magpie v0.1.7612 internal/catalog/catalog.go:3367-3414.
// Sunny adapts off/none and restricts public model metadata to recognized levels.
const rank = ['none','minimal','low','medium','high','xhigh','max','ultra'];
function level(word: string): string {
  switch (word.toLowerCase()) {
    case 'light': return 'low';
    case 'extra_high': return 'xhigh';
    case 'off': return 'none';
    default: return word.toLowerCase();
  }
}

export function nearestEffort(want: string, levels: readonly string[]): string {
  const at = rank.indexOf(level(want));
  if (!levels.length || at < 0 || levels.includes(want)) return want;
  let best = want, dist = rank.length;
  for (const candidate of levels) {
    const i = rank.indexOf(level(candidate));
    if (i <= 0) continue;
    const d = Math.abs(i-at);
    if (d < dist || (d === dist && i > at)) {
      best = candidate;
      dist = d;
    }
  }
  return best;
}

// /v1/models publishes either strings or {effort, description}. Never keep
// free-form descriptions. An explicit [] is different from missing metadata.
export function declaredEfforts(row: Record<string, unknown>): string[] | undefined {
  for (const raw of [row.supported_reasoning_levels, row.reasoning_levels]) {
    if (!Array.isArray(raw)) continue;
    const result = new Set<string>();
    for (const item of raw) {
      const name = typeof item === 'string' ? item : item?.effort;
      if (typeof name !== 'string') continue;
      const value = name.trim().toLowerCase();
      if (value === 'off' || value === 'on') result.add(value);
      else if (rank.includes(level(value))) result.add(level(value));
    }
    if (result.size || raw.length === 0) return [...result];
  }
  return Array.isArray(row.supported_reasoning_levels) ? [] : undefined;
}
