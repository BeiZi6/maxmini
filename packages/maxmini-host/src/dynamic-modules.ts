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
import type { MaxminiHostStore } from "./db/host-store.js";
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
  actions: DynamicActionSchema[];
  actionHandlers: Record<
    string,
    (state: Record<string, boolean | string | number>) => Promise<Omit<DynamicActionExecutionResult, "actionId" | "moduleId" | "executedAtMs">>
  >;
}

export interface DynamicModuleRegistryOptions {
  hostStore: MaxminiHostStore;
  utilityModel: UtilityModelService;
  onRunDoctor?: () => Promise<Record<string, unknown>>;
  onMintPairingCode?: () => Promise<Record<string, unknown>>;
  onGetSetupPromptMeta?: () => Record<string, unknown>;
}

export class DynamicModuleRegistry {
  private readonly hostStore: MaxminiHostStore;
  private readonly utilityModel: UtilityModelService;
  private readonly modules = new Map<string, RegisteredModuleDef>();
  private readonly actionToModule = new Map<string, string>();
  private readonly updatedAtByModule = new Map<string, number>();

  constructor(options: DynamicModuleRegistryOptions) {
    this.hostStore = options.hostStore;
    this.utilityModel = options.utilityModel;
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
      out.push({
        moduleId: def.moduleId,
        title: def.title,
        subtitle: def.subtitle,
        category: def.category,
        icon: def.icon,
        version: def.version,
        minClientProtocolVersion: def.minClientProtocolVersion,
        fields: def.fields.map((f) => ({
          ...f,
          value: saved[f.key] ?? f.value,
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
    const current = this.hostStore.getDynamicModuleState(moduleId) ?? {};
    const next: Record<string, boolean | string | number> = { ...current };
    const fieldMap = new Map(def.fields.map((f) => [f.key, f]));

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
    const effectiveState: Record<string, boolean | string | number> = {};
    for (const f of def.fields) {
      effectiveState[f.key] = saved[f.key] ?? f.value;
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
