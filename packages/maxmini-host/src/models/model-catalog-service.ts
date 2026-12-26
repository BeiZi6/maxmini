import crypto from "node:crypto";
import { declaredEfforts } from "../vendor-upstream/magpie/effort.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentApiFormat,
  AgentModelProvider,
  ConcreteEffortTier,
  MagpieModelInfo,
  ModelCapabilityOverride,
  ModelCatalogEntry,
  ModelCatalogSnapshot,
  ModelModality,
  ModelProtocolKind,
  ModelProviderRecord,
  ModelProviderUpsertInput,
  ModelRoutingGroup,
  ProviderPresetId,
  QuotaPoolSummary,
  RoleModelBindings,
  ThinkingEffortPreference,
} from "../../../../protocol/types.js";
import type { AgentRuntimeConfigService } from "../agent/runtime-config.js";
import { clampEffort, DecisionModelService, normalizeThinkingEffortPreference, resolveModelEffortCapability } from "../agent/decision-model-service.js";
import { geminiBaseUrl, isLoopbackUrl, modelId as safeId, publicText, publicUrl, retryableModelError, safeModelError } from "./model-wire.js";
import type { MaxminiHostStore } from "../db/host-store.js";
import type { MagpieBridgeService } from "../magpie/magpie-bridge.js";
import type { UtilityModelService } from "../utility-model-service.js";

const ROLE_BINDINGS_CONFIG_KEY = "models.role_bindings";
const SESSION_MODEL_PREFIX = "models.session_override:";
const DEFAULT_COOLDOWN_MS = 90_000;

export class ModelCatalogValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "ModelCatalogValidationError";
    this.statusCode = statusCode;
  }
}

function checkEffort(value: unknown): ThinkingEffortPreference {
  const effort = normalizeThinkingEffortPreference(value);
  if (effort === "auto" && value !== "auto") throw new ModelCatalogValidationError("思考档位无效");
  return effort;
}

function checkIds(ids: string[]): string[] {
  if (!Array.isArray(ids) || ids.some(id => !safeId(id))) throw new ModelCatalogValidationError("模型引用无效");
  return [...new Set(ids.map(id => id.trim()))];
}


function maskSecretTail(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 4) return "••••";
  return `••••${trimmed.slice(-4)}`;
}

function slugifyId(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

function mapProtocolToAgentFormat(protocol: ModelProtocolKind): AgentApiFormat {
  switch (protocol) {
    case "openai-responses": return "openai-responses";
    case "anthropic-messages": return "anthropic-messages";
    case "google-gemini": return "google-generate";
    default: return "openai-chat";
  }
}

function mapPresetToAgentProvider(preset: ProviderPresetId, protocol: ModelProtocolKind): AgentModelProvider {
  if (preset === "magpie-local" || preset === "ollama-local") return "local-proxy";
  if (preset === "anthropic" || protocol === "anthropic-messages") return "anthropic";
  if (preset === "google-gemini" || protocol === "google-gemini") return "google";
  if (preset === "openai-responses") return "openai";
  return "openai-compatible";
}

class LocalCredentialVault {
  private readonly vaultPath: string;
  private readonly masterKey: Buffer;

  constructor(dataDir: string) {
    this.vaultPath = path.join(dataDir, "vault.dpapi");
    const material = `${os.hostname()}::${os.userInfo().username}::${path.resolve(dataDir)}::sunny-v3-vault`;
    this.masterKey = crypto.createHash("sha256").update(material).digest();
  }

  private loadMap(): Record<string, string> {
    try {
      if (!fs.existsSync(this.vaultPath)) return {};
      const raw = JSON.parse(fs.readFileSync(this.vaultPath, "utf8")) as Record<string, string>;
      return raw && typeof raw === "object" ? raw : {};
    } catch {
      return {};
    }
  }

  private saveMap(map: Record<string, string>): void {
    fs.mkdirSync(path.dirname(this.vaultPath), { recursive: true });
    fs.writeFileSync(this.vaultPath, JSON.stringify(map, null, 2), { encoding: "utf8", mode: 0o600 });
  }

  set(ref: string, plaintext: string): void {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.masterKey, iv);
    const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const map = this.loadMap();
    map[ref] = `${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
    this.saveMap(map);
  }

  get(ref: string): string | null {
    const blob = this.loadMap()[ref];
    if (!blob) return null;
    const parts = blob.split(".");
    if (parts.length !== 3) return null;
    try {
      const iv = Buffer.from(parts[0]!, "base64");
      const tag = Buffer.from(parts[1]!, "base64");
      const enc = Buffer.from(parts[2]!, "base64");
      const decipher = crypto.createDecipheriv("aes-256-gcm", this.masterKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  }

  delete(ref: string): void {
    const map = this.loadMap();
    if (ref in map) {
      delete map[ref];
      this.saveMap(map);
    }
  }

  has(ref: string): boolean {
    return Boolean(this.loadMap()[ref]);
  }
}

export interface ModelCatalogServiceOptions {
  hostStore: MaxminiHostStore;
  dataDir: string;
  magpieBridge: MagpieBridgeService;
  runtimeConfigService?: AgentRuntimeConfigService;
  utilityService?: UtilityModelService;
  decisionService?: DecisionModelService;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface ResolvedExecutionTarget {
  modelRef: string;
  providerId: string;
  modelId: string;
  provider: AgentModelProvider;
  apiFormat: AgentApiFormat;
  baseUrl: string | null;
  apiKey: string | null;
  modelInfo: MagpieModelInfo;
  apiKeyEnvVar: string | null;
  fallbackChain: ResolvedExecutionTarget[];
  sinkOnRateLimit: boolean;
  groupId?: string;
}

export type ExecutionCandidate = Omit<ResolvedExecutionTarget, "modelRef" | "modelId" | "fallbackChain" | "groupId"> & {
  ref: string;
  model: string;
  groupId: string | null;
};

export class ModelCatalogService {
  private readonly hostStore: MaxminiHostStore;
  private readonly vault: LocalCredentialVault;
  private readonly magpieBridge: MagpieBridgeService;
  private runtimeConfigService?: AgentRuntimeConfigService;
  private readonly utilityService?: UtilityModelService;
  private decisionService?: DecisionModelService;
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch;
  private readonly cooldownUntilMs = new Map<string, number>();
  private readonly failoverTimestamps: number[] = [];

  constructor(options: ModelCatalogServiceOptions) {
    this.hostStore = options.hostStore;
    this.vault = new LocalCredentialVault(options.dataDir);
    this.magpieBridge = options.magpieBridge;
    this.runtimeConfigService = options.runtimeConfigService;
    this.utilityService = options.utilityService;
    this.decisionService = options.decisionService;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.ensureBuiltinMagpieProvider();
    this.attachRuntimeServices(options.runtimeConfigService, options.decisionService);
  }

  private ensureBuiltinMagpieProvider(): void {
    const existing = this.hostStore.getModelProviderRow("magpie-local");
    const st = this.magpieBridge.getStatus();
    const baseUrl = st.endpoint ? `${st.endpoint}/v1` : "http://127.0.0.1:3425/v1";
    if (!existing) {
      this.hostStore.upsertModelProviderRow({
        id: "magpie-local", name: "本机 Magpie 网关", preset: "magpie-local", iconKey: "magpie",
        protocol: "openai-chat", baseUrl,
        endpointsJson: JSON.stringify({
          responses: st.endpoint ? `${st.endpoint}/v1/responses` : null,
          anthropic: st.endpoint ? `${st.endpoint}/v1/messages` : null,
          chat: `${baseUrl}/chat/completions`,
          gemini: st.endpoint ? `${st.endpoint}/v1beta` : null,
        }),
        authMode: "magpie-bridge", apiKeyEnvVar: null, vaultKeyRef: null, maskedTail: null,
        enabled: true, builtin: true, priceRate: 1.0, fallbackRefsJson: "[]",
        enabledModelsJson: JSON.stringify(st.models.map((m) => m.id)),
        pickedFromJson: JSON.stringify(st.models), delistedModelsJson: "[]",
        lastLatencyMs: null, lastTestedAtMs: st.checkedAtMs || null, lastTestError: st.error ?? null,
        sortOrder: 0, updatedAtMs: Date.now(),
      });
    }
  }

  attachRuntimeServices(runtimeCfg?: AgentRuntimeConfigService, decisionSvc?: DecisionModelService): void {
    this.runtimeConfigService = runtimeCfg;
    this.decisionService = decisionSvc;
    runtimeCfg?.attachModelCatalog(this);
    decisionSvc?.attachModelCatalog(this);
    this.utilityService?.attachModelCatalog(this);
  }

  async syncMagpie(options?: { autoBindIfEmpty?: boolean; reuseProbe?: boolean }): Promise<{ catalog: ModelCatalogSnapshot; addedCount: number; groupCount: number }> {
    const started = Date.now();
    const st = options?.reuseProbe ? this.magpieBridge.getStatus() : await this.magpieBridge.probe();
    const latencyMs = options?.reuseProbe ? null : Math.max(1, Date.now() - started);
    const existing = this.hostStore.getModelProviderRow("magpie-local");
    if (!st.online) return { catalog: this.getCatalogSnapshot(), addedCount: 0, groupCount: 0 };
    const prevEnabled = JSON.parse(String(existing?.enabled_models_json || "[]")) as string[];
    const last = JSON.parse(String(existing?.picked_from_json || "[]")) as MagpieModelInfo[];
    const prevSet = new Set(last.map(m => m.id));
    const groupModels = st.models.filter(m => m.id.startsWith("group/"));
    const allIds = st.models.map(m => m.id);
    const addedCount = allIds.filter(id => !prevSet.has(id)).length;
    const sortedIds = [...allIds].sort((a, b) => this.gptPriorityRank(a) - this.gptPriorityRank(b));
    // A deliberately empty selection is different from first discovery.
    const first = !last.length && !prevEnabled.length && !this.hostStore.getHostConfigValue<boolean>("magpie.discovered");
    const enabledIds = first ? sortedIds : prevEnabled;
    const delisted = enabledIds.filter(id => !allIds.includes(id));
    const baseUrl = st.endpoint ? `${st.endpoint}/v1` : "http://127.0.0.1:3425/v1";

    this.hostStore.upsertModelProviderRow({
      id: "magpie-local", name: "本机 Magpie 网关", preset: "magpie-local", iconKey: "magpie",
      protocol: "openai-chat", baseUrl,
      endpointsJson: JSON.stringify({
        responses: st.endpoint ? `${st.endpoint}/v1/responses` : null,
        anthropic: st.endpoint ? `${st.endpoint}/v1/messages` : null,
        chat: `${baseUrl}/chat/completions`,
        gemini: st.endpoint ? `${st.endpoint}/v1beta` : null,
      }),
      authMode: "magpie-bridge", apiKeyEnvVar: null, vaultKeyRef: null, maskedTail: null,
      enabled: !existing || Number(existing.enabled) === 1, builtin: true, priceRate: Number(existing?.price_rate ?? 1),
      fallbackRefsJson: String(existing?.fallback_refs_json ?? "[]"),
      enabledModelsJson: JSON.stringify(enabledIds), pickedFromJson: JSON.stringify(st.models),
      delistedModelsJson: JSON.stringify(delisted), lastLatencyMs: latencyMs,
      lastTestedAtMs: st.checkedAtMs, lastTestError: null,
      sortOrder: Number(existing?.sort_order ?? 0), updatedAtMs: Date.now(),
    });
    if (first && allIds.length) this.hostStore.setHostConfigValue("magpie.discovered", true);

    const groups = this.hostStore.listModelRoutingGroups();
    for (const group of groups) {
      if (group.source === "magpie" && !allIds.includes(group.ref)) this.hostStore.deleteModelRoutingGroup(group.id);
    }
    for (const gm of groupModels) {
      if (groups.some(g => g.source === "local" && g.ref === gm.id)) continue;
      const slug = gm.id.replace(/^group\//, "");
      const orderedMembers = [...(gm.groupMembers ?? [])].sort((a, b) => this.gptPriorityRank(a) - this.gptPriorityRank(b));
      this.hostStore.upsertModelRoutingGroup({
        id: slug, ref: gm.id, name: gm.displayName || slug, source: "magpie",
        members: orderedMembers, disabledMembers: [], routing: "order", manualPick: null,
        affinity: "auto", sinkOnRateLimit: true, defaultEffort: "auto", note: "由本机 Magpie 同步", updatedAtMs: Date.now(),
      });
    }

    if (options?.autoBindIfEmpty && !this.getRoleBindings().primary && enabledIds.length && !this.hostStore.getHostConfigValue(ROLE_BINDINGS_CONFIG_KEY)) {
      const allowed = (id?: string | null) => id && enabledIds.includes(id) && this.resolveExecutionTarget(id)?.providerId === "magpie-local" ? id : undefined;
      const primary = allowed(st.routedPrimaryModel) ?? enabledIds.find(id => allowed(id));
      if (primary) {
        const utility = allowed(st.routedUtilityModel) ?? primary;
        this.updateRoleBindings({ primary, subtask: primary,
          ...(!this.utilityService?.getConfig().model && !this.utilityService?.getConfig().baseUrl ? {utility} : {}),
          ...(!this.decisionService?.getConfig().model && this.decisionService?.getConfig().enabled !== false ? {decision: allowed(st.routedDecisionModel) ?? utility} : {}) });
      }
    }
    return { catalog: this.getCatalogSnapshot(), addedCount, groupCount: groupModels.length };
  }

  private gptPriorityRank(modelRef: string): number {
    const lower = modelRef.toLowerCase();
    if (!/gpt|astra|codex|chatgpt/.test(lower)) return 50;
    if (lower.includes("group/bunny-chatgpt-auto") || lower.includes("chatgpt/") || lower.startsWith("codex/")) return 10;
    if (lower.includes("group/bunny-astra-auto")) return 15;
    if (lower.includes("openai/")) return 20;
    if (lower.includes("xyu/") || lower.includes("xyu-")) return 80;
    return 40;
  }

  getRoleBindings(): RoleModelBindings {
    const saved = this.hostStore.getHostConfigValue<RoleModelBindings>(ROLE_BINDINGS_CONFIG_KEY);
    if (saved && typeof saved.primary === "string") return saved;
    const rt = this.runtimeConfigService?.getConfig();
    const ut = this.utilityService?.getConfig();
    const dec = this.decisionService?.getConfig();
    return {
      primary: rt?.model ?? "", subtask: rt?.model ?? "", utility: ut?.model ?? "",
      decision: dec?.enabled ? dec.model : "heuristic-local",
      defaultEffort: (rt?.effort as ThinkingEffortPreference) ?? "auto", updatedAtMs: Date.now(),
    };
  }

  updateRoleBindings(patch: Partial<RoleModelBindings>): RoleModelBindings {
    const cur = this.getRoleBindings();
    for (const role of ["primary", "subtask", "utility", "decision"] as const) {
      const ref = patch[role];
      if (ref === undefined || ref === "" || (role === "decision" && ref === "heuristic-local")) continue;
      if (!safeId(ref) || !this.resolveExecutionTarget(ref)) throw new ModelCatalogValidationError("所选模型不存在、已停用或渠道不可用");
    }
    const next: RoleModelBindings = {
      primary: patch.primary !== undefined ? patch.primary.trim() : cur.primary,
      subtask: patch.subtask !== undefined ? patch.subtask.trim() : cur.subtask,
      utility: patch.utility !== undefined ? patch.utility.trim() : cur.utility,
      decision: patch.decision !== undefined ? patch.decision.trim() : cur.decision,
      defaultEffort: checkEffort(patch.defaultEffort ?? cur.defaultEffort ?? "auto"),
      updatedAtMs: Date.now(),
    };
    this.hostStore.setHostConfigValue(ROLE_BINDINGS_CONFIG_KEY, next, next.updatedAtMs);
    this.syncDownstreamServices(next);
    return next;
  }

  private syncDownstreamServices(roles: RoleModelBindings): void {
    if (this.runtimeConfigService && roles.primary) {
      const target = this.resolveExecutionTarget(roles.primary);
      if (target) {
        this.runtimeConfigService.updateConfig({
          mode: "live", provider: target.provider, apiFormat: target.apiFormat, model: target.modelId,
          baseUrl: target.baseUrl, apiKeyEnvVar: target.apiKeyEnvVar ?? "MAXMINI_AGENT_API_KEY",
          allowKeylessLocalBaseUrl: !target.apiKey && isLoopbackUrl(target.baseUrl), effort: roles.defaultEffort,
        });
      }
    }
    if (this.utilityService && roles.utility) {
      const target = this.resolveExecutionTarget(roles.utility);
      if (target) {
        this.utilityService.updateConfig({
          provider: target.provider === "local-proxy" ? "openai-compatible" : target.provider,
          model: target.modelId, baseUrl: target.baseUrl, apiKeyEnvVar: target.apiKeyEnvVar ?? "MAXMINI_UTILITY_API_KEY",
        });
      }
    }
    if (this.decisionService && roles.decision) {
      if (roles.decision === "heuristic-local") {
        this.decisionService.updateConfig({ enabled: false });
      } else {
        const target = this.resolveExecutionTarget(roles.decision);
        if (target) {
          this.decisionService.updateConfig({
            enabled: true, provider: target.provider, apiFormat: target.apiFormat, model: target.modelId,
            baseUrl: target.baseUrl, apiKeyEnvVar: target.apiKeyEnvVar ?? "MAXMINI_DECISION_API_KEY",
            allowKeylessLocalBaseUrl: !target.apiKey && isLoopbackUrl(target.baseUrl),
          });
        }
      }
    }
  }

  getSessionModelOverride(sessionId: string): { modelRef: string; effort?: ThinkingEffortPreference } | null {
    return this.hostStore.getHostConfigValue<{ modelRef: string; effort?: ThinkingEffortPreference }>(`${SESSION_MODEL_PREFIX}${sessionId}`);
  }

  setSessionModelOverride(sessionId: string, input: { modelRef: string; effort?: ThinkingEffortPreference; applyGlobally?: boolean }): { sessionId: string; modelRef: string; effort: ThinkingEffortPreference; supportedEfforts: ConcreteEffortTier[] } {
    const modelRef = safeId(input.modelRef);
    const target = modelRef && this.resolveExecutionTarget(modelRef);
    if (!target) throw new ModelCatalogValidationError("所选模型不存在、已停用或渠道不可用");
    const capability = resolveModelEffortCapability(target.modelId, target.modelInfo);
    const supported = capability.supportedEfforts.filter(e => e !== "on") as ConcreteEffortTier[];
    const previous = this.getSessionModelOverride(sessionId);
    const group = this.hostStore.listModelRoutingGroups().find(g => g.ref === modelRef);
    const wanted = checkEffort(input.effort ?? (previous?.modelRef === modelRef ? previous.effort : undefined) ?? group?.defaultEffort ?? this.getRoleBindings().defaultEffort);
    const clamped = wanted === "auto" ? null : clampEffort(wanted, capability);
    const eff = clamped === "on" ? wanted : clamped ?? "auto";
    if (input.applyGlobally === true) this.updateRoleBindings({ primary: modelRef, defaultEffort: eff });
    this.hostStore.setHostConfigValue(`${SESSION_MODEL_PREFIX}${sessionId}`, { modelRef, effort: eff });
    return { sessionId, modelRef, effort: eff, supportedEfforts: supported };
  }

  upsertProvider(input: ModelProviderUpsertInput): ModelProviderRecord {
    const name = publicText(input.name);
    const baseUrl = publicText(input.baseUrl);
    if (!name || (input.id && !safeId(input.id)) || (input.iconKey && !safeId(input.iconKey)) || (input.preset && !safeId(input.preset))) throw new ModelCatalogValidationError("渠道名称或标识无效");
    if (!baseUrl || !publicUrl(baseUrl)) throw new ModelCatalogValidationError("渠道地址必须为不含凭据的 HTTP(S) URL");
    if (!["env", "loopback-none", "os-vault"].includes(input.authMode) || input.preset === "magpie-local" || !["openai-chat", "openai-responses", "google-gemini", "anthropic-messages"].includes(input.protocol)) throw new ModelCatalogValidationError("渠道认证或协议无效");
    if (input.authMode === "loopback-none" && !isLoopbackUrl(baseUrl)) throw new ModelCatalogValidationError("回环免密模式仅允许 127.0.0.1 / localhost 地址");
    if (input.authMode === "env" && (!input.apiKeyEnvVar || !/^[A-Z][A-Z0-9_]{1,63}$/.test(input.apiKeyEnvVar.trim()))) throw new ModelCatalogValidationError("环境变量名须以大写字母开头");

    const id = input.id?.trim() ? slugifyId(input.id) : slugifyId(name) || `prov-${crypto.randomUUID().slice(0, 6)}`;
    const existing = this.hostStore.getModelProviderRow(id);
    if (!id || id === "group" || id === "magpie-local" || Number(existing?.builtin) === 1) throw new ModelCatalogValidationError("渠道标识保留");
    const endpoints = input.endpoints ?? JSON.parse(String(existing?.endpoints_json || "{}"));
    for (const [key, value] of Object.entries(endpoints)) {
      if (!["chat", "responses", "anthropic", "gemini"].includes(key) || (value != null && publicUrl(value)?.origin !== publicUrl(baseUrl)?.origin)) throw new ModelCatalogValidationError("渠道端点必须与渠道地址同源");
    }
    const fallbackRefs = checkIds(input.fallbackRefs ?? JSON.parse(String(existing?.fallback_refs_json || "[]")));
    const enabledModels = checkIds(input.enabledModels ?? JSON.parse(String(existing?.enabled_models_json || "[]")));
    let vaultKeyRef = existing?.vault_key_ref ? String(existing.vault_key_ref) : null;
    let maskedTail = existing?.masked_tail ? String(existing.masked_tail) : null;
    if (input.authMode === "os-vault" && typeof input.rawApiKey === "string" && input.rawApiKey.trim()) {
      vaultKeyRef = `provider:${id}`;
      this.vault.set(vaultKeyRef, input.rawApiKey.trim());
      maskedTail = maskSecretTail(input.rawApiKey);
    }
    this.hostStore.upsertModelProviderRow({
      id, name, preset: input.preset ?? (existing ? String(existing.preset) : "custom"),
      iconKey: input.iconKey ?? (existing ? String(existing.icon_key) : "relay"),
      protocol: input.protocol, baseUrl: baseUrl.replace(/\/+$/, ""),
      endpointsJson: JSON.stringify(endpoints),
      authMode: input.authMode, apiKeyEnvVar: input.authMode === "env" ? (input.apiKeyEnvVar?.trim() ?? null) : null,
      vaultKeyRef, maskedTail, enabled: input.enabled ?? (existing ? Number(existing.enabled) === 1 : true),
      builtin: false, priceRate: typeof input.priceRate === "number" && input.priceRate > 0 ? input.priceRate : existing ? Number(existing.price_rate) : 1.0,
      fallbackRefsJson: JSON.stringify(fallbackRefs),
      enabledModelsJson: JSON.stringify(enabledModels),
      pickedFromJson: existing ? String(existing.picked_from_json || "[]") : "[]",
      delistedModelsJson: existing ? String(existing.delisted_models_json || "[]") : "[]",
      lastLatencyMs: existing?.last_latency_ms == null ? null : Number(existing.last_latency_ms),
      lastTestedAtMs: existing?.last_tested_at_ms == null ? null : Number(existing.last_tested_at_ms),
      lastTestError: existing?.last_test_error == null ? null : String(existing.last_test_error),
      sortOrder: input.sortOrder ?? (existing ? Number(existing.sort_order) : 50), updatedAtMs: Date.now(),
    });
    return this.toProviderRecord(this.hostStore.getModelProviderRow(id)!);
  }

  deleteProvider(id: string): { deletedId: string; fallbackRoleBindings: RoleModelBindings } {
    const existing = this.hostStore.getModelProviderRow(id);
    if (!existing) throw new ModelCatalogValidationError("渠道不存在", 404);
    if (Number(existing.builtin) === 1) throw new ModelCatalogValidationError("内置本机 Magpie 网关不可删除", 400);
    if (existing.vault_key_ref) this.vault.delete(String(existing.vault_key_ref));
    this.hostStore.deleteModelProviderRow(id);
    const roles = this.getRoleBindings();
    const prefix = `${id}/`;
    const snap = this.getCatalogSnapshot();
    const fallback = snap.models.find((m) => m.enabled)?.ref ?? "";
    const nextRoles = this.updateRoleBindings({
      primary: roles.primary.startsWith(prefix) ? fallback : roles.primary,
      subtask: roles.subtask.startsWith(prefix) ? fallback : roles.subtask,
      utility: roles.utility.startsWith(prefix) ? fallback : roles.utility,
      decision: roles.decision.startsWith(prefix) ? "heuristic-local" : roles.decision,
    });
    return { deletedId: id, fallbackRoleBindings: nextRoles };
  }

  private resolveProviderApiKey(row: Record<string, unknown>): string | null {
    const mode = String(row.auth_mode || "env");
    if (mode === "magpie-bridge" || mode === "loopback-none") return null;
    if (mode === "env") {
      const envVar = row.api_key_env_var ? String(row.api_key_env_var) : "";
      return /^[A-Z][A-Z0-9_]{1,63}$/.test(envVar) ? this.env[envVar]?.trim() || null : null;
    }
    if (mode === "os-vault" && row.vault_key_ref) return this.vault.get(String(row.vault_key_ref));
    return null;
  }

  async fetchProviderModels(providerId: string): Promise<{ pickedFromCount: number; newModels: string[]; delistedModels: string[]; models: ModelCatalogEntry[] }> {
    if (providerId === "magpie-local") {
      const res = await this.syncMagpie({ autoBindIfEmpty: false });
      if (!res.catalog.magpieStatus.online) throw new ModelCatalogValidationError("本机 Magpie 不可用", 502);
      const models = res.catalog.models.filter((m) => m.providerId === "magpie-local");
      return { pickedFromCount: models.length, newModels: [], delistedModels: [], models };
    }
    const row = this.hostStore.getModelProviderRow(providerId);
    if (!row) throw new ModelCatalogValidationError("渠道不存在", 404);
    const baseUrl = String(row.base_url).replace(/\/+$/, "");
    const protocol = String(row.protocol) as ModelProtocolKind;
    const apiKey = this.resolveProviderApiKey(row);
    if (!publicUrl(baseUrl) || (!apiKey && !(row.auth_mode === "loopback-none" && isLoopbackUrl(baseUrl)))) throw new ModelCatalogValidationError("渠道凭据或地址不可用");
    const url = protocol === "google-gemini" ? `${geminiBaseUrl(baseUrl)}/models` : baseUrl.endsWith("/v1") ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey) {
      if (protocol === "anthropic-messages") { headers["x-api-key"] = apiKey; headers["anthropic-version"] = "2023-06-01"; }
      else if (protocol === "google-gemini") { headers["x-goog-api-key"] = apiKey; }
      else { headers.Authorization = `Bearer ${apiKey}`; }
    }
    const started = Date.now();
    const resp = await this.fetchImpl(url, { method: "GET", redirect: "error", headers, signal: AbortSignal.timeout(8_000) }).catch(() => { throw new ModelCatalogValidationError("无法连接模型渠道", 502); });
    const latencyMs = Math.max(1, Date.now() - started);
    if (!resp.ok) throw new ModelCatalogValidationError(`拉取远端模型失败: HTTP ${resp.status}`, 502);
    const json = (await resp.json().catch(() => null)) as { data?: Array<Record<string, unknown>>; models?: Array<Record<string, unknown>> } | null;
    if (!json || !(Array.isArray(json.data) || Array.isArray(json.models))) throw new ModelCatalogValidationError("渠道模型列表格式无效", 502);
    const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    const parsed: MagpieModelInfo[] = [];
    for (const item of list) {
      const rawId = safeId(item?.id ?? item?.name);
      const id = protocol === "google-gemini" ? rawId?.replace(/^models\//, "") : rawId;
      if (!id) continue;
      parsed.push({
        id, displayName: publicText(item.display_name ?? item.displayName) ?? id,
        ownedBy: safeId(item.owned_by),
        reasoningLevels: declaredEfforts(item),
        contextWindow: Number(item.context_window ?? item.inputTokenLimit ?? 128_000) || 128_000,
        maxOutputTokens: Number(item.max_output_tokens ?? item.outputTokenLimit ?? 16_384) || 16_384,
        reasoning: typeof item.reasoning === "boolean" ? item.reasoning : undefined,
      });
    }
    const prevPicked = (JSON.parse(String(row.picked_from_json || "[]")) as MagpieModelInfo[]).map((m) => m.id);
    const prevEnabled = JSON.parse(String(row.enabled_models_json || "[]")) as string[];
    const fetchedSet = new Set(parsed.map((m) => m.id));
    const prevPickedSet = new Set(prevPicked);
    const newModels = parsed.map((m) => m.id).filter((id) => !prevPickedSet.has(id));
    const previouslyDelisted = JSON.parse(String(row.delisted_models_json || "[]")) as string[];
    const delistedModels = prevEnabled.filter(id => !fetchedSet.has(id) && (prevPickedSet.has(id) || previouslyDelisted.includes(id)));
    if (this.hostStore.getModelProviderRow(providerId)?.updated_at_ms !== row.updated_at_ms) throw new ModelCatalogValidationError("渠道配置已变更，请重新拉取", 409);
    this.hostStore.upsertModelProviderRow({
      id: String(row.id), name: String(row.name), preset: String(row.preset), iconKey: String(row.icon_key),
      protocol: String(row.protocol), baseUrl: String(row.base_url), endpointsJson: String(row.endpoints_json || "{}"),
      authMode: String(row.auth_mode), apiKeyEnvVar: row.api_key_env_var == null ? null : String(row.api_key_env_var),
      vaultKeyRef: row.vault_key_ref == null ? null : String(row.vault_key_ref), maskedTail: row.masked_tail == null ? null : String(row.masked_tail),
      enabled: Number(row.enabled) === 1, builtin: Number(row.builtin) === 1, priceRate: Number(row.price_rate ?? 1.0),
      fallbackRefsJson: String(row.fallback_refs_json || "[]"), enabledModelsJson: JSON.stringify(prevEnabled),
      pickedFromJson: JSON.stringify(parsed), delistedModelsJson: JSON.stringify(delistedModels),
      lastLatencyMs: latencyMs, lastTestedAtMs: Date.now(), lastTestError: null, sortOrder: Number(row.sort_order ?? 50), updatedAtMs: Date.now(),
    });
    const sheet = this.getProviderSheet(providerId);
    return { pickedFromCount: parsed.length, newModels, delistedModels, models: sheet.pickedFrom };
  }

  updateProviderEnabledModels(providerId: string, enabledModels: string[], customAdditions: string[] = []): ModelProviderRecord {
    const row = this.hostStore.getModelProviderRow(providerId);
    if (!row) throw new ModelCatalogValidationError("渠道不存在", 404);
    const merged = checkIds([...enabledModels, ...customAdditions]);
    const picked = JSON.parse(String(row.picked_from_json || "[]")) as MagpieModelInfo[];
    if (providerId === "magpie-local" && merged.some(id => !picked.some(m => m.id === id))) throw new ModelCatalogValidationError("本机网关未提供该模型");
    this.hostStore.upsertModelProviderRow({
      id: String(row.id), name: String(row.name), preset: String(row.preset), iconKey: String(row.icon_key),
      protocol: String(row.protocol), baseUrl: String(row.base_url), endpointsJson: String(row.endpoints_json || "{}"),
      authMode: String(row.auth_mode), apiKeyEnvVar: row.api_key_env_var == null ? null : String(row.api_key_env_var),
      vaultKeyRef: row.vault_key_ref == null ? null : String(row.vault_key_ref), maskedTail: row.masked_tail == null ? null : String(row.masked_tail),
      enabled: Number(row.enabled) === 1, builtin: Number(row.builtin) === 1, priceRate: Number(row.price_rate ?? 1.0),
      fallbackRefsJson: String(row.fallback_refs_json || "[]"), enabledModelsJson: JSON.stringify(merged),
      pickedFromJson: JSON.stringify(picked), delistedModelsJson: String(row.delisted_models_json || "[]"),
      lastLatencyMs: row.last_latency_ms == null ? null : Number(row.last_latency_ms),
      lastTestedAtMs: row.last_tested_at_ms == null ? null : Number(row.last_tested_at_ms),
      lastTestError: row.last_test_error == null ? null : String(row.last_test_error),
      sortOrder: Number(row.sort_order ?? 50), updatedAtMs: Date.now(),
    });
    return this.toProviderRecord(this.hostStore.getModelProviderRow(providerId)!);
  }

  async testProviderConnectivity(providerId: string): Promise<{ ok: boolean; latencyMs: number; statusCode: number; error?: string }> {
    const started = Date.now();
    try {
      await this.fetchProviderModels(providerId);
      return { ok: true, latencyMs: Math.max(1, Date.now() - started), statusCode: 200 };
    } catch (err) {
      const latencyMs = Math.max(1, Date.now() - started);
      return { ok: false, latencyMs, statusCode: 502, error: err instanceof ModelCatalogValidationError ? err.message : "无法连接模型渠道" };
    }
  }

  upsertOverride(ov: Omit<ModelCapabilityOverride, "updatedAtMs">): ModelCapabilityOverride {
    if (!safeId(ov.providerId) || !safeId(ov.modelId) || (ov.note && !publicText(ov.note)) || (ov.displayName && !publicText(ov.displayName)) ||
        ov.supportedEfforts?.some(e => !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(e)) || ov.modalities?.some(e => !["text", "image", "audio", "video", "pdf"].includes(e))) throw new ModelCatalogValidationError("模型能力无效");
    const full: ModelCapabilityOverride = { providerId: ov.providerId, modelId: ov.modelId, displayName: ov.displayName, contextWindow: ov.contextWindow, maxOutputTokens: ov.maxOutputTokens, modalities: ov.modalities, reasoning: ov.reasoning, supportedEfforts: ov.supportedEfforts, note: ov.note, updatedAtMs: Date.now() };
    this.hostStore.upsertModelOverride(full);
    return full;
  }

  deleteOverride(providerId: string, modelId: string): boolean {
    return this.hostStore.deleteModelOverride(providerId, modelId);
  }

  saveRoutingGroup(input: Omit<ModelRoutingGroup, "ref" | "updatedAtMs"> & { id: string }): ModelRoutingGroup {
    const id = slugifyId(input.id.replace(/^group\//, ""));
    if (!id) throw new ModelCatalogValidationError("路由组 ID 不能为空");
    const ref = `group/${id}`;
    if (input.source !== "local" || !safeId(input.id) || !publicText(input.name) || (input.note && !publicText(input.note)) || this.hostStore.listModelRoutingGroups().some(g => g.ref === ref && g.source === "magpie")) throw new ModelCatalogValidationError("路由组标识无效或已保留");
    const members = checkIds(input.members);
    const disabledMembers = checkIds(input.disabledMembers ?? []);
    if (input.manualPick && !members.includes(input.manualPick)) throw new ModelCatalogValidationError("无效手动成员");
    checkEffort(input.defaultEffort ?? "auto");
    if (members.length === 0) throw new ModelCatalogValidationError("路由组至少包含 1 个成员模型");
    const groupMap = new Map<string, string[]>();
    for (const g of this.hostStore.listModelRoutingGroups()) groupMap.set(g.ref, g.members);
    groupMap.set(ref, members);
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (node: string) => {
      if (visiting.has(node)) throw new ModelCatalogValidationError(`检测到路由组循环引用：${node}`, 400);
      if (visited.has(node)) return;
      visiting.add(node);
      for (const child of groupMap.get(node) ?? []) { if (child.startsWith("group/")) dfs(child); }
      visiting.delete(node);
      visited.add(node);
    };
    dfs(ref);
    const full: ModelRoutingGroup = { ...input, id, ref, members, disabledMembers, updatedAtMs: Date.now() };
    this.hostStore.upsertModelRoutingGroup(full);
    return full;
  }

  deleteRoutingGroup(id: string): boolean {
    const slug = id.replace(/^group\//, "");
    if (this.hostStore.listModelRoutingGroups().some(g => g.id === slug && g.source === "magpie")) throw new ModelCatalogValidationError("不可删除网关路由组");
    return this.hostStore.deleteModelRoutingGroup(slug);
  }

  markMemberRateLimited(modelRef: string, cooldownMs = DEFAULT_COOLDOWN_MS): void {
    const now = Date.now();
    this.cooldownUntilMs.set(modelRef, now + cooldownMs);
    this.failoverTimestamps.push(now);
    const cutoff = now - 24 * 60 * 60 * 1000;
    while (this.failoverTimestamps.length > 0 && this.failoverTimestamps[0]! < cutoff) this.failoverTimestamps.shift();
  }

  isMemberCoolingDown(modelRef: string, nowMs = Date.now()): boolean {
    return (this.cooldownUntilMs.get(modelRef) ?? 0) > nowMs;
  }

  resolveExecutionTarget(modelRef: string): ResolvedExecutionTarget | null {
    const ref = safeId(modelRef);
    if (!ref || ref === "heuristic-local") return null;
    const rows = this.hostStore.listModelProviderRows();
    const groups = new Map(this.hostStore.listModelRoutingGroups().map(g => [g.ref, g]));
    const overrides = this.hostStore.listModelOverrides();
    const visited = new Set<string>();
    const targets: ResolvedExecutionTarget[] = [];
    const visit = (key: string, group?: ModelRoutingGroup) => {
      if (visited.has(key) || visited.size >= 256) return;
      visited.add(key);
      const nested = groups.get(key);
      if (nested?.source === "local") {
        const members = nested.members.filter(m => !nested.disabledMembers.includes(m));
        if (nested.routing === "manual" && nested.manualPick) {
          if (members.includes(nested.manualPick)) visit(nested.manualPick, group ?? nested);
        } else {
          for (const member of members) visit(member, group ?? nested);
        }
        return;
      }
      const row = rows.find(r => r.id !== "magpie-local" && key.startsWith(`${r.id}/`)) ?? rows.find(r => r.id === "magpie-local");
      if (!row || !Number(row.enabled)) return;
      const providerId = String(row.id);
      const builtin = providerId === "magpie-local";
      const modelId = builtin ? key : key.slice(providerId.length + 1);
      if (!safeId(modelId) || !JSON.parse(String(row.enabled_models_json)).includes(modelId) || JSON.parse(String(row.delisted_models_json)).includes(modelId)) return;
      const protocol = String(row.protocol) as ModelProtocolKind;
      const endpoints = JSON.parse(String(row.endpoints_json || "{}"));
      const endpoint = protocol === "google-gemini" ? endpoints.gemini : protocol === "anthropic-messages" ? endpoints.anthropic : protocol === "openai-responses" ? endpoints.responses : endpoints.chat;
      const baseUrl = String(endpoint ?? row.base_url);
      if (!publicUrl(baseUrl) || publicUrl(baseUrl)?.origin !== publicUrl(row.base_url)?.origin) return;
      const apiKey = this.resolveProviderApiKey(row);
      if (builtin) {
        const status = this.magpieBridge.getStatus();
        if (!status.online || !isLoopbackUrl(baseUrl) || status.endpoint !== publicUrl(baseUrl)?.origin || !status.models.some(m => m.id === modelId)) return;
      } else if (!apiKey && !(row.auth_mode === "loopback-none" && isLoopbackUrl(baseUrl))) return;
      const info = (JSON.parse(String(row.picked_from_json)) as MagpieModelInfo[]).find(m => m.id === modelId) ?? { id: modelId, displayName: modelId, contextWindow: 128_000 };
      const ov = overrides.find(o => o.providerId === providerId && o.modelId === modelId);
      const modelInfo: MagpieModelInfo = { ...info, contextWindow: ov?.contextWindow ?? info.contextWindow,
        maxOutputTokens: ov?.maxOutputTokens ?? info.maxOutputTokens, modalities: ov?.modalities ?? info.modalities,
        reasoning: ov?.reasoning ?? info.reasoning, reasoningLevels: ov?.reasoning === false ? [] : ov?.supportedEfforts ?? info.reasoningLevels };
      targets.push({ modelRef: key, providerId, modelId, modelInfo, provider: mapPresetToAgentProvider(row.preset as ProviderPresetId, protocol),
        apiFormat: mapProtocolToAgentFormat(protocol), baseUrl, apiKey, apiKeyEnvVar: row.api_key_env_var ? String(row.api_key_env_var) : null,
        fallbackChain: [], groupId: group?.id, sinkOnRateLimit: group?.sinkOnRateLimit ?? !builtin });
      if (!builtin) for (const next of JSON.parse(String(row.fallback_refs_json || "[]"))) visit(next, group);
    };
    visit(ref);
    targets.sort((a, b) => Number(this.isMemberCoolingDown(a.modelRef)) - Number(this.isMemberCoolingDown(b.modelRef)));
    const [first, ...fallbackChain] = targets;
    return first ? { ...first, fallbackChain } : null;
  }

  markMemberCooldown(modelRef: string, _groupId?: string | null, cooldownMs = DEFAULT_COOLDOWN_MS): void {
    this.markMemberRateLimited(modelRef, cooldownMs);
  }

  hasRoleBinding(role: keyof Pick<RoleModelBindings, "primary" | "subtask" | "utility" | "decision">): boolean {
    return Boolean(this.hostStore.getHostConfigValue<RoleModelBindings>(ROLE_BINDINGS_CONFIG_KEY)?.[role]);
  }

  resolveExecutionCandidates(sessionId: string, role: "primary" | "subtask" | "utility" | "decision" = "primary", explicitRef?: string): ExecutionCandidate[] {
    const override = role === "primary" ? this.getSessionModelOverride(sessionId) : null;
    const roles = this.getRoleBindings();
    const ref = explicitRef ?? (override?.modelRef || roles[role] || (role === "subtask" ? roles.primary : ""));
    const target = this.resolveExecutionTarget(ref);
    if (!target) return [];
    return [target, ...target.fallbackChain].map(({ modelRef, modelId, groupId, fallbackChain, ...rest }) => ({
      ...rest, ref: modelRef, model: modelId, groupId: groupId ?? null,
    }));
  }

  async runAuxiliary<T>(role: "utility" | "decision", invoke: (candidate: ExecutionCandidate) => Promise<T>): Promise<T> {
    const candidates = this.resolveExecutionCandidates("", role);
    for (const candidate of candidates) {
      try { return await invoke(candidate); }
      catch (error) {
        const safe = safeModelError(error);
        if (!retryableModelError(safe)) throw safe;
        if (candidate.sinkOnRateLimit) this.markMemberCooldown(candidate.ref, candidate.groupId);
      }
    }
    throw new ModelCatalogValidationError("角色渠道不可用");
  }

  getProviderSheet(providerId: string): { providerId: string; pickedFrom: ModelCatalogEntry[]; enabledIds: string[]; overrides: Record<string, ModelCapabilityOverride> } {
    const row = this.hostStore.getModelProviderRow(providerId);
    if (!row) throw new ModelCatalogValidationError("渠道不存在", 404);
    const overridesArr = this.hostStore.listModelOverrides(providerId);
    const overrides: Record<string, ModelCapabilityOverride> = {};
    for (const ov of overridesArr) overrides[ov.modelId] = ov;
    const enabledIds = JSON.parse(String(row.enabled_models_json || "[]")) as string[];
    const delistedSet = new Set(JSON.parse(String(row.delisted_models_json || "[]")) as string[]);
    const pickedRaw = JSON.parse(String(row.picked_from_json || "[]")) as MagpieModelInfo[];
    const quotas = this.magpieBridge.readQuotaPools();
    const manual = enabledIds.filter(id => !pickedRaw.some(m => m.id === id)).map(id => ({ id, displayName: id, contextWindow: 128_000 }));
    const pickedFrom = [...pickedRaw, ...manual].map(m => ({ ...this.buildCatalogEntry(row, m, enabledIds.includes(m.id), delistedSet.has(m.id), overrides[m.id], quotas), customAdded: !pickedRaw.includes(m) && !delistedSet.has(m.id) }));
    return { providerId, pickedFrom, enabledIds, overrides };
  }

  getCatalogSnapshot(): ModelCatalogSnapshot {
    const rows = this.hostStore.listModelProviderRows();
    const providers = rows.map((r) => this.toProviderRecord(r));
    const overrides = this.hostStore.listModelOverrides();
    const ovMap = new Map<string, ModelCapabilityOverride>();
    for (const ov of overrides) ovMap.set(`${ov.providerId}::${ov.modelId}`, ov);
    const quotaPools = this.magpieBridge.readQuotaPools();
    const groups = this.hostStore.listModelRoutingGroups().map((g) => ({
      ...g,
      activeMemberRef: g.members.find((m) => !g.disabledMembers.includes(m) && !this.isMemberCoolingDown(m)) ?? g.members[0] ?? null,
      failoverCount24h: this.failoverTimestamps.length,
    }));
    const models: ModelCatalogEntry[] = [];
    const seenRefs = new Set<string>();
    for (const g of groups) {
      if (seenRefs.has(g.ref)) continue;
      const target = this.resolveExecutionTarget(g.ref);
      if (!target || (g.source === "magpie" && target.providerId !== "magpie-local")) continue;
      const source = rows.find(row => row.id === target.providerId);
      if (!source) continue;
      const entry = this.buildCatalogEntry(source, target.modelInfo, true, false,
        ovMap.get(`${target.providerId}::${target.modelId}`), quotaPools);
      seenRefs.add(g.ref);
      models.push({ ...entry, ref: g.ref, providerId: "group", providerName: g.source === "magpie" ? "智能路由组 (Magpie)" : "智能路由组 (自建)",
        subProvider: g.source, modelId: g.ref, displayName: g.name, isGroup: true,
        customAdded: g.source === "local", note: g.note ?? null });
    }
    for (const row of rows) {
      if (Number(row.enabled) !== 1) continue;
      const pid = String(row.id);
      const enabledIds = JSON.parse(String(row.enabled_models_json || "[]")) as string[];
      const delistedSet = new Set(JSON.parse(String(row.delisted_models_json || "[]")) as string[]);
      const pickedRaw = JSON.parse(String(row.picked_from_json || "[]")) as MagpieModelInfo[];
      const byId = new Map<string, MagpieModelInfo>();
      for (const m of pickedRaw) byId.set(m.id, m);
      for (const id of enabledIds) {
        if (id.startsWith("group/")) continue;
        const info = byId.get(id) ?? { id, displayName: id, contextWindow: 128_000 };
        const entry = this.buildCatalogEntry(row, info, true, delistedSet.has(id), ovMap.get(`${pid}::${id}`), quotaPools);
        if (!seenRefs.has(entry.ref)) { seenRefs.add(entry.ref); models.push(entry); }
      }
    }
    return { magpieStatus: this.magpieBridge.getStatus(), providers, models, groups, roleBindings: this.getRoleBindings(), quotaPools, updatedAtMs: Date.now() };
  }

  private buildCatalogEntry(row: Record<string, unknown>, info: MagpieModelInfo, enabled: boolean, delisted: boolean, ov: ModelCapabilityOverride | undefined, quotaPools: QuotaPoolSummary[]): ModelCatalogEntry {
    const pid = String(row.id);
    const ref = pid === "magpie-local" ? info.id : `${pid}/${info.id}`;
    const cap = resolveModelEffortCapability(info.id, info);
    const defaultEfforts: ConcreteEffortTier[] = cap.supportedEfforts.filter((e) => e !== "on") as ConcreteEffortTier[];
    const subProvider = info.ownedBy ?? (info.id.includes("/") ? info.id.split("/")[0] : null);
    const matchedPool = subProvider ? quotaPools.find((q) => q.provider.toLowerCase() === subProvider.toLowerCase()) : undefined;
    return {
      ref, providerId: pid, providerName: pid === "magpie-local" && subProvider ? `本机 Magpie · ${subProvider}` : String(row.name),
      subProvider, modelId: info.id, displayName: ov?.displayName || info.displayName || info.id, isGroup: info.id.startsWith("group/"),
      enabled, customAdded: false, delisted, protocol: String(row.protocol) as ModelProtocolKind,
      contextWindow: ov?.contextWindow ?? info.contextWindow ?? 128_000, maxOutputTokens: ov?.maxOutputTokens ?? info.maxOutputTokens ?? 16_384,
      modalities: (ov?.modalities ?? info.modalities ?? ["text"]) as ModelModality[], reasoning: ov?.reasoning ?? info.reasoning ?? cap.supportsEffortControl,
      supportedEfforts: ov?.supportedEfforts ?? defaultEfforts, hasOverride: Boolean(ov), note: ov?.note ?? null,
      quotaPoolId: matchedPool?.id ?? null, quotaRemainingPercent: matchedPool?.remainingPercent ?? null,
      latencyMs: row.last_latency_ms == null ? null : Number(row.last_latency_ms),
    };
  }

  private toProviderRecord(row: Record<string, unknown>): ModelProviderRecord {
    const mode = String(row.auth_mode || "env") as ModelProviderRecord["authMode"];
    const envVar = row.api_key_env_var == null ? null : String(row.api_key_env_var);
    const vaultRef = row.vault_key_ref == null ? null : String(row.vault_key_ref);
    const credentialConfigured =
      mode === "magpie-bridge" ? this.magpieBridge.getStatus().online
      : mode === "loopback-none" ? isLoopbackUrl(String(row.base_url))
      : mode === "env" ? Boolean(envVar && this.env[envVar])
      : Boolean(vaultRef && this.vault.has(vaultRef));
    const pickedRaw = JSON.parse(String(row.picked_from_json || "[]")) as unknown[];
    return {
      id: String(row.id), name: String(row.name), preset: String(row.preset || "custom") as ProviderPresetId,
      iconKey: String(row.icon_key || "relay"), protocol: String(row.protocol || "openai-chat") as ModelProtocolKind,
      baseUrl: String(row.base_url), endpoints: JSON.parse(String(row.endpoints_json || "{}")),
      authMode: mode, apiKeyEnvVar: envVar, credentialConfigured, maskedTail: row.masked_tail == null ? null : String(row.masked_tail),
      enabled: Number(row.enabled) === 1, builtin: Number(row.builtin) === 1, priceRate: Number(row.price_rate ?? 1.0),
      fallbackRefs: JSON.parse(String(row.fallback_refs_json || "[]")), enabledModels: JSON.parse(String(row.enabled_models_json || "[]")),
      pickedFromCount: pickedRaw.length, delistedModels: JSON.parse(String(row.delisted_models_json || "[]")),
      lastLatencyMs: row.last_latency_ms == null ? null : Number(row.last_latency_ms),
      lastTestedAtMs: row.last_tested_at_ms == null ? null : Number(row.last_tested_at_ms),
      lastTestError: row.last_test_error == null ? null : String(row.last_test_error),
      sortOrder: Number(row.sort_order ?? 100), updatedAtMs: Number(row.updated_at_ms),
    };
  }
}
