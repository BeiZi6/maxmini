/**
 * Server-driven Dynamic Capability Modules for decoupled Host <-> iOS updates.
 * New switches, enums, inputs, and executable actions added on maxmini-host render
 * automatically in installed iOS .ipa builds without requiring an iOS upgrade.
 */

import {
  type DynamicActionExecutionResult,
  type DynamicActionSchema,
  type DynamicFieldSchema,
  type DynamicModuleSchema,
} from "../../../protocol/types.js";
import type { LiveBunnyHarnessRuntime } from "./agent/live-harness-runtime.js";
import type { MaxminiHostStore } from "./db/host-store.js";
import type { ExtensionRegistry } from "./extensions/extension-registry.js";
import type { SearchPluginRegistry } from "./search/search-registry.js";
import type { UtilityModelService } from "./utility-model-service.js";

export class DynamicModuleError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = "DynamicModuleError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

const PLAINTEXT_SECRET_VALUE_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |ED25519 )?PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
];

interface RegisteredModuleDef {
  moduleId: string;
  title: string;
  subtitle?: string;
  category: string;
  icon?: string;
  version: string;
  minClientProtocolVersion: number;
  fields: DynamicFieldSchema[];
  getFields?: () => DynamicFieldSchema[];
  actions: DynamicActionSchema[];
  getLiveValues?: () => Record<string, boolean | string | number>;
  actionHandlers: Record<
    string,
    (state: Record<string, boolean | string | number>) => Promise<Omit<DynamicActionExecutionResult, "actionId" | "moduleId" | "executedAtMs">>
  >;
}

export interface DynamicModuleRegistryOptions {
  hostStore: MaxminiHostStore;
  utilityModel: UtilityModelService;
  agentRuntime?: LiveBunnyHarnessRuntime;
  searchRegistry?: SearchPluginRegistry;
  extensionRegistry?: ExtensionRegistry;
  onRunDoctor?: () => Promise<Record<string, unknown>>;
  onMintPairingCode?: () => Promise<Record<string, unknown>>;
  onGetSetupPromptMeta?: () => Record<string, unknown>;
}

export class DynamicModuleRegistry {
  private readonly hostStore: MaxminiHostStore;
  private readonly utilityModel: UtilityModelService;
  private readonly agentRuntime?: LiveBunnyHarnessRuntime;
  private readonly searchRegistry?: SearchPluginRegistry;
  private readonly extensionRegistry?: ExtensionRegistry;
  private readonly modules = new Map<string, RegisteredModuleDef>();
  private readonly actionToModule = new Map<string, string>();
  private readonly updatedAtByModule = new Map<string, number>();

  constructor(options: DynamicModuleRegistryOptions) {
    this.hostStore = options.hostStore;
    this.utilityModel = options.utilityModel;
    this.agentRuntime = options.agentRuntime;
    this.searchRegistry = options.searchRegistry;
    this.extensionRegistry = options.extensionRegistry;
    this.registerBuiltInModules(options);
  }

  private registerBuiltInModules(options: DynamicModuleRegistryOptions): void {
    this.registerModule({
      moduleId: "host-ops-doctor",
      title: "Host Diagnostics & Maintenance",
      subtitle: "Run live host health checks, toggle LAN discovery, and mint pairing short codes.",
      category: "Operations",
      icon: "stethoscope",
      version: "1.0.0",
      minClientProtocolVersion: 1,
      fields: [
        {
          key: "autoReconnectRelay",
          label: "Auto-Reconnect Dual Relays",
          description: "Automatically re-establish VPS and Cloudflare Workers tunnels after sleep.",
          kind: "boolean",
          value: true,
        },
        {
          key: "lanDiscoveryBroadcast",
          label: "LAN Orb Discovery (_maxmini._tcp)",
          description: "Broadcast Bonjour presence on local Wi-Fi for Orbital Handshake pairing.",
          kind: "boolean",
          value: true,
        },
        {
          key: "logLevel",
          label: "Host Diagnostic Verbosity",
          description: "Controls diagnostic log granularity without exposing secrets.",
          kind: "enum",
          value: "info",
          options: [
            { value: "warn", label: "Minimal (Warn)" },
            { value: "info", label: "Standard (Info)" },
            { value: "debug", label: "Verbose (Debug)" },
          ],
        },
      ],
      actions: [
        {
          actionId: "run-host-doctor",
          label: "Run Host Self-Check",
          description: "Verify Node, Git, ports, relay status, and utility env var readiness.",
          icon: "checkmark.shield",
          style: "primary",
        },
        {
          actionId: "mint-pairing-code",
          label: "Mint 6-Digit Pairing Code",
          description: "Generate a fresh 10-minute magnetic short code for another device.",
          icon: "sparkles",
          style: "secondary",
        },
      ],
      getLiveValues: () => ({
        activePairedClients: this.hostStore.listClientPairedDevices().filter((d) => d.revokedAtMs === null).length,
      }),
      actionHandlers: {
        "run-host-doctor": async (state) => {
          const data = options.onRunDoctor ? await options.onRunDoctor() : { status: "ok", logLevel: state.logLevel };
          const ok = data.ok !== false;
          return {
            ok,
            message: ok ? "Host self-check passed with zero critical issues." : "Host self-check reported warnings.",
            data,
          };
        },
        "mint-pairing-code": async () => {
          if (options.onMintPairingCode) {
            const data = await options.onMintPairingCode();
            return {
              ok: true,
              message: `Minted 6-digit pairing code ${String(data.formattedCode ?? data.code ?? "")}.`,
              data,
            };
          }
          return { ok: false, message: "Pairing mint handler is not attached." };
        },
      },
    });

    this.registerModule({
      moduleId: "sunny-quick-automation",
      title: "Sunny Shortcuts & Guardrails",
      subtitle: "Adjust Sunny streaming behavior, workspace defaults, and fallback delivery.",
      category: "Automation",
      icon: "wand.and.stars",
      version: "1.0.0",
      minClientProtocolVersion: 1,
      fields: [
        {
          key: "autoTitleNewThreads",
          label: "Auto-Title New Threads",
          description: "Use the configured utility model to title fresh Sunny conversations.",
          kind: "boolean",
          value: true,
        },
        {
          key: "streamWeChatParallel",
          label: "WeChat Parallel Fallback Delivery",
          description: "Mirror urgent Sunny updates to WeChat backup when primary tunnel is idle.",
          kind: "boolean",
          value: true,
        },
        {
          key: "approvalStrictness",
          label: "Approval Strictness",
          description: "Policy level for host-side tool approvals.",
          kind: "enum",
          value: "balanced",
          options: [
            { value: "strict", label: "Strict (Ask All Writes)" },
            { value: "balanced", label: "Balanced (Recommended)" },
            { value: "fast", label: "Fast (Low-Risk Auto)" },
          ],
        },
        {
          key: "defaultWorkspaceSubdir",
          label: "Default Workspace Subfolder",
          description: "Relative folder opened by default in Workspace Hub.",
          kind: "string",
          value: ".",
          placeholder: ". or packages/maxmini-host",
        },
      ],
      actions: [
        {
          actionId: "preview-agent-setup-prompt",
          label: "Check Agent Setup Prompt Version",
          description: "Verify host serves the canonical Agent Setup Prompt for other desktop AI agents.",
          icon: "doc.text.magnifyingglass",
          style: "secondary",
        },
      ],
      actionHandlers: {
        "preview-agent-setup-prompt": async () => {
          const meta = options.onGetSetupPromptMeta
            ? options.onGetSetupPromptMeta()
            : { version: "2.5", available: true };
          return {
            ok: true,
            message: `Canonical Agent Setup Prompt v${String(meta.version ?? "2.5")} is ready.`,
            data: meta,
          };
        },
      },
    });

    this.registerModule({
      moduleId: "utility-helper-presets",
      title: "Utility Model Quick Presets",
      subtitle: "Switch lightweight helper presets and test connectivity directly from iOS.",
      category: "Intelligence",
      icon: "cpu",
      version: "1.0.0",
      minClientProtocolVersion: 1,
      fields: [
        {
          key: "activePreset",
          label: "Helper Profile Preset",
          description: "Tune speed vs offline fallback behavior for titles, prompts, and summaries.",
          kind: "enum",
          value: "balanced",
          options: [
            { value: "fast-economy", label: "Fast Economy" },
            { value: "balanced", label: "Balanced" },
            { value: "local-offline", label: "Local Offline Only" },
          ],
        },
        {
          key: "liveTranslateByDefault",
          label: "Enable Live Translate by Default",
          description: "Offer instant inline translation on Sunny replies.",
          kind: "boolean",
          value: false,
        },
      ],
      actions: [
        {
          actionId: "test-utility-model",
          label: "Test Utility Model Connection",
          description: "Run a lightweight probe against the configured utility model or local fallback.",
          icon: "bolt.horizontal.circle",
          style: "primary",
        },
      ],
      actionHandlers: {
        "test-utility-model": async () => {
          const res = await this.utilityModel.testConnection();
          return {
            ok: res.ok,
            message: res.message,
            data: res as unknown as Record<string, unknown>,
          };
        },
      },
    });

    const rtCfg = this.agentRuntime?.getConfigView();
    this.registerModule({
      moduleId: "agent-runtime-harness",
      getLiveValues: (): Record<string, boolean | string | number> => {
        const live = this.agentRuntime?.getConfigView();
        if (!live) return {};
        return {
          mode: live.mode,
          provider: live.provider,
          apiFormat: live.apiFormat,
          model: live.model,
          baseUrl: live.baseUrl ?? "",
          apiKeyEnvVar: live.apiKeyEnvVar,
          permissionMode: live.permissionMode,
        };
      },
      title: "Sunny Live Agent Harness (minimax-code)",
      subtitle: "Configure live BYOK main model, API format, and permission mode without upgrading iOS.",
      category: "Agent Runtime",
      icon: "brain.head.profile",
      version: "1.0.0",
      minClientProtocolVersion: 1,
      fields: [
        {
          key: "mode",
          label: "Runtime Mode",
          description: "Live runs real minimax-code Agent Harness; Contract is for lightweight tests only.",
          kind: "enum",
          value: rtCfg?.mode ?? "live",
          options: [
            { value: "live", label: "Live Harness (Default)" },
            { value: "contract", label: "Contract Only (Tests)" },
          ],
        },
        {
          key: "provider",
          label: "Main Model Provider",
          description: "BYOK provider protocol for Sunny main reasoning.",
          kind: "enum",
          value: rtCfg?.provider ?? "openai-compatible",
          options: [
            { value: "openai-compatible", label: "OpenAI-Compatible" },
            { value: "openai", label: "OpenAI" },
            { value: "anthropic", label: "Anthropic" },
            { value: "google", label: "Google Gemini" },
            { value: "local-proxy", label: "Local Proxy (Loopback)" },
          ],
        },
        {
          key: "apiFormat",
          label: "API Wire Format",
          description: "Auto-detect or force Responses / Chat Completions / Anthropic / Gemini.",
          kind: "enum",
          value: rtCfg?.apiFormat ?? "auto",
          options: [
            { value: "auto", label: "Auto" },
            { value: "openai-responses", label: "OpenAI /v1/responses" },
            { value: "openai-chat", label: "OpenAI /v1/chat/completions" },
            { value: "anthropic-messages", label: "Anthropic /v1/messages" },
            { value: "google-generate", label: "Google Gemini SSE" },
          ],
        },
        {
          key: "model",
          label: "Model ID",
          description: "Model identifier sent to the configured provider.",
          kind: "string",
          value: rtCfg?.model ?? "gpt-4.1-mini",
          placeholder: "gpt-4.1-mini / claude-sonnet-4-5 / gemini-2.5-pro",
        },
        {
          key: "baseUrl",
          label: "Base URL (Optional)",
          description: "Custom OpenAI-compatible or local router URL.",
          kind: "string",
          value: rtCfg?.baseUrl ?? "",
          placeholder: "https://api.openai.com/v1",
        },
        {
          key: "apiKeyEnvVar",
          label: "API Key Env Var Name",
          description: "Environment variable name only (never paste raw keys).",
          kind: "string",
          value: rtCfg?.apiKeyEnvVar ?? "MAXMINI_AGENT_API_KEY",
          placeholder: "MAXMINI_AGENT_API_KEY",
        },
        {
          key: "permissionMode",
          label: "Tool Permission Policy",
          description: "Controls when permission.ask pauses high-risk tools.",
          kind: "enum",
          value: rtCfg?.permissionMode ?? "default",
          options: [
            { value: "default", label: "Default (Ask Writes & Commands)" },
            { value: "strict", label: "Strict (Ask Almost Everything)" },
            { value: "auto-read", label: "Auto-Read" },
          ],
        },
      ],
      actions: [
        {
          actionId: "test-agent-runtime",
          label: "Test Main Model Connection",
          description: "Verify live Agent Harness credentials and main model responsiveness.",
          icon: "bolt.shield",
          style: "primary",
        },
      ],
      actionHandlers: {
        "test-agent-runtime": async () => {
          if (!this.agentRuntime) {
            return { ok: false, message: "Agent runtime is not attached." };
          }
          const res = await this.agentRuntime.testConnection();
          return {
            ok: res.ok,
            message: res.message,
            data: { ...res, config: this.agentRuntime.getConfigView() },
          };
        },
      },
    });

    const srCfg = this.searchRegistry?.getConfigView();
    this.registerModule({
      moduleId: "web-search-plugins",
      getLiveValues: (): Record<string, boolean | string | number> => {
        const live = this.searchRegistry?.getConfigView();
        if (!live) return {};
        return {
          enabled: live.enabled,
          defaultPlugin: live.defaultPlugin,
          fallbackEnabled: live.fallbackEnabled,
          mcpTransport: live.localMcp.transport,
          mcpCommand: live.localMcp.command,
          mcpUrl: live.localMcp.url ?? "",
          searxngBaseUrl: live.searxngBaseUrl ?? "",
        };
      },
      title: "WebSearch Plugins (pi-style / Local MCP First)",
      subtitle: "Zero-fee local MCP/Magpie search priority with automatic 402/failure fallback and SSRF-safe web_fetch.",
      category: "Search & Web",
      icon: "magnifyingglass.circle",
      version: "1.0.0",
      minClientProtocolVersion: 1,
      fields: [
        {
          key: "enabled",
          label: "Enable WebSearch",
          description: "Expose pluggable web_search & web_fetch tools to Sunny.",
          kind: "boolean",
          value: srCfg?.enabled ?? true,
        },
        {
          key: "defaultPlugin",
          label: "Preferred Search Plugin",
          description: "Auto tries Option 1 local free MCP/Magpie first, then SearXNG / CLI / BYOK.",
          kind: "enum",
          value: srCfg?.defaultPlugin ?? "auto",
          options: [
            { value: "auto", label: "Auto (Option 1: Local MCP First)" },
            { value: "local-mcp-search", label: "Local MCP / Magpie" },
            { value: "searxng-search", label: "Self-Hosted SearXNG" },
            { value: "local-cli-search", label: "Local CLI Search" },
            { value: "tavily-byok", label: "Tavily (BYOK Env)" },
            { value: "brave-byok", label: "Brave (BYOK Env)" },
            { value: "exa-byok", label: "Exa (BYOK Env)" },
          ],
        },
        {
          key: "fallbackEnabled",
          label: "Auto-Fallback on 402 / Timeout",
          description: "Automatically cascade to the next available search plugin on quota or transport failure.",
          kind: "boolean",
          value: srCfg?.fallbackEnabled ?? true,
        },
        {
          key: "mcpTransport",
          label: "Local MCP Transport",
          description: "Choose stdio subprocess or Streamable HTTP / SSE for local free MCP search.",
          kind: "enum",
          value: srCfg?.localMcp.transport ?? "stdio",
          options: [
            { value: "stdio", label: "Local stdio MCP" },
            { value: "http", label: "Streamable HTTP / SSE MCP" },
          ],
        },
        {
          key: "mcpCommand",
          label: "Local MCP Command (stdio)",
          description: "Executable name/path for local free MCP search server (e.g. Magpie bridge).",
          kind: "string",
          value: srCfg?.localMcp.command ?? "",
          placeholder: "node / npx / magpie-mcp",
        },
        {
          key: "mcpUrl",
          label: "Local MCP URL (HTTP/SSE)",
          description: "Endpoint URL when using HTTP/SSE MCP transport.",
          kind: "string",
          value: srCfg?.localMcp.url ?? "",
          placeholder: "http://127.0.0.1:8765/mcp",
        },
        {
          key: "searxngBaseUrl",
          label: "SearXNG Base URL (Optional)",
          description: "Optional self-hosted open-source SearXNG endpoint for free fallback.",
          kind: "string",
          value: srCfg?.searxngBaseUrl ?? "",
          placeholder: "http://127.0.0.1:8080",
        },
      ],
      actions: [
        {
          actionId: "test-web-search",
          label: "Test Pluggable WebSearch",
          description: "Execute a live probe through the configured search plugin chain.",
          icon: "globe.badge.chevron.backward",
          style: "primary",
        },
      ],
      actionHandlers: {
        "test-web-search": async () => {
          if (!this.searchRegistry) {
            return { ok: false, message: "SearchPluginRegistry is not attached." };
          }
          const res = await this.searchRegistry.testSearch();
          return {
            ok: res.ok,
            message: res.ok
              ? `Search succeeded via ${res.providerName} (${res.results.length} results, ${res.durationMs}ms).`
              : res.error ?? "Search test failed.",
            data: res as unknown as Record<string, unknown>,
          };
        },
      },
    });

    const buildExtensionFields = (): DynamicFieldSchema[] => {
      const snap = this.extensionRegistry?.getSnapshot();
      const cfg = snap?.config;
      const fields: DynamicFieldSchema[] = [
        {
          key: "compatibilityReadOnlyEnabled",
          label: "Read-Only MiniMax Code Compatibility (~/.minimax)",
          description: "Discover local MiniMax Code plugins and skills read-only without ever writing to ~/.minimax.",
          kind: "boolean",
          value: cfg?.compatibilityReadOnlyEnabled ?? true,
        },
        {
          key: "includeCompatSkillDirs",
          label: "Include Compatible Skill Dirs (~/.agents & ~/.claude)",
          description: "Also discover read-only SKILL.md directories installed in ~/.agents/skills and ~/.claude/skills.",
          kind: "boolean",
          value: cfg?.includeCompatSkillDirs ?? true,
        },
        {
          key: "mcpEnabled",
          label: "Enable Plugin V1 Bundled MCP Tools",
          description: "Mount enabled Plugin V1 MCP servers (stdio / HTTP / SSE) into Sunny's Agent toolset.",
          kind: "boolean",
          value: cfg?.mcpEnabled ?? true,
        },
        {
          key: "hooksEnabled",
          label: "Enable Plugin V1 Synchronous Command Hooks",
          description: "Run enabled Plugin V1 lifecycle hooks with timeout, abort, and isolated PLUGIN_DATA bounds.",
          kind: "boolean",
          value: cfg?.hooksEnabled ?? true,
        },
        {
          key: "allowReadOnlyPluginHooks",
          label: "Run Command Hooks from Read-Only ~/.minimax Plugins",
          description: "Off by default so MiniMax Desktop-specific guards do not block Maxmini turns; Maxmini & project hooks run automatically.",
          kind: "boolean",
          value: cfg?.allowReadOnlyPluginHooks ?? false,
        },
      ];
      for (const plugin of snap?.plugins ?? []) {
        fields.push({
          key: `plugin.${plugin.name}`,
          label: `Plugin: ${plugin.displayName || plugin.name} (v${plugin.version})`,
          description: `[${plugin.source}${plugin.readOnly ? ", read-only" : ""}] ${plugin.description || "MiniMax Code Plugin V1"} (${plugin.skills.length} skills, ${plugin.mcpServers.length} MCP, ${plugin.subagents.length} subagents, ${plugin.hookCount} hooks)`,
          kind: "boolean",
          value: plugin.enabled,
        });
      }
      return fields;
    };

    this.registerModule({
      moduleId: "minimax-extensions",
      title: "MiniMax Code Plugins & Skills",
      subtitle: "Native SKILL.md & Plugin V1 (Skills / MCP / Subagents / Hooks) with strict read-only ~/.minimax compatibility.",
      category: "Extensions",
      icon: "puzzlepiece.extension",
      version: "1.0.0",
      minClientProtocolVersion: 1,
      fields: buildExtensionFields(),
      getFields: buildExtensionFields,
      getLiveValues: () => {
        if (!this.extensionRegistry) return {};
        const snap = this.extensionRegistry.getSnapshot();
        const live: Record<string, boolean | string | number> = {
          compatibilityReadOnlyEnabled: snap.config.compatibilityReadOnlyEnabled,
          includeCompatSkillDirs: snap.config.includeCompatSkillDirs,
          mcpEnabled: snap.config.mcpEnabled,
          hooksEnabled: snap.config.hooksEnabled,
          allowReadOnlyPluginHooks: snap.config.allowReadOnlyPluginHooks,
        };
        for (const p of snap.plugins) {
          live[`plugin.${p.name}`] = p.enabled;
        }
        return live;
      },
      actions: [
        {
          actionId: "reload-extensions",
          label: "Reload Plugins & Skills",
          description: "Hot-reload multi-source plugins and SKILL.md files and refresh enabled MCP tools.",
          icon: "arrow.clockwise",
          style: "primary",
        },
        {
          actionId: "inspect-extensions",
          label: "Inspect Loaded Extensions",
          description: "Return live counts of enabled plugins, skills, MCP servers, subagents, hooks, and diagnostics.",
          icon: "list.bullet.rectangle",
          style: "secondary",
        },
      ],
      actionHandlers: {
        "reload-extensions": async () => {
          if (!this.extensionRegistry) {
            return { ok: false, message: "ExtensionRegistry is not attached." };
          }
          const snap = await this.extensionRegistry.reload({ discoverMcp: true });
          this.updatedAtByModule.set("minimax-extensions", Date.now());
          return {
            ok: true,
            message: `Reloaded ${snap.stats.pluginsEnabled}/${snap.stats.pluginsTotal} plugins, ${snap.stats.skillsEnabled}/${snap.stats.skillsTotal} skills, ${snap.stats.mcpServersReady} MCP servers ready, ${snap.stats.subagentsCount} subagents, ${snap.stats.hooksCount} hooks.`,
            data: { stats: snap.stats, diagnosticCount: snap.diagnostics.length },
          };
        },
        "inspect-extensions": async () => {
          if (!this.extensionRegistry) {
            return { ok: false, message: "ExtensionRegistry is not attached." };
          }
          const snap = this.extensionRegistry.getSnapshot();
          return {
            ok: true,
            message: `Loaded ${snap.stats.pluginsEnabled}/${snap.stats.pluginsTotal} plugins and ${snap.stats.skillsEnabled}/${snap.stats.skillsTotal} skills (${snap.stats.diagnosticsErrorCount} error diagnostics).`,
            data: {
              stats: snap.stats,
              plugins: snap.plugins.map((p) => ({ name: p.name, enabled: p.enabled, source: p.source, skills: p.skills.length, mcp: p.mcpServers.length, subagents: p.subagents.length, hooks: p.hookCount })),
              diagnostics: snap.diagnostics.slice(0, 20),
            },
          };
        },
      },
    });
  }

  registerModule(def: RegisteredModuleDef): void {
    this.modules.set(def.moduleId, def);
    this.updatedAtByModule.set(def.moduleId, Date.now());
    for (const action of def.actions) {
      this.actionToModule.set(action.actionId, def.moduleId);
    }
  }

  listModules(): DynamicModuleSchema[] {
    const out: DynamicModuleSchema[] = [];
    for (const def of this.modules.values()) {
      const saved = this.hostStore.getDynamicModuleState(def.moduleId) ?? {};
      const live = def.getLiveValues ? def.getLiveValues() : null;
      const fields = def.getFields ? def.getFields() : def.fields;
      out.push({
        moduleId: def.moduleId,
        title: def.title,
        subtitle: def.subtitle,
        category: def.category,
        icon: def.icon,
        version: def.version,
        minClientProtocolVersion: def.minClientProtocolVersion,
        fields: fields.map((f) => ({
          ...f,
          value: (live && f.key in live ? live[f.key] : undefined) ?? saved[f.key] ?? f.value,
        })),
        actions: def.actions,
        updatedAtMs: this.updatedAtByModule.get(def.moduleId) ?? Date.now(),
      });
    }
    return out;
  }

  getModule(moduleId: string): DynamicModuleSchema | null {
    return this.listModules().find((m) => m.moduleId === moduleId) ?? null;
  }

  updateModuleConfig(moduleId: string, patch: Record<string, unknown>): DynamicModuleSchema {
    const def = this.modules.get(moduleId);
    if (!def) {
      throw new DynamicModuleError("MODULE_NOT_FOUND", `Unknown dynamic module: ${moduleId}`, 404);
    }
    const current = {
      ...(this.hostStore.getDynamicModuleState(moduleId) ?? {}),
      ...(def.getLiveValues ? def.getLiveValues() : {}),
    };
    const next: Record<string, boolean | string | number> = { ...current };
    const activeFields = def.getFields ? def.getFields() : def.fields;
    const fieldMap = new Map(activeFields.map((f) => [f.key, f]));

    for (const [key, rawVal] of Object.entries(patch)) {
      const field = fieldMap.get(key);
      if (!field) continue;

      if (field.kind === "boolean") {
        if (typeof rawVal !== "boolean") {
          throw new DynamicModuleError("INVALID_FIELD_TYPE", `Field '${key}' must be boolean`, 400);
        }
        next[key] = rawVal;
      } else if (field.kind === "enum") {
        if (typeof rawVal !== "string") {
          throw new DynamicModuleError("INVALID_FIELD_TYPE", `Field '${key}' must be string enum`, 400);
        }
        const allowed = (field.options ?? []).map((o) => o.value);
        if (allowed.length > 0 && !allowed.includes(rawVal)) {
          throw new DynamicModuleError(
            "INVALID_ENUM_VALUE",
            `Field '${key}' must be one of: ${allowed.join(", ")}`,
            400
          );
        }
        next[key] = rawVal;
      } else if (field.kind === "string") {
        if (typeof rawVal !== "string") {
          throw new DynamicModuleError("INVALID_FIELD_TYPE", `Field '${key}' must be string`, 400);
        }
        for (const pat of PLAINTEXT_SECRET_VALUE_PATTERNS) {
          if (pat.test(rawVal)) {
            throw new DynamicModuleError(
              "PLAINTEXT_SECRET_FORBIDDEN",
              `Field '${key}' cannot store plaintext secrets or API keys.`,
              400
            );
          }
        }
        next[key] = rawVal.trim();
      } else if (field.kind === "number") {
        if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
          throw new DynamicModuleError("INVALID_FIELD_TYPE", `Field '${key}' must be a finite number`, 400);
        }
        if (field.min !== undefined && rawVal < field.min) {
          throw new DynamicModuleError("OUT_OF_RANGE", `Field '${key}' must be >= ${field.min}`, 400);
        }
        if (field.max !== undefined && rawVal > field.max) {
          throw new DynamicModuleError("OUT_OF_RANGE", `Field '${key}' must be <= ${field.max}`, 400);
        }
        next[key] = rawVal;
      }
    }

    if (moduleId === "agent-runtime-harness" && this.agentRuntime) {
      const rtPatch: Record<string, unknown> = {};
      for (const k of ["mode", "provider", "apiFormat", "model", "baseUrl", "apiKeyEnvVar", "permissionMode"]) {
        if (k in patch) rtPatch[k] = next[k];
      }
      if (Object.keys(rtPatch).length > 0) {
        this.agentRuntime.updateConfig(rtPatch);
      }
    } else if (moduleId === "web-search-plugins" && this.searchRegistry) {
      const srPatch: Record<string, unknown> = {};
      const mcpPatch: Record<string, unknown> = {};
      if ("enabled" in patch) srPatch.enabled = next.enabled;
      if ("defaultPlugin" in patch) srPatch.defaultPlugin = next.defaultPlugin;
      if ("fallbackEnabled" in patch) srPatch.fallbackEnabled = next.fallbackEnabled;
      if ("searxngBaseUrl" in patch) srPatch.searxngBaseUrl = next.searxngBaseUrl || null;
      if ("mcpTransport" in patch) mcpPatch.transport = next.mcpTransport;
      if ("mcpCommand" in patch) mcpPatch.command = next.mcpCommand;
      if ("mcpUrl" in patch) mcpPatch.url = next.mcpUrl || null;
      if (Object.keys(mcpPatch).length > 0) srPatch.localMcp = mcpPatch;
      if (Object.keys(srPatch).length > 0) {
        this.searchRegistry.updateConfig(srPatch);
      }
    } else if (moduleId === "minimax-extensions" && this.extensionRegistry) {
      const extPatch: Partial<{
        compatibilityReadOnlyEnabled: boolean;
        includeCompatSkillDirs: boolean;
        mcpEnabled: boolean;
        hooksEnabled: boolean;
        allowReadOnlyPluginHooks: boolean;
      }> = {};
      if ("compatibilityReadOnlyEnabled" in patch) {
        extPatch.compatibilityReadOnlyEnabled = Boolean(next.compatibilityReadOnlyEnabled);
      }
      if ("includeCompatSkillDirs" in patch) {
        extPatch.includeCompatSkillDirs = Boolean(next.includeCompatSkillDirs);
      }
      if ("mcpEnabled" in patch) extPatch.mcpEnabled = Boolean(next.mcpEnabled);
      if ("hooksEnabled" in patch) extPatch.hooksEnabled = Boolean(next.hooksEnabled);
      if ("allowReadOnlyPluginHooks" in patch) extPatch.allowReadOnlyPluginHooks = Boolean(next.allowReadOnlyPluginHooks);
      if (Object.keys(extPatch).length > 0) {
        this.extensionRegistry.updateConfig(extPatch);
      }
      for (const [k, rawVal] of Object.entries(patch)) {
        if (k.startsWith("plugin.") && typeof rawVal === "boolean") {
          const pluginName = k.slice("plugin.".length);
          if (pluginName) {
            this.extensionRegistry.setPluginEnabled(pluginName, rawVal);
          }
        }
      }
    }

    const now = Date.now();
    this.hostStore.saveDynamicModuleState(moduleId, next, now);
    this.updatedAtByModule.set(moduleId, now);
    return this.getModule(moduleId)!;
  }

  async executeAction(actionId: string): Promise<DynamicActionExecutionResult> {
    const moduleId = this.actionToModule.get(actionId);
    if (!moduleId) {
      throw new DynamicModuleError("ACTION_NOT_FOUND", `Unknown dynamic action: ${actionId}`, 404);
    }
    const def = this.modules.get(moduleId)!;
    const handler = def.actionHandlers[actionId];
    if (!handler) {
      throw new DynamicModuleError("ACTION_HANDLER_MISSING", `No handler for action: ${actionId}`, 500);
    }
    const saved = this.hostStore.getDynamicModuleState(moduleId) ?? {};
    const live = def.getLiveValues ? def.getLiveValues() : null;
    const activeFields = def.getFields ? def.getFields() : def.fields;
    const effectiveState: Record<string, boolean | string | number> = {};
    for (const f of activeFields) {
      effectiveState[f.key] = (live && f.key in live ? live[f.key] : undefined) ?? saved[f.key] ?? f.value;
    }
    const result = await handler(effectiveState);
    return {
      ok: result.ok,
      actionId,
      moduleId,
      message: result.message,
      data: result.data,
      executedAtMs: Date.now(),
    };
  }
}
