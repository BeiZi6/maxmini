/**
 * Maxmini Utility / Helper Model Service (M2).
 *
 * Implements all lightweight auxiliary model capabilities audited from yetone/alma@5b0f7cf:
 *  1. Auto-generate & regenerate session/thread titles
 *  2. Composer prompt optimization / polishing (with verbatim token preservation)
 *  3. Structured prompt generation from goal/brief
 *  4. Grounded post-turn quick-reply suggestions
 *  5. Session progress summary & context compaction brief
 *  6. Voice dictation transcript polish
 *  7. Live markdown block translation (with optional dedicated translation model override)
 *  8. Tool-call group concise label summary
 *  9. Git commit message generation + worktree/branch slug & goal extraction
 * 10. Memory / working-state / skill extraction + bash risk pre-check
 *
 * Security & Reliability:
 *  - Completely decoupled from Sunny's primary reasoning/task model.
 *  - Never hardcodes or persists raw API keys; accepts only environment variable names.
 *  - Provides deterministic, high-signal local-rule fallbacks whenever offline or unconfigured.
 */

import type {
  UtilityDictationPolishRequest,
  UtilityDictationPolishResult,
  UtilityExtractRequest,
  UtilityExtractResult,
  UtilityFeatureKey,
  UtilityGitCommitRequest,
  UtilityGitCommitResult,
  UtilityLiveTranslateRequest,
  UtilityLiveTranslateResult,
  UtilityMeta,
  UtilityModelConfig,
  UtilityModelConfigPatch,
  UtilityModelConfigView,
  UtilityModelFeatureFlags,
  UtilityModelProvider,
  UtilityModelTestResult,
  UtilityPromptGenerateRequest,
  UtilityPromptGenerateResult,
  UtilityPromptOptimizeRequest,
  UtilityPromptOptimizeResult,
  UtilityQuickSuggestionsRequest,
  UtilityQuickSuggestionsResult,
  UtilitySlugRequest,
  UtilitySlugResult,
  UtilitySummarizeRequest,
  UtilitySummarizeResult,
  UtilityTitleRequest,
  UtilityTitleResult,
  UtilityToolGroupSummaryRequest,
  UtilityToolGroupSummaryResult,
  WorkingStateKind,
} from "../../../protocol/types.js";
import type { MaxminiHostStore } from "./db/host-store.js";

export class UtilityFeatureDisabledError extends Error {
  readonly statusCode = 409;
  readonly feature: UtilityFeatureKey;

  constructor(feature: UtilityFeatureKey) {
    super(`Utility feature "${feature}" is disabled in Maxmini settings.`);
    this.name = "UtilityFeatureDisabledError";
    this.feature = feature;
  }
}

export class UtilityConfigValidationError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "UtilityConfigValidationError";
  }
}

const VALID_PROVIDERS = new Set<UtilityModelProvider>([
  "openai",
  "anthropic",
  "google",
  "openai-compatible",
  "local-fallback",
]);

const ENV_VAR_NAME_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;

export function createDefaultUtilityFeatureFlags(): UtilityModelFeatureFlags {
  return {
    autoTitle: true,
    promptOptimize: true,
    promptGenerate: true,
    quickSuggestions: true,
    sessionSummary: true,
    dictationPolish: true,
    liveTranslate: true,
    toolGroupSummary: true,
    gitCommitAndSlug: true,
    memoryAndSkillExtract: true,
  };
}

function isLoopbackBaseUrl(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const h = new URL(raw).hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function createDefaultUtilityModelConfig(): UtilityModelConfig {
  return {
    provider: "local-fallback",
    model: "",
    baseUrl: null,
    apiKeyEnvVar: "MAXMINI_UTILITY_API_KEY",
    thinkingMode: "off",
    timeoutMs: 30_000,
    translationOverride: {
      enabled: false,
      provider: "openai-compatible",
      model: "",
      baseUrl: null,
      apiKeyEnvVar: "MAXMINI_TRANSLATE_API_KEY",
    },
    features: createDefaultUtilityFeatureFlags(),
    updatedAtMs: Date.now(),
  };
}

interface ResolvedEndpoint {
  provider: UtilityModelProvider;
  model: string;
  baseUrl: string | null;
  apiKeyEnvVar: string;
  apiKey: string | null;
  timeoutMs: number;
  thinkingMode: UtilityModelConfig["thinkingMode"];
}

export interface UtilityModelServiceOptions {
  hostStore: MaxminiHostStore;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  onUsageRecorded?: (sessionId: string) => void;
}

export class UtilityModelService {
  private readonly hostStore: MaxminiHostStore;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly onUsageRecorded?: (sessionId: string) => void;

  constructor(options: UtilityModelServiceOptions) {
    this.hostStore = options.hostStore;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.onUsageRecorded = options.onUsageRecorded;
  }

  getConfig(): UtilityModelConfig {
    const saved = this.hostStore.getUtilityModelConfig();
    if (!saved) {
      const initial = createDefaultUtilityModelConfig();
      this.hostStore.saveUtilityModelConfig(initial);
      return initial;
    }
    return saved;
  }

  getConfigView(): UtilityModelConfigView {
    const cfg = this.getConfig();
    const apiKeyConfigured = this.hasEnvSecret(cfg.apiKeyEnvVar) || isLoopbackBaseUrl(cfg.baseUrl);
    const translationApiKeyConfigured =
      this.hasEnvSecret(cfg.translationOverride.apiKeyEnvVar) || isLoopbackBaseUrl(cfg.translationOverride.baseUrl);
    const effectiveMode =
      cfg.provider !== "local-fallback" && cfg.model.trim().length > 0 && apiKeyConfigured
        ? "remote-model"
        : "local-fallback";
    return {
      ...cfg,
      apiKeyConfigured,
      translationApiKeyConfigured,
      effectiveMode,
    };
  }

  updateConfig(patch: UtilityModelConfigPatch): UtilityModelConfigView {
    const current = this.getConfig();
    const next: UtilityModelConfig = {
      ...current,
      translationOverride: { ...current.translationOverride },
      features: { ...current.features },
      updatedAtMs: Date.now(),
    };

    if (patch.provider !== undefined) {
      if (!VALID_PROVIDERS.has(patch.provider)) {
        throw new UtilityConfigValidationError(`Unsupported utility provider: ${String(patch.provider)}`);
      }
      next.provider = patch.provider;
    }
    if (patch.model !== undefined) {
      next.model = String(patch.model).trim().slice(0, 128);
    }
    if (patch.baseUrl !== undefined) {
      next.baseUrl = this.normalizeBaseUrl(patch.baseUrl);
    }
    if (patch.apiKeyEnvVar !== undefined) {
      next.apiKeyEnvVar = this.validateEnvVarName(patch.apiKeyEnvVar, "apiKeyEnvVar");
    }
    if (patch.thinkingMode !== undefined) {
      if (!["off", "minimal", "auto"].includes(patch.thinkingMode)) {
        throw new UtilityConfigValidationError(`Unsupported thinkingMode: ${String(patch.thinkingMode)}`);
      }
      next.thinkingMode = patch.thinkingMode;
    }
    if (patch.timeoutMs !== undefined) {
      const ms = Number(patch.timeoutMs);
      if (!Number.isFinite(ms) || ms < 1000 || ms > 120_000) {
        throw new UtilityConfigValidationError("timeoutMs must be between 1000 and 120000.");
      }
      next.timeoutMs = Math.round(ms);
    }
    if (patch.translationOverride) {
      const ov = patch.translationOverride;
      if (ov.enabled !== undefined) next.translationOverride.enabled = Boolean(ov.enabled);
      if (ov.provider !== undefined) {
        if (!VALID_PROVIDERS.has(ov.provider)) {
          throw new UtilityConfigValidationError(`Unsupported translation provider: ${String(ov.provider)}`);
        }
        next.translationOverride.provider = ov.provider;
      }
      if (ov.model !== undefined) next.translationOverride.model = String(ov.model).trim().slice(0, 128);
      if (ov.baseUrl !== undefined) next.translationOverride.baseUrl = this.normalizeBaseUrl(ov.baseUrl);
      if (ov.apiKeyEnvVar !== undefined) {
        next.translationOverride.apiKeyEnvVar = this.validateEnvVarName(
          ov.apiKeyEnvVar,
          "translationOverride.apiKeyEnvVar"
        );
      }
    }
    if (patch.features) {
      for (const [k, v] of Object.entries(patch.features)) {
        if (k in next.features && typeof v === "boolean") {
          next.features[k as UtilityFeatureKey] = v;
        }
      }
    }

    this.hostStore.saveUtilityModelConfig(next);
    return this.getConfigView();
  }

  async testConnection(): Promise<UtilityModelTestResult> {
    const started = Date.now();
    const ep = this.resolveEndpoint(false);
    if (ep.provider === "local-fallback") {
      return {
        ok: true,
        source: "local-fallback",
        provider: ep.provider,
        model: ep.model || "deterministic-local-v1",
        latencyMs: Date.now() - started,
        fallbackReason: "provider_set_to_local_fallback",
        message: "Utility model is configured for deterministic local fallback (offline-ready).",
      };
    }
    if (!ep.apiKey) {
      return {
        ok: true,
        source: "local-fallback",
        provider: ep.provider,
        model: ep.model || "unconfigured",
        latencyMs: Date.now() - started,
        fallbackReason: `missing_env_${ep.apiKeyEnvVar}`,
        message: `Environment variable ${ep.apiKeyEnvVar} is not set; deterministic local fallback is active.`,
      };
    }

    const remote = await this.callRemoteText(ep, "Reply with exactly OK.", "ping", 16);
    if (remote.text !== null) {
      return {
        ok: true,
        source: "remote-model",
        provider: ep.provider,
        model: ep.model,
        latencyMs: Date.now() - started,
        fallbackReason: null,
        message: `Connected to ${ep.provider}/${ep.model}: ${remote.text.slice(0, 60)}`,
      };
    }
    return {
      ok: false,
      source: "local-fallback",
      provider: ep.provider,
      model: ep.model,
      latencyMs: Date.now() - started,
      fallbackReason: remote.error ?? "remote_unreachable",
      message: `Remote probe failed (${remote.error ?? "unknown"}); local fallback remains available.`,
    };
  }

  async generateTitle(req: UtilityTitleRequest): Promise<UtilityTitleResult> {
    this.assertFeatureEnabled("autoTitle");
    const started = Date.now();
    const maxLen = Math.min(Math.max(req.maxLength ?? 48, 12), 80);
    const ep = this.resolveEndpoint(false);

    const excerpt = req.messages
      .slice(0, 6)
      .map((m) => `${m.role === "user" ? "User" : "Sunny"}: ${m.content.slice(0, 500)}`)
      .join("\n");

    const sysPrompt = [
      "Generate a concise, descriptive conversation title in the SAME language as the user's message.",
      `Maximum length: ${maxLen} characters. Output ONLY the title text without surrounding quotes or markdown.`,
      req.customInstructions ? `Additional instructions: ${req.customInstructions.slice(0, 400)}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const remote = await this.tryRemote(ep, sysPrompt, excerpt, 64);
    if (remote.text) {
      const cleaned = stripWrappingQuotes(remote.text).slice(0, maxLen).trim();
      if (cleaned.length > 0) {
        return {
          title: cleaned,
          sessionId: req.sessionId,
          spaceId: req.spaceId,
          ...this.meta("remote-model", ep, started, null),
        };
      }
    }

    const fallbackTitle = buildFallbackTitle(req.messages, maxLen);
    return {
      title: fallbackTitle,
      sessionId: req.sessionId,
      spaceId: req.spaceId,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async optimizePrompt(req: UtilityPromptOptimizeRequest): Promise<UtilityPromptOptimizeResult> {
    this.assertFeatureEnabled("promptOptimize");
    const started = Date.now();
    const draft = req.draft.trim();
    if (!draft) {
      throw new UtilityConfigValidationError("draft must not be empty.");
    }
    const preservedTokens = extractSpecialTokens(draft);
    const ep = this.resolveEndpoint(false);

    const sysPrompt = [
      "You are a prompt optimizer for Maxmini / Sunny. Rewrite the user's draft prompt to be clearer, better structured, and easier to execute accurately while faithfully preserving original intent.",
      "Rules:",
      "- Output in the EXACT SAME language as the input.",
      "- Preserve ALL @references, /commands, file paths, URLs, code blocks, and identifiers VERBATIM.",
      "- Do NOT answer or execute the prompt; return ONLY the rewritten prompt.",
      req.mode ? `Target mode: ${req.mode}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const userContent = req.contextSummary
      ? `Context: ${req.contextSummary.slice(0, 600)}\n\nDraft:\n${draft}`
      : draft;

    const remote = await this.tryRemote(ep, sysPrompt, userContent, 1024);
    if (remote.text) {
      const ensured = ensurePreservedTokens(remote.text.trim(), preservedTokens);
      return {
        originalDraft: draft,
        optimizedPrompt: ensured,
        preservedTokens,
        ...this.meta("remote-model", ep, started, null),
      };
    }

    const optimized = buildFallbackOptimizedPrompt(draft, req.mode ?? "chat", preservedTokens);
    return {
      originalDraft: draft,
      optimizedPrompt: optimized,
      preservedTokens,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async generatePrompt(req: UtilityPromptGenerateRequest): Promise<UtilityPromptGenerateResult> {
    this.assertFeatureEnabled("promptGenerate");
    const started = Date.now();
    const goal = req.goal.trim();
    if (!goal) {
      throw new UtilityConfigValidationError("goal must not be empty.");
    }
    const kind = req.kind ?? "task";
    const ep = this.resolveEndpoint(false);

    const sysPrompt = [
      `You generate a ready-to-send, structured ${kind} prompt from a brief goal.`,
      "Output in the SAME language as the goal. Return ONLY the generated prompt with clear objective, constraints, and acceptance criteria.",
    ].join("\n");

    const userContent = [
      `Goal: ${goal}`,
      req.constraints?.length ? `Constraints: ${req.constraints.join("; ")}` : "",
      req.audience ? `Audience: ${req.audience}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const remote = await this.tryRemote(ep, sysPrompt, userContent, 1024);
    if (remote.text) {
      return {
        prompt: remote.text.trim(),
        kind,
        ...this.meta("remote-model", ep, started, null),
      };
    }

    const prompt = buildFallbackGeneratedPrompt(goal, kind, req.constraints ?? [], req.language);
    return {
      prompt,
      kind,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async generateSuggestions(req: UtilityQuickSuggestionsRequest): Promise<UtilityQuickSuggestionsResult> {
    this.assertFeatureEnabled("quickSuggestions");
    const started = Date.now();
    const maxSuggestions = Math.min(Math.max(req.maxSuggestions ?? 4, 1), 5);
    const ep = this.resolveEndpoint(false);

    const sysPrompt =
      'Extract 2-5 concise clickable quick-reply suggestions ONLY when the assistant response offers explicit choices. Return JSON: {"suggestions":[...]}. Return {"suggestions":[]} if no explicit options exist.';
    const remote = await this.tryRemote(ep, sysPrompt, req.assistantMessage.slice(0, 3000), 256);
    if (remote.text) {
      const parsed = tryParseSuggestionsJson(remote.text, maxSuggestions);
      if (parsed !== null) {
        return {
          suggestions: parsed,
          ...this.meta("remote-model", ep, started, null),
        };
      }
    }

    const suggestions = extractFallbackSuggestions(req.assistantMessage, maxSuggestions);
    return {
      suggestions,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async summarizeSession(req: UtilitySummarizeRequest): Promise<UtilitySummarizeResult> {
    this.assertFeatureEnabled("sessionSummary");
    const started = Date.now();
    const maxBullets = Math.min(Math.max(req.maxBullets ?? 4, 1), 8);
    const mode = req.mode ?? "progress";
    const ep = this.resolveEndpoint(false);

    const transcript = req.messages
      .slice(-24)
      .map((m) => `[${m.role}] ${m.content.slice(0, 600)}`)
      .join("\n");

    const sysPrompt = `Summarize this session for mode="${mode}". Output strict JSON: {"summary":"...","bullets":["..."],"suggestedNextSteps":["..."]}. Match the conversation language.`;
    const remote = await this.tryRemote(ep, sysPrompt, transcript, 512);
    if (remote.text) {
      const parsed = tryParseJsonObject<{ summary?: string; bullets?: string[]; suggestedNextSteps?: string[] }>(
        remote.text
      );
      if (parsed && typeof parsed.summary === "string" && parsed.summary.trim().length > 0) {
        const bullets = Array.isArray(parsed.bullets) ? parsed.bullets.map(String).slice(0, maxBullets) : [];
        const suggestedNextSteps = Array.isArray(parsed.suggestedNextSteps)
          ? parsed.suggestedNextSteps.map(String).slice(0, 3)
          : [];
        const originalChars = req.messages.reduce((sum, m) => sum + m.content.length, 0);
        const compactChars = parsed.summary.length + bullets.join(" ").length;
        return {
          summary: parsed.summary.trim(),
          bullets,
          suggestedNextSteps,
          estimatedTokensSaved: Math.max(0, Math.round((originalChars - compactChars) / 4)),
          ...this.meta("remote-model", ep, started, null),
        };
      }
    }

    const fallback = buildFallbackSummary(req.messages, maxBullets);
    return {
      ...fallback,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async polishDictation(req: UtilityDictationPolishRequest): Promise<UtilityDictationPolishResult> {
    this.assertFeatureEnabled("dictationPolish");
    const started = Date.now();
    const raw = req.transcript.trim();
    if (!raw) {
      throw new UtilityConfigValidationError("transcript must not be empty.");
    }
    const ep = this.resolveEndpoint(false);
    const sysPrompt =
      "Clean up voice dictation text into what the speaker intended: fix punctuation, remove filler stutters (um, uh, 嗯, 那个), keep meaning and technical terms intact. Output ONLY the cleaned text.";
    const remote = await this.tryRemote(ep, sysPrompt, raw.slice(0, 8000), 512);
    if (remote.text) {
      return {
        originalTranscript: raw,
        polishedText: remote.text.trim(),
        ...this.meta("remote-model", ep, started, null),
      };
    }

    const polishedText = buildFallbackDictationPolish(raw);
    return {
      originalTranscript: raw,
      polishedText,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async liveTranslate(req: UtilityLiveTranslateRequest): Promise<UtilityLiveTranslateResult> {
    this.assertFeatureEnabled("liveTranslate");
    const started = Date.now();
    const targetLanguage = req.targetLanguage.trim() || "zh-CN";
    const blocks = req.blocks.slice(0, 20);
    const ep = this.resolveEndpoint(true);

    if (blocks.length === 0) {
      return {
        targetLanguage,
        translations: [],
        ...this.meta("local-fallback", ep, started, "empty_blocks"),
      };
    }

    const sysPrompt = `Translate each markdown block into ${targetLanguage}. Preserve code blocks, URLs, and paths. Output strict JSON: {"translations":[...]}`;
    const remote = await this.tryRemote(ep, sysPrompt, JSON.stringify({ blocks }), 1500);
    if (remote.text) {
      const parsed = tryParseJsonObject<{ translations?: Array<string | null> }>(remote.text);
      if (parsed && Array.isArray(parsed.translations) && parsed.translations.length === blocks.length) {
        return {
          targetLanguage,
          translations: parsed.translations.map((x) => (typeof x === "string" ? x : null)),
          ...this.meta("remote-model", ep, started, null),
        };
      }
    }

    const fallbackTranslations = blocks.map((b) => `[${targetLanguage} · offline] ${b.trim()}`);
    return {
      targetLanguage,
      translations: fallbackTranslations,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async summarizeToolGroup(req: UtilityToolGroupSummaryRequest): Promise<UtilityToolGroupSummaryResult> {
    this.assertFeatureEnabled("toolGroupSummary");
    const started = Date.now();
    const ep = this.resolveEndpoint(false);
    const list = req.tools.slice(0, 20);

    const sysPrompt =
      "Summarize this group of tool calls into one ultra-concise human-readable status label (<= 48 chars). Output ONLY the label.";
    const remote = await this.tryRemote(ep, sysPrompt, JSON.stringify(list), 64);
    if (remote.text) {
      return {
        label: stripWrappingQuotes(remote.text).slice(0, 64),
        count: list.length,
        ...this.meta("remote-model", ep, started, null),
      };
    }

    const label = buildFallbackToolGroupLabel(list, req.language);
    return {
      label,
      count: list.length,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async generateGitCommit(req: UtilityGitCommitRequest): Promise<UtilityGitCommitResult> {
    this.assertFeatureEnabled("gitCommitAndSlug");
    const started = Date.now();
    const ep = this.resolveEndpoint(false);
    const lang = req.language ?? "en";
    const conventional = req.conventional ?? true;

    const sysPrompt = `Write a concise Git commit message in language=${lang}${conventional ? " using Conventional Commits (feat/fix/refactor/docs/chore)" : ""}. Return JSON: {"subject":"...","body":"..."}.`;
    const userContent = [
      req.files?.length ? `Changed files: ${req.files.slice(0, 30).join(", ")}` : "",
      `Diff summary:\n${req.diffSummary.slice(0, 4000)}`,
    ]
      .filter(Boolean)
      .join("\n");

    const remote = await this.tryRemote(ep, sysPrompt, userContent, 300);
    if (remote.text) {
      const parsed = tryParseJsonObject<{ subject?: string; body?: string }>(remote.text);
      if (parsed?.subject) {
        const subject = parsed.subject.trim().slice(0, 72);
        const body = (parsed.body ?? "").trim();
        return {
          subject,
          body,
          fullMessage: body ? `${subject}\n\n${body}` : subject,
          ...this.meta("remote-model", ep, started, null),
        };
      }
    }

    const fb = buildFallbackGitCommit(req.diffSummary, req.files ?? [], conventional);
    return {
      ...fb,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async generateSlugAndGoal(req: UtilitySlugRequest): Promise<UtilitySlugResult> {
    this.assertFeatureEnabled("gitCommitAndSlug");
    const started = Date.now();
    const text = req.text.trim();
    if (!text) {
      throw new UtilityConfigValidationError("text must not be empty.");
    }
    const prefix = (req.prefix ?? "feat").replace(/[^a-z0-9-]/gi, "").toLowerCase() || "feat";
    const ep = this.resolveEndpoint(false);

    const sysPrompt =
      'Produce a concise kebab-case git branch slug (ASCII lowercase letters/digits/hyphens, <= 36 chars) and a one-sentence goal. Return JSON: {"slug":"...","goal":"..."}.';
    const remote = await this.tryRemote(ep, sysPrompt, text.slice(0, 1000), 128);
    if (remote.text) {
      const parsed = tryParseJsonObject<{ slug?: string; goal?: string }>(remote.text);
      if (parsed?.slug) {
        const slug = sanitizeSlug(parsed.slug);
        return {
          slug,
          branchName: `${prefix}/${slug}`,
          goal: (parsed.goal ?? text).trim().slice(0, 140),
          ...this.meta("remote-model", ep, started, null),
        };
      }
    }

    const slug = sanitizeSlug(text);
    return {
      slug,
      branchName: `${prefix}/${slug}`,
      goal: text.replace(/\s+/g, " ").slice(0, 140),
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  async extractMemoryAndSkills(req: UtilityExtractRequest): Promise<UtilityExtractResult> {
    this.assertFeatureEnabled("memoryAndSkillExtract");
    const started = Date.now();
    const ep = this.resolveEndpoint(false);

    const bashRisk = req.bashCommand ? assessBashRiskLocally(req.bashCommand) : null;
    const transcript = req.messages
      .slice(-16)
      .map((m) => `[${m.role}] ${m.content.slice(0, 500)}`)
      .join("\n");

    const sysPrompt =
      'Extract durable working-state constraints/corrections as memories and repeatable workflows as skillCandidates. Return JSON: {"memories":[{"kind":"correction|constraint|open_question|context_gap","content":"..."}],"skillCandidates":[{"name":"...","trigger":"...","summary":"..."}]}.';
    const remote = await this.tryRemote(ep, sysPrompt, transcript, 512);
    if (remote.text) {
      const parsed = tryParseJsonObject<{
        memories?: Array<{ kind?: WorkingStateKind; content?: string }>;
        skillCandidates?: Array<{ name?: string; trigger?: string; summary?: string }>;
      }>(remote.text);
      if (parsed && (Array.isArray(parsed.memories) || Array.isArray(parsed.skillCandidates))) {
        return {
          memories: (parsed.memories ?? [])
            .filter((m) => typeof m.content === "string" && m.content.trim().length > 0)
            .slice(0, 6)
            .map((m) => ({
              kind: isWorkingStateKind(m.kind) ? m.kind : "constraint",
              content: m.content!.trim(),
            })),
          skillCandidates: (parsed.skillCandidates ?? [])
            .filter((s) => typeof s.name === "string" && typeof s.summary === "string")
            .slice(0, 3)
            .map((s) => ({
              name: sanitizeSlug(s.name!),
              trigger: (s.trigger ?? "manual").trim(),
              summary: s.summary!.trim(),
            })),
          bashRisk,
          ...this.meta("remote-model", ep, started, null),
        };
      }
    }

    const fb = extractFallbackMemoriesAndSkills(req.messages);
    return {
      memories: fb.memories,
      skillCandidates: fb.skillCandidates,
      bashRisk,
      ...this.meta("local-fallback", ep, started, remote.reason),
    };
  }

  private assertFeatureEnabled(feature: UtilityFeatureKey): void {
    const cfg = this.getConfig();
    if (!cfg.features[feature]) {
      throw new UtilityFeatureDisabledError(feature);
    }
  }

  private hasEnvSecret(envVarName: string): boolean {
    if (!ENV_VAR_NAME_REGEX.test(envVarName)) return false;
    const val = this.env[envVarName];
    return typeof val === "string" && val.trim().length > 0;
  }

  private validateEnvVarName(raw: string, field: string): string {
    const trimmed = String(raw).trim();
    if (!ENV_VAR_NAME_REGEX.test(trimmed)) {
      throw new UtilityConfigValidationError(
        `${field} must be an uppercase environment variable name (e.g. MAXMINI_UTILITY_API_KEY), never a raw API key.`
      );
    }
    return trimmed;
  }

  private normalizeBaseUrl(raw: string | null): string | null {
    if (raw === null) return null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new UtilityConfigValidationError("baseUrl must use http:// or https://.");
      }
      return parsed.toString().replace(/\/+$/, "");
    } catch (err) {
      if (err instanceof UtilityConfigValidationError) throw err;
      throw new UtilityConfigValidationError(`Invalid baseUrl: ${trimmed}`);
    }
  }

  private resolveEndpoint(forTranslation: boolean): ResolvedEndpoint {
    const cfg = this.getConfig();
    if (forTranslation && cfg.translationOverride.enabled && cfg.translationOverride.model.trim().length > 0) {
      const ov = cfg.translationOverride;
      const apiKey = this.hasEnvSecret(ov.apiKeyEnvVar) ? this.env[ov.apiKeyEnvVar]!.trim() : null;
      return {
        provider: ov.provider,
        model: ov.model,
        baseUrl: ov.baseUrl,
        apiKeyEnvVar: ov.apiKeyEnvVar,
        apiKey,
        timeoutMs: cfg.timeoutMs,
        thinkingMode: cfg.thinkingMode,
      };
    }
    const apiKey = this.hasEnvSecret(cfg.apiKeyEnvVar) ? this.env[cfg.apiKeyEnvVar]!.trim() : null;
    return {
      provider: cfg.provider,
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      apiKeyEnvVar: cfg.apiKeyEnvVar,
      apiKey,
      timeoutMs: cfg.timeoutMs,
      thinkingMode: cfg.thinkingMode,
    };
  }

  private meta(
    source: "remote-model" | "local-fallback",
    ep: ResolvedEndpoint,
    startedAtMs: number,
    fallbackReason: string | null
  ): UtilityMeta {
    return {
      source,
      provider: ep.provider,
      model: source === "remote-model" ? ep.model : ep.model || "deterministic-local-v1",
      latencyMs: Math.max(0, Date.now() - startedAtMs),
      fallbackReason,
    };
  }

  private async tryRemote(
    ep: ResolvedEndpoint,
    systemPrompt: string,
    userPrompt: string,
    maxTokens: number
  ): Promise<{ text: string | null; reason: string | null }> {
    if (ep.provider === "local-fallback") {
      return { text: null, reason: "provider_local_fallback" };
    }
    if (!ep.model.trim()) {
      return { text: null, reason: "missing_model_id" };
    }
    const keylessLocal = isLoopbackBaseUrl(ep.baseUrl);
    if (!ep.apiKey && !keylessLocal) {
      return { text: null, reason: `missing_env_${ep.apiKeyEnvVar}` };
    }
    const started = Date.now();
    const res = await this.callRemoteText(ep, systemPrompt, userPrompt, maxTokens);
    if (res.text) {
      const latencyMs = Math.max(0, Date.now() - started);
      const nowMs = Date.now();
      const d = new Date(nowMs);
      const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const inTok = res.inputTokens ?? Math.max(1, Math.ceil(Buffer.byteLength(systemPrompt + userPrompt, "utf8") / 3.6));
      const outTok = res.outputTokens ?? Math.max(1, Math.ceil(Buffer.byteLength(res.text, "utf8") / 3.6));
      try {
        this.hostStore.recordUsageEvent({
          eventId: `util_${nowMs}_${Math.random().toString(36).slice(2, 8)}`,
          tsMs: nowMs,
          dayKey,
          sessionId: "utility",
          spaceId: null,
          turnId: null,
          sourceKind: "utility",
          provider: ep.provider,
          model: ep.model,
          inputTokens: inTok,
          outputTokens: outTok,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          estimatedCostUsd: 0,
          contextFillTokens: 0,
          contextWindowLimit: 0,
          latencyMs,
          estimated: res.inputTokens === undefined,
        });
        this.onUsageRecorded?.("utility");
      } catch {
        // Non-fatal telemetry recording error
      }
    }
    return { text: res.text, reason: res.error };
  }

  private async callRemoteText(
    ep: ResolvedEndpoint,
    systemPrompt: string,
    userPrompt: string,
    maxTokens: number
  ): Promise<{ text: string | null; error: string | null; inputTokens?: number; outputTokens?: number }> {
    try {
      const signal = AbortSignal.timeout(ep.timeoutMs);
      if (ep.provider === "anthropic") {
        const base = ep.baseUrl ?? "https://api.anthropic.com/v1";
        const resp = await this.fetchImpl(`${base}/messages`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": ep.apiKey!,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: ep.model,
            max_tokens: maxTokens,
            system: systemPrompt,
            messages: [{ role: "user", content: userPrompt }],
          }),
          signal,
        });
        if (!resp.ok) return { text: null, error: `anthropic_http_${resp.status}` };
        const json = (await resp.json()) as { content?: Array<{ type?: string; text?: string }> };
        const text = json.content?.find((c) => c.type === "text")?.text?.trim() ?? null;
        return text ? { text, error: null } : { text: null, error: "empty_response" };
      }

      if (ep.provider === "google") {
        const base = ep.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
        const resp = await this.fetchImpl(
          `${base}/models/${encodeURIComponent(ep.model)}:generateContent?key=${encodeURIComponent(ep.apiKey!)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: [{ role: "user", parts: [{ text: userPrompt }] }],
              generationConfig: { maxOutputTokens: maxTokens, temperature: 0.2 },
            }),
            signal,
          }
        );
        if (!resp.ok) return { text: null, error: `google_http_${resp.status}` };
        const json = (await resp.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? null;
        return text ? { text, error: null } : { text: null, error: "empty_response" };
      }

      const base = ep.baseUrl ?? "https://api.openai.com/v1";
      const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
      const authHeader = ep.apiKey ? `Bearer ${ep.apiKey}` : isLoopbackBaseUrl(url) ? "Bearer magpie-local" : "";
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (authHeader) headers.authorization = authHeader;
      const resp = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: ep.model,
          max_tokens: maxTokens,
          temperature: 0.2,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
        signal,
      });
      if (!resp.ok) return { text: null, error: `openai_http_${resp.status}` };
      const json = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = json.choices?.[0]?.message?.content?.trim() ?? null;
      return text
        ? {
            text,
            error: null,
            inputTokens: json.usage?.prompt_tokens,
            outputTokens: json.usage?.completion_tokens,
          }
        : { text: null, error: "empty_response" };
    } catch (err) {
      return { text: null, error: err instanceof Error ? err.message : "network_error" };
    }
  }
}

function isChineseDominant(text: string): boolean {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return cjk >= 2 && cjk * 4 >= text.length;
}

function stripWrappingQuotes(s: string): string {
  return s
    .trim()
    .replace(/^["'“”「」『』《》`]+/, "")
    .replace(/["'“”「」『』《》`]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildFallbackTitle(messages: Array<{ role: "user" | "assistant"; content: string }>, maxLen: number): string {
  const firstUser =
    messages.find((m) => m.role === "user" && m.content.trim().length > 0)?.content ??
    messages[0]?.content ??
    "New Conversation";
  const cleaned = firstUser
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^(?:请帮我|帮我|麻烦|请问|please\s+|can\s+you\s+|could\s+you\s+)/i, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "New Conversation";
  const firstSentence = cleaned.split(/[。！？!?\n]/)[0]?.trim() || cleaned;
  if (firstSentence.length <= maxLen) return firstSentence;
  return `${firstSentence.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractSpecialTokens(draft: string): string[] {
  const matches = new Set<string>();
  const regexes = [
    /@\[[^\]]+\]\([^)]+\)/g,
    /(?:^|\s)(@[A-Za-z0-9_./-]+|\$[A-Za-z0-9_-]+|\/[a-z][a-z0-9_-]*)/g,
    /https?:\/\/[^\s)]+/g,
    /`[^`]+`/g,
  ];
  for (const re of regexes) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(draft)) !== null) {
      const tok = (m[1] ?? m[0]).trim();
      if (tok.length > 1) matches.add(tok);
    }
  }
  return [...matches];
}

function ensurePreservedTokens(rewritten: string, tokens: string[]): string {
  const missing = tokens.filter((t) => !rewritten.includes(t));
  if (missing.length === 0) return rewritten;
  return `${rewritten}\n\nReferences: ${missing.join(" ")}`;
}

function buildFallbackOptimizedPrompt(draft: string, mode: string, tokens: string[]): string {
  const zh = isChineseDominant(draft);
  const normalized = draft.replace(/\r\n/g, "\n").trim();
  const base = zh
    ? [
        `目标：${normalized}`,
        mode === "remote"
          ? "执行要求：先确认当前窗口与焦点状态，再逐步执行并回传结果。"
          : "执行要求：请先核对相关上下文与约束，给出清晰结论与可验证的结果，避免遗漏边界条件。",
        "输出格式：先给结论，再列出关键变更或步骤与验证结果。",
      ].join("\n")
    : [
        `Objective: ${normalized}`,
        mode === "remote"
          ? "Execution requirements: Verify target window focus and state first, then perform the action step-by-step and report the outcome."
          : "Execution requirements: Verify relevant context and constraints first, deliver an accurate solution covering edge cases, and keep changes minimal.",
        "Output format: Lead with the outcome, followed by key changes/steps and verification results.",
      ].join("\n");
  return ensurePreservedTokens(base, tokens);
}

function buildFallbackGeneratedPrompt(
  goal: string,
  kind: "task" | "code" | "research" | "image",
  constraints: string[],
  language?: string
): string {
  const zh = language ? language.toLowerCase().startsWith("zh") : isChineseDominant(goal);
  if (kind === "image") {
    return zh
      ? `主题：${goal}\n构图与光线：清晰主体、自然景深、干净背景层次。${constraints.length ? `\n限制条件：${constraints.join("；")}` : ""}`
      : `Subject: ${goal}\nComposition & lighting: clean focal subject, balanced lighting, crisp detail.${constraints.length ? `\nConstraints: ${constraints.join("; ")}` : ""}`;
  }
  const roleLabel =
    kind === "code"
      ? zh ? "软件工程实施任务" : "Software Engineering Task"
      : kind === "research"
        ? zh ? "深度调研与证据核查任务" : "Evidence-Backed Research Task"
        : zh ? "协同执行任务" : "Execution Task";

  if (zh) {
    return [
      `【${roleLabel}】`,
      `核心目标：${goal}`,
      constraints.length ? `约束条件：\n${constraints.map((c) => `- ${c}`).join("\n")}` : "约束条件：\n- 保持最小改动与可验证闭环",
      "验收标准：\n- 给出最终结论与关键产物路径\n- 说明实际执行的检查与结果",
    ].join("\n\n");
  }
  return [
    `[${roleLabel}]`,
    `Objective: ${goal}`,
    constraints.length
      ? `Constraints:\n${constraints.map((c) => `- ${c}`).join("\n")}`
      : "Constraints:\n- Keep changes focused, clean, and verifiable",
    "Acceptance Criteria:\n- Deliver verified results with clear paths/links\n- Report exact checks executed",
  ].join("\n\n");
}

function tryParseJsonObject<T>(raw: string): T | null {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function tryParseSuggestionsJson(raw: string, maxSuggestions: number): string[] | null {
  const parsed = tryParseJsonObject<{ suggestions?: unknown }>(raw);
  if (!parsed || !Array.isArray(parsed.suggestions)) return null;
  const cleaned = parsed.suggestions
    .filter((s): s is string => typeof s === "string")
    .map((s) => s.trim().slice(0, 80))
    .filter((s) => s.length > 0);
  return cleaned.length >= 2 ? cleaned.slice(0, maxSuggestions) : [];
}

function extractFallbackSuggestions(assistantMessage: string, maxSuggestions: number): string[] {
  const lines = assistantMessage.replace(/\r\n/g, "\n").split("\n");
  const enumerated: string[] = [];
  for (const line of lines) {
    const m = /^\s*(?:\d+[.)]|[-*•]|[A-D][.)])\s+(.+)$/.exec(line);
    if (m) {
      const label = m[1]!.replace(/\*\*/g, "").split(/[：:—-]/)[0]?.trim().slice(0, 60) ?? "";
      if (label.length >= 2) enumerated.push(label);
    }
  }
  if (enumerated.length >= 2) {
    return [...new Set(enumerated)].slice(0, maxSuggestions);
  }
  if (/\((?:yes\/no|y\/n|是\/否)\)/i.test(assistantMessage)) {
    return isChineseDominant(assistantMessage) ? ["是，继续执行", "暂不执行"] : ["Yes, proceed", "No, hold off"];
  }
  const orMatch = /(?:choose|prefer|use|选择|采用)\s+([^?？]{2,32})\s+(?:or|还是|或者)\s+([^?？]{2,32})[?？]/i.exec(assistantMessage);
  if (orMatch) {
    return [orMatch[1]!.trim(), orMatch[2]!.trim()].slice(0, maxSuggestions);
  }
  return [];
}

function buildFallbackSummary(
  messages: Array<{ role: "user" | "assistant"; content: string }>,
  maxBullets: number
): { summary: string; bullets: string[]; suggestedNextSteps: string[]; estimatedTokensSaved: number } {
  const nonEmpty = messages.filter((m) => m.content.trim().length > 0);
  const zh = isChineseDominant(nonEmpty.map((m) => m.content).join(" "));
  const bullets = nonEmpty.slice(-maxBullets).map((m) => {
    const who = m.role === "user" ? (zh ? "用户" : "User") : "Sunny";
    const snippet = m.content.replace(/\s+/g, " ").trim().slice(0, 96);
    return `${who}: ${snippet}`;
  });
  const latest = nonEmpty[nonEmpty.length - 1]?.content.replace(/\s+/g, " ").trim().slice(0, 120) ?? "";
  const summary = latest
    ? zh
      ? `共 ${nonEmpty.length} 条对话记录；最新进展：${latest}`
      : `${nonEmpty.length} messages summarized; latest: ${latest}`
    : zh
      ? "暂无可摘要的对话内容。"
      : "No conversation content to summarize.";
  const suggestedNextSteps = zh
    ? ["查看最新交付物并确认下一步", "继续补充细节或触发自动化检查"]
    : ["Review latest deliverables and confirm next step", "Provide follow-up constraints or run checks"];
  const originalChars = nonEmpty.reduce((acc, m) => acc + m.content.length, 0);
  const compactChars = summary.length + bullets.join(" ").length;
  return {
    summary,
    bullets,
    suggestedNextSteps,
    estimatedTokensSaved: Math.max(0, Math.round((originalChars - compactChars) / 4)),
  };
}

function buildFallbackDictationPolish(raw: string): string {
  let out = raw
    .replace(/\b(?:um+|uh+|er+|like,?)\b\s*/gi, "")
    .replace(/(?:嗯+|呃+|那个+|就是说)[，,、\s]*/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (out && !/[.!?。！？]$/.test(out)) {
    out += isChineseDominant(out) ? "。" : ".";
  }
  return out || raw;
}

function buildFallbackToolGroupLabel(
  tools: Array<{ name: string; target?: string; status?: string }>,
  language?: string
): string {
  const zh = language ? language.toLowerCase().startsWith("zh") : false;
  if (tools.length === 0) return zh ? "工具执行" : "Tool execution";
  const names = [...new Set(tools.map((t) => t.name))];
  if (tools.length === 1) {
    const t = tools[0]!;
    return t.target ? `${t.name} (${t.target.slice(0, 28)})` : t.name;
  }
  const head = names.slice(0, 2).join(", ");
  return zh ? `执行 ${tools.length} 项工具 (${head})` : `Ran ${tools.length} tools (${head})`;
}

function buildFallbackGitCommit(
  diffSummary: string,
  files: string[],
  conventional: boolean
): { subject: string; body: string; fullMessage: string } {
  const lower = `${diffSummary} ${files.join(" ")}`.toLowerCase();
  let type = "chore";
  if (/\bfix|bug|patch|error\b/.test(lower)) type = "fix";
  else if (/\bfeat|add|implement|utility|ios\b/.test(lower)) type = "feat";
  else if (/\bdoc|readme|inventory\b/.test(lower)) type = "docs";
  else if (/\btest|spec\b/.test(lower)) type = "test";
  else if (/\brefactor|clean\b/.test(lower)) type = "refactor";

  const scope = files.some((f) => f.startsWith("ios/"))
    ? "ios"
    : files.some((f) => f.includes("maxmini-host"))
      ? "host"
      : files.some((f) => f.startsWith("protocol/"))
        ? "protocol"
        : "";
  const headline = diffSummary.replace(/\s+/g, " ").trim().slice(0, 52) || "update workspace changes";
  const prefix = conventional ? (scope ? `${type}(${scope}): ` : `${type}: `) : "";
  const subject = `${prefix}${headline}`.slice(0, 72);
  const body = files.length > 0 ? `Files:\n${files.slice(0, 12).map((f) => `- ${f}`).join("\n")}` : "";
  return { subject, body, fullMessage: body ? `${subject}\n\n${body}` : subject };
}

function sanitizeSlug(input: string): string {
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return ascii || "task-worktree";
}

function isWorkingStateKind(k: unknown): k is WorkingStateKind {
  return k === "correction" || k === "constraint" || k === "open_question" || k === "context_gap";
}

function assessBashRiskLocally(cmd: string): { level: "low" | "medium" | "high"; reason: string } {
  const c = cmd.trim();
  if (/\b(rm\s+-rf|del\s+\/f|format\s+|mkfs|dd\s+if=|shutdown|reboot|git\s+push\s+--force|git\s+reset\s+--hard)\b/i.test(c)) {
    return { level: "high", reason: "Destructive or history-rewriting shell operation detected." };
  }
  if (/\b(git\s+push|npm\s+publish|docker\s+rm|kill\s+-9|chmod|chown|curl\s+.*\|\s*sh)\b/i.test(c)) {
    return { level: "medium", reason: "State-mutating or network-piped command requires review." };
  }
  return { level: "low", reason: "Read-only or standard local workspace command." };
}

function extractFallbackMemoriesAndSkills(messages: Array<{ role: "user" | "assistant"; content: string }>): {
  memories: Array<{ kind: WorkingStateKind; content: string }>;
  skillCandidates: Array<{ name: string; trigger: string; summary: string }>;
} {
  const memories: Array<{ kind: WorkingStateKind; content: string }> = [];
  for (const m of messages) {
    const text = m.content.trim();
    if (/(?:以后|记住|约定|必须|严禁|always|never|must|prefer)/i.test(text)) {
      memories.push({
        kind: /(?:不要|改回|修正|instead|actually)/i.test(text) ? "correction" : "constraint",
        content: text.replace(/\s+/g, " ").slice(0, 140),
      });
    }
  }
  const skillCandidates =
    messages.length >= 4
      ? [
          {
            name: "maxmini-repeatable-workflow",
            trigger: "When repeating this multi-step task",
            summary: messages[0]!.content.replace(/\s+/g, " ").slice(0, 100),
          },
        ]
      : [];
  return { memories: memories.slice(0, 5), skillCandidates };
}
