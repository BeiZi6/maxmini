import crypto from "node:crypto";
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
import { DecisionModelService, resolveModelEffortCapability } from "../agent/decision-model-service.js";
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

function isLoopbackUrl(urlStr: string): boolean {
  try {
    const h = new URL(urlStr).hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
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
  fallbackChain: ResolvedExecutionTarget[];
  sinkOnRateLimit: boolean;
  groupId?: string;
}

export class ModelCatalogService {
  private readonly hostStore: MaxminiHostStore;
  private readonly vault: LocalCredentialVault;
  private readonly magpieBridge: MagpieBridgeService;
  private readonly runtimeConfigService?: AgentRuntimeConfigService;
  private readonly utilityService?: UtilityModelService;
  private readonly decisionService?: DecisionModelService;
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

  async syncMagpie(options?: { autoBindIfEmpty?: boolean }): Promise<{ catalog: ModelCatalogSnapshot; addedCount: number; groupCount: number }> {
    const started = Date.now();
    const st = await this.magpieBridge.probe();
    const latencyMs = Math.max(1, Date.now() - started);
    const existing = this.hostStore.getModelProviderRow("magpie-local");
    const prevEnabled = existing ? (JSON.parse(String(existing.enabled_models_json || "[]")) as string[]) : [];
    const prevSet = new Set(prevEnabled);
    const groupModels = st.models.filter((m) => m.id.startsWith("group/"));
    const allIds = st.models.map((m) => m.id);
    const addedCount = allIds.filter((id) => !prevSet.has(id)).length;
    const sortedIds = [...allIds].sort((a, b) => this.gptPriorityRank(a) - this.gptPriorityRank(b));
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
      enabled: true, builtin: true, priceRate: 1.0,
      fallbackRefsJson: existing ? String(existing.fallback_refs_json || "[]") : "[]",
      enabledModelsJson: JSON.stringify(sortedIds),
      pickedFromJson: JSON.stringify(st.models),
      delistedModelsJson: "[]",
      lastLatencyMs: st.online ? latencyMs : null,
      lastTestedAtMs: Date.now(),
      lastTestError: st.online ? null : (st.error ?? "本机 Magpie 未运行"),
      sortOrder: 0, updatedAtMs: Date.now(),
    });

    for (const gm of groupModels) {
      const slug = gm.id.replace(/^group\//, "");
      const orderedMembers = [...(gm.groupMembers ?? [])].sort((a, b) => this.gptPriorityRank(a) - this.gptPriorityRank(b));
      this.hostStore.upsertModelRoutingGroup({
        id: slug, ref: gm.id, name: gm.displayName || slug, source: "magpie",
        members: orderedMembers, disabledMembers: [], routing: "order", manualPick: null,
        affinity: "auto", sinkOnRateLimit: true, defaultEffort: "auto", note: "由本机 Magpie 同步", updatedAtMs: Date.now(),
      });
    }

    if (options?.autoBindIfEmpty && st.online && st.models.length > 0) {
      const curRoles = this.getRoleBindings();
      if (!curRoles.primary) {
        const primary = st.routedPrimaryModel ?? sortedIds[0] ?? "";
        const utility = st.routedUtilityModel ?? primary;
        const decision = st.routedDecisionModel ?? utility;
        this.updateRoleBindings({ primary, subtask: primary, utility, decision, defaultEffort: "auto" });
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
    const next: RoleModelBindings = {
      primary: patch.primary !== undefined ? patch.primary.trim() : cur.primary,
      subtask: patch.subtask !== undefined ? patch.subtask.trim() : cur.subtask,
      utility: patch.utility !== undefined ? patch.utility.trim() : cur.utility,
      decision: patch.decision !== undefined ? patch.decision.trim() : cur.decision,
      defaultEffort: patch.defaultEffort ?? cur.defaultEffort ?? "auto",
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
          baseUrl: target.baseUrl, allowKeylessLocalBaseUrl: target.baseUrl ? isLoopbackUrl(target.baseUrl) : false, effort: roles.defaultEffort,
        });
      }
    }
    if (this.utilityService && roles.utility) {
      const target = this.resolveExecutionTarget(roles.utility);
      if (target) {
        this.utilityService.updateConfig({
          provider: target.provider === "local-proxy" ? "openai-compatible" : target.provider,
          model: target.modelId, baseUrl: target.baseUrl,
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
            baseUrl: target.baseUrl, allowKeylessLocalBaseUrl: target.baseUrl ? isLoopbackUrl(target.baseUrl) : false,
          });
        }
      }
    }
  }

  getSessionModelOverride(sessionId: string): { modelRef: string; effort?: ThinkingEffortPreference } | null {
    return this.hostStore.getHostConfigValue<{ modelRef: string; effort?: ThinkingEffortPreference }>(`${SESSION_MODEL_PREFIX}${sessionId}`);
  }

  setSessionModelOverride(sessionId: string, input: { modelRef: string; effort?: ThinkingEffortPreference; applyGlobally?: boolean }): { sessionId: string; modelRef: string; effort: ThinkingEffortPreference; supportedEfforts: ConcreteEffortTier[] } {
    const modelRef = input.modelRef.trim();
    if (!modelRef) throw new ModelCatalogValidationError("modelRef is required");
    const snap = this.getCatalogSnapshot();
    const entry = snap.models.find((m) => m.ref === modelRef || m.modelId === modelRef);
    const supported = entry?.supportedEfforts ?? [];
    let eff: ThinkingEffortPreference = input.effort ?? this.getRoleBindings().defaultEffort ?? "auto";
    if (eff !== "auto" && supported.length > 0 && !supported.includes(eff as ConcreteEffortTier)) {
      eff = (supported[supported.length - 1] as ThinkingEffortPreference) ?? "auto";
    }
    this.hostStore.setHostConfigValue(`${SESSION_MODEL_PREFIX}${sessionId}`, { modelRef, effort: eff });
    if (input.applyGlobally !== false) {
      this.updateRoleBindings({ primary: modelRef, defaultEffort: eff });
    }
    return { sessionId, modelRef, effort: eff, supportedEfforts: supported };
  }

  upsertProvider(input: ModelProviderUpsertInput): ModelProviderRecord {
    const name = input.name?.trim();
    const baseUrl = input.baseUrl?.trim();
    if (!name) throw new ModelCatalogValidationError("渠道名称不能为空");
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) throw new ModelCatalogValidationError("Base URL 必须以 http:// 或 https:// 开头");
    if (input.authMode === "loopback-none" && !isLoopbackUrl(baseUrl)) throw new ModelCatalogValidationError("回环免密模式仅允许 127.0.0.1 / localhost 地址");
    if (input.authMode === "env" && (!input.apiKeyEnvVar || !/^[A-Z0-9_]{2,64}$/.test(input.apiKeyEnvVar.trim()))) throw new ModelCatalogValidationError("环境变量名须为大写字母/数字/下划线");

    const id = input.id?.trim() ? slugifyId(input.id) : slugifyId(name) || `prov-${crypto.randomUUID().slice(0, 6)}`;
    const existing = this.hostStore.getModelProviderRow(id);
    const isBuiltin = existing ? Number(existing.builtin) === 1 : id === "magpie-local";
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
      endpointsJson: JSON.stringify(input.endpoints ?? (existing ? JSON.parse(String(existing.endpoints_json || "{}")) : {})),
      authMode: input.authMode, apiKeyEnvVar: input.authMode === "env" ? (input.apiKeyEnvVar?.trim() ?? null) : null,
      vaultKeyRef, maskedTail, enabled: input.enabled ?? (existing ? Number(existing.enabled) === 1 : true),
      builtin: isBuiltin, priceRate: typeof input.priceRate === "number" && input.priceRate > 0 ? input.priceRate : existing ? Number(existing.price_rate) : 1.0,
      fallbackRefsJson: JSON.stringify(input.fallbackRefs ?? (existing ? JSON.parse(String(existing.fallback_refs_json || "[]")) : [])),
      enabledModelsJson: JSON.stringify(input.enabledModels ?? (existing ? JSON.parse(String(existing.enabled_models_json || "[]")) : [])),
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
      return envVar && this.env[envVar] ? String(this.env[envVar]) : null;
    }
    if (mode === "os-vault" && row.vault_key_ref) return this.vault.get(String(row.vault_key_ref));
    return null;
  }

  async fetchProviderModels(providerId: string): Promise<{ pickedFromCount: number; newModels: string[]; delistedModels: string[]; models: ModelCatalogEntry[] }> {
    if (providerId === "magpie-local") {
      const res = await this.syncMagpie({ autoBindIfEmpty: false });
      const models = res.catalog.models.filter((m) => m.providerId === "magpie-local");
      return { pickedFromCount: models.length, newModels: [], delistedModels: [], models };
    }
    const row = this.hostStore.getModelProviderRow(providerId);
    if (!row) throw new ModelCatalogValidationError("渠道不存在", 404);
    const baseUrl = String(row.base_url).replace(/\/+$/, "");
    const protocol = String(row.protocol) as ModelProtocolKind;
    const apiKey = this.resolveProviderApiKey(row);
    const url = protocol === "google-gemini" ? `${baseUrl}/models` : baseUrl.endsWith("/v1") ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey) {
      if (protocol === "anthropic-messages") { headers["x-api-key"] = apiKey; headers["anthropic-version"] = "2023-06-01"; }
      else if (protocol === "google-gemini") { headers["x-goog-api-key"] = apiKey; }
      else { headers.Authorization = `Bearer ${apiKey}`; }
    }
    const started = Date.now();
    const resp = await this.fetchImpl(url, { method: "GET", headers, signal: AbortSignal.timeout(8_000) });
    const latencyMs = Math.max(1, Date.now() - started);
    if (!resp.ok) throw new ModelCatalogValidationError(`拉取远端模型失败: HTTP ${resp.status}`, 502);
    const json = (await resp.json()) as { data?: Array<Record<string, unknown>>; models?: Array<Record<string, unknown>> };
    const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    const parsed: MagpieModelInfo[] = [];
    for (const item of list) {
      const id = String(item.id ?? item.name ?? "").replace(/^models\//, "").trim();
      if (!id) continue;
      parsed.push({
        id, displayName: String(item.display_name ?? item.displayName ?? id),
        ownedBy: typeof item.owned_by === "string" ? item.owned_by : undefined,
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
    const delistedModels = prevEnabled.filter((id) => !fetchedSet.has(id));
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
    const merged = [...new Set([...enabledModels, ...customAdditions].map((s) => s.trim()).filter(Boolean))];
    const picked = JSON.parse(String(row.picked_from_json || "[]")) as MagpieModelInfo[];
    const pickedSet = new Set(picked.map((m) => m.id));
    for (const add of customAdditions) {
      const clean = add.trim();
      if (clean && !pickedSet.has(clean)) {
        picked.push({ id: clean, displayName: clean, contextWindow: 128_000, maxOutputTokens: 16_384 });
        pickedSet.add(clean);
      }
    }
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
      return { ok: false, latencyMs, statusCode: 502, error: err instanceof Error ? err.message : String(err) };
    }
  }

  upsertOverride(ov: Omit<ModelCapabilityOverride, "updatedAtMs">): ModelCapabilityOverride {
    const full: ModelCapabilityOverride = { ...ov, updatedAtMs: Date.now() };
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
    const members = [...new Set(input.members.map((m) => m.trim()).filter(Boolean))];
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
    const full: ModelRoutingGroup = { ...input, id, ref, members, disabledMembers: input.disabledMembers ?? [], updatedAtMs: Date.now() };
    this.hostStore.upsertModelRoutingGroup(full);
    return full;
  }

  deleteRoutingGroup(id: string): boolean {
    return this.hostStore.deleteModelRoutingGroup(id.replace(/^group\//, ""));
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
    const ref = modelRef.trim();
    if (!ref) return null;
    const now = Date.now();
    if (ref.startsWith("group/")) {
      const group = this.hostStore.listModelRoutingGroups().find((g) => g.ref === ref);
      if (group && group.source === "local" && group.members.length > 0) {
        const disabled = new Set(group.disabledMembers);
        let activeRefs = group.members.filter((m) => !disabled.has(m));
        if (group.routing === "manual" && group.manualPick && activeRefs.includes(group.manualPick)) {
          activeRefs = [group.manualPick, ...activeRefs.filter((m) => m !== group.manualPick)];
        } else {
          const healthy = activeRefs.filter((m) => !this.isMemberCoolingDown(m, now));
          const cooled = activeRefs.filter((m) => this.isMemberCoolingDown(m, now));
          activeRefs = [...healthy, ...cooled];
        }
        const resolved = activeRefs.map((m) => this.resolveDirectTarget(m)).filter((x): x is ResolvedExecutionTarget => x !== null);
        if (resolved.length > 0) {
          return { ...resolved[0]!, groupId: group.id, sinkOnRateLimit: group.sinkOnRateLimit, fallbackChain: resolved.slice(1) };
        }
      }
    }
    return this.resolveDirectTarget(ref);
  }

  private resolveDirectTarget(ref: string): ResolvedExecutionTarget | null {
    const rows = this.hostStore.listModelProviderRows();
    for (const row of rows) {
      const pid = String(row.id);
      if (pid === "magpie-local") continue;
      if (ref.startsWith(`${pid}/`)) {
        const modelId = ref.slice(pid.length + 1);
        const protocol = String(row.protocol) as ModelProtocolKind;
        const preset = String(row.preset) as ProviderPresetId;
        const fallbackRefs = JSON.parse(String(row.fallback_refs_json || "[]")) as string[];
        return {
          modelRef: ref, providerId: pid, modelId,
          provider: mapPresetToAgentProvider(preset, protocol),
          apiFormat: mapProtocolToAgentFormat(protocol),
          baseUrl: String(row.base_url), apiKey: this.resolveProviderApiKey(row),
          fallbackChain: fallbackRefs.map((f) => this.resolveDirectTarget(f)).filter((x): x is ResolvedExecutionTarget => x !== null),
          sinkOnRateLimit: true,
        };
      }
    }
    const magRow = this.hostStore.getModelProviderRow("magpie-local");
    const baseUrl = magRow ? String(magRow.base_url) : "http://127.0.0.1:3425/v1";
    return {
      modelRef: ref, providerId: "magpie-local", modelId: ref, provider: "local-proxy",
      apiFormat: /codex|astra/i.test(ref) ? "openai-responses" : "openai-chat",
      baseUrl, apiKey: null, fallbackChain: [], sinkOnRateLimit: true,
    };
  }

  markMemberCooldown(modelRef: string, _groupId?: string | null, cooldownMs = DEFAULT_COOLDOWN_MS): void {
    this.markMemberRateLimited(modelRef, cooldownMs);
  }

  resolveExecutionCandidates(
    sessionId: string,
    role: "primary" | "subtask" | "utility" | "decision" = "primary"
  ): Array<{
    ref: string;
    providerId: string;
    provider: AgentModelProvider;
    apiFormat: AgentApiFormat;
    model: string;
    baseUrl: string | null;
    apiKey: string | null;
    groupId: string | null;
    sinkOnRateLimit: boolean;
  }> {
    const override = role === "primary" ? this.getSessionModelOverride(sessionId) : null;
    const roles = this.getRoleBindings();
    const primaryRef = override?.modelRef || roles[role] || roles.primary;
    if (!primaryRef) return [];
    const groupId = primaryRef.startsWith("group/") ? primaryRef.slice(6) : null;
    const target = this.resolveExecutionTarget(primaryRef);
    if (!target) return [];
    const toCand = (t: ResolvedExecutionTarget) => ({
      ref: t.modelRef,
      providerId: t.providerId,
      provider: t.provider,
      apiFormat: t.apiFormat,
      model: t.modelId,
      baseUrl: t.baseUrl,
      apiKey: t.apiKey,
      groupId,
      sinkOnRateLimit: true,
    });
    const out = [toCand(target)];
    for (const fbTarget of target.fallbackChain) {
      if (fbTarget && !out.some((x) => x.ref === fbTarget.modelRef)) {
        out.push(toCand(fbTarget));
      }
    }
    return out;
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
    const pickedFrom = pickedRaw.map((m) => this.buildCatalogEntry(row, m, enabledIds.includes(m.id), delistedSet.has(m.id), overrides[m.id], quotas));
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
      seenRefs.add(g.ref);
      models.push({
        ref: g.ref, providerId: "group", providerName: g.source === "magpie" ? "智能路由组 (Magpie)" : "智能路由组 (自建)",
        subProvider: g.source, modelId: g.ref, displayName: g.name, isGroup: true, enabled: true,
        customAdded: g.source === "local", delisted: false, protocol: "openai-chat", contextWindow: 922_000,
        maxOutputTokens: 64_000, modalities: ["text", "image"], reasoning: true, supportedEfforts: ["low", "medium", "high", "xhigh"],
        hasOverride: false, note: g.note ?? `${g.members.length} 节点自动回退`, quotaRemainingPercent: quotaPools[0]?.remainingPercent ?? null,
      });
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
