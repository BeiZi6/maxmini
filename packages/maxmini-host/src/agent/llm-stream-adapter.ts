/**
 * Multi-provider streaming LLM adapter for the vendored MiniMax-AI/minimax-code pi-agent loop.
 * Supports:
 *   - OpenAI Responses API (/v1/responses) — SSE streaming + JSON fallback
 *   - OpenAI-compatible Chat Completions (/v1/chat/completions) — SSE streaming + JSON fallback
 *   - Anthropic Messages API (/v1/messages) — SSE streaming + JSON fallback
 *   - Google Gemini API (/v1beta/models/{model}:streamGenerateContent?alt=sse) — SSE + JSON fallback
 */

import {
  AssistantMessageEventStream,
  type AssistantContentBlock,
  type AssistantMessage,
  type LlmContext,
  type LlmMessage,
  type ModelSpec,
  type StreamFn,
  type ToolCallContent,
  type UsageMetrics,
  type UserContentBlock,
} from "../vendor-upstream/minimax-code/index.js";

function isLoopbackEndpoint(urlStr: string): boolean {
  try {
    const h = new URL(urlStr).hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

function estimateTokensUtf8(text: string): number {
  if (!text) return 0;
  const bytes = Buffer.byteLength(text, "utf8");
  return Math.max(1, Math.ceil(bytes / 3.6));
}

function estimateContextInputTokens(context: LlmContext): number {
  let total = estimateTokensUtf8(context.systemPrompt);
  for (const m of context.messages) {
    if (m.role === "user") {
      total += estimateTokensUtf8(extractTextFromUserMessage(m.content));
      if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b.type === "image") total += 256;
        }
      }
    } else if (m.role === "assistant") {
      for (const b of m.content) {
        if (b.type === "text") total += estimateTokensUtf8(b.text);
        else if (b.type === "thinking") total += estimateTokensUtf8(b.thinking);
        else if (b.type === "toolCall") total += estimateTokensUtf8(b.name + JSON.stringify(b.arguments));
      }
    } else if (m.role === "toolResult") {
      for (const b of m.content) total += estimateTokensUtf8(b.text);
    }
  }
  return total;
}

function resolveApiFormat(model: ModelSpec): Exclude<ModelSpec["apiFormat"], "auto"> {
  if (model.apiFormat !== "auto") return model.apiFormat;
  if (model.provider === "anthropic") return "anthropic-messages";
  if (model.provider === "google") return "google-generate";
  if (model.baseUrl && /\/responses(?:\?|$)/i.test(model.baseUrl)) return "openai-responses";
  return "openai-chat";
}

function joinEndpoint(baseUrl: string | null, defaultBase: string, suffix: string): string {
  const raw = (baseUrl?.trim() || defaultBase).replace(/\/+$/, "");
  if (raw.endsWith(suffix)) return raw;
  if (suffix === "/v1/responses" && raw.endsWith("/v1")) return `${raw}/responses`;
  if (suffix === "/v1/chat/completions" && raw.endsWith("/v1")) return `${raw}/chat/completions`;
  if (suffix === "/v1/messages" && raw.endsWith("/v1")) return `${raw}/messages`;
  return `${raw}${suffix}`;
}

function extractTextFromUserMessage(content: string | UserContentBlock[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function extractUserBlocks(content: string | UserContentBlock[]): UserContentBlock[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return content;
}

function hasImageBlock(content: string | UserContentBlock[]): boolean {
  return Array.isArray(content) && content.some((b) => b.type === "image");
}

function safeParseJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { raw: trimmed };
  }
}

async function* iterateSseEvents(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "message";
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length === 0) return null;
    const evt = { event: currentEvent, data: dataLines.join("\n") };
    currentEvent = "message";
    dataLines = [];
    return evt;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIdx).replace(/\r$/, "");
        buffer = buffer.slice(newlineIdx + 1);
        if (line === "") {
          const evt = flush();
          if (evt) yield evt;
          continue;
        }
        if (line.startsWith(":")) continue;
        if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }
    const tail = flush();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

function buildOpenAiChatMessages(context: LlmContext): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (context.systemPrompt.trim()) {
    out.push({ role: "system", content: context.systemPrompt });
  }
  for (const msg of context.messages) {
    if (msg.role === "user") {
      if (hasImageBlock(msg.content)) {
        const parts: Array<Record<string, unknown>> = [];
        for (const b of extractUserBlocks(msg.content)) {
          if (b.type === "text" && b.text) {
            parts.push({ type: "text", text: b.text });
          } else if (b.type === "image") {
            parts.push({
              type: "image_url",
              image_url: { url: `data:${b.mimeType};base64,${b.dataBase64}` },
            });
          }
        }
        out.push({ role: "user", content: parts });
      } else {
        out.push({ role: "user", content: extractTextFromUserMessage(msg.content) });
      }
    } else if (msg.role === "assistant") {
      const text = msg.content
        .filter((b) => b.type === "text")
        .map((b) => (b as { text: string }).text)
        .join("");
      const toolCalls = msg.content
        .filter((b): b is ToolCallContent => b.type === "toolCall")
        .map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          },
        }));
      const item: Record<string, unknown> = { role: "assistant", content: text || null };
      if (toolCalls.length > 0) item.tool_calls = toolCalls;
      out.push(item);
    } else if (msg.role === "toolResult") {
      out.push({
        role: "tool",
        tool_call_id: msg.toolCallId,
        name: msg.toolName,
        content: msg.content.map((c) => c.text).join("\n"),
      });
    }
  }
  return out;
}

function buildOpenAiResponsesInput(context: LlmContext): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const msg of context.messages) {
    if (msg.role === "user") {
      const parts: Array<Record<string, unknown>> = [];
      for (const b of extractUserBlocks(msg.content)) {
        if (b.type === "text") {
          parts.push({ type: "input_text", text: b.text });
        } else if (b.type === "image") {
          parts.push({
            type: "input_image",
            image_url: `data:${b.mimeType};base64,${b.dataBase64}`,
          });
        }
      }
      out.push({
        type: "message",
        role: "user",
        content: parts.length > 0 ? parts : [{ type: "input_text", text: "" }],
      });
    } else if (msg.role === "assistant") {
      const text = msg.content
        .filter((b) => b.type === "text")
        .map((b) => (b as { text: string }).text)
        .join("");
      if (text) {
        out.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text }],
        });
      }
      for (const b of msg.content) {
        if (b.type === "toolCall") {
          out.push({
            type: "function_call",
            call_id: b.id,
            name: b.name,
            arguments: JSON.stringify(b.arguments ?? {}),
          });
        }
      }
    } else if (msg.role === "toolResult") {
      out.push({
        type: "function_call_output",
        call_id: msg.toolCallId,
        output: msg.content.map((c) => c.text).join("\n"),
      });
    }
  }
  return out;
}

export function buildAnthropicMessages(context: LlmContext): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const msg of context.messages) {
    if (msg.role === "user") {
      const newBlocks: Array<Record<string, unknown>> = [];
      for (const b of extractUserBlocks(msg.content)) {
        if (b.type === "text") {
          newBlocks.push({ type: "text", text: b.text });
        } else if (b.type === "image") {
          newBlocks.push({
            type: "image",
            source: { type: "base64", media_type: b.mimeType, data: b.dataBase64 },
          });
        }
      }
      const prev = out[out.length - 1];
      if (prev && prev.role === "user") {
        if (Array.isArray(prev.content)) {
          (prev.content as Array<Record<string, unknown>>).push(...newBlocks);
        } else {
          prev.content = [{ type: "text", text: String(prev.content ?? "") }, ...newBlocks];
        }
      } else if (hasImageBlock(msg.content)) {
        out.push({ role: "user", content: newBlocks });
      } else {
        out.push({ role: "user", content: extractTextFromUserMessage(msg.content) });
      }
    } else if (msg.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      for (const b of msg.content) {
        if (b.type === "text" && b.text) {
          blocks.push({ type: "text", text: b.text });
        } else if (b.type === "toolCall") {
          blocks.push({ type: "tool_use", id: b.id, name: b.name, input: b.arguments ?? {} });
        }
      }
      if (blocks.length > 0) {
        out.push({ role: "assistant", content: blocks });
      }
    } else if (msg.role === "toolResult") {
      const toolBlock: Record<string, unknown> = {
        type: "tool_result",
        tool_use_id: msg.toolCallId,
        content: msg.content.map((c) => c.text).join("\n"),
        is_error: msg.isError,
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === "user") {
        if (Array.isArray(prev.content)) {
          (prev.content as Array<Record<string, unknown>>).push(toolBlock);
        } else {
          prev.content = [{ type: "text", text: String(prev.content ?? "") }, toolBlock];
        }
      } else {
        out.push({ role: "user", content: [toolBlock] });
      }
    }
  }
  return out;
}

export function buildGeminiContents(context: LlmContext): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const msg of context.messages) {
    if (msg.role === "user") {
      const userParts: Array<Record<string, unknown>> = [];
      for (const b of extractUserBlocks(msg.content)) {
        if (b.type === "text") {
          userParts.push({ text: b.text });
        } else if (b.type === "image") {
          userParts.push({ inlineData: { mimeType: b.mimeType, data: b.dataBase64 } });
        }
      }
      const prev = out[out.length - 1];
      if (prev && prev.role === "user" && Array.isArray(prev.parts)) {
        (prev.parts as Array<Record<string, unknown>>).push(...userParts);
      } else {
        out.push({ role: "user", parts: userParts.length > 0 ? userParts : [{ text: "" }] });
      }
    } else if (msg.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      for (const b of msg.content) {
        if (b.type === "text" && b.text) parts.push({ text: b.text });
        if (b.type === "toolCall") parts.push({ functionCall: { name: b.name, args: b.arguments ?? {} } });
      }
      if (parts.length > 0) out.push({ role: "model", parts });
    } else if (msg.role === "toolResult") {
      const part = {
        functionResponse: {
          name: msg.toolName,
          response: {
            result: msg.content.map((c) => c.text).join("\n"),
            isError: msg.isError,
          },
        },
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === "user" && Array.isArray(prev.parts)) {
        (prev.parts as Array<Record<string, unknown>>).push(part);
      } else {
        out.push({ role: "user", parts: [part] });
      }
    }
  }
  return out;
}

function finalizeMessage(
  model: ModelSpec,
  textBuf: string,
  thinkingBuf: string,
  toolCalls: ToolCallContent[],
  context?: LlmContext,
  reportedUsage?: Partial<UsageMetrics> | null
): AssistantMessage {
  const content: AssistantContentBlock[] = [];
  if (thinkingBuf) content.push({ type: "thinking", thinking: thinkingBuf });
  if (textBuf) content.push({ type: "text", text: textBuf });
  for (const tc of toolCalls) content.push(tc);

  let usage: UsageMetrics | undefined;
  if (reportedUsage && ((reportedUsage.inputTokens ?? 0) > 0 || (reportedUsage.outputTokens ?? 0) > 0 || (reportedUsage.totalTokens ?? 0) > 0)) {
    const inputTokens = Math.max(0, Math.round(reportedUsage.inputTokens ?? 0));
    const outputTokens = Math.max(0, Math.round(reportedUsage.outputTokens ?? 0));
    const cacheReadTokens = Math.max(0, Math.round(reportedUsage.cacheReadTokens ?? 0));
    const cacheWriteTokens = Math.max(0, Math.round(reportedUsage.cacheWriteTokens ?? 0));
    const reasoningTokens = Math.max(0, Math.round(reportedUsage.reasoningTokens ?? (thinkingBuf ? estimateTokensUtf8(thinkingBuf) : 0)));
    usage = {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
      totalTokens: Math.max(inputTokens + outputTokens, Math.round(reportedUsage.totalTokens ?? inputTokens + outputTokens)),
      estimated: false,
    };
  } else if (context) {
    const estIn = estimateContextInputTokens(context);
    const estOut = estimateTokensUtf8(textBuf + thinkingBuf + toolCalls.map((t) => t.name + JSON.stringify(t.arguments)).join(""));
    usage = {
      inputTokens: estIn,
      outputTokens: estOut,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: estIn + estOut,
      estimated: true,
    };
  }

  return {
    role: "assistant",
    content,
    provider: model.provider,
    model: model.model,
    stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
    usage,
    timestamp: Date.now(),
  };
}

export function createMultiProviderStreamFn(deps?: { fetchImpl?: typeof fetch }): StreamFn {
  const fetchImpl = deps?.fetchImpl ?? fetch;

  return (model, context, options) => {
    const stream = new AssistantMessageEventStream();

    void (async () => {
      const controller = new AbortController();
      const timeoutMs = options?.timeoutMs ?? 120_000;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onParentAbort = () => controller.abort();
      options?.signal?.addEventListener("abort", onParentAbort, { once: true });

      const partial: AssistantMessage = {
        role: "assistant",
        content: [],
        provider: model.provider,
        model: model.model,
        stopReason: "stop",
        timestamp: Date.now(),
      };
      stream.push({ type: "start", partial });

      try {
        const format = resolveApiFormat(model);
        const apiKey = options?.apiKey?.trim() || null;

        if (format === "openai-chat") {
          const endpoint = joinEndpoint(model.baseUrl, "https://api.openai.com", "/v1/chat/completions");
          const headers: Record<string, string> = { "content-type": "application/json" };
          if (apiKey) headers.authorization = `Bearer ${apiKey}`;
          else if (isLoopbackEndpoint(endpoint)) headers.authorization = "Bearer magpie-local";
          const body: Record<string, unknown> = {
            model: model.model,
            messages: buildOpenAiChatMessages(context),
            stream: true,
            stream_options: { include_usage: true },
          };
          if (model.resolvedEffort) {
            if (model.effortCapabilityKind === "binary" || model.resolvedEffort === "on") {
              body.thinking = { type: model.resolvedEffort === "on" ? "enabled" : "disabled" };
            } else if (model.resolvedEffort === "off") {
              body.reasoning_effort = "none";
            } else {
              body.reasoning_effort = model.resolvedEffort;
            }
          }
          if (context.tools.length > 0) {
            body.tools = context.tools.map((t) => ({
              type: "function",
              function: { name: t.name, description: t.description, parameters: t.parameters },
            }));
          }

          const resp = await fetchImpl(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          if (!resp.ok) {
            const errTxt = await resp.text().catch(() => resp.statusText);
            throw new Error(`LLM request failed (HTTP ${resp.status}): ${errTxt.slice(0, 400)}`);
          }

          let textBuf = "";
          let thinkingBuf = "";
          let reportedUsage: Partial<UsageMetrics> | null = null;
          const toolCallBuilders = new Map<number, { id: string; name: string; argsRaw: string }>();
          const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();

          if (contentType.includes("text/event-stream") && resp.body) {
            for await (const evt of iterateSseEvents(resp.body)) {
              if (evt.data === "[DONE]") break;
              let parsed: Record<string, unknown>;
              try {
                parsed = JSON.parse(evt.data) as Record<string, unknown>;
              } catch {
                continue;
              }
              if (parsed.usage && typeof parsed.usage === "object") {
                const u = parsed.usage as Record<string, unknown>;
                const pd = (u.prompt_tokens_details ?? {}) as Record<string, unknown>;
                reportedUsage = {
                  inputTokens: Number(u.prompt_tokens ?? u.input_tokens ?? 0),
                  outputTokens: Number(u.completion_tokens ?? u.output_tokens ?? 0),
                  cacheReadTokens: Number(pd.cached_tokens ?? u.cache_read_input_tokens ?? 0),
                  cacheWriteTokens: Number(u.cache_creation_input_tokens ?? 0),
                  totalTokens: Number(u.total_tokens ?? 0),
                };
              }
              const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
              const delta = (choices?.[0]?.delta ?? {}) as Record<string, unknown>;
              if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
                thinkingBuf += delta.reasoning_content;
                stream.push({ type: "thinking_delta", delta: delta.reasoning_content, partial });
              }
              if (typeof delta.content === "string" && delta.content) {
                textBuf += delta.content;
                stream.push({ type: "text_delta", delta: delta.content, partial });
              }
              if (Array.isArray(delta.tool_calls)) {
                for (const tcDelta of delta.tool_calls as Array<Record<string, unknown>>) {
                  const idx = Number(tcDelta.index ?? 0);
                  const fn = (tcDelta.function ?? {}) as Record<string, unknown>;
                  let cur = toolCallBuilders.get(idx);
                  if (!cur) {
                    cur = {
                      id: typeof tcDelta.id === "string" && tcDelta.id ? tcDelta.id : `call_${idx}_${Date.now()}`,
                      name: typeof fn.name === "string" ? fn.name : "",
                      argsRaw: "",
                    };
                    toolCallBuilders.set(idx, cur);
                  } else {
                    if (typeof tcDelta.id === "string" && tcDelta.id) cur.id = tcDelta.id;
                    if (typeof fn.name === "string" && fn.name) cur.name += fn.name;
                  }
                  if (typeof fn.arguments === "string") {
                    cur.argsRaw += fn.arguments;
                  }
                }
              }
            }
          } else {
            const data = (await resp.json()) as {
              choices?: Array<{
                message?: {
                  content?: string | null;
                  reasoning_content?: string | null;
                  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
                };
              }>;
            };
            const msg = data.choices?.[0]?.message;
            if (typeof msg?.reasoning_content === "string" && msg.reasoning_content) {
              thinkingBuf = msg.reasoning_content;
              stream.push({ type: "thinking_delta", delta: thinkingBuf, partial });
            }
            if (typeof msg?.content === "string" && msg.content) {
              textBuf = msg.content;
              stream.push({ type: "text_delta", delta: textBuf, partial });
            }
            (msg?.tool_calls ?? []).forEach((tc, idx) => {
              toolCallBuilders.set(idx, {
                id: tc.id || `call_${idx}_${Date.now()}`,
                name: tc.function?.name || "",
                argsRaw: tc.function?.arguments || "{}",
              });
            });
          }

          const toolCalls: ToolCallContent[] = [...toolCallBuilders.entries()]
            .sort((a, b) => a[0] - b[0])
            .filter(([, b]) => b.name.length > 0)
            .map(([, b]) => {
              const tc: ToolCallContent = {
                type: "toolCall",
                id: b.id,
                name: b.name,
                arguments: safeParseJsonObject(b.argsRaw),
              };
              stream.push({ type: "toolcall_end", toolCall: tc, partial });
              return tc;
            });

          const finalMsg = finalizeMessage(model, textBuf, thinkingBuf, toolCalls, context, reportedUsage);
          stream.push({ type: "done", reason: finalMsg.stopReason, message: finalMsg });
          return;
        }

        if (format === "openai-responses") {
          const endpoint = joinEndpoint(model.baseUrl, "https://api.openai.com", "/v1/responses");
          const headers: Record<string, string> = { "content-type": "application/json" };
          if (apiKey) headers.authorization = `Bearer ${apiKey}`;
          else if (isLoopbackEndpoint(endpoint)) headers.authorization = "Bearer magpie-local";
          const body: Record<string, unknown> = {
            model: model.model,
            instructions: context.systemPrompt,
            input: buildOpenAiResponsesInput(context),
            stream: true,
          };
          if (model.resolvedEffort) {
            if (model.resolvedEffort === "off") {
              body.reasoning = { effort: "none" };
            } else {
              const effortVal = model.resolvedEffort === "on" ? "medium" : model.resolvedEffort;
              body.reasoning = { effort: effortVal, summary: "auto" };
            }
          }
          if (context.tools.length > 0) {
            body.tools = context.tools.map((t) => ({
              type: "function",
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            }));
          }

          const resp = await fetchImpl(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          if (!resp.ok) {
            const errTxt = await resp.text().catch(() => resp.statusText);
            throw new Error(`Responses API failed (HTTP ${resp.status}): ${errTxt.slice(0, 400)}`);
          }

          let textBuf = "";
          let thinkingBuf = "";
          let reportedUsage: Partial<UsageMetrics> | null = null;
          const toolCallsById = new Map<string, { id: string; name: string; argsRaw: string }>();
          const itemIdToCallId = new Map<string, string>();
          const outputIndexToCallId = new Map<number, string>();
          const resolveResponsesCallId = (rawCallId?: unknown, rawItemId?: unknown, outputIndex?: unknown): string => {
            const callStr = typeof rawCallId === "string" && rawCallId ? rawCallId : undefined;
            const itemStr = typeof rawItemId === "string" && rawItemId ? rawItemId : undefined;
            const idxNum = typeof outputIndex === "number" ? outputIndex : undefined;
            if (callStr) {
              if (itemStr) itemIdToCallId.set(itemStr, callStr);
              if (idxNum !== undefined) outputIndexToCallId.set(idxNum, callStr);
              if (itemStr && itemStr !== callStr && toolCallsById.has(itemStr)) {
                const orphan = toolCallsById.get(itemStr)!;
                toolCallsById.delete(itemStr);
                const merged = toolCallsById.get(callStr) ?? { id: callStr, name: "", argsRaw: "" };
                if (!merged.name && orphan.name) merged.name = orphan.name;
                if (!merged.argsRaw && orphan.argsRaw) merged.argsRaw = orphan.argsRaw;
                toolCallsById.set(callStr, merged);
              }
              return callStr;
            }
            if (itemStr && itemIdToCallId.has(itemStr)) {
              return itemIdToCallId.get(itemStr)!;
            }
            if (idxNum !== undefined && outputIndexToCallId.has(idxNum)) {
              return outputIndexToCallId.get(idxNum)!;
            }
            const fallback = itemStr ?? `call_${toolCallsById.size}`;
            if (itemStr) itemIdToCallId.set(itemStr, fallback);
            if (idxNum !== undefined) outputIndexToCallId.set(idxNum, fallback);
            return fallback;
          };
          const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();

          if (contentType.includes("text/event-stream") && resp.body) {
            for await (const evt of iterateSseEvents(resp.body)) {
              if (evt.data === "[DONE]") break;
              let parsed: Record<string, unknown>;
              try {
                parsed = JSON.parse(evt.data) as Record<string, unknown>;
              } catch {
                continue;
              }
              const type = String(parsed.type ?? evt.event);
              if (type === "response.output_text.delta" && typeof parsed.delta === "string") {
                textBuf += parsed.delta;
                stream.push({ type: "text_delta", delta: parsed.delta, partial });
              } else if (type === "response.reasoning_summary_text.delta" && typeof parsed.delta === "string") {
                thinkingBuf += parsed.delta;
                stream.push({ type: "thinking_delta", delta: parsed.delta, partial });
              } else if (type === "response.output_item.added" || type === "response.output_item.done") {
                const item = parsed.item as Record<string, unknown> | undefined;
                if (item?.type === "function_call") {
                  const callId = resolveResponsesCallId(item.call_id, item.id, parsed.output_index);
                  const existing = toolCallsById.get(callId) ?? {
                    id: callId,
                    name: String(item.name ?? ""),
                    argsRaw: "",
                  };
                  if (typeof item.name === "string" && item.name) existing.name = item.name;
                  if (typeof item.arguments === "string" && item.arguments.length > 0) {
                    existing.argsRaw = item.arguments;
                  } else if (item.arguments && typeof item.arguments === "object") {
                    existing.argsRaw = JSON.stringify(item.arguments);
                  }
                  toolCallsById.set(callId, existing);
                }
              } else if (type === "response.function_call_arguments.delta") {
                const callId = resolveResponsesCallId(parsed.call_id, parsed.item_id, parsed.output_index);
                const existing = toolCallsById.get(callId) ?? { id: callId, name: "", argsRaw: "" };
                if (typeof parsed.delta === "string") existing.argsRaw += parsed.delta;
                toolCallsById.set(callId, existing);
              } else if (type === "response.function_call_arguments.done") {
                const callId = resolveResponsesCallId(parsed.call_id, parsed.item_id, parsed.output_index);
                const existing = toolCallsById.get(callId) ?? { id: callId, name: "", argsRaw: "" };
                if (typeof parsed.name === "string" && parsed.name) existing.name = parsed.name;
                if (typeof parsed.arguments === "string" && parsed.arguments.length > 0) {
                  existing.argsRaw = parsed.arguments;
                } else if (parsed.arguments && typeof parsed.arguments === "object") {
                  existing.argsRaw = JSON.stringify(parsed.arguments);
                }
                toolCallsById.set(callId, existing);
              } else if (type === "response.completed") {
                const responseObj = parsed.response as Record<string, unknown> | undefined;
                if (responseObj?.usage && typeof responseObj.usage === "object") {
                  const u = responseObj.usage as Record<string, unknown>;
                  const itd = (u.input_tokens_details ?? {}) as Record<string, unknown>;
                  reportedUsage = {
                    inputTokens: Number(u.input_tokens ?? 0),
                    outputTokens: Number(u.output_tokens ?? 0),
                    cacheReadTokens: Number(itd.cached_tokens ?? 0),
                    cacheWriteTokens: 0,
                    totalTokens: Number(u.total_tokens ?? 0),
                  };
                }
                if (Array.isArray(responseObj?.output)) {
                  for (const item of responseObj.output as Array<Record<string, unknown>>) {
                    if (item.type === "function_call") {
                      const callId = resolveResponsesCallId(item.call_id, item.id);
                      const existing = toolCallsById.get(callId) ?? { id: callId, name: "", argsRaw: "" };
                      if (typeof item.name === "string" && item.name) existing.name = item.name;
                      if (typeof item.arguments === "string" && item.arguments.length > 0) {
                        existing.argsRaw = item.arguments;
                      } else if (item.arguments && typeof item.arguments === "object") {
                        existing.argsRaw = JSON.stringify(item.arguments);
                      }
                      toolCallsById.set(callId, existing);
                    }
                  }
                }
              }
            }
          } else {
            const data = (await resp.json()) as {
              output_text?: string;
              output?: Array<Record<string, unknown>>;
            };
            if (typeof data.output_text === "string" && data.output_text) {
              textBuf = data.output_text;
              stream.push({ type: "text_delta", delta: textBuf, partial });
            }
            for (const item of data.output ?? []) {
              if (item.type === "message" && Array.isArray(item.content) && !textBuf) {
                for (const part of item.content as Array<Record<string, unknown>>) {
                  if (typeof part.text === "string" && part.text) {
                    textBuf += part.text;
                    stream.push({ type: "text_delta", delta: part.text, partial });
                  }
                }
              } else if (item.type === "function_call") {
                const callId = String(item.call_id ?? item.id ?? `call_${toolCallsById.size}`);
                toolCallsById.set(callId, {
                  id: callId,
                  name: String(item.name ?? ""),
                  argsRaw: typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}),
                });
              }
            }
          }

          const toolCalls: ToolCallContent[] = [...toolCallsById.values()]
            .filter((b) => b.name.length > 0)
            .map((b) => {
              const tc: ToolCallContent = {
                type: "toolCall",
                id: b.id,
                name: b.name,
                arguments: safeParseJsonObject(b.argsRaw),
              };
              stream.push({ type: "toolcall_end", toolCall: tc, partial });
              return tc;
            });

          const finalMsg = finalizeMessage(model, textBuf, thinkingBuf, toolCalls, context, reportedUsage);
          stream.push({ type: "done", reason: finalMsg.stopReason, message: finalMsg });
          return;
        }

        if (format === "anthropic-messages") {
          const endpoint = joinEndpoint(model.baseUrl, "https://api.anthropic.com", "/v1/messages");
          const headers: Record<string, string> = {
            "content-type": "application/json",
            "anthropic-version": "2023-06-01",
          };
          if (apiKey) headers["x-api-key"] = apiKey;
          else if (isLoopbackEndpoint(endpoint)) headers["x-api-key"] = "magpie-local";
          let maxTokens = 4096;
          const body: Record<string, unknown> = {
            model: model.model,
            max_tokens: maxTokens,
            system: context.systemPrompt,
            messages: buildAnthropicMessages(context),
            stream: true,
          };
          if (model.resolvedEffort && model.resolvedEffort !== "off") {
            const budgetMap: Record<string, number> = {
              minimal: 1024,
              low: 2048,
              medium: 8192,
              on: 8192,
              high: 16384,
              xhigh: 31999,
            };
            const budget = budgetMap[model.resolvedEffort] ?? 8192;
            maxTokens = Math.max(maxTokens, budget + 8192);
            body.max_tokens = maxTokens;
            body.thinking = { type: "enabled", budget_tokens: budget };
          }
          if (context.tools.length > 0) {
            body.tools = context.tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.parameters,
            }));
          }

          const resp = await fetchImpl(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          if (!resp.ok) {
            const errTxt = await resp.text().catch(() => resp.statusText);
            throw new Error(`Anthropic API failed (HTTP ${resp.status}): ${errTxt.slice(0, 400)}`);
          }

          let textBuf = "";
          let thinkingBuf = "";
          let reportedUsage: Partial<UsageMetrics> = {};
          const toolCallsByIdx = new Map<number, { id: string; name: string; argsRaw: string }>();
          const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();

          if (contentType.includes("text/event-stream") && resp.body) {
            for await (const evt of iterateSseEvents(resp.body)) {
              let parsed: Record<string, unknown>;
              try {
                parsed = JSON.parse(evt.data) as Record<string, unknown>;
              } catch {
                continue;
              }
              const type = String(parsed.type ?? evt.event);
              if (type === "message_start") {
                const msgObj = parsed.message as Record<string, unknown> | undefined;
                const u = msgObj?.usage as Record<string, unknown> | undefined;
                if (u) {
                  reportedUsage.inputTokens = Number(u.input_tokens ?? 0);
                  reportedUsage.cacheReadTokens = Number(u.cache_read_input_tokens ?? 0);
                  reportedUsage.cacheWriteTokens = Number(u.cache_creation_input_tokens ?? 0);
                }
              } else if (type === "message_delta") {
                const u = parsed.usage as Record<string, unknown> | undefined;
                if (u) {
                  reportedUsage.outputTokens = Number(u.output_tokens ?? reportedUsage.outputTokens ?? 0);
                }
              } else if (type === "content_block_start") {
                const idx = Number(parsed.index ?? 0);
                const block = parsed.content_block as Record<string, unknown> | undefined;
                if (block?.type === "tool_use") {
                  toolCallsByIdx.set(idx, {
                    id: String(block.id ?? `toolu_${idx}`),
                    name: String(block.name ?? ""),
                    argsRaw: "",
                  });
                }
              } else if (type === "content_block_delta") {
                const idx = Number(parsed.index ?? 0);
                const delta = parsed.delta as Record<string, unknown> | undefined;
                if (delta?.type === "text_delta" && typeof delta.text === "string") {
                  textBuf += delta.text;
                  stream.push({ type: "text_delta", delta: delta.text, partial });
                } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
                  thinkingBuf += delta.thinking;
                  stream.push({ type: "thinking_delta", delta: delta.thinking, partial });
                } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
                  const cur = toolCallsByIdx.get(idx);
                  if (cur) cur.argsRaw += delta.partial_json;
                }
              }
            }
          } else {
            const data = (await resp.json()) as { content?: Array<Record<string, unknown>> };
            (data.content ?? []).forEach((b, idx) => {
              if (b.type === "text" && typeof b.text === "string") {
                textBuf += b.text;
                stream.push({ type: "text_delta", delta: b.text, partial });
              } else if (b.type === "tool_use") {
                toolCallsByIdx.set(idx, {
                  id: String(b.id ?? `toolu_${idx}`),
                  name: String(b.name ?? ""),
                  argsRaw: JSON.stringify(b.input ?? {}),
                });
              }
            });
          }

          const toolCalls: ToolCallContent[] = [...toolCallsByIdx.entries()]
            .sort((a, b) => a[0] - b[0])
            .filter(([, b]) => b.name.length > 0)
            .map(([, b]) => {
              const tc: ToolCallContent = {
                type: "toolCall",
                id: b.id,
                name: b.name,
                arguments: safeParseJsonObject(b.argsRaw),
              };
              stream.push({ type: "toolcall_end", toolCall: tc, partial });
              return tc;
            });

          const finalMsg = finalizeMessage(model, textBuf, thinkingBuf, toolCalls, context, reportedUsage);
          stream.push({ type: "done", reason: finalMsg.stopReason, message: finalMsg });
          return;
        }

        // Google Gemini GenerateContent
        const base = (model.baseUrl?.trim() || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
        const keySuffix = apiKey ? `&key=${encodeURIComponent(apiKey)}` : "";
        const endpoint = `${base}/v1beta/models/${encodeURIComponent(model.model)}:streamGenerateContent?alt=sse${keySuffix}`;
        const body: Record<string, unknown> = {
          systemInstruction: { parts: [{ text: context.systemPrompt }] },
          contents: buildGeminiContents(context),
        };
        if (model.resolvedEffort) {
          const budgetMap: Record<string, number> = {
            off: 0,
            minimal: 1024,
            low: 4096,
            medium: 12288,
            on: 12288,
            high: 24576,
            xhigh: 24576,
          };
          body.generationConfig = {
            thinkingConfig: {
              includeThoughts: model.resolvedEffort !== "off",
              thinkingBudget: budgetMap[model.resolvedEffort] ?? 12288,
            },
          };
        }
        if (context.tools.length > 0) {
          body.tools = [
            {
              functionDeclarations: context.tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              })),
            },
          ];
        }
        const resp = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!resp.ok) {
          const errTxt = await resp.text().catch(() => resp.statusText);
          throw new Error(`Google Gemini API failed (HTTP ${resp.status}): ${errTxt.slice(0, 400)}`);
        }

        let textBuf = "";
        let thinkingBuf = "";
        let reportedUsage: Partial<UsageMetrics> | null = null;
        const toolCalls: ToolCallContent[] = [];
        const processParts = (parts: Array<Record<string, unknown>>) => {
          for (const part of parts) {
            if (part.thought === true && typeof part.text === "string" && part.text) {
              thinkingBuf += part.text;
              stream.push({ type: "thinking_delta", delta: part.text, partial });
            } else if (typeof part.text === "string" && part.text) {
              textBuf += part.text;
              stream.push({ type: "text_delta", delta: part.text, partial });
            }
            if (part.functionCall && typeof part.functionCall === "object") {
              const fc = part.functionCall as Record<string, unknown>;
              const tc: ToolCallContent = {
                type: "toolCall",
                id: `gemini_call_${toolCalls.length + 1}`,
                name: String(fc.name ?? ""),
                arguments: (fc.args && typeof fc.args === "object" ? fc.args : {}) as Record<string, unknown>,
              };
              if (tc.name) {
                toolCalls.push(tc);
                stream.push({ type: "toolcall_end", toolCall: tc, partial });
              }
            }
          }
        };

        const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
        if (contentType.includes("text/event-stream") && resp.body) {
          for await (const evt of iterateSseEvents(resp.body)) {
            if (evt.data === "[DONE]") break;
            try {
              const parsed = JSON.parse(evt.data) as {
                candidates?: Array<{ content?: { parts?: Array<Record<string, unknown>> } }>;
                usageMetadata?: Record<string, unknown>;
              };
              if (parsed.usageMetadata) {
                const u = parsed.usageMetadata;
                reportedUsage = {
                  inputTokens: Number(u.promptTokenCount ?? 0),
                  outputTokens: Number(u.candidatesTokenCount ?? 0),
                  cacheReadTokens: Number(u.cachedContentTokenCount ?? 0),
                  cacheWriteTokens: 0,
                  totalTokens: Number(u.totalTokenCount ?? 0),
                };
              }
              for (const cand of parsed.candidates ?? []) {
                processParts(cand.content?.parts ?? []);
              }
            } catch {
              continue;
            }
          }
        } else {
          const data = (await resp.json()) as {
            candidates?: Array<{ content?: { parts?: Array<Record<string, unknown>> } }>;
            usageMetadata?: Record<string, unknown>;
          };
          if (data.usageMetadata) {
            const u = data.usageMetadata;
            reportedUsage = {
              inputTokens: Number(u.promptTokenCount ?? 0),
              outputTokens: Number(u.candidatesTokenCount ?? 0),
              cacheReadTokens: Number(u.cachedContentTokenCount ?? 0),
              cacheWriteTokens: 0,
              totalTokens: Number(u.totalTokenCount ?? 0),
            };
          }
          for (const cand of data.candidates ?? []) {
            processParts(cand.content?.parts ?? []);
          }
        }

        const finalMsg = finalizeMessage(model, textBuf, thinkingBuf, toolCalls, context, reportedUsage);
        stream.push({ type: "done", reason: finalMsg.stopReason, message: finalMsg });
      } catch (err) {
        const aborted = Boolean(options?.signal?.aborted) || (err instanceof Error && err.name === "AbortError");
        const errorMsg: AssistantMessage = {
          role: "assistant",
          content: [],
          provider: model.provider,
          model: model.model,
          stopReason: aborted ? "aborted" : "error",
          errorMessage: err instanceof Error ? err.message : String(err),
          timestamp: Date.now(),
        };
        stream.push({ type: "error", reason: aborted ? "aborted" : "error", error: errorMsg });
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener("abort", onParentAbort);
      }
    })();

    return stream;
  };
}

export async function probeRuntimeConnection(input: {
  model: ModelSpec;
  apiKey: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; latencyMs: number; message: string; sampleReply?: string }> {
  const startedAt = Date.now();
  const streamFn = createMultiProviderStreamFn({ fetchImpl: input.fetchImpl });
  const stream = await streamFn(
    input.model,
    {
      systemPrompt: "Reply with a single word: OK",
      messages: [{ role: "user", content: "Health check ping.", timestamp: Date.now() }],
      tools: [],
    },
    { apiKey: input.apiKey, timeoutMs: Math.min(15_000, input.timeoutMs ?? 15_000) }
  );

  for await (const _evt of stream) {
    // consume stream
  }
  const final = await stream.result();
  const latencyMs = Date.now() - startedAt;
  if (final.stopReason === "error" || final.stopReason === "aborted") {
    return {
      ok: false,
      latencyMs,
      message: final.errorMessage || "Main model probe failed.",
    };
  }
  const text = final.content
    .filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text)
    .join("")
    .trim();
  return {
    ok: true,
    latencyMs,
    message: `Main model '${input.model.model}' responded in ${latencyMs}ms.`,
    sampleReply: text.slice(0, 120),
  };
}
