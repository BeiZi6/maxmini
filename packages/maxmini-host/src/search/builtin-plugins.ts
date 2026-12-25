/**
 * Built-in pi-style SearchProviderPlugin adapters:
 *   Priority 10 (Option 1 Default): Local MCP Search Bridge (e.g. local Magpie Google Search / stdio / Streamable HTTP)
 *   Priority 20: Self-hosted SearXNG JSON API (free & open-source)
 *   Priority 30: Local CLI Search adapter (e.g. open-source CLI search tool via argv array)
 *   Priority 40+: Optional BYOK API slots (Tavily, Brave, Exa) reading strictly from env vars
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { callMcpSearchHttp, callMcpSearchStdio } from "./mcp-client.js";
import {
  SearchProviderError,
  type SearchPluginExecutionContext,
  type SearchPluginOutcome,
  type SearchProviderAvailability,
  type SearchProviderPlugin,
  type SearchRequest,
  type SearchResultItem,
} from "./types.js";

const execFileAsync = promisify(execFile);

export class LocalMcpSearchPlugin implements SearchProviderPlugin {
  readonly id = "local-mcp-search";
  readonly name = "Local Free MCP / Magpie Search";
  readonly kind = "mcp" as const;
  readonly priority = 10;
  readonly requiresApiKey = false;
  readonly origin = "builtin" as const;

  isAvailable(ctx: SearchPluginExecutionContext): SearchProviderAvailability {
    const cfg = ctx.config.localMcp;
    if (!cfg.enabled) {
      return { available: false, reason: "Disabled in search.localMcp.enabled" };
    }
    if (cfg.transport === "http") {
      if (!cfg.url?.trim()) {
        return { available: false, reason: "Configure search.localMcp.url for HTTP/SSE MCP search server." };
      }
      return { available: true };
    }
    if (!cfg.command?.trim()) {
      return {
        available: false,
        reason: "Configure search.localMcp.command (e.g. local Magpie MCP bridge) or switch transport to http.",
      };
    }
    return { available: true };
  }

  async search(req: SearchRequest, ctx: SearchPluginExecutionContext): Promise<SearchPluginOutcome> {
    const cfg = ctx.config.localMcp;
    let headers: Record<string, string> | undefined;
    if (cfg.headersEnvVar && ctx.env[cfg.headersEnvVar]) {
      try {
        const parsed = JSON.parse(ctx.env[cfg.headersEnvVar]!) as Record<string, string>;
        if (parsed && typeof parsed === "object") headers = parsed;
      } catch {
        // ignore malformed optional header JSON
      }
    }

    const common = {
      transport: cfg.transport,
      command: cfg.command,
      args: cfg.args,
      url: cfg.url,
      headers,
      preferredToolName: cfg.toolName || "auto",
      queryArgName: cfg.queryArgName || "query",
      query: req.query,
      maxResults: req.maxResults ?? ctx.config.maxResults,
      timeoutMs: Math.min(ctx.timeoutMs, cfg.timeoutMs || ctx.timeoutMs),
      signal: req.signal,
      fetchImpl: ctx.fetchImpl,
    };

    const res = cfg.transport === "http" ? await callMcpSearchHttp(common) : await callMcpSearchStdio(common);
    return {
      answer: res.answer,
      results: res.results,
      rawSource: `mcp:${res.toolName}`,
    };
  }
}

export class SearxngSearchPlugin implements SearchProviderPlugin {
  readonly id = "searxng-search";
  readonly name = "Self-Hosted SearXNG";
  readonly kind = "searxng" as const;
  readonly priority = 20;
  readonly requiresApiKey = false;
  readonly origin = "builtin" as const;

  isAvailable(ctx: SearchPluginExecutionContext): SearchProviderAvailability {
    if (!ctx.config.searxngBaseUrl?.trim()) {
      return { available: false, reason: "Set search.searxngBaseUrl (e.g. http://127.0.0.1:8080) to enable." };
    }
    return { available: true };
  }

  async search(req: SearchRequest, ctx: SearchPluginExecutionContext): Promise<SearchPluginOutcome> {
    const base = ctx.config.searxngBaseUrl!.trim().replace(/\/$/, "");
    const endpoint = `${base}/search?q=${encodeURIComponent(req.query)}&format=json`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ctx.timeoutMs);
    const onAbort = () => controller.abort();
    req.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const resp = await ctx.fetchImpl(endpoint, {
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new SearchProviderError(this.id, `SearXNG returned HTTP ${resp.status}`, {
          statusCode: resp.status,
          retryable: true,
        });
      }
      const data = (await resp.json()) as { results?: Array<Record<string, unknown>> };
      const limit = req.maxResults ?? ctx.config.maxResults;
      const results: SearchResultItem[] = (data.results ?? [])
        .filter((r) => typeof r.url === "string" && /^https?:\/\//i.test(String(r.url)))
        .slice(0, limit)
        .map((r) => ({
          title: String(r.title ?? r.url),
          url: String(r.url),
          snippet: String(r.content ?? r.snippet ?? "").slice(0, 600),
          source: typeof r.engine === "string" ? `searxng:${r.engine}` : "searxng",
          publishedAt: typeof r.publishedDate === "string" ? r.publishedDate : undefined,
        }));
      return { results, rawSource: "searxng" };
    } catch (err) {
      if (err instanceof SearchProviderError) throw err;
      throw new SearchProviderError(this.id, err instanceof Error ? err.message : String(err), { retryable: true });
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
    }
  }
}

export class LocalCliSearchPlugin implements SearchProviderPlugin {
  readonly id = "local-cli-search";
  readonly name = "Local Open-Source CLI Search";
  readonly kind = "cli" as const;
  readonly priority = 30;
  readonly requiresApiKey = false;
  readonly origin = "builtin" as const;

  isAvailable(ctx: SearchPluginExecutionContext): SearchProviderAvailability {
    if (!ctx.config.localCliCommand?.trim()) {
      return { available: false, reason: "Optional: configure search.localCliCommand to invoke a local search CLI." };
    }
    return { available: true };
  }

  async search(req: SearchRequest, ctx: SearchPluginExecutionContext): Promise<SearchPluginOutcome> {
    const cmd = ctx.config.localCliCommand!.trim();
    const args = ctx.config.localCliArgs.map((a) => (a === "{query}" ? req.query : a));
    if (!ctx.config.localCliArgs.includes("{query}")) {
      args.push(req.query);
    }
    try {
      const { stdout } = await execFileAsync(cmd, args, {
        timeout: ctx.timeoutMs,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });
      const trimmed = stdout.trim();
      if (!trimmed) {
        return { results: [], answer: "" };
      }
      try {
        const parsed = JSON.parse(trimmed) as { answer?: string; results?: Array<Record<string, unknown>> };
        const results: SearchResultItem[] = (parsed.results ?? [])
          .filter((r) => typeof r.url === "string")
          .slice(0, req.maxResults ?? ctx.config.maxResults)
          .map((r) => ({
            title: String(r.title ?? r.url),
            url: String(r.url),
            snippet: String(r.snippet ?? r.description ?? "").slice(0, 600),
            source: `cli:${cmd}`,
          }));
        return { answer: typeof parsed.answer === "string" ? parsed.answer : "", results };
      } catch {
        return { answer: trimmed.slice(0, 4000), results: [] };
      }
    } catch (err) {
      throw new SearchProviderError(this.id, err instanceof Error ? err.message : String(err), { retryable: true });
    }
  }
}

function createTimeoutFetchSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const effectiveTimeout = Math.max(50, timeoutMs);
  const timer = setTimeout(() => {
    controller.abort(new Error(`Search request timed out after ${effectiveTimeout}ms.`));
  }, effectiveTimeout);
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  if (parentSignal?.aborted) {
    controller.abort(parentSignal.reason);
  } else {
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

export class TavilyByokSearchPlugin implements SearchProviderPlugin {
  readonly id = "tavily-byok";
  readonly name = "Tavily Search (BYOK Env Var)";
  readonly kind = "byok-api" as const;
  readonly priority = 40;
  readonly requiresApiKey = true;
  readonly origin = "builtin" as const;

  isAvailable(ctx: SearchPluginExecutionContext): SearchProviderAvailability {
    const envVar = ctx.config.tavilyApiKeyEnvVar;
    if (!envVar || !ctx.env[envVar]?.trim()) {
      return { available: false, reason: `Set environment variable ${envVar || "TAVILY_API_KEY"} to enable Tavily.` };
    }
    return { available: true };
  }

  async search(req: SearchRequest, ctx: SearchPluginExecutionContext): Promise<SearchPluginOutcome> {
    const apiKey = ctx.env[ctx.config.tavilyApiKeyEnvVar]?.trim();
    if (!apiKey) {
      throw new SearchProviderError(this.id, "Tavily API key env var is not set.", { statusCode: 401, retryable: true });
    }
    const { signal, cleanup } = createTimeoutFetchSignal(ctx.timeoutMs, req.signal);
    try {
      const resp = await ctx.fetchImpl("https://api.tavily.com/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          query: req.query,
          max_results: req.maxResults ?? ctx.config.maxResults,
          include_answer: true,
        }),
        signal,
      });
      if (!resp.ok) {
        throw new SearchProviderError(this.id, `Tavily returned HTTP ${resp.status}`, {
          statusCode: resp.status,
          retryable: true,
        });
      }
      const data = (await resp.json()) as { answer?: string; results?: Array<Record<string, unknown>> };
      const results: SearchResultItem[] = (data.results ?? []).map((r) => ({
        title: String(r.title ?? r.url),
        url: String(r.url ?? ""),
        snippet: String(r.content ?? r.snippet ?? "").slice(0, 600),
        source: "tavily",
      }));
      return { answer: data.answer ?? "", results };
    } catch (err) {
      if (err instanceof SearchProviderError) throw err;
      throw new SearchProviderError(this.id, err instanceof Error ? err.message : String(err), { retryable: true });
    } finally {
      cleanup();
    }
  }
}

export class BraveByokSearchPlugin implements SearchProviderPlugin {
  readonly id = "brave-byok";
  readonly name = "Brave Search (BYOK Env Var)";
  readonly kind = "byok-api" as const;
  readonly priority = 50;
  readonly requiresApiKey = true;
  readonly origin = "builtin" as const;

  isAvailable(ctx: SearchPluginExecutionContext): SearchProviderAvailability {
    const envVar = ctx.config.braveApiKeyEnvVar;
    if (!envVar || !ctx.env[envVar]?.trim()) {
      return { available: false, reason: `Set environment variable ${envVar || "BRAVE_API_KEY"} to enable Brave.` };
    }
    return { available: true };
  }

  async search(req: SearchRequest, ctx: SearchPluginExecutionContext): Promise<SearchPluginOutcome> {
    const apiKey = ctx.env[ctx.config.braveApiKeyEnvVar]?.trim();
    if (!apiKey) {
      throw new SearchProviderError(this.id, "Brave API key env var is not set.", { statusCode: 401, retryable: true });
    }
    const count = Math.min(20, Math.max(1, req.maxResults ?? ctx.config.maxResults));
    const { signal, cleanup } = createTimeoutFetchSignal(ctx.timeoutMs, req.signal);
    try {
      const resp = await ctx.fetchImpl(
        `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(req.query)}&count=${count}`,
        {
          headers: {
            accept: "application/json",
            "X-Subscription-Token": apiKey,
          },
          signal,
        }
      );
      if (!resp.ok) {
        throw new SearchProviderError(this.id, `Brave returned HTTP ${resp.status}`, {
          statusCode: resp.status,
          retryable: true,
        });
      }
      const data = (await resp.json()) as { web?: { results?: Array<Record<string, unknown>> } };
      const results: SearchResultItem[] = (data.web?.results ?? []).map((r) => ({
        title: String(r.title ?? r.url),
        url: String(r.url ?? ""),
        snippet: String(r.description ?? "").slice(0, 600),
        source: "brave",
      }));
      return { results };
    } catch (err) {
      if (err instanceof SearchProviderError) throw err;
      throw new SearchProviderError(this.id, err instanceof Error ? err.message : String(err), { retryable: true });
    } finally {
      cleanup();
    }
  }
}

export class ExaByokSearchPlugin implements SearchProviderPlugin {
  readonly id = "exa-byok";
  readonly name = "Exa Search (BYOK Env Var)";
  readonly kind = "byok-api" as const;
  readonly priority = 60;
  readonly requiresApiKey = true;
  readonly origin = "builtin" as const;

  isAvailable(ctx: SearchPluginExecutionContext): SearchProviderAvailability {
    const envVar = ctx.config.exaApiKeyEnvVar;
    if (!envVar || !ctx.env[envVar]?.trim()) {
      return { available: false, reason: `Set environment variable ${envVar || "EXA_API_KEY"} to enable Exa.` };
    }
    return { available: true };
  }

  async search(req: SearchRequest, ctx: SearchPluginExecutionContext): Promise<SearchPluginOutcome> {
    const apiKey = ctx.env[ctx.config.exaApiKeyEnvVar]?.trim();
    if (!apiKey) {
      throw new SearchProviderError(this.id, "Exa API key env var is not set.", { statusCode: 401, retryable: true });
    }
    const { signal, cleanup } = createTimeoutFetchSignal(ctx.timeoutMs, req.signal);
    try {
      const resp = await ctx.fetchImpl("https://api.exa.ai/search", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          query: req.query,
          numResults: req.maxResults ?? ctx.config.maxResults,
          contents: { text: { maxCharacters: 600 } },
        }),
        signal,
      });
      if (!resp.ok) {
        throw new SearchProviderError(this.id, `Exa returned HTTP ${resp.status}`, {
          statusCode: resp.status,
          retryable: true,
        });
      }
      const data = (await resp.json()) as { results?: Array<Record<string, unknown>> };
      const results: SearchResultItem[] = (data.results ?? []).map((r) => ({
        title: String(r.title ?? r.url),
        url: String(r.url ?? ""),
        snippet: String(r.text ?? r.snippet ?? "").slice(0, 600),
        source: "exa",
        publishedAt: typeof r.publishedDate === "string" ? r.publishedDate : undefined,
      }));
      return { results };
    } catch (err) {
      if (err instanceof SearchProviderError) throw err;
      throw new SearchProviderError(this.id, err instanceof Error ? err.message : String(err), { retryable: true });
    } finally {
      cleanup();
    }
  }
}
