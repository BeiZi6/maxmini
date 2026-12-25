/**
 * Zero-dependency YAML Frontmatter parser for MiniMax Code SKILL.md and Plugin V1 agents/<name>.md.
 * Supports scalars, quoted strings, YAML block scalars (|, |-, >, >-), inline arrays ([a, b]),
 * block lists (- item), and nested string/scalar maps (descriptions, displayNames, x-mavis).
 */

export interface ParsedFrontmatterDocument {
  data: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
}

function unquoteScalar(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  if (trimmed.startsWith("\"") && trimmed.endsWith("\"") && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    const items: unknown[] = [];
    let cur = "";
    let quote: "'" | "\"" | null = null;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i]!;
      if (quote) {
        if (ch === quote && inner[i - 1] !== "\\") {
          quote = null;
        }
        cur += ch;
      } else if (ch === "\"" || ch === "'") {
        quote = ch;
        cur += ch;
      } else if (ch === ",") {
        if (cur.trim()) items.push(unquoteScalar(cur));
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) items.push(unquoteScalar(cur));
    return items;
  }
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function countIndent(line: string): number {
  let i = 0;
  while (i < line.length && line[i] === " ") i += 1;
  return i;
}

function joinBlockScalar(lines: string[], style: string): string {
  const folded = style.startsWith(">");
  const strip = style.endsWith("-");
  let out: string;
  if (!folded) {
    out = lines.join("\n");
  } else {
    const paragraphs: string[] = [];
    let cur: string[] = [];
    for (const line of lines) {
      if (line.trim() === "") {
        if (cur.length > 0) {
          paragraphs.push(cur.join(" "));
          cur = [];
        } else {
          paragraphs.push("");
        }
      } else {
        cur.push(line.trim());
      }
    }
    if (cur.length > 0) paragraphs.push(cur.join(" "));
    out = paragraphs.join("\n");
  }
  return strip ? out.replace(/\n+$/, "") : out;
}

function parseYamlBlock(lines: string[], startIdx: number, baseIndent: number): { value: Record<string, unknown>; nextIdx: number } {
  const out: Record<string, unknown> = {};
  let i = startIdx;

  while (i < lines.length) {
    const rawLine = lines[i]!;
    if (rawLine.trim() === "" || rawLine.trim().startsWith("#")) {
      i += 1;
      continue;
    }
    const indent = countIndent(rawLine);
    if (indent < baseIndent) {
      break;
    }
    if (indent > baseIndent) {
      // Unexpected extra indentation without a parent key; skip gracefully
      i += 1;
      continue;
    }

    const trimmed = rawLine.slice(indent);
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) {
      throw new Error(`Invalid YAML frontmatter line: ${trimmed.slice(0, 80)}`);
    }

    const key = trimmed.slice(0, colonIdx).trim();
    const rest = trimmed.slice(colonIdx + 1).trim();
    i += 1;

    if (rest === "|" || rest === "|-" || rest === ">" || rest === ">-" || rest === "|+" || rest === ">+") {
      const blockLines: string[] = [];
      let blockIndent: number | null = null;
      while (i < lines.length) {
        const ln = lines[i]!;
        if (ln.trim() === "") {
          blockLines.push("");
          i += 1;
          continue;
        }
        const lnIndent = countIndent(ln);
        if (lnIndent <= baseIndent) break;
        if (blockIndent === null) blockIndent = lnIndent;
        blockLines.push(ln.slice(Math.min(blockIndent, lnIndent)));
        i += 1;
      }
      while (blockLines.length > 0 && blockLines[blockLines.length - 1] === "") {
        blockLines.pop();
      }
      out[key] = joinBlockScalar(blockLines, rest);
      continue;
    }

    if (rest !== "") {
      out[key] = unquoteScalar(rest);
      continue;
    }

    // Peek next non-empty line to decide whether nested list or nested map
    let peek = i;
    while (peek < lines.length && (lines[peek]!.trim() === "" || lines[peek]!.trim().startsWith("#"))) {
      peek += 1;
    }
    if (peek >= lines.length || countIndent(lines[peek]!) <= baseIndent) {
      out[key] = "";
      continue;
    }

    const childIndent = countIndent(lines[peek]!);
    const childTrimmed = lines[peek]!.slice(childIndent);
    if (childTrimmed.startsWith("- ") || childTrimmed === "-") {
      const list: unknown[] = [];
      i = peek;
      while (i < lines.length) {
        const ln = lines[i]!;
        if (ln.trim() === "" || ln.trim().startsWith("#")) {
          i += 1;
          continue;
        }
        const lnIndent = countIndent(ln);
        if (lnIndent < childIndent) break;
        const itemText = ln.slice(lnIndent);
        if (!itemText.startsWith("-")) break;
        const valStr = itemText.slice(1).trim();
        list.push(unquoteScalar(valStr));
        i += 1;
      }
      out[key] = list;
    } else {
      const nested = parseYamlBlock(lines, peek, childIndent);
      out[key] = nested.value;
      i = nested.nextIdx;
    }
  }

  return { value: out, nextIdx: i };
}

export function parseFrontmatterDocument(rawContent: string): ParsedFrontmatterDocument {
  const normalized = rawContent.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n") && normalized !== "---") {
    return { data: {}, body: normalized, hasFrontmatter: false };
  }
  const lines = normalized.split("\n");
  let closingIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]!.trim() === "---") {
      closingIdx = i;
      break;
    }
  }
  if (closingIdx < 0) {
    throw new Error("Unterminated YAML frontmatter block (missing closing '---').");
  }
  const fmLines = lines.slice(1, closingIdx);
  const parsed = parseYamlBlock(fmLines, 0, 0);
  const body = lines.slice(closingIdx + 1).join("\n").replace(/^\n+/, "");
  return {
    data: parsed.value,
    body,
    hasFrontmatter: true,
  };
}

export function extractStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" && v.trim()) {
      out[k] = v.trim();
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function extractStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim());
    }
  }
  return out;
}
