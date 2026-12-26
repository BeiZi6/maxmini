/**
 * Native Read-Only Local Magpie Discovery, Auto-Bind & Quota Bridge (V3 · Spec 3.3 & 6.1.3).
 *
 * Security invariants:
 *   - Strictly READ-ONLY on non-sensitive metadata files in `~/.config/magpie`:
 *     ONLY `gateway.json`, `applied.json`, `quotas.json`, `credits-daily.json`.
 *   - NEVER reads, logs, persists, or returns `logins.json`, `plugin-auth.json`,
 *     `caller-keys.json`, `redact.key`, emails, or API keys.
 *   - NEVER writes to `~/.config/magpie` or `~/.minimax`.
 */

import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import type {
  MagpieBridgeStatus,
  MagpieModelInfo,
  QuotaPoolSummary,
} from "../../../../protocol/types.js";
import type { AgentRuntimeConfigService } from "../agent/runtime-config.js";
import type { DecisionModelService } from "../agent/decision-model-service.js";
import type { SearchPluginRegistry } from "../search/search-registry.js";
import type { UtilityModelService } from "../utility-model-service.js";

const DEFAULT_MAGPIE_PORT = 3425;
const PROBE_TIMEOUT_MS = 1500;
const QUOTA_FRESHNESS_MS = 14 * 24 * 60 * 60 * 1000;

export interface MagpieBridgeOptions {
  configDir?: string;
  endpointOverride?: string | null;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  /** When false (useful in isolated unit tests), do not probe default 127.0.0.1:3425 if gateway.json is missing. */
  allowDefaultPortProbe?: boolean;
}

export interface MagpieBindTargets {
  runtimeConfigService?: AgentRuntimeConfigService;
  utilityService?: UtilityModelService;
  decisionService?: DecisionModelService;
  searchRegistry?: SearchPluginRegistry;
  force?: boolean;
}

export interface MagpieBindResult {
  status: MagpieBridgeStatus;
  boundPrimaryModel: string | null;
  boundUtilityModel: string | null;
  boundDecisionModel: string | null;
  boundMcpSearch: boolean;
  skippedReason?: string;
}

interface GatewayMeta {
  addr?: string;
  pid?: number;
  version?: string;
  host?: string;
}

function parsePortFromAddr(addr: string | undefined): number | null {
  if (!addr || typeof addr !== "string") return null;
  const match = /:(\d+)$/.exec(addr.trim());
  if (!match) return null;
  const port = Number(match[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function readJsonFileSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function parseFiniteNum(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function normalizeAppliedModelId(raw: string): string {
  let id = raw.trim();
  if (id.startsWith("magpie/")) {
    id = id.slice("magpie/".length);
  }
  // Strip optional effort suffix like ":max" / ":high"
  id = id.replace(/:(off|minimal|low|medium|high|xhigh|max)$/i, "");
  return id.trim();
}

function matchModelId(candidate: string | null, models: MagpieModelInfo[]): string | null {
  if (!candidate) return null;
  const norm = normalizeAppliedModelId(candidate);
  if (!norm) return null;
  const exact = models.find((m) => m.id === norm);
  if (exact) return exact.id;
  const lower = norm.toLowerCase();
  const ci = models.find((m) => m.id.toLowerCase() === lower);
  if (ci) return ci.id;
  // Suffix match (e.g. "gemini-4-neon" matches "agy-cli/gemini-4-neon")
  const suffix = models.find((m) => m.id.toLowerCase().endsWith("/" + lower));
  if (suffix) return suffix.id;
  return null;
}

function pickPrimaryModel(applied: Record<string, unknown> | null, models: MagpieModelInfo[]): string | null {
  if (models.length === 0) return null;
  if (applied) {
    for (const appKey of ["minimax-code", "alma", "pi", "codex"]) {
      const entry = applied[appKey] as { fields?: { model?: unknown } } | undefined;
      if (typeof entry?.fields?.model === "string") {
        const matched = matchModelId(entry.fields.model, models);
        if (matched) return matched;
      }
    }
  }
  // User policy: GPT prioritizes ChatGPT (group/bunny-chatgpt-auto / chatgpt/* / codex/*) first, xyu/* strictly as fallback.
  const preferred = [
    "group/bunny-chatgpt-auto",
    "group/bunny-astra-auto",
    "chatgpt/gpt-6.3-astra",
    "codex/gpt-5.3-codex",
    "agy-cli/gemini-4-neon",
    "agy-cli/gemini-4-carbon",
    "xyu/gpt-6.3-astra",
  ];
  for (const id of preferred) {
    const matched = matchModelId(id, models);
    if (matched) return matched;
  }
  return models[0]?.id ?? null;
}

function pickFastLightweightModel(models: MagpieModelInfo[], primaryId: string | null): string | null {
  if (models.length === 0) return null;
  const preferredFast = [
    "group/bunny-chatgpt-auto",
    "agy-cli/gemini-3.8-flash",
    "opencode-zen-free/deepseek-v4.1-flash-free",
    "opencode-zen-free/mimo-v2.6-flash-free",
  ];
  for (const id of preferredFast) {
    const matched = matchModelId(id, models);
    if (matched) return matched;
  }
  const anyFlash = models.find((m) => /flash|mini|haiku|fast|lite/i.test(m.id));
  if (anyFlash) return anyFlash.id;
  return primaryId ?? models[0]?.id ?? null;
}

function formatProviderLabel(provider: string, poolName: string): string {
  const p = provider.toLowerCase();
  const base =
    p === "agy-cli"
      ? "Antigravity"
      : p === "gemini-app"
        ? "Gemini App"
        : p === "codex"
          ? "Codex"
          : p === "claude"
            ? "Claude"
            : p === "xyu"
              ? "XYU 路由"
              : p === "grok"
                ? "Grok"
                : provider;
  // Strip any email or slash-account suffix aggressively
  const cleanPool = poolName
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!cleanPool || cleanPool.toLowerCase() === base.toLowerCase()) {
    return base;
  }
  return `${base} · ${cleanPool}`;
}

function isRedactedSensitiveKey(key: string): boolean {
  return key.includes("@") || /key|token|secret|password/i.test(key);
}

export class MagpieBridgeService {
  readonly configDir: string;
  private readonly endpointOverride: string | null;
  private readonly fetchImpl?: typeof fetch;
  private readonly allowDefaultPortProbe: boolean;
  private lastStatus: MagpieBridgeStatus;
  private modelsById = new Map<string, MagpieModelInfo>();

  constructor(options: MagpieBridgeOptions = {}) {
    const env = options.env ?? process.env;
    this.configDir = path.resolve(
      options.configDir ??
        env.MAGPIE_CONFIG_DIR?.trim() ??
        path.join(os.homedir(), ".config", "magpie")
    );
    this.endpointOverride = options.endpointOverride?.trim() || null;
    this.fetchImpl = options.fetchImpl;
    this.allowDefaultPortProbe = options.allowDefaultPortProbe ?? true;
    this.lastStatus = {
      detected: false,
      online: false,
      configDirFound: fs.existsSync(this.configDir),
      endpoint: null,
      version: null,
      hostName: null,
      routedPrimaryModel: null,
      routedUtilityModel: null,
      routedDecisionModel: null,
      mcpSearchReady: false,
      mcpSearchUrl: null,
      modelCount: 0,
      models: [],
      checkedAtMs: 0,
    };
  }

  private async getJsonNoKeepAlive(
    urlStr: string,
    timeoutMs: number
  ): Promise<{ status: number; json: { data?: Array<Record<string, unknown>> } }> {
    if (this.fetchImpl) {
      const resp = await this.fetchImpl(urlStr, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = resp.ok ? ((await resp.json()) as { data?: Array<Record<string, unknown>> }) : {};
      return { status: resp.status, json };
    }
    return new Promise((resolve, reject) => {
      const u = new URL(urlStr);
      const mod = u.protocol === "https:" ? https : http;
      const req = mod.request(
        {
          hostname: u.hostname,
          port: u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80,
          path: u.pathname + u.search,
          method: "GET",
          agent: false,
          headers: { Accept: "application/json", Connection: "close" },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              resolve({ status, json: {} });
              return;
            }
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
                data?: Array<Record<string, unknown>>;
              };
              resolve({ status, json: parsed });
            } catch (e) {
              reject(e);
            }
          });
        }
      );
      req.on("timeout", () => req.destroy(new Error("Magpie probe timeout")));
      req.on("error", reject);
      req.end();
    });
  }

  getStatus(): MagpieBridgeStatus {
    return {
      ...this.lastStatus,
      models: [...this.lastStatus.models],
    };
  }

  getModelMetadata(modelId: string): MagpieModelInfo | null {
    const direct = this.modelsById.get(modelId);
    if (direct) return direct;
    const norm = normalizeAppliedModelId(modelId);
    const byNorm = this.modelsById.get(norm);
    if (byNorm) return byNorm;
    const lower = norm.toLowerCase();
    for (const [id, info] of this.modelsById.entries()) {
      if (id.toLowerCase() === lower || id.toLowerCase().endsWith("/" + lower)) {
        return info;
      }
    }
    return null;
  }

  async probe(): Promise<MagpieBridgeStatus> {
    const checkedAtMs = Date.now();
    const configDirFound = fs.existsSync(this.configDir);
    const gatewayRaw = configDirFound
      ? (readJsonFileSafe(path.join(this.configDir, "gateway.json")) as GatewayMeta | null)
      : null;
    const appliedRaw = configDirFound
      ? readJsonFileSafe(path.join(this.configDir, "applied.json"))
      : null;

    const gatewayPort = parsePortFromAddr(gatewayRaw?.addr);
    const endpoint =
      this.endpointOverride ??
      (gatewayPort
        ? `http://127.0.0.1:${gatewayPort}`
        : this.allowDefaultPortProbe
          ? `http://127.0.0.1:${DEFAULT_MAGPIE_PORT}`
          : null);

    const detected = Boolean(gatewayRaw || this.endpointOverride);
    const version = typeof gatewayRaw?.version === "string" ? gatewayRaw.version : null;
    const hostName = typeof gatewayRaw?.host === "string" ? gatewayRaw.host : null;

    if (!endpoint) {
      this.lastStatus = {
        detected: false,
        online: false,
        configDirFound,
        endpoint: null,
        version,
        hostName,
        routedPrimaryModel: null,
        routedUtilityModel: null,
        routedDecisionModel: null,
        mcpSearchReady: false,
        mcpSearchUrl: null,
        modelCount: 0,
        models: [],
        checkedAtMs,
      };
      return this.getStatus();
    }

    try {
      const { status: httpStatus, json } = await this.getJsonNoKeepAlive(`${endpoint}/v1/models`, PROBE_TIMEOUT_MS);
      if (httpStatus < 200 || httpStatus >= 300) {
        this.lastStatus = {
          detected,
          online: false,
          configDirFound,
          endpoint,
          version,
          hostName,
          routedPrimaryModel: null,
          routedUtilityModel: null,
          routedDecisionModel: null,
          mcpSearchReady: false,
          mcpSearchUrl: null,
          modelCount: 0,
          models: [],
          checkedAtMs,
          error: `HTTP ${httpStatus}`,
        };
        return this.getStatus();
      }
      const rawModels = Array.isArray(json?.data) ? json.data : [];
      const models: MagpieModelInfo[] = [];
      this.modelsById.clear();

      for (const m of rawModels) {
        const id = typeof m.id === "string" ? m.id.trim() : "";
        if (!id) continue;
        const contextWindow =
          parseFiniteNum(m.context_window) ??
          parseFiniteNum(m.context_length) ??
          parseFiniteNum(m.max_input_tokens) ??
          128_000;
        const displayName =
          typeof m.display_name === "string" && m.display_name.trim()
            ? m.display_name.trim()
            : typeof m.name === "string" && m.name.trim()
              ? m.name.trim()
              : id;
        const rawLevels = Array.isArray(m.supported_reasoning_levels)
          ? m.supported_reasoning_levels
          : Array.isArray(m.reasoning_levels)
            ? m.reasoning_levels
            : undefined;
        const reasoningLevels = rawLevels
          ? rawLevels.filter((x): x is string => typeof x === "string")
          : undefined;
        const maxOutputTokens =
          parseFiniteNum(m.max_output_tokens) ??
          parseFiniteNum(m.max_completion_tokens) ??
          parseFiniteNum(m.output_tokens) ??
          16_384;
        const rawModalities = Array.isArray(m.modalities)
          ? m.modalities.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase())
          : [];
        const modalities = (
          rawModalities.length > 0
            ? rawModalities.filter((x) => ["text", "image", "audio", "video", "pdf"].includes(x))
            : /gemini|claude|gpt|astra|vision|4o/i.test(id)
              ? ["text", "image"]
              : ["text"]
        ) as MagpieModelInfo["modalities"];
        const isGroup = id.startsWith("group/");
        const groupMembers = Array.isArray(m.members)
          ? m.members.filter((x): x is string => typeof x === "string")
          : undefined;
        const pricingObj =
          m.pricing && typeof m.pricing === "object" ? (m.pricing as Record<string, unknown>) : null;
        const info: MagpieModelInfo = {
          id,
          displayName,
          ownedBy: typeof m.owned_by === "string" ? m.owned_by : undefined,
          contextWindow,
          maxOutputTokens,
          modalities,
          isGroup,
          groupMembers,
          reasoning: typeof m.reasoning === "boolean" ? m.reasoning : undefined,
          reasoningLevels,
          pricing: pricingObj
            ? {
                prompt: parseFiniteNum(pricingObj.prompt),
                completion: parseFiniteNum(pricingObj.completion),
                cacheRead: parseFiniteNum(pricingObj.input_cache_read),
                cacheWrite: parseFiniteNum(pricingObj.input_cache_write),
              }
            : undefined,
        };
        models.push(info);
        this.modelsById.set(id, info);
      }

      const routedPrimaryModel = pickPrimaryModel(appliedRaw, models);
      const routedUtilityModel = pickFastLightweightModel(models, routedPrimaryModel);
      const routedDecisionModel = routedUtilityModel;
      const mcpSearchUrl = `${endpoint}/mcp/magpie/tools`;

      this.lastStatus = {
        detected: true,
        online: true,
        configDirFound,
        endpoint,
        version,
        hostName,
        routedPrimaryModel,
        routedUtilityModel,
        routedDecisionModel,
        mcpSearchReady: true,
        mcpSearchUrl,
        modelCount: models.length,
        models,
        checkedAtMs,
      };
      return this.getStatus();
    } catch (err) {
      this.lastStatus = {
        detected,
        online: false,
        configDirFound,
        endpoint,
        version,
        hostName,
        routedPrimaryModel: null,
        routedUtilityModel: null,
        routedDecisionModel: null,
        mcpSearchReady: false,
        mcpSearchUrl: null,
        modelCount: 0,
        models: [],
        checkedAtMs,
        error: err instanceof Error ? err.message : String(err),
      };
      return this.getStatus();
    }
  }

  async probeAndBind(targets: MagpieBindTargets): Promise<MagpieBindResult> {
    const status = await this.probe();
    if (!status.online || !status.endpoint) {
      return {
        status,
        boundPrimaryModel: null,
        boundUtilityModel: null,
        boundDecisionModel: null,
        boundMcpSearch: false,
        skippedReason: status.error ?? "Magpie local gateway not online",
      };
    }

    const v1Base = `${status.endpoint}/v1`;
    let boundPrimaryModel: string | null = null;
    let boundUtilityModel: string | null = null;
    let boundDecisionModel: string | null = null;
    let boundMcpSearch = false;

    if (targets.runtimeConfigService && status.routedPrimaryModel) {
      const cur = targets.runtimeConfigService.getConfig();
      const curCreds = targets.runtimeConfigService.resolveCredentials();
      const alreadyExternalReady =
        !targets.force &&
        cur.provider !== "local-proxy" &&
        curCreds.apiKeyConfigured &&
        Boolean(cur.model);
      if (!alreadyExternalReady) {
        targets.runtimeConfigService.updateConfig({
          provider: "local-proxy",
          apiFormat: "openai-chat",
          model: status.routedPrimaryModel,
          baseUrl: v1Base,
          allowKeylessLocalBaseUrl: true,
        });
        boundPrimaryModel = status.routedPrimaryModel;
      }
    }

    if (targets.utilityService && status.routedUtilityModel) {
      const curUtil = targets.utilityService.getConfigView();
      const utilBase = curUtil.baseUrl ?? "";
      const alreadyExternalUtil =
        !targets.force &&
        curUtil.provider !== "local-fallback" &&
        curUtil.apiKeyConfigured &&
        utilBase.length > 0 &&
        !utilBase.includes("127.0.0.1") &&
        !utilBase.includes("localhost");
      if (!alreadyExternalUtil) {
        targets.utilityService.updateConfig({
          provider: "openai-compatible",
          model: status.routedUtilityModel,
          baseUrl: v1Base,
        });
        boundUtilityModel = status.routedUtilityModel;
      }
    }

    if (targets.decisionService && status.routedDecisionModel) {
      const curDec = targets.decisionService.getConfig();
      const decBase = curDec.baseUrl ?? "";
      const alreadyExternalDec =
        !targets.force &&
        curDec.provider !== "local-proxy" &&
        Boolean(curDec.model) &&
        decBase.length > 0 &&
        !decBase.includes("127.0.0.1") &&
        !decBase.includes("localhost");
      if (!alreadyExternalDec) {
        targets.decisionService.updateConfig({
          enabled: true,
          provider: "local-proxy",
          apiFormat: "openai-chat",
          model: status.routedDecisionModel,
          baseUrl: v1Base,
          allowKeylessLocalBaseUrl: true,
        });
        boundDecisionModel = status.routedDecisionModel;
      }
    }

    if (targets.searchRegistry && status.mcpSearchUrl) {
      const curSearch = targets.searchRegistry.getConfig();
      if (targets.force || !curSearch.localMcp.enabled || !curSearch.localMcp.url) {
        targets.searchRegistry.updateConfig({
          enabled: true,
          localMcp: {
            ...curSearch.localMcp,
            enabled: true,
            transport: "http",
            url: status.mcpSearchUrl,
            toolName: curSearch.localMcp.toolName || "magpie-gemini-app_gemini_search",
            queryArgName: curSearch.localMcp.queryArgName || "query",
          },
        });
        boundMcpSearch = true;
      }
    }

    return {
      status,
      boundPrimaryModel,
      boundUtilityModel,
      boundDecisionModel,
      boundMcpSearch,
    };
  }

  /**
   * Read-only sanitized quota pool parser over `~/.config/magpie/quotas.json`.
   * Strips every account identifier / email / secret key; returns clean pool summaries.
   */
  readQuotaPools(nowMs = Date.now()): QuotaPoolSummary[] {
    const raw = readJsonFileSafe(path.join(this.configDir, "quotas.json"));
    if (!raw) return [];

    // Group freshest record per provider so stale accounts never pollute current view
    const bestByProvider = new Map<string, { atMs: number; quota: Record<string, unknown> }>();

    for (const [entryKey, value] of Object.entries(raw)) {
      if (!value || typeof value !== "object") continue;
      const rec = value as Record<string, unknown>;
      const quota = rec.quota as Record<string, unknown> | undefined;
      if (!quota || typeof quota !== "object") continue;

      // Strictly strip everything after "/" in entryKey (often user email) and NEVER read quota.user
      const rawLeft = entryKey.split("/")[0]?.trim() || "";
      const providerCandidate =
        typeof quota.provider === "string" && quota.provider.trim()
          ? quota.provider.trim().split("/")[0]!.trim()
          : rawLeft;
      const providerRaw = providerCandidate.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "").trim();
      if (!providerRaw || isRedactedSensitiveKey(providerRaw)) continue;

      const atStr = typeof rec.at === "string" ? rec.at : typeof quota.readAt === "string" ? quota.readAt : "";
      const atMs = atStr ? Date.parse(atStr) : 0;
      if (Number.isFinite(atMs) && atMs > 0 && nowMs - atMs > QUOTA_FRESHNESS_MS) {
        continue;
      }

      const prev = bestByProvider.get(providerRaw);
      if (!prev || atMs > prev.atMs) {
        bestByProvider.set(providerRaw, { atMs: Number.isFinite(atMs) ? atMs : 0, quota });
      }
    }

    const pools: QuotaPoolSummary[] = [];
    const seenIds = new Set<string>();

    for (const [provider, { quota }] of bestByProvider.entries()) {
      const sanitizeStr = (v: unknown): string | null => {
        if (typeof v !== "string") return null;
        const clean = v.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "").trim();
        return clean || null;
      };
      const plan = sanitizeStr(quota.plan);
      const balance = sanitizeStr(quota.balance);
      const windows = Array.isArray(quota.windows) ? (quota.windows as Array<Record<string, unknown>>) : [];

      if (windows.length === 0) continue;

      // Prefer aggregate pool windows (aside: true or unique pool), keeping primary 7d/5h/pool summary concise
      const asideWindows = windows.filter((w) => w.aside === true);
      const selected = asideWindows.length > 0 ? asideWindows : windows;

      // Deduplicate by (provider, pool || name) keeping the window with the longest reset or highest usage
      const byPoolKey = new Map<string, Record<string, unknown>>();
      for (const w of selected) {
        const wPool = typeof w.pool === "string" && w.pool.trim() ? w.pool.trim() : "";
        const wName = typeof w.name === "string" && w.name.trim() ? w.name.trim() : "主额度";
        const dedupKey = wPool ? `${wPool}::${wName}` : wName;
        if (!byPoolKey.has(dedupKey)) {
          byPoolKey.set(dedupKey, w);
        }
      }

      for (const [dedupKey, w] of byPoolKey.entries()) {
        const usedRaw = parseFiniteNum(w.used);
        if (usedRaw === undefined) continue;
        const usedPercent = Number(Math.max(0, Math.min(100, usedRaw)).toFixed(1));
        const remainingPercent = Number(Math.max(0, 100 - usedPercent).toFixed(1));
        const resetsAt = typeof w.resetsAt === "string" && w.resetsAt.trim() ? w.resetsAt.trim() : null;
        let resetInSeconds: number | null = null;
        if (resetsAt) {
          const resetMs = Date.parse(resetsAt);
          if (Number.isFinite(resetMs)) {
            resetInSeconds = Math.max(0, Math.round((resetMs - nowMs) / 1000));
          }
        }
        const wPool = typeof w.pool === "string" && w.pool.trim() ? w.pool.trim() : "";
        const wName = typeof w.name === "string" && w.name.trim() ? w.name.trim() : "";
        const poolDisplay = wPool && wName && wPool !== wName ? `${wPool} (${wName})` : wPool || wName || "主额度";
        const id = `${provider}:${dedupKey.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
        if (seenIds.has(id)) continue;
        seenIds.add(id);

        pools.push({
          id,
          provider,
          label: formatProviderLabel(provider, poolDisplay),
          plan,
          balance,
          remainingPercent,
          usedPercent,
          resetsAt,
          resetInSeconds,
        });
      }
    }

    return pools.slice(0, 8);
  }
}
