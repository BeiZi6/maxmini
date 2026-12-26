/**
 * Lightweight zero-dependency MCP (Model Context Protocol) JSON-RPC 2.0 client.
 * Supports both local stdio MCP servers and Streamable HTTP / SSE MCP endpoints
 * for Option 1 local free search (e.g. Magpie Google real-time search or custom MCP servers).
 */

import { spawn } from "node:child_process";
import type { SearchResultItem } from "../../../../protocol/types.js";
import { SearchProviderError } from "./types.js";

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

export interface McpCallOptions {
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string | null;
  headers?: Record<string, string>;
  preferredToolName?: string;
  queryArgName?: string;
  query: string;
  maxResults?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const PREFERRED_SEARCH_TOOL_PATTERNS = [
  /magpie.*gemini.*search/i,
  /gemini[_-]?search/i,
  /^web[_-]?search$/i,
  /google[_-]?search/i,
  /search/i,
];

function selectSearchTool(tools: McpToolInfo[], preferredName?: string): McpToolInfo | null {
  if (preferredName && preferredName.trim() && preferredName !== "auto") {
    const exact = tools.find((t) => t.name === preferredName.trim());
    if (exact) return exact;
    const partial = tools.find((t) => t.name.toLowerCase().includes(preferredName.trim().toLowerCase()));
    if (partial) return partial;
  }
  for (const pat of PREFERRED_SEARCH_TOOL_PATTERNS) {
    const found = tools.find((t) => pat.test(t.name));
    if (found) return found;
  }
  return tools[0] ?? null;
}

function inferQueryArgName(tool: McpToolInfo, fallback = "query"): string {
  const props = (tool.inputSchema?.properties ?? {}) as Record<string, unknown>;
  for (const candidate of [fallback, "query", "q", "search_query", "text", "prompt"]) {
    if (candidate in props) return candidate;
  }
  return fallback;
}

function extractStatusCodeFromError(message: string): number | undefined {
  const m = /\b(402|429|401|403|500|502|503|504)\b/.exec(message);
  return m ? Number(m[1]) : undefined;
}

/**
 * Normalize arbitrary MCP tool responses (JSON payloads, structuredContent, or Markdown with citations)
 * into clean SearchResultItem[] + answer text.
 */
export function parseMcpSearchToolOutput(
  result: Record<string, unknown>,
  sourceLabel: string,
  maxResults = 8
): { answer: string; results: SearchResultItem[] } {
  const results: SearchResultItem[] = [];
  const seenUrls = new Set<string>();
  const addResult = (item: Partial<SearchResultItem>) => {
    const url = typeof item.url === "string" ? item.url.trim() : "";
    if (!url || !/^https?:\/\//i.test(url) || seenUrls.has(url)) return;
    seenUrls.add(url);
    results.push({
      title: (typeof item.title === "string" && item.title.trim()) || url,
      url,
      snippet: (typeof item.snippet === "string" ? item.snippet.trim() : "").slice(0, 600),
      source: item.source || sourceLabel,
      publishedAt: item.publishedAt,
    });
  };

  let answer = "";

  // 1. Check structuredContent or direct results array
  const structured = (result.structuredContent ?? result) as Record<string, unknown>;
  if (typeof structured.answer === "string") {
    answer = structured.answer.trim();
  }
  if (Array.isArray(structured.results)) {
    for (const r of structured.results as Array<Record<string, unknown>>) {
      addResult({
        title: String(r.title ?? r.name ?? ""),
        url: String(r.url ?? r.link ?? r.href ?? ""),
        snippet: String(r.snippet ?? r.content ?? r.description ?? r.summary ?? ""),
        source: typeof r.source === "string" ? r.source : sourceLabel,
        publishedAt: typeof r.publishedAt === "string" ? r.publishedAt : undefined,
      });
    }
  }

  // 2. Parse MCP content[] text blocks
  const textBlocks: string[] = [];
  if (Array.isArray(result.content)) {
    for (const block of result.content as Array<Record<string, unknown>>) {
      if (block && block.type === "text" && typeof block.text === "string") {
        textBlocks.push(block.text);
      }
    }
  }

  const combinedText = textBlocks.join("\n\n").trim();
  if (combinedText) {
    // Try JSON first
    if (combinedText.startsWith("{") || combinedText.startsWith("[")) {
      try {
        const parsed = JSON.parse(combinedText) as unknown;
        if (Array.isArray(parsed)) {
          for (const r of parsed as Array<Record<string, unknown>>) {
            addResult({
              title: String(r.title ?? r.name ?? ""),
              url: String(r.url ?? r.link ?? ""),
              snippet: String(r.snippet ?? r.description ?? r.content ?? ""),
              source: typeof r.source === "string" ? r.source : sourceLabel,
            });
          }
        } else if (parsed && typeof parsed === "object") {
          const obj = parsed as Record<string, unknown>;
          if (!answer && typeof obj.answer === "string") answer = obj.answer.trim();
          const arr = Array.isArray(obj.results)
            ? obj.results
            : Array.isArray(obj.items)
              ? obj.items
              : Array.isArray(obj.citations)
                ? obj.citations
                : [];
          for (const r of arr as Array<Record<string, unknown>>) {
            addResult({
              title: String(r.title ?? r.name ?? ""),
              url: String(r.url ?? r.link ?? ""),
              snippet: String(r.snippet ?? r.description ?? r.summary ?? ""),
              source: typeof r.source === "string" ? r.source : sourceLabel,
            });
          }
        }
      } catch {
        // Fallback to markdown/link extraction below
      }
    }

    if (!answer) {
      answer = combinedText.slice(0, 4000);
    }

    // Extract markdown links: [Title](https://...)
    const mdLinkRe = /\[([^\]]{1,200})\]\((https?:\/\/[^\s)]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = mdLinkRe.exec(combinedText)) !== null) {
      const start = Math.max(0, m.index - 80);
      const end = Math.min(combinedText.length, m.index + m[0].length + 180);
      const contextSnippet = combinedText.slice(start, end).replace(/\s+/g, " ").trim();
      addResult({
        title: m[1]!.trim(),
        url: m[2]!.trim(),
        snippet: contextSnippet,
        source: sourceLabel,
      });
    }

    // Extract bare URLs if still empty
    if (results.length === 0) {
      const bareUrlRe = /https?:\/\/[^\s<>"'\])]+/g;
      while ((m = bareUrlRe.exec(combinedText)) !== null) {
        addResult({
          title: m[0],
          url: m[0],
          snippet: combinedText.slice(0, 280),
          source: sourceLabel,
        });
      }
    }
  }

  return {
    answer,
    results: results.slice(0, Math.max(1, maxResults)),
  };
}

export async function callMcpSearchHttp(options: McpCallOptions): Promise<{
  toolName: string;
  answer: string;
  results: SearchResultItem[];
}> {
  const url = options.url?.trim();
  if (!url) {
    throw new SearchProviderError("local-mcp-search", "MCP HTTP URL is not configured.", { retryable: true });
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onParentAbort, { once: true });

  let sessionId: string | null = null;
  let rpcId = 1;

  const rpc = async (method: string, params?: Record<string, unknown>, isNotification = false): Promise<Record<string, unknown> | null> => {
    const body = isNotification
      ? { jsonrpc: "2.0", method, params: params ?? {} }
      : { jsonrpc: "2.0", id: rpcId++, method, params: params ?? {} };

    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(options.headers ?? {}),
    };
    if (sessionId) {
      headers["mcp-session-id"] = sessionId;
    }

    const resp = await fetchImpl(url, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const sid = resp.headers.get("mcp-session-id");
    if (sid) sessionId = sid;

    if (!resp.ok) {
      const errText = await resp.text().catch(() => resp.statusText);
      throw new SearchProviderError(
        "local-mcp-search",
        `MCP HTTP ${method} failed with HTTP ${resp.status}: ${errText.slice(0, 300)}`,
        { statusCode: resp.status, retryable: true }
      );
    }

    if (isNotification || resp.status === 202 || resp.status === 204) {
      return null;
    }

    const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
    const raw = await resp.text();
    if (contentType.includes("text/event-stream")) {
      // Parse SSE data lines and pick the JSON-RPC response carrying result/error
      const lines = raw.split(/\r?\n/);
      let lastJson: Record<string, unknown> | null = null;
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const parsed = JSON.parse(payload) as Record<string, unknown>;
          if ("result" in parsed || "error" in parsed) {
            lastJson = parsed;
          }
        } catch {
          // ignore non-JSON SSE pings
        }
      }
      if (!lastJson) {
        throw new SearchProviderError("local-mcp-search", `MCP SSE returned no JSON-RPC payload for ${method}.`);
      }
      if (lastJson.error) {
        const msg = JSON.stringify(lastJson.error);
        throw new SearchProviderError("local-mcp-search", `MCP error: ${msg}`, {
          statusCode: extractStatusCodeFromError(msg),
          retryable: true,
        });
      }
      return (lastJson.result ?? {}) as Record<string, unknown>;
    }

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.error) {
      const msg = JSON.stringify(parsed.error);
      throw new SearchProviderError("local-mcp-search", `MCP error: ${msg}`, {
        statusCode: extractStatusCodeFromError(msg),
        retryable: true,
      });
    }
    return (parsed.result ?? {}) as Record<string, unknown>;
  };

  try {
    await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "maxmini-host", version: "0.3.0" },
    });
    await rpc("notifications/initialized", {}, true).catch(() => null);

    let chosenToolName = options.preferredToolName?.trim() || "auto";
    let queryArgName = options.queryArgName?.trim() || "query";

    if (chosenToolName === "auto" || !chosenToolName) {
      const listRes = (await rpc("tools/list", {})) ?? {};
      const tools = Array.isArray(listRes.tools) ? (listRes.tools as McpToolInfo[]) : [];
      const selected = selectSearchTool(tools, options.preferredToolName);
      if (!selected) {
        throw new SearchProviderError("local-mcp-search", "MCP server exposed no search tools.");
      }
      chosenToolName = selected.name;
      queryArgName = inferQueryArgName(selected, queryArgName);
    }

    const callRes = (await rpc("tools/call", {
      name: chosenToolName,
      arguments: {
        [queryArgName]: options.query,
      },
    })) ?? {};

    if (callRes.isError === true) {
      const errText = JSON.stringify(callRes.content ?? callRes);
      throw new SearchProviderError("local-mcp-search", `MCP tool '${chosenToolName}' returned error: ${errText.slice(0, 300)}`, {
        statusCode: extractStatusCodeFromError(errText),
        retryable: true,
      });
    }

    const normalized = parseMcpSearchToolOutput(callRes, `mcp:${chosenToolName}`, options.maxResults);
    return {
      toolName: chosenToolName,
      ...normalized,
    };
  } catch (err) {
    if (err instanceof SearchProviderError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new SearchProviderError("local-mcp-search", `MCP HTTP search failed: ${msg}`, {
      statusCode: extractStatusCodeFromError(msg),
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onParentAbort);
  }
}

export async function callMcpSearchStdio(options: McpCallOptions): Promise<{
  toolName: string;
  answer: string;
  results: SearchResultItem[];
}> {
  const command = options.command?.trim();
  if (!command) {
    throw new SearchProviderError("local-mcp-search", "MCP stdio command is not configured.", { retryable: true });
  }
  const timeoutMs = options.timeoutMs ?? 20_000;

  return new Promise((resolve, reject) => {
    const child = spawn(command, options.args ?? [], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let settled = false;
    let stdoutBuf = "";
    let stderrBuf = "";
    let nextId = 1;
    const pending = new Map<number, { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }>();

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      if (!child.killed) {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      fail(new SearchProviderError("local-mcp-search", "MCP stdio search aborted.", { retryable: true }));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      fail(new SearchProviderError("local-mcp-search", `MCP stdio search timed out after ${timeoutMs}ms.`, { retryable: true }));
    }, timeoutMs);

    const sendJson = (obj: Record<string, unknown>) => {
      child.stdin.write(`${JSON.stringify(obj)}\n`, "utf8");
    };

    const rpc = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
      const id = nextId++;
      return new Promise((res, rej) => {
        pending.set(id, { resolve: res, reject: rej });
        sendJson({ jsonrpc: "2.0", id, method, params });
      });
    };

    child.stderr.on("data", (chunk) => {
      stderrBuf += String(chunk);
    });

    child.on("error", (err) => {
      fail(new SearchProviderError("local-mcp-search", `Failed to spawn MCP server '${command}': ${err.message}`, { retryable: true }));
    });

    child.on("close", (code) => {
      if (!settled) {
        fail(
          new SearchProviderError(
            "local-mcp-search",
            `MCP stdio server exited prematurely (code=${code ?? "null"}): ${stderrBuf.slice(0, 300)}`,
            { statusCode: extractStatusCodeFromError(stderrBuf), retryable: true }
          )
        );
      }
    });

    child.stdout.on("data", (chunk) => {
      stdoutBuf += String(chunk);
      let idx: number;
      while ((idx = stdoutBuf.indexOf("\n")) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const id = typeof parsed.id === "number" ? parsed.id : null;
        if (id !== null && pending.has(id)) {
          const waiter = pending.get(id)!;
          pending.delete(id);
          if (parsed.error) {
            const msg = JSON.stringify(parsed.error);
            waiter.reject(
              new SearchProviderError("local-mcp-search", `MCP stdio error: ${msg}`, {
                statusCode: extractStatusCodeFromError(msg),
                retryable: true,
              })
            );
          } else {
            waiter.resolve((parsed.result ?? {}) as Record<string, unknown>);
          }
        }
      }
    });

    void (async () => {
      try {
        await rpc("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "maxmini-host", version: "0.3.0" },
        });
        sendJson({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });

        let chosenToolName = options.preferredToolName?.trim() || "auto";
        let queryArgName = options.queryArgName?.trim() || "query";

        const listRes = await rpc("tools/list", {});
        const tools = Array.isArray(listRes.tools) ? (listRes.tools as McpToolInfo[]) : [];
        const selected = selectSearchTool(tools, chosenToolName);
        if (!selected) {
          throw new SearchProviderError("local-mcp-search", "MCP stdio server exposed no search tools.");
        }
        chosenToolName = selected.name;
        queryArgName = inferQueryArgName(selected, queryArgName);

        const callRes = await rpc("tools/call", {
          name: chosenToolName,
          arguments: {
            [queryArgName]: options.query,
          },
        });

        if (callRes.isError === true) {
          const errText = JSON.stringify(callRes.content ?? callRes);
          throw new SearchProviderError(
            "local-mcp-search",
            `MCP stdio tool '${chosenToolName}' error: ${errText.slice(0, 300)}`,
            { statusCode: extractStatusCodeFromError(errText), retryable: true }
          );
        }

        const normalized = parseMcpSearchToolOutput(callRes, `mcp:${chosenToolName}`, options.maxResults);
        if (!settled) {
          settled = true;
          cleanup();
          resolve({ toolName: chosenToolName, ...normalized });
        }
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    })();
  });
}

// ============================================================================
// Generic Reusable MCP JSON-RPC 2.0 Transport (stdio / streamable-http / sse)
// Used by Plugin V1 bundled MCP servers as well as search integrations.
// ============================================================================

export interface GenericMcpTransportConfig {
  transport: "stdio" | "streamable-http" | "sse";
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface McpToolCallResponse {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  raw: Record<string, unknown>;
}

function parseSseJsonRpcResponse(raw: string, method: string): Record<string, unknown> {
  const lines = raw.split(/\r?\n/);
  let lastJson: Record<string, unknown> | null = null;
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as Record<string, unknown>;
      if ("result" in parsed || "error" in parsed) {
        lastJson = parsed;
      }
    } catch {
      // ignore non-JSON SSE keepalive/comments
    }
  }
  if (!lastJson) {
    throw new Error(`MCP SSE returned no JSON-RPC payload for ${method}.`);
  }
  if (lastJson.error) {
    throw new Error(`MCP error: ${JSON.stringify(lastJson.error)}`);
  }
  return (lastJson.result ?? {}) as Record<string, unknown>;
}

export class GenericMcpClient {
  private readonly config: GenericMcpTransportConfig;
  private sessionId: string | null = null;
  private rpcId = 1;
  private child: ReturnType<typeof spawn> | null = null;
  private stdioInitialized = false;
  private httpInitialized = false;
  private stdoutBuf = "";
  private pending = new Map<
    number,
    {
      resolve: (val: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly lifetime = new AbortController();

  constructor(config: GenericMcpTransportConfig) {
    this.config = config;
  }

  private rejectAllPending(reason: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
      this.pending.delete(id);
    }
  }

  private ensureStdioProcess(): void {
    if (this.lifetime.signal.aborted) {
      throw new Error("MCP client has been disposed.");
    }
    if (this.child) {
      if (!this.isRunning()) throw new Error("MCP stdio process disconnected.");
      return;
    }
    const cmd = this.config.command?.trim();
    if (!cmd) {
      throw new Error("MCP stdio command is not configured.");
    }
    const mergedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...(this.config.env ?? {}),
    };
    const child = spawn(cmd, this.config.args ?? [], {
      cwd: this.config.cwd,
      env: mergedEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.stdioInitialized = false;
    this.stdoutBuf = "";

    let stderrTail = "";
    child.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1024);
    });

    child.stdout?.on("data", (chunk) => {
      this.stdoutBuf += chunk.toString("utf8");
      let nlIdx: number;
      while ((nlIdx = this.stdoutBuf.indexOf("\n")) >= 0) {
        const line = this.stdoutBuf.slice(0, nlIdx).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nlIdx + 1);
        if (!line || !line.startsWith("{")) continue;
        try {
          const msg = JSON.parse(line) as { id?: number; result?: Record<string, unknown>; error?: unknown };
          if (typeof msg.id === "number" && this.pending.has(msg.id)) {
            const entry = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            if (msg.error) {
              entry.reject(new Error(`MCP error: ${JSON.stringify(msg.error)}`));
            } else {
              entry.resolve(msg.result ?? {});
            }
          }
        } catch {
          // ignore non-JSON diagnostic lines
        }
      }
    });

    // A client represents one transport lifetime. Reconnection needs fresh discovery.
    const disconnect = (reason: Error) => {
      if (this.child !== child) return;
      this.rejectAllPending(reason);
      this.dispose();
    };
    child.stdin?.on("error", disconnect);
    child.on("error", disconnect);
    child.on("exit", (code) => disconnect(
      new Error(`MCP stdio process exited (${code ?? "signal"})${stderrTail ? `: ${stderrTail.trim()}` : ""}`)
    ));
  }

  private async sendStdioRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
    isNotification = false
  ): Promise<Record<string, unknown>> {
    this.ensureStdioProcess();
    const child = this.child!;
    if (!child.stdin || child.stdin.destroyed) {
      throw new Error("MCP stdio stdin is not writable.");
    }
    if (isNotification) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
      return {};
    }
    const id = this.rpcId++;
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("MCP stdio call aborted."));
        return;
      }
      const onAbort = () => {
        const entry = this.pending.get(id);
        if (entry) {
          this.pending.delete(id);
          clearTimeout(entry.timer);
          reject(new Error("MCP stdio call aborted."));
        }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
        reject(new Error(`MCP stdio ${method} timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(val);
        },
        reject: (err) => {
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
        timer,
      });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  private async sendHttpRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
    isNotification = false
  ): Promise<Record<string, unknown>> {
    signal = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal;
    signal.throwIfAborted();
    const url = this.config.url?.trim();
    if (!url) {
      throw new Error("MCP HTTP/SSE URL is not configured.");
    }
    const fetchImpl = this.config.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const body = isNotification
        ? { jsonrpc: "2.0", method, params }
        : { jsonrpc: "2.0", id: this.rpcId++, method, params };
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(this.config.headers ?? {}),
      };
      if (this.sessionId) {
        headers["mcp-session-id"] = this.sessionId;
      }
      const resp = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const sid = resp.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;
      if (!resp.ok) {
        await resp.body?.cancel().catch(() => {});
        if (resp.status === 401 || resp.status === 403) {
          this.dispose();
          throw new Error('MCP authorization expired; reconnect before retrying');
        }
        throw new Error(`MCP HTTP ${method} failed (${resp.status})`);
      }
      if (isNotification || resp.status === 202 || resp.status === 204) {
        return {};
      }
      const ct = (resp.headers.get("content-type") ?? "").toLowerCase();
      const raw = await resp.text();
      if (ct.includes("text/event-stream")) {
        return parseSseJsonRpcResponse(raw, method);
      }
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed.error) {
        throw new Error(`MCP error: ${JSON.stringify(parsed.error)}`);
      }
      return (parsed.result ?? {}) as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private async ensureInitialized(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (this.config.transport === "stdio") {
      if (this.stdioInitialized && this.child && !this.child.killed && this.child.exitCode === null) {
        return;
      }
      await this.sendStdioRpc(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "maxmini-host", version: "0.3.0" },
        },
        timeoutMs,
        signal
      );
      await this.sendStdioRpc("notifications/initialized", {}, timeoutMs, signal, true);
      this.stdioInitialized = true;
      return;
    }
    if (this.httpInitialized) return;
    await this.sendHttpRpc(
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "maxmini-host", version: "0.3.0" },
      },
      timeoutMs,
      signal
    );
    await this.sendHttpRpc("notifications/initialized", {}, timeoutMs, signal, true).catch(err => {
      if (this.lifetime.signal.aborted) throw err;
    });
    this.httpInitialized = true;
  }

  async listTools(signal?: AbortSignal): Promise<McpToolInfo[]> {
    const timeoutMs = this.config.timeoutMs ?? 15_000;
    await this.ensureInitialized(timeoutMs, signal);
    const res =
      this.config.transport === "stdio"
        ? await this.sendStdioRpc("tools/list", {}, timeoutMs, signal)
        : await this.sendHttpRpc("tools/list", {}, timeoutMs, signal);
    const rawTools = Array.isArray(res.tools) ? (res.tools as McpToolInfo[]) : [];
    return rawTools.filter((t) => t && typeof t.name === "string" && t.name.trim().length > 0);
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<McpToolCallResponse> {
    const timeoutMs = this.config.timeoutMs ?? 20_000;
    await this.ensureInitialized(timeoutMs, signal);
    const res =
      this.config.transport === "stdio"
        ? await this.sendStdioRpc("tools/call", { name, arguments: args }, timeoutMs, signal)
        : await this.sendHttpRpc("tools/call", { name, arguments: args }, timeoutMs, signal);
    const content = Array.isArray(res.content)
      ? (res.content as Array<{ type: string; text?: string; [key: string]: unknown }>)
      : [];
    const structuredContent =
      res.structuredContent && typeof res.structuredContent === "object"
        ? (res.structuredContent as Record<string, unknown>)
        : undefined;
    return {
      content,
      structuredContent,
      isError: res.isError === true,
      raw: res,
    };
  }

  isRunning(): boolean {
    if (this.config.transport === "stdio") {
      return Boolean(this.child && !this.child.killed && this.child.exitCode === null && this.child.signalCode === null);
    }
    return this.httpInitialized;
  }

  dispose(): void {
    this.lifetime.abort();
    this.stdioInitialized = false;
    this.httpInitialized = false;
    this.rejectAllPending(new Error("MCP client disposed."));
    if (this.child) {
      const proc = this.child;
      this.child = null;
      try {
        proc.stdin?.end();
      } catch {
        // ignore
      }
      try {
        proc.kill("SIGTERM");
      } catch {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }
    }
  }
}
