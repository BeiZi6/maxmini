import type { UsageMetrics } from "../vendor-upstream/minimax-code/index.js";

const sensitive = /(?:[^\s@]+@[^\s@]+|\b(?:sk-|gh[pousr]_|github_pat_|AIza|AKIA)[a-z0-9_.-]{6,}|\bBearer\s+\S+|\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+|-----BEGIN [^-]*PRIVATE KEY-----)/gi;

export function redactMetadata(text: string): string {
  return text.replace(sensitive, "[redacted]");
}

export function publicText(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const text = value.trim();
  if (!text || text.length > 512 || /[@\x00-\x1f\x7f]/.test(text) || redactMetadata(text) !== text) return;
  return text;
}

export function modelId(value: unknown): string | undefined {
  const id = publicText(value);
  if (!id || !/^[\w.+:-]+(?:\/[\w.+:-]+)*$/.test(id) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(id)) return;
  return id;
}

export function publicUrl(value: unknown): URL | null {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\s\\?#]/.test(value)) return null;
  try {
    if (!publicText(decodeURIComponent(value))) return null;
    const url = new URL(value);
    return url.username || url.password || url.search || url.hash ? null : url;
  } catch {
    return null;
  }
}

export function isLoopbackUrl(value: string | null): boolean {
  const host = publicUrl(value)?.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

export function geminiBaseUrl(base: string): string {
  const normalized = base.replace(/\/+$/, "");
  return /\/v1(?:beta)?$/.test(normalized) ? normalized : `${normalized}/v1beta`;
}

function count(value: unknown): number {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

// The ledger adds input, cache reads/writes and output. Reasoning is a subset of output.
export function providerUsage(raw: unknown): UsageMetrics | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const input = (u.prompt_tokens_details ?? u.input_tokens_details ?? {}) as Record<string, unknown>;
  const output = (u.completion_tokens_details ?? u.output_tokens_details ?? {}) as Record<string, unknown>;
  const cached = count(input.cached_tokens ?? u.cachedContentTokenCount);
  const cacheReadTokens = count(u.cache_read_input_tokens ?? cached);
  const cacheWriteTokens = count(u.cache_creation_input_tokens);
  const reasoningTokens = count(output.reasoning_tokens ?? u.thoughtsTokenCount ?? u.reasoning_tokens);
  const inputTokens = Math.max(0, count(u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount) - cached) + count(u.toolUsePromptTokenCount);
  const outputTokens = count(u.completion_tokens ?? u.output_tokens ?? u.candidatesTokenCount) + count(u.thoughtsTokenCount);
  const totalTokens = count(u.total_tokens ?? u.totalTokenCount) || inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  if (!totalTokens) return null;
  return { inputTokens, outputTokens, cacheReadTokens, reasoningTokens, totalTokens, estimated: false,
    ...(typeof u.cache_creation_input_tokens === 'number' ? { cacheWriteTokens } : {}) };
}

export class ModelRequestError extends Error {}

export function modelError(status: number, description: string): ModelRequestError {
  const retryable = /quota|rate[_ -]?limit|resource_exhausted|overloaded|insufficient[_ -]?balance|额度耗尽/i.test(description);
  return new ModelRequestError(`模型请求失败 (HTTP ${status})${retryable ? " quota" : ""}`);
}

export function checkModelResponse(data: unknown): void {
  const value = data as { error?: unknown; type?: string; status?: string } | null;
  if (!value || value.error || value.type === "error" || value.type === "response.failed" || value.status === "failed") {
    throw modelError(200, JSON.stringify(value) ?? "");
  }
}

export function retryableModelError(error: unknown): boolean {
  return error instanceof ModelRequestError && /HTTP (?:429|502|503|504)|quota|timeout/i.test(error.message);
}

export function safeModelError(error: unknown): ModelRequestError {
  if (error instanceof ModelRequestError) return error;
  if (error instanceof Error && /timeout|timed out|ETIMEDOUT/i.test(`${error.name} ${error.message}`)) {
    return new ModelRequestError("模型连接超时 (timeout)");
  }
  return new ModelRequestError("模型连接或响应格式异常");
}

export function apiEndpoint(base: string, suffix: string): string {
  const root = base.replace(/\/+$/, "");
  const path = suffix.replace(/^\/v1/, "");
  if (root.endsWith(path)) return root;
  return root.endsWith("/v1") ? root + path : root + suffix;
}

export interface TextTarget {
  model: string;
  provider: string;
  apiFormat?: string;
  apiKey: string | null;
  baseUrl: string | null;
}

// Short non-streaming requests share the same protocol and accounting rules as the turn adapter.
export async function requestModelText(fetchImpl: typeof fetch, target: TextTarget, system: string, prompt: string, maxTokens: number, signal: AbortSignal) {
  const { model, provider, apiKey, baseUrl } = target;
  if (!modelId(model) || (baseUrl && !publicUrl(baseUrl)) || (!apiKey && !isLoopbackUrl(baseUrl))) {
    throw new ModelRequestError("模型或渠道配置不可用");
  }
  const format = !target.apiFormat || target.apiFormat === "auto"
    ? provider === "google" ? "google-generate" : provider === "anthropic" ? "anthropic-messages" : "openai-chat"
    : target.apiFormat;
  const headers: Record<string, string> = { "content-type": "application/json" };
  let url: string;
  let body: object;
  if (format === "google-generate") {
    url = `${geminiBaseUrl(baseUrl ?? "https://generativelanguage.googleapis.com")}/models/${encodeURIComponent(model)}:generateContent`;
    if (apiKey) headers["x-goog-api-key"] = apiKey;
    body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: maxTokens, temperature: 0 } };
  } else if (format === "anthropic-messages") {
    url = apiEndpoint(baseUrl ?? "https://api.anthropic.com", "/v1/messages");
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) headers["x-api-key"] = apiKey;
    body = { model, max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }] };
  } else {
    const responses = format === "openai-responses";
    url = apiEndpoint(baseUrl ?? "https://api.openai.com", responses ? "/v1/responses" : "/v1/chat/completions");
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    body = responses ? { model, instructions: system, input: prompt, max_output_tokens: maxTokens, stream: false }
      : { model, max_tokens: maxTokens, temperature: 0, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] };
  }
  const response = await fetchImpl(url, { method: "POST", redirect: "error", headers, body: JSON.stringify(body), signal });
  if (!response.ok) throw modelError(response.status, await response.text().catch(() => ""));
  type Part = { type?: string; text?: string; thought?: boolean };
  const data = await response.json() as {
    output_text?: string; output?: { content?: Part[] }[]; content?: Part[];
    candidates?: { content?: { parts?: Part[] } }[]; choices?: { message?: { content?: string } }[];
    usage?: unknown; usageMetadata?: unknown;
  };
  checkModelResponse(data);
  const parts = data.content ?? data.candidates?.[0]?.content?.parts ?? data.output?.flatMap(o => o.content ?? []) ?? [];
  const text = data.output_text ?? data.choices?.[0]?.message?.content ?? parts.filter(p => !p.thought && (!p.type || p.type === "text" || p.type === "output_text")).map(p => p.text).join("");
  return { text: text.trim(), usage: providerUsage(data.usage ?? data.usageMetadata) };
}
