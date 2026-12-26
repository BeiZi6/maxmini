import type { ModelCatalogService } from "../models/model-catalog-service.js";
import { requestModelText, publicUrl, redactMetadata } from "../models/model-wire.js";
/**
 * Agent Runtime Configuration Service (BYOK env-var only, default mode = "live").
 * Strictly rejects plaintext API keys and reports real readiness / missing-key guidance.
 */

import type {
  AgentApiFormat,
  AgentModelProvider,
  AgentRuntimeConfig,
  AgentRuntimeConfigView,
  AgentRuntimeMode,
  MagpieModelInfo,
  ThinkingEffortPreference,
} from "../../../../protocol/types.js";
import { normalizeThinkingEffortPreference, resolveModelEffortCapability } from "./decision-model-service.js";
import type { MaxminiHostStore } from "../db/host-store.js";

const HOST_CONFIG_KEY = "agent.runtime.config";

export const UPSTREAM_HARNESS_META = {
  repo: "https://github.com/MiniMax-AI/minimax-code",
  tag: "v0.8.5",
  commit: "bafeb38276f881d152fbb17848f81f3b063cdc9a",
  license: "MIT (sandbox-runtime: Apache-2.0)",
} as const;

const VALID_MODES = new Set<AgentRuntimeMode>(["live", "contract"]);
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
const VALID_PERMISSION_MODES = new Set(["default", "strict", "auto-read"]);

const ENV_VAR_NAME_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const PLAINTEXT_SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |ED25519 )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /^Bearer\s+.+/i,
];

export class AgentRuntimeConfigError extends Error {
  readonly statusCode = 400;
  readonly code = "RUNTIME_CONFIG_INVALID";

  constructor(message: string) {
    super(message);
    this.name = "AgentRuntimeConfigError";
  }
}

export function createDefaultAgentRuntimeConfig(): AgentRuntimeConfig {
  return {
    mode: "live",
    provider: "openai-compatible",
    apiFormat: "auto",
    model: "",
    baseUrl: null,
    apiKeyEnvVar: "MAXMINI_AGENT_API_KEY",
    allowKeylessLocalBaseUrl: false,
    maxTurns: 12,
    timeoutMs: 120_000,
    permissionMode: "default",
    effort: "auto",
    updatedAtMs: Date.now(),
  };
}

function isLoopbackUrl(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export interface ResolvedAgentCredentials {
  config: AgentRuntimeConfig;
  apiKey: string | null;
  apiKeyConfigured: boolean;
  ready: boolean;
  missingReason?: string;
}

export interface AgentRuntimeConfigServiceOptions {
  hostStore: MaxminiHostStore;
  env?: Record<string, string | undefined>;
  defaultMode?: AgentRuntimeMode;
}

export class AgentRuntimeConfigService {
  private catalog?: ModelCatalogService;
  attachModelCatalog(catalog: ModelCatalogService): void { this.catalog = catalog; }
  private readonly hostStore: MaxminiHostStore;
  private readonly env: Record<string, string | undefined>;
  private readonly defaultMode: AgentRuntimeMode;

  constructor(options: AgentRuntimeConfigServiceOptions) {
    this.hostStore = options.hostStore;
    this.env = options.env ?? process.env;
    this.defaultMode = options.defaultMode ?? "live";
  }

  getConfig(): AgentRuntimeConfig {
    const defaults = createDefaultAgentRuntimeConfig();
    defaults.mode = this.defaultMode;
    const saved = this.hostStore.getHostConfigValue<Partial<AgentRuntimeConfig>>(HOST_CONFIG_KEY);
    if (!saved) return defaults;
    return {
      ...defaults,
      ...saved,
    };
  }

  updateConfig(patch: Record<string, unknown>, loadedTools: string[] = []): AgentRuntimeConfigView {
    if ("apiKey" in patch || "secret" in patch || "token" in patch) {
      throw new AgentRuntimeConfigError(
        "Plaintext API keys cannot be stored in runtime config. Pass an environment variable name via 'apiKeyEnvVar' (e.g. MAXMINI_AGENT_API_KEY)."
      );
    }

    const current = this.getConfig();
    const next: AgentRuntimeConfig = {
      ...current,
      updatedAtMs: Date.now(),
    };

    if (patch.mode !== undefined) {
      if (typeof patch.mode !== "string" || !VALID_MODES.has(patch.mode as AgentRuntimeMode)) {
        throw new AgentRuntimeConfigError("runtime.mode must be 'live' or 'contract'.");
      }
      next.mode = patch.mode as AgentRuntimeMode;
    }

    if (patch.provider !== undefined) {
      if (typeof patch.provider !== "string" || !VALID_PROVIDERS.has(patch.provider as AgentModelProvider)) {
        throw new AgentRuntimeConfigError(
          `Unsupported provider '${String(patch.provider)}'. Allowed: ${[...VALID_PROVIDERS].join(", ")}.`
        );
      }
      next.provider = patch.provider as AgentModelProvider;
    }

    if (patch.apiFormat !== undefined) {
      if (typeof patch.apiFormat !== "string" || !VALID_API_FORMATS.has(patch.apiFormat as AgentApiFormat)) {
        throw new AgentRuntimeConfigError(
          `Unsupported apiFormat '${String(patch.apiFormat)}'. Allowed: ${[...VALID_API_FORMATS].join(", ")}.`
        );
      }
      next.apiFormat = patch.apiFormat as AgentApiFormat;
    }

    if (patch.model !== undefined) {
      if (typeof patch.model !== "string" || !patch.model.trim()) {
        throw new AgentRuntimeConfigError("runtime.model must be a non-empty string.");
      }
      next.model = patch.model.trim();
    }

    if (patch.baseUrl !== undefined) {
      if (patch.baseUrl === null || patch.baseUrl === "") {
        next.baseUrl = null;
      } else if (typeof patch.baseUrl === "string") {
        const trimmed = patch.baseUrl.trim();
        if (!publicUrl(trimmed)) throw new Error("Invalid or unsafe model endpoint");
        for (const pat of PLAINTEXT_SECRET_PATTERNS) {
          if (pat.test(trimmed)) {
            throw new AgentRuntimeConfigError("baseUrl cannot contain plaintext credentials.");
          }
        }
        try {
          const parsed = new URL(trimmed);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new Error("protocol");
          }
        } catch {
          throw new AgentRuntimeConfigError(`Invalid baseUrl '${trimmed}'. Must be an http(s) URL.`);
        }
        next.baseUrl = trimmed;
      } else {
        throw new AgentRuntimeConfigError("runtime.baseUrl must be a string or null.");
      }
    }

    if (patch.apiKeyEnvVar !== undefined) {
      if (typeof patch.apiKeyEnvVar !== "string") {
        throw new AgentRuntimeConfigError("runtime.apiKeyEnvVar must be a string.");
      }
      const trimmed = patch.apiKeyEnvVar.trim();
      for (const pat of PLAINTEXT_SECRET_PATTERNS) {
        if (pat.test(trimmed)) {
          throw new AgentRuntimeConfigError(
            "Refusing to write plaintext API key into apiKeyEnvVar. Provide an uppercase environment variable name (e.g. OPENAI_API_KEY)."
          );
        }
      }
      if (trimmed.length > 0 && !ENV_VAR_NAME_REGEX.test(trimmed)) {
        throw new AgentRuntimeConfigError(
          `Invalid apiKeyEnvVar '${trimmed}'. Use an uppercase environment variable name like MAXMINI_AGENT_API_KEY.`
        );
      }
      next.apiKeyEnvVar = trimmed || "MAXMINI_AGENT_API_KEY";
    }

    if (typeof patch.allowKeylessLocalBaseUrl === "boolean") {
      next.allowKeylessLocalBaseUrl = patch.allowKeylessLocalBaseUrl;
    }

    if (patch.maxTurns !== undefined) {
      if (typeof patch.maxTurns !== "number" || !Number.isFinite(patch.maxTurns)) {
        throw new AgentRuntimeConfigError("runtime.maxTurns must be a finite number.");
      }
      next.maxTurns = Math.min(32, Math.max(1, Math.round(patch.maxTurns)));
    }

    if (patch.timeoutMs !== undefined) {
      if (typeof patch.timeoutMs !== "number" || !Number.isFinite(patch.timeoutMs)) {
        throw new AgentRuntimeConfigError("runtime.timeoutMs must be a finite number.");
      }
      next.timeoutMs = Math.min(600_000, Math.max(3000, Math.round(patch.timeoutMs)));
    }

    if (patch.permissionMode !== undefined) {
      if (typeof patch.permissionMode !== "string" || !VALID_PERMISSION_MODES.has(patch.permissionMode)) {
        throw new AgentRuntimeConfigError("runtime.permissionMode must be 'default', 'strict', or 'auto-read'.");
      }
      next.permissionMode = patch.permissionMode as AgentRuntimeConfig["permissionMode"];
    }

    if (patch.effort !== undefined) {
      next.effort = normalizeThinkingEffortPreference(patch.effort);
    }

    this.hostStore.setHostConfigValue(HOST_CONFIG_KEY, next, next.updatedAtMs);
    return this.getConfigView(loadedTools);
  }

  resolveCredentials(sessionId = ""): ResolvedAgentCredentials {
    const config = this.getConfig();
    if (config.mode === "contract") {
      return {
        config,
        apiKey: null,
        apiKeyConfigured: false,
        ready: true,
      };
    }

    if (this.catalog && (this.catalog.hasRoleBinding("primary") || (sessionId && this.catalog.getSessionModelOverride(sessionId)))) {
      const candidate = this.catalog.resolveExecutionCandidates(sessionId, "primary")[0];
      if (!candidate) return { config, ready: false, apiKeyConfigured: false, apiKey: null, missingReason: "主模型渠道不可用" };
      return { config: { ...config, provider: candidate.provider, apiFormat: candidate.apiFormat, baseUrl: candidate.baseUrl, model: candidate.model },
        apiKey: candidate.apiKey, ready: true, apiKeyConfigured: Boolean(candidate.apiKey) };
    }
    const rawKey = config.apiKeyEnvVar ? this.env[config.apiKeyEnvVar]?.trim() : "";
    const apiKey = rawKey || null;
    const apiKeyConfigured = Boolean(apiKey);
    const keylessLocal =
      (config.provider === "local-proxy" || config.allowKeylessLocalBaseUrl || isLoopbackUrl(config.baseUrl)) &&
      isLoopbackUrl(config.baseUrl);
    const hasModel = Boolean(config.model && config.model.trim().length > 0);

    if (hasModel && (apiKeyConfigured || keylessLocal)) {
      return {
        config,
        apiKey,
        apiKeyConfigured,
        ready: true,
      };
    }

    const missingReason = !hasModel
      ? `尚未绑定主模型：请启动本机 Magpie 自动接入（maxmini config auto --json），或配置外部模型并设置环境变量 ${config.apiKeyEnvVar}。`
      : `Main model API key env var '${config.apiKeyEnvVar}' is not set. Set ${config.apiKeyEnvVar} in your shell environment (or connect local Magpie proxy) and retry.`;

    return {
      config,
      apiKey: null,
      apiKeyConfigured: false,
      ready: false,
      missingReason,
    };
  }

  getConfigView(loadedTools: string[] = [], magpieModelInfo?: MagpieModelInfo | null): AgentRuntimeConfigView {
    const resolved = this.resolveCredentials();
    const effort = normalizeThinkingEffortPreference(resolved.config.effort);
    return {
      ...resolved.config,
      effort,
      effectiveMode: resolved.config.mode === "live" ? "live-harness" : "contract",
      apiKeyConfigured: resolved.apiKeyConfigured,
      ready: resolved.ready,
      missingReason: resolved.missingReason,
      loadedTools,
      effortCapability: resolveModelEffortCapability(resolved.config.model, magpieModelInfo),
      upstreamHarness: { ...UPSTREAM_HARNESS_META },
    };
  }
}
