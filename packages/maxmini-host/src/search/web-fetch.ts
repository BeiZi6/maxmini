/**
 * Safe web_fetch tool with SSRF protection, redirect validation, byte cap, timeout,
 * and lightweight HTML-to-Markdown extraction (inspired by nicobailon/pi-web-access, MIT).
 */

import type { WebFetchResultPayload } from "../../../../protocol/types.js";
import { assertSafeFetchUrl, type SsrfValidationOptions } from "./ssrf-guard.js";

export interface WebFetchOptions extends SsrfValidationOptions {
  maxBytes?: number;
  maxMarkdownChars?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function safeFromCodePoint(codePoint: number): string {
  if (
    !Number.isInteger(codePoint) ||
    codePoint < 0 ||
    codePoint > 0x10ffff ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return "\uFFFD";
  }
  return String.fromCodePoint(codePoint);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => safeFromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => safeFromCodePoint(Number.parseInt(hex, 16)));
}

export function htmlToMarkdown(html: string): { title: string; markdown: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]!).replace(/\s+/g, " ").trim() : "";

  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|iframe|template)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n---\n");

  // Headings
  for (let level = 1; level <= 6; level += 1) {
    const hashes = "#".repeat(level);
    const re = new RegExp(`<h${level}[^>]*>([\\s\\S]*?)<\\/h${level}>`, "gi");
    cleaned = cleaned.replace(re, (_m, inner) => `\n\n${hashes} ${inner.replace(/<[^>]+>/g, "").trim()}\n\n`);
  }

  // Code blocks & inline code
  cleaned = cleaned.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner) => {
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).trim();
    return `\n\n\`\`\`\n${code}\n\`\`\`\n\n`;
  });
  cleaned = cleaned.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner) => {
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).trim();
    return `\`${code}\``;
  });

  // Links
  cleaned = cleaned.replace(
    /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href, text) => {
      const label = text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (!label) return href;
      if (/^javascript:/i.test(href)) return label;
      return `[${label}](${href})`;
    }
  );

  // List items & paragraphs
  cleaned = cleaned
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => `\n- ${inner.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()}`)
    .replace(/<\/(p|div|section|article|header|footer|tr|blockquote)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");

  const markdown = decodeHtmlEntities(cleaned)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, markdown };
}

export async function safeWebFetch(rawUrl: string, options: WebFetchOptions = {}): Promise<WebFetchResultPayload> {
  const startedAt = Date.now();
  const maxBytes = Math.min(2 * 1024 * 1024, Math.max(4096, options.maxBytes ?? 512 * 1024));
  const maxMarkdownChars = Math.min(120_000, Math.max(500, options.maxMarkdownChars ?? 24_000));
  const timeoutMs = Math.min(60_000, Math.max(1000, options.timeoutMs ?? 15_000));
  const maxRedirects = Math.min(8, Math.max(0, options.maxRedirects ?? 5));
  const fetchImpl = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onParentAbort, { once: true });

  try {
    let currentUrl = await assertSafeFetchUrl(rawUrl, options);
    let redirects = 0;
    let resp: Response;

    while (true) {
      resp = await fetchImpl(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          "user-agent": "MaxminiHost/0.3 (+https://github.com/BeiZi6/maxmini)",
          accept: "text/markdown, text/html, text/plain, application/json;q=0.9, */*;q=0.1",
        },
        signal: controller.signal,
      });

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get("location");
        if (!location) break;
        if (redirects >= maxRedirects) {
          return {
            ok: false,
            url: rawUrl,
            finalUrl: currentUrl.toString(),
            status: resp.status,
            mimeType: "",
            title: "",
            markdown: "",
            byteLength: 0,
            truncated: false,
            durationMs: Date.now() - startedAt,
            error: `Too many redirects (exceeded ${maxRedirects}).`,
          };
        }
        const resolvedNext = new URL(location, currentUrl).toString();
        currentUrl = await assertSafeFetchUrl(resolvedNext, options);
        redirects += 1;
        continue;
      }
      break;
    }

    const mimeType = (resp.headers.get("content-type") ?? "text/plain").split(";")[0]!.trim().toLowerCase();
    if (!resp.ok) {
      return {
        ok: false,
        url: rawUrl,
        finalUrl: currentUrl.toString(),
        status: resp.status,
        mimeType,
        title: "",
        markdown: "",
        byteLength: 0,
        truncated: false,
        durationMs: Date.now() - startedAt,
        error: `HTTP ${resp.status} ${resp.statusText}`,
      };
    }

    // Read body with strict byte cap
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let truncatedByBytes = false;

    if (resp.body) {
      const reader = resp.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        if (totalBytes + value.byteLength > maxBytes) {
          const remaining = maxBytes - totalBytes;
          if (remaining > 0) {
            chunks.push(value.subarray(0, remaining));
            totalBytes += remaining;
          }
          truncatedByBytes = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(value);
        totalBytes += value.byteLength;
      }
    } else {
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        chunks.push(buf.subarray(0, maxBytes));
        totalBytes = maxBytes;
        truncatedByBytes = true;
      } else {
        chunks.push(buf);
        totalBytes = buf.byteLength;
      }
    }

    const rawText = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
    let title = "";
    let markdown = "";

    if (mimeType.includes("html")) {
      const converted = htmlToMarkdown(rawText);
      title = converted.title;
      markdown = converted.markdown;
    } else if (mimeType.includes("json")) {
      try {
        markdown = `\`\`\`json\n${JSON.stringify(JSON.parse(rawText), null, 2)}\n\`\`\``;
      } catch {
        markdown = rawText;
      }
    } else {
      markdown = rawText;
    }

    let truncated = truncatedByBytes;
    if (markdown.length > maxMarkdownChars) {
      markdown = markdown.slice(0, maxMarkdownChars) + "\n\n[...truncated]";
      truncated = true;
    }

    return {
      ok: true,
      url: rawUrl,
      finalUrl: currentUrl.toString(),
      status: resp.status,
      mimeType,
      title,
      markdown,
      byteLength: totalBytes,
      truncated,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      url: rawUrl,
      finalUrl: rawUrl,
      status: 0,
      mimeType: "",
      title: "",
      markdown: "",
      byteLength: 0,
      truncated: false,
      durationMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onParentAbort);
  }
}
