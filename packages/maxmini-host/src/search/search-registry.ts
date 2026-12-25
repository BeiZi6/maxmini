/**
 * Pluggable pi-style SearchPluginRegistry (Option 1 local free MCP/Magpie first + automatic 402/failure fallback).
 * Supports:
 *   - Built-in plugins (Local MCP/Magpie, SearXNG, Local CLI, Tavily/Brave/Exa BYOK env-var slots)
 *   - Dynamic pi-style directory extension loading (<dataDir>/plugins/search/*.mjs)
 *   - Safe SSRF-guarded web_fetch
 *   - Persistent config in MaxminiHostStore (plaintext secrets strictly forbidden)
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  SearchAttemptRecord,
  SearchConfig,
  SearchConfigView,
  SearchPluginStatusItem,
  SearchResponsePayload,
  WebFetchResultPayload,
} from "../../../../protocol/types.js";
import type { MaxminiHostStore } from "../db/host-store.js";
import {
  BraveByokSearchPlugin,
  ExaByokSearchPlugin,
  LocalCliSearchPlugin,
  LocalMcpSearchPlugin,
  SearxngSearchPlugin,
  TavilyByokSearchPlugin,
} from "./builtin-plugins.js";
import {
  SearchConfigValidationError,
  SearchProviderError,
  type SearchPluginExecutionContext,
  type SearchProviderPlugin,
  type SearchRequest,
} from "./types.js";
import { safeWebFetch, type WebFetchOptions } from "./web-fetch.js";

const HOST_CONFIG_KEY = "search.config";
const ENV_VAR_NAME_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const PLAINTEXT_SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |ED25519 )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\btvly-[A-Za-z0-9_-]{16,}\b/,
  /\bBSA[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /^Bearer\s+.+/i,
];

export function createDefaultSearchConfig(): SearchConfig {
  return {
    enabled: true,
    defaultPlugin: "auto",
    fallbackEnabled: true,
    timeoutMs: 20_000,
    maxResults: 6,
    pluginDirs: [],
    localMcp: {
      enabled: true,
      transport: "stdio",
      command: "",
      args: [],
      url: null,
      toolName: "auto",
      queryArgName: "query",
      timeoutMs: 20_000,
      headersEnvVar: null,
    },
    searxngBaseUrl: null,
    localCliCommand: null,
    localCliArgs: [],
    tavilyApiKeyEnvVar: "TAVILY_API_KEY",
    braveApiKeyEnvVar: "BRAVE_API_KEY",
    exaApiKeyEnvVar: "EXA_API_KEY",
    updatedAtMs: Date.now(),
  };
}

function assertNoPlaintextSecret(field: string, value: string): void {
  for (const pat of PLAINTEXT_SECRET_PATTERNS) {
    if (pat.test(value)) {
      throw new SearchConfigValidationError(
        `Refusing to store plaintext secret in search config field '${field}'. Use an environment variable name instead.`
      );
    }
  }
}

function assertValidEnvVarName(field: string, value: string): void {
  assertNoPlaintextSecret(field, value);
  if (value.trim().length > 0 && !ENV_VAR_NAME_REGEX.test(value.trim())) {
    throw new SearchConfigValidationError(
      `Field '${field}' must be an uppercase environment variable name (e.g. TAVILY_API_KEY), not a raw secret.`
    );
  }
}

export interface SearchPluginRegistryOptions {
  hostStore: MaxminiHostStore;
  dataDir?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  allowLoopbackFetchForTests?: boolean;
}

export class SearchPluginRegistry {
  private readonly hostStore: MaxminiHostStore;
  private readonly dataDir?: string;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly allowLoopbackFetchForTests: boolean;
  private readonly plugins = new Map<string, { plugin: SearchProviderPlugin; origin: "builtin" | "directory-plugin" | "programmatic" }>();
  private readonly loadedPluginFiles = new Set<string>();

  constructor(options: SearchPluginRegistryOptions) {
    this.hostStore = options.hostStore;
    this.dataDir = options.dataDir;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.allowLoopbackFetchForTests = Boolean(options.allowLoopbackFetchForTests);

    this.registerPlugin(new LocalMcpSearchPlugin());
    this.registerPlugin(new SearxngSearchPlugin());
    this.registerPlugin(new LocalCliSearchPlugin());
    this.registerPlugin(new TavilyByokSearchPlugin());
    this.registerPlugin(new BraveByokSearchPlugin());
    this.registerPlugin(new ExaByokSearchPlugin());
  }

  registerPlugin(plugin: SearchProviderPlugin, origin?: "builtin" | "directory-plugin" | "programmatic"): void {
    this.plugins.set(plugin.id, {
      plugin,
      origin: origin ?? plugin.origin ?? "programmatic",
    });
  }

  unregisterPlugin(pluginId: string): boolean {
    return this.plugins.delete(pluginId);
  }

  getConfig(): SearchConfig {
    const saved = this.hostStore.getHostConfigValue<Partial<SearchConfig>>(HOST_CONFIG_KEY);
    const defaults = createDefaultSearchConfig();
    if (!saved) return defaults;
    return {
      ...defaults,
      ...saved,
      pluginDirs: Array.isArray(saved.pluginDirs) ? saved.pluginDirs : defaults.pluginDirs,
      localCliArgs: Array.isArray(saved.localCliArgs) ? saved.localCliArgs : defaults.localCliArgs,
      localMcp: {
        ...defaults.localMcp,
        ...(saved.localMcp ?? {}),
        args: Array.isArray(saved.localMcp?.args) ? saved.localMcp!.args : defaults.localMcp.args,
      },
    };
  }

  updateConfig(patch: Record<string, unknown>): SearchConfigView {
    const current = this.getConfig();
    const next: SearchConfig = {
      ...current,
      localMcp: { ...current.localMcp },
      updatedAtMs: Date.now(),
    };

    if ("apiKey" in patch || "tavilyApiKey" in patch || "braveApiKey" in patch || "exaApiKey" in patch) {
      throw new SearchConfigValidationError(
        "Plaintext search API keys are forbidden. Configure *ApiKeyEnvVar with an environment variable name instead."
      );
    }

    if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
    if (typeof patch.defaultPlugin === "string" && patch.defaultPlugin.trim()) {
      next.defaultPlugin = patch.defaultPlugin.trim();
    }
    if (typeof patch.fallbackEnabled === "boolean") next.fallbackEnabled = patch.fallbackEnabled;
    if (typeof patch.timeoutMs === "number" && Number.isFinite(patch.timeoutMs)) {
      next.timeoutMs = Math.min(60_000, Math.max(1000, Math.round(patch.timeoutMs)));
    }
    if (typeof patch.maxResults === "number" && Number.isFinite(patch.maxResults)) {
      next.maxResults = Math.min(20, Math.max(1, Math.round(patch.maxResults)));
    }
    if (Array.isArray(patch.pluginDirs)) {
      next.pluginDirs = patch.pluginDirs.filter((d): d is string => typeof d === "string" && d.trim().length > 0);
    }
    if (patch.searxngBaseUrl === null || typeof patch.searxngBaseUrl === "string") {
      if (typeof patch.searxngBaseUrl === "string" && patch.searxngBaseUrl.trim()) {
        assertNoPlaintextSecret("searxngBaseUrl", patch.searxngBaseUrl);
        next.searxngBaseUrl = patch.searxngBaseUrl.trim();
      } else {
        next.searxngBaseUrl = null;
      }
    }
    if (patch.localCliCommand === null || typeof patch.localCliCommand === "string") {
      next.localCliCommand = typeof patch.localCliCommand === "string" && patch.localCliCommand.trim()
        ? patch.localCliCommand.trim()
        : null;
    }
    if (Array.isArray(patch.localCliArgs)) {
      next.localCliArgs = patch.localCliArgs.map(String);
    }

    if (typeof patch.tavilyApiKeyEnvVar === "string") {
      assertValidEnvVarName("tavilyApiKeyEnvVar", patch.tavilyApiKeyEnvVar);
      next.tavilyApiKeyEnvVar = patch.tavilyApiKeyEnvVar.trim() || "TAVILY_API_KEY";
    }
    if (typeof patch.braveApiKeyEnvVar === "string") {
      assertValidEnvVarName("braveApiKeyEnvVar", patch.braveApiKeyEnvVar);
      next.braveApiKeyEnvVar = patch.braveApiKeyEnvVar.trim() || "BRAVE_API_KEY";
    }
    if (typeof patch.exaApiKeyEnvVar === "string") {
      assertValidEnvVarName("exaApiKeyEnvVar", patch.exaApiKeyEnvVar);
      next.exaApiKeyEnvVar = patch.exaApiKeyEnvVar.trim() || "EXA_API_KEY";
    }

    if (patch.localMcp && typeof patch.localMcp === "object" && !Array.isArray(patch.localMcp)) {
      const m = patch.localMcp as Record<string, unknown>;
      if (typeof m.enabled === "boolean") next.localMcp.enabled = m.enabled;
      if (m.transport === "stdio" || m.transport === "http") next.localMcp.transport = m.transport;
      if (typeof m.command === "string") {
        assertNoPlaintextSecret("localMcp.command", m.command);
        next.localMcp.command = m.command.trim();
      }
      if (Array.isArray(m.args)) {
        next.localMcp.args = m.args.map(String);
      }
      if (m.url === null || typeof m.url === "string") {
        if (typeof m.url === "string" && m.url.trim()) {
          assertNoPlaintextSecret("localMcp.url", m.url);
          next.localMcp.url = m.url.trim();
        } else {
          next.localMcp.url = null;
        }
      }
      if (typeof m.toolName === "string") next.localMcp.toolName = m.toolName.trim() || "auto";
      if (typeof m.queryArgName === "string") next.localMcp.queryArgName = m.queryArgName.trim() || "query";
      if (typeof m.timeoutMs === "number" && Number.isFinite(m.timeoutMs)) {
        next.localMcp.timeoutMs = Math.min(60_000, Math.max(1000, Math.round(m.timeoutMs)));
      }
      if (m.headersEnvVar === null || typeof m.headersEnvVar === "string") {
        if (typeof m.headersEnvVar === "string" && m.headersEnvVar.trim()) {
          assertValidEnvVarName("localMcp.headersEnvVar", m.headersEnvVar);
          next.localMcp.headersEnvVar = m.headersEnvVar.trim();
        } else {
          next.localMcp.headersEnvVar = null;
        }
      }
    }

    this.hostStore.setHostConfigValue(HOST_CONFIG_KEY, next, next.updatedAtMs);
    return this.getConfigView();
  }

  /**
   * Load pi-style custom search plugins from <dataDir>/plugins/search/*.mjs and configured pluginDirs.
   */
  async loadDirectoryPlugins(): Promise<string[]> {
    const cfg = this.getConfig();
    const dirs = [...cfg.pluginDirs];
    if (this.dataDir) {
      dirs.unshift(path.join(this.dataDir, "plugins", "search"));
    }
    const loadedIds: string[] = [];

    for (const dir of dirs) {
      if (!dir || !fs.existsSync(dir)) continue;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!entry.name.endsWith(".mjs") && !entry.name.endsWith(".js")) continue;
        const fullPath = path.resolve(dir, entry.name);
        if (this.loadedPluginFiles.has(fullPath)) continue;
        try {
          const mod = (await import(pathToFileURL(fullPath).href)) as Record<string, unknown>;
          if (typeof mod.registerSearchPlugin === "function") {
            await (mod.registerSearchPlugin as (reg: SearchPluginRegistry) => unknown)(this);
            this.loadedPluginFiles.add(fullPath);
            loadedIds.push(entry.name);
          } else {
            const candidate = (mod.default ?? mod.plugin) as SearchProviderPlugin | undefined;
            if (candidate && typeof candidate.id === "string" && typeof candidate.search === "function") {
              this.registerPlugin(candidate, "directory-plugin");
              this.loadedPluginFiles.add(fullPath);
              loadedIds.push(candidate.id);
            }
          }
        } catch {
          // Non-fatal: skip broken user plugin without crashing host
        }
      }
    }
    return loadedIds;
  }

  private createExecutionContext(config: SearchConfig): SearchPluginExecutionContext {
    return {
      config,
      env: this.env,
      fetchImpl: this.fetchImpl,
      timeoutMs: config.timeoutMs,
    };
  }

  listPluginsStatus(): SearchPluginStatusItem[] {
    const cfg = this.getConfig();
    const ctx = this.createExecutionContext(cfg);
    return [...this.plugins.values()]
      .sort((a, b) => a.plugin.priority - b.plugin.priority || a.plugin.id.localeCompare(b.plugin.id))
      .map(({ plugin, origin }) => {
        const avail = plugin.isAvailable(ctx);
        return {
          id: plugin.id,
          name: plugin.name,
          kind: plugin.kind,
          priority: plugin.priority,
          enabled: cfg.enabled,
          available: cfg.enabled && avail.available,
          requiresApiKey: plugin.requiresApiKey,
          reason: avail.reason,
          origin,
        };
      });
  }

  getConfigView(): SearchConfigView {
    const cfg = this.getConfig();
    const plugins = this.listPluginsStatus();
    const availablePlugins = plugins.filter((p) => p.available).map((p) => p.id);
    return {
      ...cfg,
      ready: cfg.enabled && availablePlugins.length > 0,
      availablePlugins,
      plugins,
    };
  }

  private resolveExecutionOrder(config: SearchConfig, explicitProvider?: string): SearchProviderPlugin[] {
    const sorted = [...this.plugins.values()]
      .map((entry) => entry.plugin)
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
    const preferred = (explicitProvider && explicitProvider !== "auto" ? explicitProvider : config.defaultPlugin) || "auto";
    if (preferred === "auto") {
      return sorted;
    }
    const target = sorted.find((p) => p.id === preferred);
    if (!target) return sorted;
    if (!config.fallbackEnabled) return [target];
    return [target, ...sorted.filter((p) => p.id !== target.id)];
  }

  async search(req: SearchRequest): Promise<SearchResponsePayload> {
    const startedAt = Date.now();
    await this.loadDirectoryPlugins();
    const cfg = this.getConfig();
    const query = req.query.trim();

    if (!cfg.enabled) {
      return {
        ok: false,
        query,
        providerId: null,
        providerName: null,
        answer: "",
        results: [],
        citations: [],
        attempts: [],
        durationMs: Date.now() - startedAt,
        error: "WebSearch is currently disabled in Maxmini search settings.",
      };
    }

    if (!query) {
      return {
        ok: false,
        query,
        providerId: null,
        providerName: null,
        answer: "",
        results: [],
        citations: [],
        attempts: [],
        durationMs: Date.now() - startedAt,
        error: "Search query must not be empty.",
      };
    }

    const ctx = this.createExecutionContext(cfg);
    const ordered = this.resolveExecutionOrder(cfg, req.provider);
    const attempts: SearchAttemptRecord[] = [];

    for (const plugin of ordered) {
      const avail = plugin.isAvailable(ctx);
      if (!avail.available) {
        continue;
      }
      const attemptStart = Date.now();
      try {
        const outcome = await plugin.search(
          {
            query,
            maxResults: req.maxResults ?? cfg.maxResults,
            provider: plugin.id,
            signal: req.signal,
          },
          ctx
        );
        attempts.push({
          pluginId: plugin.id,
          pluginName: plugin.name,
          ok: true,
          durationMs: Date.now() - attemptStart,
        });
        const citations = outcome.results.map((r) => ({ title: r.title, url: r.url }));
        return {
          ok: true,
          query,
          providerId: plugin.id,
          providerName: plugin.name,
          answer: outcome.answer ?? "",
          results: outcome.results,
          citations,
          attempts,
          durationMs: Date.now() - startedAt,
        };
      } catch (err) {
        const statusCode = err instanceof SearchProviderError ? err.statusCode : undefined;
        const message = err instanceof Error ? err.message : String(err);
        attempts.push({
          pluginId: plugin.id,
          pluginName: plugin.name,
          ok: false,
          statusCode,
          error: message,
          durationMs: Date.now() - attemptStart,
        });
        if (!cfg.fallbackEnabled) {
          break;
        }
      }
    }

    const reason =
      attempts.length === 0
        ? "No search plugin is currently configured or available. Configure local free MCP (Option 1, e.g. Magpie), SearXNG, or a BYOK env var."
        : `All ${attempts.length} search provider(s) failed: ${attempts.map((a) => `${a.pluginId}(${a.statusCode ?? "err"}: ${a.error})`).join("; ")}`;

    return {
      ok: false,
      query,
      providerId: null,
      providerName: null,
      answer: "",
      results: [],
      citations: [],
      attempts,
      durationMs: Date.now() - startedAt,
      error: reason,
    };
  }

  async fetchPage(url: string, options?: Partial<WebFetchOptions>): Promise<WebFetchResultPayload> {
    return safeWebFetch(url, {
      ...options,
      fetchImpl: options?.fetchImpl ?? this.fetchImpl,
      allowLoopbackForTests: options?.allowLoopbackForTests ?? this.allowLoopbackFetchForTests,
    });
  }

  async testSearch(query = "Maxmini open source agent harness"): Promise<SearchResponsePayload> {
    return this.search({ query, maxResults: 3 });
  }
}
