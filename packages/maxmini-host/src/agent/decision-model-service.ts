import type { ModelCatalogService } from "../models/model-catalog-service.js";
import { requestModelText, publicUrl, redactMetadata } from "../models/model-wire.js";
/**
 * DecisionModelService & Universal Model Effort Clamping (V3 · Spec Chapter 8).
 *
 * Sunny uses Magpie's MIT-licensed nearest-tier rule for multi-tier effort normalization,
 * wanted -> resolved model capability clamping, bounded decision latency budget,
 * and zero-blocking deterministic heuristic fallback.
 */

import crypto from "node:crypto";
import { nearestEffort } from "../vendor-upstream/magpie/effort.js";
import type {
  AgentApiFormat,
  AgentModelProvider,
  DecisionModelConfig,
  DecisionModelResult,
  MagpieModelInfo,
  ModelEffortCapability,
  ResolvedModelEffort,
  ThinkingEffortPreference,
} from "../../../../protocol/types.js";
import type { MaxminiHostStore } from "../db/host-store.js";

const HOST_CONFIG_KEY = "decision.config";
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 128;

const ENV_VAR_NAME_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const PLAINTEXT_SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |ED25519 )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /^Bearer\s+.+/i,
];

const ORDERED_MULTI_TIERS: readonly ResolvedModelEffort[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

const VALID_PREFERENCES = new Set<ThinkingEffortPreference>([
  "auto",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

const VALID_PROVIDERS = new Set<AgentModelProvider>([
  "openai-compatible",
  "openai",
  "anthropic",
  "google",
  "local-proxy",
]);

const VALID_API_FORMATS = new Set<AgentApiFormat>([
  "auto",
  "openai-responses",
  "openai-chat",
  "anthropic-messages",
  "google-generate",
]);

export class DecisionConfigError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "DecisionConfigError";
  }
}

function isLoopbackUrl(urlStr: string | null): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function normalizeThinkingEffortPreference(raw: unknown): ThinkingEffortPreference {
  if (typeof raw !== "string") return "auto";
  const lower = raw.trim().toLowerCase();
  if (lower === "max") return "xhigh";
  if (lower === "none") return "off";
  if (VALID_PREFERENCES.has(lower as ThinkingEffortPreference)) {
    return lower as ThinkingEffortPreference;
  }
  return "auto";
}

function normalizeResolvedEffort(raw: string): ResolvedModelEffort | null {
  const lower = raw.trim().toLowerCase();
  if (lower === "max") return "xhigh";
  if (lower === "none") return "off";
  if (
    lower === "off" ||
    lower === "on" ||
    lower === "minimal" ||
    lower === "low" ||
    lower === "medium" ||
    lower === "high" ||
    lower === "xhigh"
  ) {
    return lower;
  }
  return null;
}

/**
 * Resolve the legal effort capability profile for any model ID.
 * Priority:
 *   1. Magpie /v1/models explicit `reasoning_levels` / `reasoning` metadata
 *   2. Built-in family capability table (GPT-5/6/o-series, Claude 4/5, Gemini 3/4, MiniMax M3, DeepSeek Reasoner)
 *   3. Plain non-reasoning chat fallback -> fixed_only
 */
export function resolveModelEffortCapability(
  modelId: string,
  magpieInfo?: MagpieModelInfo | null
): ModelEffortCapability {
  if (magpieInfo) {
    if (Array.isArray(magpieInfo.reasoningLevels)) {
      const levels = magpieInfo.reasoningLevels.map(level => level.trim().toLowerCase());
      if (!levels.length) return { kind: "fixed_only", supportedEfforts: [], supportsEffortControl: false, defaultEffort: "auto" };
      if (levels.includes("on") && levels.every(level => level === "on" || level === "off")) {
        return { kind: "binary", supportedEfforts: ["off", "on"], supportsEffortControl: true, defaultEffort: "auto" };
      }
      const normalized = new Set<ResolvedModelEffort>();
      for (const lvl of magpieInfo.reasoningLevels) {
        const n = normalizeResolvedEffort(lvl);
        if (n && n !== "on") normalized.add(n);
      }
      if (normalized.size > 0) {
        const ordered = ORDERED_MULTI_TIERS.filter((t) => normalized.has(t));
        return {
          kind: "multi_tier",
          supportedEfforts: ordered,
          supportsEffortControl: true,
          defaultEffort: "auto",
        };
      }
    }
    if (magpieInfo.reasoning === false) {
      return {
        kind: "fixed_only",
        supportedEfforts: [],
        supportsEffortControl: false,
        defaultEffort: "auto",
      };
    }
  }

  const m = modelId.trim().toLowerCase();
  if (!m) {
    return {
      kind: "fixed_only",
      supportedEfforts: [],
      supportsEffortControl: false,
      defaultEffort: "auto",
    };
  }

  // Binary toggle models (MiniMax M3, DeepSeek Reasoner/R1)
  if (/minimax[-_ ]?m3|deepseek[-_ ]?(reasoner|r1)/i.test(m)) {
    return {
      kind: "binary",
      supportedEfforts: ["off", "on"],
      supportsEffortControl: true,
      defaultEffort: "auto",
    };
  }

  // GPT-5 / GPT-6 / o-series / Codex / Bunny Astra routing group
  if (/(?:^|\/)(?:gpt-[56]|o[134]|codex|group\/bunny-astra)/i.test(m) || /gpt-6|gpt-5|astra/i.test(m)) {
    return {
      kind: "multi_tier",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
      supportsEffortControl: true,
      defaultEffort: "auto",
    };
  }

  // Claude 4 / 5 / Opus / Sonnet thinking series
  if (/claude-(?:opus|sonnet|4|5)|opus-5|sonnet-5/i.test(m)) {
    return {
      kind: "multi_tier",
      supportedEfforts: ["off", "low", "medium", "high", "xhigh"],
      supportsEffortControl: true,
      defaultEffort: "auto",
    };
  }

  // Gemini 2.5 / 3 / 4 series (Neon, Carbon, Helium, Hydrogen, Flash)
  if (/gemini-(?:2\.5|3|4|neon|carbon|helium|hydrogen)/i.test(m) || /group\/bunny-chatgpt/i.test(m)) {
    return {
      kind: "multi_tier",
      supportedEfforts: ["off", "minimal", "low", "medium", "high"],
      supportsEffortControl: true,
      defaultEffort: "auto",
    };
  }

  if (magpieInfo?.reasoning === true) {
    return {
      kind: "binary",
      supportedEfforts: ["off", "on"],
      supportsEffortControl: true,
      defaultEffort: "auto",
    };
  }

  return {
    kind: "fixed_only",
    supportedEfforts: [],
    supportsEffortControl: false,
    defaultEffort: "auto",
  };
}

/**
 * Strictly clamp any wanted effort tier into the target model's legal capability list.
 * Guarantees 0 illegal enum errors (HTTP 400) across heterogeneous models.
 */
export function clampEffort(
  wanted: ResolvedModelEffort,
  capability: ModelEffortCapability
): ResolvedModelEffort | null {
  if (!capability.supportsEffortControl || capability.kind === "fixed_only" || capability.supportedEfforts.length === 0) {
    return null;
  }

  if (capability.kind === "binary") {
    return wanted === "off" || wanted === "minimal" ? "off" : "on";
  }

  if (capability.supportedEfforts.includes(wanted)) {
    return wanted;
  }

  // Map "on" to medium if clamping onto a multi_tier model
  const target: ResolvedModelEffort = wanted === "on" ? "medium" : wanted;
  const nearest = nearestEffort(target, capability.supportedEfforts);
  return capability.supportedEfforts.find(t => t === nearest) ?? capability.supportedEfforts[0] ?? null;
}

export interface HeuristicEffortSignals {
  prompt: string;
  attachmentCount: number;
  historyTurns: number;
  lastTurnUsedTools: boolean;
  lastTurnHadError: boolean;
}

export function evaluateHeuristicEffort(signals: HeuristicEffortSignals): {
  wanted: ResolvedModelEffort;
  reason: string;
} {
  const text = signals.prompt.trim();
  const chars = text.length;
  const codeBlockCount = (text.match(/```/g)?.length ?? 0) >> 1;
  const hasErrorTrace =
    /\b(?:EXC_|SIGABRT|SIGSEGV|panic:|Traceback|TypeError:|ReferenceError:|Error:|Exception|fatal:|stack trace|崩溃|闪退|报错|失败)/i.test(
      text
    );
  const hasDeepArchKeyword =
    /(?:大型重构|系统重构|架构重构|算法证明|数学证明|深度审计|安全审计|彻底重设计|全面重构|xhigh|深度思考|全面排查)/i.test(
      text
    );
  const hasComplexKeyword =
    /(?:重构|架构|并发|竞态|死锁|根因|排查|证明|多文件|跨端|迁移|协议|优化|性能|安全|测试失败|回归|refactor|architecture|concurrency|root cause|migration|benchmark|debug)/i.test(
      text
    );
  const hasCodeOrPathSignal =
    codeBlockCount > 0 ||
    /(?:[\w-]+\.(?:ts|tsx|js|mjs|go|swift|py|rs|sql|json|yml|yaml|md)|\/[\w.-]+\/[\w.-]+|[A-Z]:\\|SELECT\s+.+\s+FROM|CREATE\s+TABLE|curl\s+|git\s+)/i.test(
      text
    );

  if ((hasDeepArchKeyword && (chars > 120 || signals.lastTurnHadError)) || (chars > 1400 && hasComplexKeyword)) {
    return { wanted: "xhigh", reason: "大型系统深度推理" };
  }
  if (hasErrorTrace || hasComplexKeyword || signals.lastTurnHadError || chars > 650) {
    return {
      wanted: "high",
      reason: hasErrorTrace ? "故障栈与根因排查" : "复杂工程推理任务",
    };
  }
  if (hasCodeOrPathSignal || signals.attachmentCount > 0 || chars > 140 || signals.lastTurnUsedTools) {
    return { wanted: "medium", reason: "常规代码与工具任务" };
  }
  return { wanted: "low", reason: "简短直接问答" };
}

function sanitizePromptForDecision(raw: string): string {
  let clean = raw
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_KEY]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{12,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  if (clean.length > 950) {
    clean = `${clean.slice(0, 700)}\n...\n${clean.slice(-250)}`;
  }
  return clean;
}

function createDefaultDecisionConfig(): DecisionModelConfig {
  return {
    enabled: true,
    provider: "local-proxy",
    apiFormat: "openai-chat",
    model: "",
    baseUrl: null,
    apiKeyEnvVar: "MAXMINI_DECISION_API_KEY",
    allowKeylessLocalBaseUrl: true,
    timeoutMs: 650,
    updatedAtMs: Date.now(),
  };
}

export interface DecideTurnEffortInput {
  meter?: { signal: AbortSignal; request(): void; account(tokens:number, usage?:{inputTokens:number;outputTokens:number;totalTokens:number}): void };
  sessionId: string;
  targetModel: string;
  preference: ThinkingEffortPreference;
  prompt: string;
  attachmentCount?: number;
  historyTurns?: number;
  toolCountInContext?: number;
  lastTurnUsedTools?: boolean;
  lastTurnHadError?: boolean;
  magpieModelInfo?: MagpieModelInfo | null;
}

export interface DecisionModelServiceOptions {
  hostStore: MaxminiHostStore;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  onDecisionUsage?: (usage: {
    sessionId: string;
    model: string;
    provider: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
    latencyMs: number;
  }) => void;
}

interface CacheEntry {
  wanted: ResolvedModelEffort;
  reason: string;
  decisionModel: string | null;
  expiresAtMs: number;
}

const DECISION_SYSTEM_PROMPT = [
  "你是编码与通用助理的推理强度决策器。请根据用户请求复杂度，从 allowedEfforts 中选出最匹配的档位并给出不超过 10 个中文字的理由，仅输出单行 JSON：",
  "- off/minimal/low：闲聊、简单问答、文本润色、格式转换、单条命令查询",
  "- medium：常规单文件代码编写、功能解释、文档整理、日常工具查询",
  "- high：多文件改造、跨端 Bug 根因排查、架构方案、测试失败修复、复杂 SQL/并发逻辑",
  "- xhigh：大型系统重构、高难度算法/数学证明、深层安全审计或前序高强度排障未解",
  '输出示例：{"effort":"high","reason":"跨端并发崩溃排查"}',
].join("\n");

export class DecisionModelService {
  private catalog?: ModelCatalogService;
  attachModelCatalog(catalog: ModelCatalogService): void { this.catalog = catalog; }
  private readonly hostStore: MaxminiHostStore;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly onDecisionUsage?: DecisionModelServiceOptions["onDecisionUsage"];
  private readonly sessionLastEffort = new Map<string, ResolvedModelEffort>();
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: DecisionModelServiceOptions) {
    this.hostStore = options.hostStore;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.onDecisionUsage = options.onDecisionUsage;
  }

  getConfig(): DecisionModelConfig {
    const saved = this.hostStore.getHostConfigValue(HOST_CONFIG_KEY) as Partial<DecisionModelConfig> | null;
    if (!saved || typeof saved !== "object") {
      const initial = createDefaultDecisionConfig();
      this.cache.clear();
    this.hostStore.setHostConfigValue(HOST_CONFIG_KEY, initial, initial.updatedAtMs);
      return initial;
    }
    const defaults = createDefaultDecisionConfig();
    return {
      enabled: typeof saved.enabled === "boolean" ? saved.enabled : defaults.enabled,
      provider: VALID_PROVIDERS.has(saved.provider as AgentModelProvider)
        ? (saved.provider as AgentModelProvider)
        : defaults.provider,
      apiFormat: VALID_API_FORMATS.has(saved.apiFormat as AgentApiFormat)
        ? (saved.apiFormat as AgentApiFormat)
        : defaults.apiFormat,
      model: typeof saved.model === "string" ? saved.model : defaults.model,
      baseUrl: typeof saved.baseUrl === "string" && saved.baseUrl.trim() ? saved.baseUrl.trim() : null,
      apiKeyEnvVar:
        typeof saved.apiKeyEnvVar === "string" && saved.apiKeyEnvVar.trim()
          ? saved.apiKeyEnvVar.trim()
          : defaults.apiKeyEnvVar,
      allowKeylessLocalBaseUrl:
        typeof saved.allowKeylessLocalBaseUrl === "boolean"
          ? saved.allowKeylessLocalBaseUrl
          : defaults.allowKeylessLocalBaseUrl,
      timeoutMs:
        typeof saved.timeoutMs === "number" && Number.isFinite(saved.timeoutMs)
          ? Math.min(1500, Math.max(200, Math.round(saved.timeoutMs)))
          : defaults.timeoutMs,
      updatedAtMs: typeof saved.updatedAtMs === "number" ? saved.updatedAtMs : defaults.updatedAtMs,
    };
  }

  updateConfig(patch: Record<string, unknown>): DecisionModelConfig {
    if ("apiKey" in patch || "secret" in patch || "token" in patch) {
      throw new DecisionConfigError(
        "Refusing to persist raw API key in decision config. Pass apiKeyEnvVar instead."
      );
    }
    const current = this.getConfig();
    const next: DecisionModelConfig = { ...current, updatedAtMs: Date.now() };

    if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
    if (patch.provider !== undefined) {
      if (typeof patch.provider !== "string" || !VALID_PROVIDERS.has(patch.provider as AgentModelProvider)) {
        throw new DecisionConfigError(`Unsupported decision provider: ${String(patch.provider)}`);
      }
      next.provider = patch.provider as AgentModelProvider;
    }
    if (patch.apiFormat !== undefined) {
      if (typeof patch.apiFormat !== "string" || !VALID_API_FORMATS.has(patch.apiFormat as AgentApiFormat)) {
        throw new DecisionConfigError(`Unsupported decision apiFormat: ${String(patch.apiFormat)}`);
      }
      next.apiFormat = patch.apiFormat as AgentApiFormat;
    }
    if (patch.model !== undefined) {
      if (typeof patch.model !== "string") {
        throw new DecisionConfigError("decision.model must be a string.");
      }
      next.model = patch.model.trim().slice(0, 128);
    }
    if (patch.baseUrl !== undefined) {
      if (patch.baseUrl === null || patch.baseUrl === "") {
        next.baseUrl = null;
      } else if (typeof patch.baseUrl === "string") {
        const trimmed = patch.baseUrl.trim();
        if (!publicUrl(trimmed)) throw new Error("Invalid or unsafe model endpoint");
        for (const pat of PLAINTEXT_SECRET_PATTERNS) {
          if (pat.test(trimmed)) throw new DecisionConfigError("baseUrl cannot contain plaintext secrets.");
        }
        try {
          const u = new URL(trimmed);
          if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("proto");
        } catch {
          throw new DecisionConfigError(`Invalid decision baseUrl: ${trimmed}`);
        }
        next.baseUrl = trimmed;
      } else {
        throw new DecisionConfigError("decision.baseUrl must be string or null.");
      }
    }
    if (patch.apiKeyEnvVar !== undefined) {
      if (typeof patch.apiKeyEnvVar !== "string") {
        throw new DecisionConfigError("decision.apiKeyEnvVar must be a string.");
      }
      const trimmed = patch.apiKeyEnvVar.trim();
      for (const pat of PLAINTEXT_SECRET_PATTERNS) {
        if (pat.test(trimmed)) throw new DecisionConfigError("Refusing plaintext API key in decision.apiKeyEnvVar.");
      }
      if (trimmed.length > 0 && !ENV_VAR_NAME_REGEX.test(trimmed)) {
        throw new DecisionConfigError(`Invalid decision.apiKeyEnvVar '${trimmed}'.`);
      }
      next.apiKeyEnvVar = trimmed || "MAXMINI_DECISION_API_KEY";
    }
    if (typeof patch.allowKeylessLocalBaseUrl === "boolean") {
      next.allowKeylessLocalBaseUrl = patch.allowKeylessLocalBaseUrl;
    }
    if (patch.timeoutMs !== undefined) {
      const n = Number(patch.timeoutMs);
      if (!Number.isFinite(n)) throw new DecisionConfigError("decision.timeoutMs must be finite.");
      next.timeoutMs = Math.min(1500, Math.max(200, Math.round(n)));
    }

    this.hostStore.setHostConfigValue(HOST_CONFIG_KEY, next, next.updatedAtMs);
    this.cache.clear();
    return next;
  }

  private getCache(key: string): CacheEntry | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs < Date.now()) {
      this.cache.delete(key);
      return null;
    }
    // Refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry;
  }

  private setCache(key: string, entry: CacheEntry): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) this.cache.delete(oldestKey);
    }
    this.cache.set(key, entry);
  }

  async decideTurnEffort(input: DecideTurnEffortInput): Promise<DecisionModelResult> {
    const started = Date.now();
    const capability = resolveModelEffortCapability(input.targetModel, input.magpieModelInfo);
    const preference = normalizeThinkingEffortPreference(input.preference);

    // 0. Fixed-only models never receive effort parameters
    if (!capability.supportsEffortControl || capability.kind === "fixed_only") {
      return {
        mode: preference,
        wantedEffort: null,
        resolvedEffort: null,
        source: "fixed-model",
        decisionModel: null,
        latencyMs: 0,
        reason: "当前模型无推理强度开关",
      };
    }

    // 1. Explicit manual override
    if (preference !== "auto") {
      const resolved = clampEffort(preference, capability);
      if (resolved) this.sessionLastEffort.set(input.sessionId, resolved);
      return {
        mode: preference,
        wantedEffort: preference,
        resolvedEffort: resolved,
        source: "manual",
        decisionModel: null,
        latencyMs: 0,
        reason: "手动指定思考强度",
      };
    }

    const promptTrim = input.prompt.trim();
    const attachmentCount = input.attachmentCount ?? 0;
    const historyTurns = input.historyTurns ?? 0;
    const toolCountInContext = input.toolCountInContext ?? 0;
    const lastTurnUsedTools = Boolean(input.lastTurnUsedTools);
    const lastTurnHadError = Boolean(input.lastTurnHadError);

    // 2. Tier 1: 0ms Fast-Path Bypass (ultra-short casual / follow-up without code/error/attachments)
    const hasSpecialSignal =
      attachmentCount > 0 ||
      /```/.test(promptTrim) ||
      /[\w-]+\.(?:ts|js|go|swift|py|sql|json)|\/|\\|error|panic|崩溃|闪退|报错/i.test(promptTrim);

    if (promptTrim.length <= 16 && !hasSpecialSignal) {
      const prev = this.sessionLastEffort.get(input.sessionId);
      if (prev && historyTurns > 0) {
        const resolved = clampEffort(prev, capability);
        return {
          mode: "auto",
          wantedEffort: prev,
          resolvedEffort: resolved,
          source: "session-continuity",
          decisionModel: null,
          latencyMs: 0,
          reason: "延续当前会话思考强度",
        };
      }
      const resolved = clampEffort("low", capability);
      if (resolved) this.sessionLastEffort.set(input.sessionId, resolved);
      return {
        mode: "auto",
        wantedEffort: "low",
        resolvedEffort: resolved,
        source: "fast-rule",
        decisionModel: null,
        latencyMs: 0,
        reason: "简短寒暄快速直通",
      };
    }

    // 3. LRU semantic cache (10 min)
    const promptHash = crypto
      .createHash("sha256")
      .update(promptTrim.toLowerCase().replace(/\s+/g, " "))
      .digest("hex")
      .slice(0, 16);
    const cfg = this.getConfig();
    const role = this.catalog?.getRoleBindings().decision;
    const cacheKey = JSON.stringify([cfg.updatedAtMs, role, input.targetModel, capability.supportedEfforts,
      promptHash, attachmentCount, toolCountInContext, historyTurns, lastTurnUsedTools, lastTurnHadError]);
    const cached = this.getCache(cacheKey);
    if (cached) {
      const resolved = clampEffort(cached.wanted, capability);
      if (resolved) this.sessionLastEffort.set(input.sessionId, resolved);
      return {
        mode: "auto",
        wantedEffort: cached.wanted,
        resolvedEffort: resolved,
        source: "cache",
        decisionModel: cached.decisionModel,
        latencyMs: 0,
        reason: cached.reason,
      };
    }

    // 4. Tier 2: Lightweight remote Decision model under strict timeout budget (default 650ms)
    const bound = this.catalog?.hasRoleBinding("decision");
    const rawKey = cfg.apiKeyEnvVar ? this.env[cfg.apiKeyEnvVar]?.trim() || "" : "";
    const keylessLocal = (cfg.provider === "local-proxy" || cfg.allowKeylessLocalBaseUrl) && isLoopbackUrl(cfg.baseUrl);
    const canCallRemote = role !== "heuristic-local" && cfg.enabled && Boolean(cfg.model.trim()) && (bound || Boolean(rawKey) || keylessLocal);

    if (canCallRemote) {
      try {
        const remote = await this.invokeRemoteDecisionModel(cfg, rawKey || null, {
          allowedEfforts: capability.supportedEfforts,
          prompt: sanitizePromptForDecision(promptTrim),
          promptChars: promptTrim.length,
          codeBlocks: (promptTrim.match(/```/g)?.length ?? 0) >> 1,
          hasErrorTrace: /EXC_|SIGABRT|panic:|Traceback|Error:|崩溃|闪退|报错/i.test(promptTrim),
          attachmentCount,
          historyTurns,
          lastTurnUsedTools,
        },input.meter, input.sessionId, started);
        if (remote) {
          const latencyMs = Math.max(1, Date.now() - started);
          const resolved = clampEffort(remote.wanted, capability);
          if (resolved) this.sessionLastEffort.set(input.sessionId, resolved);
          this.setCache(cacheKey, {
            wanted: remote.wanted,
            reason: remote.reason,
            decisionModel: cfg.model,
            expiresAtMs: Date.now() + CACHE_TTL_MS,
          });
          return {
            mode: "auto",
            wantedEffort: remote.wanted,
            resolvedEffort: resolved,
            source: "decision-model",
            decisionModel: cfg.model,
            latencyMs,
            reason: remote.reason,
            usage: remote.usage,
          };
        }
      } catch {
        input.meter?.signal.throwIfAborted();
        // Timeout or upstream error -> silently fall through to <0.5ms deterministic heuristic
      }
    }

    // 5. Tier 3: Deterministic zero-blocking heuristic fallback (<0.5ms)
    const heuristic = evaluateHeuristicEffort({
      prompt: promptTrim,
      attachmentCount,
      historyTurns,
      lastTurnUsedTools,
      lastTurnHadError,
    });
    const resolved = clampEffort(heuristic.wanted, capability);
    const latencyMs = Math.max(0, Date.now() - started);
    if (resolved) this.sessionLastEffort.set(input.sessionId, resolved);
    this.setCache(cacheKey, {
      wanted: heuristic.wanted,
      reason: heuristic.reason,
      decisionModel: null,
      expiresAtMs: Date.now() + CACHE_TTL_MS,
    });
    return {
      mode: "auto",
      wantedEffort: heuristic.wanted,
      resolvedEffort: resolved,
      source: "heuristic-fallback",
      decisionModel: null,
      latencyMs,
      reason: heuristic.reason,
    };
  }

  private async invokeRemoteDecisionModel(
    cfg: DecisionModelConfig,
    apiKey: string | null,
    featurePack: Record<string, unknown>,
    meter: DecideTurnEffortInput['meter'],
    sessionId: string,
    started: number
  ): Promise<{
    wanted: ResolvedModelEffort;
    reason: string;
    usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
  } | null> {
    const timeout = AbortSignal.timeout(cfg.timeoutMs);
    const signal = meter ? AbortSignal.any([meter.signal,timeout]) : timeout;
    const fetchImpl: typeof fetch = meter ? (url,opts)=>{meter.request();return this.fetchImpl(url,opts);} : this.fetchImpl;
    const prompt = redactMetadata(JSON.stringify(featurePack));
    const response = this.catalog?.hasRoleBinding("decision")
      ? await this.catalog.runAuxiliary("decision", async c => ({
          ...await requestModelText(fetchImpl, c, DECISION_SYSTEM_PROMPT, prompt, 48, signal),
          provider: c.providerId, model: c.model,
        }))
      : { ...await requestModelText(fetchImpl, { ...cfg, apiKey }, DECISION_SYSTEM_PROMPT, prompt, 48, signal),
          provider: cfg.provider, model: cfg.model };
    meter?.account(response.usage?.totalTokens ?? 0,response.usage ?? undefined);
    // A billed response still counts when its decision cannot be parsed.
    if (response.usage) this.onDecisionUsage?.({
      ...response.usage, sessionId, provider: response.provider, model: response.model,
      latencyMs: Math.max(1, Date.now() - started),
    });
    const rawContent = response.text;
    if (!rawContent) return null;

    // Extract single JSON object cleanly even if wrapped in code fences
    const match = /\{[\s\S]*\}/.exec(rawContent);
    if (!match) return null;
    let parsed: { effort?: unknown; reason?: unknown };
    try {
      parsed = JSON.parse(match[0]) as { effort?: unknown; reason?: unknown };
    } catch {
      return null;
    }

    const wanted = typeof parsed.effort === "string" ? normalizeResolvedEffort(parsed.effort) : null;
    if (!wanted) return null;
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? redactMetadata(parsed.reason.trim()).slice(0, 24)
        : "智能判定推理档位";

    const usage = response.usage ?? undefined;
    return { wanted, reason, usage };
  }
}
