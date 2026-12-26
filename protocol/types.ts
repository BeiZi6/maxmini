/**
 * Shared Maxmini cross-platform protocol types (Host <-> Dual Relay <-> iOS 26.0+).
 * User-facing steward display name is always "Sunny"; internal runtime agent stays "bunny".
 * Outbound turn completion field is standardized as `endTurn`.
 */

export const MAXMINI_E2E_MARKER = "__maxmini_e2e__" as const;
export const MAXMINI_STEWARD_NAME = "Sunny" as const;
export const INTERNAL_BUNNY_AGENT_NAME = "bunny" as const;
export const MAXMINI_PROTOCOL_VERSION = 2 as const;
export const MAXMINI_MIN_CLIENT_PROTOCOL_VERSION = 1 as const;
export const MAXMINI_HOST_VERSION = "0.3.0" as const;
export const MAXMINI_BONJOUR_SERVICE_TYPE = "_maxmini._tcp" as const;

export type AssignmentState =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "stopped"
  | "waiting_approval"
  | "waiting_answer"
  | "review_failed"
  | "cancelled"
  | "taken_over"
  | "stalled";

export type OrbState =
  | "idle"
  | "thinking"
  | "searching"
  | "working"
  | "solving"
  | "shaping"
  | "awaiting"
  | "done"
  | "error";

export type WorkingStateKind = "correction" | "constraint" | "open_question" | "context_gap";

export type ArtifactRole = "deliverable" | "evidence";

export type PermissionDecision = "allowOnce" | "allowAlways" | "deny";

export type DeliveryLedgerStatus = "pending" | "sent" | "failed";

export interface SpaceRecord {
  id: string;
  name: string;
  goal: string;
  uiColor?: string | null;
  projects: string[];
  context: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SpaceContextDocument {
  spaceId: string;
  content: string;
  revision: string | number;
  revisionHash?: string;
  sections: Record<string, string>;
}

export interface WorkingStateEntry {
  id: string;
  kind: WorkingStateKind;
  content: string;
  status: "active" | "closed" | "superseded" | "expired";
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AssignmentRecord {
  sessionId: string;
  assignerSessionId: string;
  spaceId: string | null;
  title: string;
  state: AssignmentState;
  model: string | null;
  workspaceDir: string | null;
  verdict: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ArtifactRecord {
  id: string;
  spaceId: string | null;
  sessionId: string;
  turnId?: string | null;
  name: string;
  path: string;
  role: ArtifactRole;
  mimeType: string;
  size: number;
  deliveredAtMs: number;
  version?: string | null;
  revision?: number;
  readVersion?: string | null;
  revoked?: boolean;
  superseded?: boolean;
  grantState?: "none" | "active" | "revoked" | "expired";
  grants?: { id: string; expiresAtMs: number }[];
}

export interface ActiveTaskNode {
  review?: string;
  verdictResult?: string;
  completionReason?: string;
  reportPending?: boolean;
  awaitingSync?: boolean;
  sessionId: string;
  assignerSessionId: string;
  title: string;
  state: AssignmentState;
  orbState: OrbState;
  model: string | null;
  workspaceDir: string | null;
  latestDeliverableName: string | null;
  updatedAtMs: number;
}

export interface SpaceWorkbenchCard {
  releasedCount?: number;
  reviewPassedCount?: number;
  reportPendingCount?: number;
  reviewingCount?: number;
  stoppedCount?: number;
  spaceId: string;
  name: string;
  goal: string;
  uiColor: string | null;
  latestProgress: string;
  suggestedNextSteps: string;
  totalTaskCount: number;
  runningCount: number;
  awaitingCount: number;
  endedCount: number;
  failedCount?: number;
  stalledCount?: number;
  activeTasks: ActiveTaskNode[];
  endedTasks?: ActiveTaskNode[];
  lastActivityAtMs: number;
}

export interface SpaceCompactItem {
  spaceId: string;
  name: string;
  uiColor: string | null;
  latestProgress: string;
  totalTaskCount: number;
  endedCount: number;
  lastActivityAtMs: number;
}

export interface WorkbenchSnapshot {
  asOfMs?: number;
  stale?: boolean;
  partial?: boolean;
  inProgressSpaces: SpaceWorkbenchCard[];
  inactiveSpaces: SpaceCompactItem[];
  asOfSeq: number;
}

export interface PendingPermissionRequest {
  originTaskId?: string | null;
  turnId?: string | null;
  toolCallId?: string | null;
  allowAlwaysSupported?: boolean;
  canonicalScope?: string | null;
  version?: number;
  expiresAtMs?: number | null;
  status?: "pending" | "approved" | "denied" | "expired";
  decidedBy?: string | null;
  decidedDecision?: PermissionDecision | null;
  requestId: string;
  sessionId: string;
  spaceId: string | null;
  fingerprint: string;
  toolName: string;
  summary: string;
  commandLine?: string | null;
  riskLevel: "low" | "medium" | "high";
  createdAtMs: number;
}

export interface QuestionnaireOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface QuestionnaireStep {
  allowFreeText?: boolean;
  id: string;
  question: string;
  selectionMode: "single" | "multiple";
  options: QuestionnaireOption[];
}

export interface PendingQuestionnaire {
  version?: number;
  async?: boolean;
  originTaskId?: string | null;
  status?: "pending" | "answered" | "dismissed" | "expired";
  requestId: string;
  agentName: string;
  sessionId: string;
  spaceId: string | null;
  title: string;
  steps: QuestionnaireStep[];
  createdAtMs: number;
}

export interface AskQuestionnaireReplyAnswer {
  stepId: string;
  selectedOptionIds: string[];
  freeText?: string;
}

export interface SendToUserBoundaryEvent {
  sessionId: string;
  turnId: string;
  toolCallId: string;
  messages: string[];
  quoteQuestion?: boolean;
  endTurn: boolean;
  linkedTaskIds?: string[];
}

export interface MainTurnEndedEvent {
  sessionId: string;
  turnId: string;
  status: "completed" | "failed" | "cancelled";
  committedMessages: Array<{
    toolCallId: string;
    segmentIndex: number;
    markdown: string;
    endTurn: boolean;
    linkedTaskIds?: string[];
  }>;
  plainTextEndingFollowUp?: string | null;
  terminalError?: string | null;
  turnDeliverables: ArtifactRecord[];
}

export interface BunnyEventFrame<TPayload = Record<string, unknown>> {
  seq: number;
  ts: number;
  type:
    | "bunny.message.delta"
    | "bunny.message.committed"
    | "bunny.deliverables.attached"
    | "bunny.workbench.space_updated"
    | "bunny.workbench.task_updated"
    | "bunny.permission.ask"
    | "bunny.permission.resolved"
    | "bunny.questionnaire.ask"
    | "bunny.questionnaire.state"
    | "bunny.typing"
    | "bunny.seq_expired"
    | "bunny.thread.title_updated"
    | "bunny.utility.config_updated"
    | "bunny.dynamic.modules_updated"
    | "bunny.turn.thinking_delta"
    | "bunny.turn.tool_progress"
    | "bunny.turn.effort_decided"
    | "bunny.usage.updated"
    | "bunny.magpie.status"
    | (string & {});
  idempotencyKey?: string;
  payload: TPayload;
}

export interface ScreenStatusFrame {
  type: "status";
  epochId: number;
  target: { kind: "display" | "window"; id: number | string; appName?: string; title?: string };
  sourceSize: { w: number; h: number; scale: number };
  secureDesktop: boolean;
  cursorHiddenInStream: boolean;
  codecs: Array<"video/H265" | "video/H264" | "image/jpeg">;
}

export interface ScreenInputAckFrame {
  type: "input_ack";
  seq: number;
  dropped?: "epoch_mismatch" | "secure_desktop_blocked" | "timeout";
  currentEpochId?: number;
}

export interface E2EInitiatorHi {
  marker: typeof MAXMINI_E2E_MARKER;
  type: "hi";
  v: 1;
  deviceId: string;
  epk_i: string;
  n_i: string;
}

export interface E2EResponderHi {
  marker: typeof MAXMINI_E2E_MARKER;
  type: "hi";
  v: 1;
  hostName: string;
  stewardName: typeof MAXMINI_STEWARD_NAME;
  epk_r: string;
  n_r: string;
  cr: string;
}

export interface E2EInitiatorOk {
  marker: typeof MAXMINI_E2E_MARKER;
  type: "ok";
  ci: string;
}

export interface E2EEncryptedEnvelope {
  marker: typeof MAXMINI_E2E_MARKER;
  type: "data";
  nonce: number;
  ct: string;
  tag: string;
}

// ============================================================================
// M2 Utility / Helper Model Suite (Decoupled from Sunny Primary Reasoning Model)
// ============================================================================

export type UtilityModelProvider =
  | "openai"
  | "anthropic"
  | "google"
  | "openai-compatible"
  | "local-fallback";

export type UtilityModelThinkingMode = "off" | "minimal" | "auto";
export type UtilitySourceKind = "remote-model" | "local-fallback";

export type UtilityFeatureKey =
  | "autoTitle"
  | "promptOptimize"
  | "promptGenerate"
  | "quickSuggestions"
  | "sessionSummary"
  | "dictationPolish"
  | "liveTranslate"
  | "toolGroupSummary"
  | "gitCommitAndSlug"
  | "memoryAndSkillExtract";

export type UtilityModelFeatureFlags = Record<UtilityFeatureKey, boolean>;

export interface UtilityModelOverrideConfig {
  enabled: boolean;
  provider: UtilityModelProvider;
  model: string;
  baseUrl: string | null;
  apiKeyEnvVar: string;
}

export interface UtilityModelConfig {
  provider: UtilityModelProvider;
  model: string;
  baseUrl: string | null;
  apiKeyEnvVar: string;
  thinkingMode: UtilityModelThinkingMode;
  timeoutMs: number;
  translationOverride: UtilityModelOverrideConfig;
  features: UtilityModelFeatureFlags;
  updatedAtMs: number;
}

export interface UtilityModelConfigView extends UtilityModelConfig {
  apiKeyConfigured: boolean;
  translationApiKeyConfigured: boolean;
  effectiveMode: UtilitySourceKind;
}

export interface UtilityModelConfigPatch {
  provider?: UtilityModelProvider;
  model?: string;
  baseUrl?: string | null;
  apiKeyEnvVar?: string;
  thinkingMode?: UtilityModelThinkingMode;
  timeoutMs?: number;
  translationOverride?: Partial<UtilityModelOverrideConfig>;
  features?: Partial<UtilityModelFeatureFlags>;
}

export interface UtilityMeta {
  source: UtilitySourceKind;
  provider: UtilityModelProvider;
  model: string;
  latencyMs: number;
  fallbackReason?: string | null;
}

export interface UtilityModelTestResult extends UtilityMeta {
  ok: boolean;
  message: string;
}

export interface UtilityTitleRequest {
  sessionId?: string;
  spaceId?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  maxLength?: number;
  language?: string;
  customInstructions?: string;
}

export interface UtilityTitleResult extends UtilityMeta {
  title: string;
  sessionId?: string;
  spaceId?: string;
}

export interface UtilityPromptOptimizeRequest {
  draft: string;
  mode?: "chat" | "task" | "remote";
  language?: string;
  contextSummary?: string;
}

export interface UtilityPromptOptimizeResult extends UtilityMeta {
  originalDraft: string;
  optimizedPrompt: string;
  preservedTokens: string[];
}

export interface UtilityPromptGenerateRequest {
  goal: string;
  kind?: "task" | "code" | "research" | "image";
  constraints?: string[];
  audience?: string;
  language?: string;
}

export interface UtilityPromptGenerateResult extends UtilityMeta {
  prompt: string;
  kind: "task" | "code" | "research" | "image";
}

export interface UtilityQuickSuggestionsRequest {
  assistantMessage: string;
  recentUserMessage?: string;
  maxSuggestions?: number;
}

export interface UtilityQuickSuggestionsResult extends UtilityMeta {
  suggestions: string[];
}

export interface UtilitySummarizeRequest {
  sessionId?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  mode?: "progress" | "compact" | "daily";
  maxBullets?: number;
}

export interface UtilitySummarizeResult extends UtilityMeta {
  summary: string;
  bullets: string[];
  suggestedNextSteps: string[];
  estimatedTokensSaved: number;
}

export interface UtilityDictationPolishRequest {
  transcript: string;
  language?: string;
  contextHint?: string;
}

export interface UtilityDictationPolishResult extends UtilityMeta {
  originalTranscript: string;
  polishedText: string;
}

export interface UtilityLiveTranslateRequest {
  blocks: string[];
  targetLanguage: string;
  sourceLanguage?: string;
}

export interface UtilityLiveTranslateResult extends UtilityMeta {
  targetLanguage: string;
  translations: Array<string | null>;
}

export interface UtilityToolGroupSummaryRequest {
  tools: Array<{ name: string; target?: string; status?: "running" | "done" | "error" }>;
  language?: string;
}

export interface UtilityToolGroupSummaryResult extends UtilityMeta {
  label: string;
  count: number;
}

export interface UtilityGitCommitRequest {
  diffSummary: string;
  files?: string[];
  language?: "en" | "zh" | "zh-TW" | "ja" | "ko";
  conventional?: boolean;
}

export interface UtilityGitCommitResult extends UtilityMeta {
  subject: string;
  body: string;
  fullMessage: string;
}

export interface UtilitySlugRequest {
  text: string;
  prefix?: string;
}

export interface UtilitySlugResult extends UtilityMeta {
  slug: string;
  branchName: string;
  goal: string;
}

export interface UtilityExtractRequest {
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  bashCommand?: string;
}

export interface UtilityExtractResult extends UtilityMeta {
  memories: Array<{ kind: WorkingStateKind; content: string }>;
  skillCandidates: Array<{ name: string; trigger: string; summary: string }>;
  bashRisk?: { level: "low" | "medium" | "high"; reason: string } | null;
}

// ============================================================================
// M2.5 Decoupled Updates, Capabilities, Dynamic Schema Modules & CLI / Pairing
// ============================================================================

export interface ReleaseTracksInfo {
  hostTrack: "host-v*";
  iosTrack: "ios-v*";
  hostVersion: string;
  iosMinVersion: string;
  decoupledUpdates: boolean;
}

export type DynamicFieldKind = "boolean" | "enum" | "string" | "number";

export interface DynamicFieldOption {
  value: string;
  label: string;
}

export interface DynamicFieldSchema {
  key: string;
  label: string;
  description?: string;
  kind: DynamicFieldKind;
  value: boolean | string | number;
  options?: DynamicFieldOption[];
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
}

export interface DynamicActionSchema {
  actionId: string;
  label: string;
  description?: string;
  icon?: string;
  style?: "primary" | "secondary" | "destructive";
}

export interface DynamicModuleSchema {
  moduleId: string;
  title: string;
  subtitle?: string;
  category: string;
  icon?: string;
  version: string;
  minClientProtocolVersion: number;
  fields: DynamicFieldSchema[];
  actions: DynamicActionSchema[];
  updatedAtMs: number;
}

export interface DynamicActionExecutionResult {
  ok: boolean;
  actionId: string;
  moduleId: string;
  message: string;
  data?: Record<string, unknown>;
  executedAtMs: number;
}

export interface PairingShortCodePayload {
  code: string;
  formattedCode: string;
  deviceId: string;
  hostName: string;
  pairingUri: string;
  primaryRelayOrigin: string;
  backupRelayOrigin?: string | null;
  lanAddress?: string | null;
  expiresAtMs: number;
  ttlSeconds: number;
}

export interface PairingRedeemResult {
  hostDeviceId: string;
  hostName: string;
  primaryRelayOrigin: string;
  backupRelayOrigin?: string | null;
  lanAddress?: string | null;
  pairingSecretB64Url: string;
  pairingUri: string;
  protocolVersion: number;
  hostVersion: string;
}

export interface HostVersionStatus {
  hostVersion: string;
  protocolVersion: number;
  minClientProtocolVersion: number;
  capabilities: string[];
  releaseTracks: ReleaseTracksInfo;
  updateStatus: "up-to-date" | "update-available";
  checkedAtMs: number;
}

export interface DoctorCheckItem {
  id: string;
  label: string;
  status: "ok" | "warn" | "fail";
  detail: string;
  hint?: string;
}

export interface DoctorReport {
  ok: boolean;
  hostVersion: string;
  protocolVersion: number;
  platform: string;
  nodeVersion: string;
  dataDir: string;
  checks: DoctorCheckItem[];
  checkedAtMs: number;
}

// ============================================================================
// Live Agent Harness Runtime & Pluggable Pi-Style WebSearch Contracts
// ============================================================================

export type AgentRuntimeMode = "live" | "contract";

export type AgentModelProvider =
  | "openai-compatible"
  | "openai"
  | "anthropic"
  | "google"
  | "local-proxy";

export type AgentApiFormat =
  | "auto"
  | "openai-responses"
  | "openai-chat"
  | "anthropic-messages"
  | "google-generate";

export type ThinkingEffortPreference = "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

export type ResolvedModelEffort = "off" | "on" | "minimal" | "low" | "medium" | "high" | "xhigh";

export type ModelEffortCapabilityKind = "multi_tier" | "binary" | "fixed_only";

export interface ModelEffortCapability {
  kind: ModelEffortCapabilityKind;
  supportedEfforts: ResolvedModelEffort[];
  supportsEffortControl: boolean;
  defaultEffort: ThinkingEffortPreference;
}

export interface DecisionModelConfig {
  enabled: boolean;
  provider: AgentModelProvider;
  apiFormat: AgentApiFormat;
  model: string;
  baseUrl: string | null;
  apiKeyEnvVar: string;
  allowKeylessLocalBaseUrl: boolean;
  timeoutMs: number;
  updatedAtMs: number;
}

export type DecisionEffortSource =
  | "manual"
  | "fixed-model"
  | "fast-rule"
  | "session-continuity"
  | "cache"
  | "decision-model"
  | "heuristic-fallback";

export interface DecisionModelResult {
  mode: ThinkingEffortPreference;
  wantedEffort: ResolvedModelEffort | null;
  resolvedEffort: ResolvedModelEffort | null;
  source: DecisionEffortSource;
  decisionModel: string | null;
  latencyMs: number;
  reason: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

export interface AgentRuntimeConfig {
  mode: AgentRuntimeMode;
  provider: AgentModelProvider;
  apiFormat: AgentApiFormat;
  model: string;
  baseUrl: string | null;
  apiKeyEnvVar: string;
  allowKeylessLocalBaseUrl: boolean;
  maxTurns: number;
  timeoutMs: number;
  permissionMode: "default" | "strict" | "auto-read";
  effort?: ThinkingEffortPreference;
  updatedAtMs: number;
}

export interface AgentRuntimeConfigView extends AgentRuntimeConfig {
  effectiveMode: "live-harness" | "contract";
  apiKeyConfigured: boolean;
  ready: boolean;
  missingReason?: string;
  loadedTools: string[];
  effortCapability?: ModelEffortCapability;
  upstreamHarness: {
    repo: string;
    tag: string;
    commit: string;
    license: string;
  };
}

export type SearchPluginKind = "mcp" | "searxng" | "cli" | "byok-api" | "custom";

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source?: string;
  publishedAt?: string;
}

export interface SearchAttemptRecord {
  pluginId: string;
  pluginName: string;
  ok: boolean;
  statusCode?: number;
  error?: string;
  durationMs: number;
}

export interface SearchResponsePayload {
  ok: boolean;
  query: string;
  providerId: string | null;
  providerName: string | null;
  answer: string;
  results: SearchResultItem[];
  citations: Array<{ title: string; url: string }>;
  attempts: SearchAttemptRecord[];
  durationMs: number;
  error?: string;
}

export interface WebFetchResultPayload {
  ok: boolean;
  url: string;
  finalUrl: string;
  status: number;
  mimeType: string;
  title: string;
  markdown: string;
  byteLength: number;
  truncated: boolean;
  durationMs: number;
  error?: string;
}

export interface SearchPluginStatusItem {
  id: string;
  name: string;
  kind: SearchPluginKind;
  priority: number;
  enabled: boolean;
  available: boolean;
  requiresApiKey: boolean;
  reason?: string;
  origin: "builtin" | "directory-plugin" | "programmatic";
}

export interface LocalMcpSearchSettings {
  enabled: boolean;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  url: string | null;
  toolName: string;
  queryArgName: string;
  timeoutMs: number;
  headersEnvVar: string | null;
}

export interface SearchConfig {
  enabled: boolean;
  defaultPlugin: string;
  fallbackEnabled: boolean;
  timeoutMs: number;
  maxResults: number;
  pluginDirs: string[];
  localMcp: LocalMcpSearchSettings;
  searxngBaseUrl: string | null;
  localCliCommand: string | null;
  localCliArgs: string[];
  tavilyApiKeyEnvVar: string;
  braveApiKeyEnvVar: string;
  exaApiKeyEnvVar: string;
  updatedAtMs: number;
}

export interface SearchConfigView extends SearchConfig {
  ready: boolean;
  availablePlugins: string[];
  plugins: SearchPluginStatusItem[];
}

// ============================================================================
// MiniMax Code Plugin V1 & SKILL.md Native Compatibility Contracts
// ============================================================================

export type ExtensionSourceKind = "project" | "maxmini" | "minimax-readonly";

export type ExtensionDiagnosticSeverity = "error" | "warn" | "info";

export interface ExtensionDiagnostic {
  severity: ExtensionDiagnosticSeverity;
  code: string;
  message: string;
  source: ExtensionSourceKind;
  path?: string;
  targetId?: string;
}

export type PluginHookEventName =
  | "SessionStart"
  | "SessionEnd"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PermissionRequest"
  | "PostToolUse"
  | "SubagentStart"
  | "SubagentStop"
  | "Stop"
  | "PreCompact"
  | "PostCompact";

export interface SkillSummary {
  /** Qualified skill ID: `<skillName>` for standalone skills, `<pluginName>:<skillName>` for plugin skills. */
  id: string;
  name: string;
  pluginName?: string;
  description: string;
  descriptions?: Record<string, string>;
  displayNames?: Record<string, string>;
  source: ExtensionSourceKind;
  sourceLabel: string;
  readOnly: boolean;
  enabled: boolean;
  effectiveEnabled: boolean;
  filePath: string;
  baseDir: string;
  referenceCount: number;
  shadowedSources?: ExtensionSourceKind[];
}

export interface SkillDetail extends SkillSummary {
  body: string;
  referenceFiles: string[];
}

export interface PluginMcpServerSummary {
  id: string;
  pluginName: string;
  serverName: string;
  transport: "stdio" | "streamable-http" | "sse";
  description?: string;
  timeoutMs: number;
  command?: string;
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  enabled: boolean;
  status: "idle" | "ready" | "error" | "disabled";
  tools: Array<{ name: string; registeredName: string; description?: string }>;
  lastError?: string;
}

export interface PluginSubagentSummary {
  /** Scoped delegation ID: `<pluginName>:<agentName>`. */
  id: string;
  pluginName: string;
  name: string;
  displayName?: string;
  description: string;
  tools?: string[];
  disallowedTools?: string[];
  mcpServers?: string[];
  skills?: string[];
  model?: string;
  effort?: string;
  enabled: boolean;
  filePath: string;
}

export interface PluginHookSummary {
  pluginName: string;
  event: PluginHookEventName;
  matcher?: string;
  timeoutSec: number;
  sourceFile: string;
  enabled: boolean;
}

export interface PluginSummary {
  id: string;
  name: string;
  displayName?: string;
  version: string;
  description: string;
  author: string;
  category: string;
  exampleQueries: string[];
  source: ExtensionSourceKind;
  sourceLabel: string;
  readOnly: boolean;
  enabled: boolean;
  rootDir: string;
  manifestPath: string;
  apps: string[];
  skills: string[];
  mcpServers: string[];
  subagents: string[];
  hookCount: number;
  diagnosticCount: number;
  shadowedSources?: ExtensionSourceKind[];
}

export interface ExtensionsConfig {
  compatibilityReadOnlyEnabled: boolean;
  includeCompatSkillDirs: boolean;
  mcpEnabled: boolean;
  hooksEnabled: boolean;
  allowReadOnlyPluginHooks: boolean;
  pluginOverrides: Record<string, boolean>;
  skillOverrides: Record<string, boolean>;
  updatedAtMs: number;
}

export interface ExtensionSourceSummary {
  kind: ExtensionSourceKind;
  label: string;
  readOnly: boolean;
  active: boolean;
  paths: string[];
}

export interface ExtensionsHealthSummary {
  compatibilityReadOnlyEnabled: boolean;
  pluginsTotal: number;
  pluginsEnabled: number;
  skillsTotal: number;
  skillsEnabled: number;
  mcpServersReady: number;
  subagentsCount: number;
  hooksCount: number;
  diagnosticsErrorCount: number;
}

export interface ExtensionsSnapshot {
  config: ExtensionsConfig;
  sources: ExtensionSourceSummary[];
  plugins: PluginSummary[];
  skills: SkillSummary[];
  subagents: PluginSubagentSummary[];
  mcpServers: PluginMcpServerSummary[];
  hooks: PluginHookSummary[];
  diagnostics: ExtensionDiagnostic[];
  stats: ExtensionsHealthSummary;
  loadedAtMs: number;
}

// ============================================================================
// Plain-Direct Bare-IP Relay & Two-Layer Device Authentication Contracts
// ============================================================================

export interface PairedClientDeviceRecord {
  clientDeviceId: string;
  clientName: string;
  createdAtMs: number;
  lastSeenAtMs: number;
  revokedAtMs: number | null;
  status: "active" | "revoked";
}

export interface PairedDevicesListResponse {
  devices: PairedClientDeviceRecord[];
  activeCount: number;
  revokedCount: number;
}

export interface DeviceAuthRequestFrame {
  type: "device_auth";
  hostDeviceId: string;
  clientDeviceId: string;
  clientName?: string;
  authToken?: string;
  pairingSecret?: string;
}

export interface DeviceAuthOkFrame {
  type: "device_auth_ok";
  issuedClientToken: string;
  hostDeviceId?: string;
  clientDeviceId?: string;
}

export interface DeviceAuthErrorFrame {
  type: "device_auth_error";
  reason: string;
  message: string;
}

export interface PlainRelayHttpRequestFrame {
  kind: "http";
  rpcId: string;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface PlainRelayHttpResponseFrame {
  kind: "http_response";
  rpcId: string;
  status: number;
  body: unknown;
}

export interface PlainRelayWsSubscribeFrame {
  kind: "ws_subscribe";
  stream: "bunny" | "screen" | string;
  afterSeq?: number;
}

export interface PlainRelayWsEventFrame {
  kind: "ws_event";
  stream: "bunny" | "screen" | string;
  event: unknown;
}

export interface PlainRelayScreenOpenFrame {
  kind: "screen_open";
  hostDeviceId?: string;
  clientDeviceId?: string;
}

export interface PlainRelayScreenInputFrame {
  kind: "screen_input";
  payload: unknown;
}

export interface PlainRelayScreenFrame {
  kind: "screen_frame";
  mxsfBase64?: string;
  jpegBase64?: string;
}

export interface PlainRelayScreenControlFrame {
  kind: "screen_event" | "screen_status" | "screen_ack";
  payload: unknown;
}

export interface PlainRelayScreenCloseFrame {
  kind: "screen_close";
  reason?: string;
}

// ============================================================================
// V3 Native Local Magpie Bridge & T3-Style Usage/Quota Ledger Contracts
// ============================================================================

export interface MagpieModelInfo {
  id: string;
  displayName: string;
  ownedBy?: string;
  contextWindow: number;
  maxOutputTokens?: number;
  modalities?: ModelModality[];
  isGroup?: boolean;
  groupMembers?: string[];
  reasoning?: boolean;
  reasoningLevels?: string[];
  pricing?: {
    prompt?: number;
    completion?: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
}

export interface MagpieBridgeStatus {
  detected: boolean;
  online: boolean;
  configDirFound: boolean;
  endpoint: string | null;
  version: string | null;
  hostName: string | null;
  routedPrimaryModel: string | null;
  routedUtilityModel: string | null;
  routedDecisionModel: string | null;
  mcpSearchReady: boolean;
  mcpSearchUrl: string | null;
  modelCount: number;
  models: MagpieModelInfo[];
  checkedAtMs: number;
  error?: string;
}

export type UsageSourceKind = "chat" | "utility" | "subtask" | "decision";

export interface UsageEventRecord {
  eventId: string;
  tsMs: number;
  dayKey: string;
  sessionId: string;
  spaceId: string | null;
  turnId: string | null;
  sourceKind: UsageSourceKind;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  unattributedTokens?: number;
  estimatedCostUsd: number;
  contextFillTokens: number;
  contextWindowLimit: number;
  reasoningTokens?: number;
  latencyMs: number;
  estimated?: boolean;
}

export interface UsageWindowAggregate {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  unattributedTokens?: number;
  totalTokens: number;
  estimatedCostUsd: number;
  turns: number;
}

export interface QuotaPoolSummary {
  id: string;
  provider: string;
  label: string;
  plan?: string | null;
  balance?: string | null;
  remainingPercent: number;
  usedPercent: number;
  resetsAt?: string | null;
  resetInSeconds?: number | null;
}

export interface UsageModelBreakdown {
  model: string;
  provider: string;
  totalTokens: number;
  estimatedCostUsd: number;
  sharePercent: number;
}

export interface UsageSummaryResponse {
  sessionContext: {
    sessionId: string;
    usedTokens: number;
    limitTokens: number;
    fillPercent: number;
  };
  quotaPools: QuotaPoolSummary[];
  windows: {
    today: UsageWindowAggregate;
    week: UsageWindowAggregate;
    days30: UsageWindowAggregate;
  };
  byModel: UsageModelBreakdown[];
  updatedAtMs: number;
}

export interface HostTerminalExecResult {
  ok: boolean;
  command: string;
  cwd: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  durationMs: number;
}

export interface MessageAttachmentRecord {
  attachmentId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  localPath: string;
  isImage: boolean;
  uploadedAtMs: number;
}

export interface ChatSessionSummary {
  sessionId: string;
  modelRef?: string;
  effort?: ThinkingEffortPreference;
  title: string;
  spaceId: string | null;
  isPrimary: boolean;
  messageCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

// ============================================================================
// V3 Magpie-Native Model & Channel Management + Full Usage Dashboard Contracts
// ============================================================================

export type ModelProtocolKind =
  | "openai-responses"
  | "anthropic-messages"
  | "openai-chat"
  | "google-gemini";

export type ProviderAuthMode =
  | "magpie-bridge"
  | "env"
  | "os-vault"
  | "loopback-none";

export type ProviderPresetId =
  | "magpie-local"
  | "openai-responses"
  | "anthropic"
  | "openai-compatible"
  | "google-gemini"
  | "ollama-local"
  | "custom";

export type ModelModality = "text" | "image" | "audio" | "video" | "pdf";
export type ConcreteEffortTier = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelProviderRecord {
  id: string;
  name: string;
  preset: ProviderPresetId;
  iconKey: string;
  protocol: ModelProtocolKind;
  baseUrl: string;
  endpoints?: {
    responses?: string | null;
    anthropic?: string | null;
    chat?: string | null;
    gemini?: string | null;
  };
  authMode: ProviderAuthMode;
  apiKeyEnvVar?: string | null;
  credentialConfigured: boolean;
  maskedTail?: string | null;
  enabled: boolean;
  builtin: boolean;
  priceRate: number;
  fallbackRefs: string[];
  enabledModels: string[];
  pickedFromCount: number;
  delistedModels: string[];
  lastLatencyMs?: number | null;
  lastTestedAtMs?: number | null;
  lastTestError?: string | null;
  sortOrder: number;
  updatedAtMs: number;
}

export interface ModelProviderUpsertInput {
  id?: string;
  name: string;
  preset?: ProviderPresetId;
  iconKey?: string;
  protocol: ModelProtocolKind;
  baseUrl: string;
  endpoints?: ModelProviderRecord["endpoints"];
  authMode: ProviderAuthMode;
  apiKeyEnvVar?: string | null;
  rawApiKey?: string | null;
  enabled?: boolean;
  priceRate?: number;
  fallbackRefs?: string[];
  enabledModels?: string[];
  sortOrder?: number;
}

export interface ModelCapabilityOverride {
  providerId: string;
  modelId: string;
  displayName?: string | null;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  modalities?: ModelModality[] | null;
  reasoning?: boolean | null;
  supportedEfforts?: ConcreteEffortTier[] | null;
  note?: string | null;
  updatedAtMs: number;
}

export interface ModelCatalogEntry {
  ref: string;
  providerId: string;
  providerName: string;
  subProvider?: string | null;
  modelId: string;
  displayName: string;
  isGroup: boolean;
  enabled: boolean;
  customAdded: boolean;
  delisted: boolean;
  protocol: ModelProtocolKind;
  contextWindow: number;
  maxOutputTokens: number;
  modalities: ModelModality[];
  reasoning: boolean;
  supportedEfforts: ConcreteEffortTier[];
  hasOverride: boolean;
  note?: string | null;
  quotaPoolId?: string | null;
  quotaRemainingPercent?: number | null;
  latencyMs?: number | null;
}

export type RoutingStrategy = "order" | "smart" | "manual";
export type SessionAffinityMode = "auto" | "session" | "turn" | "off";

export interface ModelRoutingGroup {
  id: string;
  ref: string;
  name: string;
  source: "magpie" | "local";
  members: string[];
  disabledMembers: string[];
  routing: RoutingStrategy;
  manualPick?: string | null;
  affinity: SessionAffinityMode;
  sinkOnRateLimit: boolean;
  defaultEffort: ThinkingEffortPreference;
  note?: string | null;
  activeMemberRef?: string | null;
  failoverCount24h?: number;
  updatedAtMs: number;
}

export type AgentModelRole = "primary" | "subtask" | "utility" | "decision";

export interface RoleModelBindings {
  primary: string;
  subtask: string;
  utility: string;
  decision: string;
  defaultEffort: ThinkingEffortPreference;
  updatedAtMs: number;
}

export interface ModelCatalogSnapshot {
  magpieStatus: MagpieBridgeStatus;
  providers: ModelProviderRecord[];
  models: ModelCatalogEntry[];
  groups: ModelRoutingGroup[];
  roleBindings: RoleModelBindings;
  quotaPools: QuotaPoolSummary[];
  updatedAtMs: number;
}

export interface ExtendedUsageWindowAggregate extends UsageWindowAggregate {
  reasoningTokens: number;
  decisionTokens: number;
  cacheHitRatePercent: number;
}

export interface UsageDailyPoint {
  dayKey: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface UsageProviderBreakdown {
  providerId: string;
  providerName: string;
  totalTokens: number;
  cacheHitRatePercent: number;
  sharePercent: number;
}

export interface UsageSourceBreakdown {
  sourceKind: UsageSourceKind;
  label: string;
  totalTokens: number;
  turns: number;
  sharePercent: number;
}

export interface FullUsageDashboardResponse extends UsageSummaryResponse {
  windows: {
    today: ExtendedUsageWindowAggregate;
    week: ExtendedUsageWindowAggregate;
    days30: ExtendedUsageWindowAggregate;
  };
  dailySeries: UsageDailyPoint[];
  byProvider: UsageProviderBreakdown[];
  bySource: UsageSourceBreakdown[];
}

// ============================================================================
// Bunny State Machine Alignment Contracts (Wakeup, Steering, Governance, Cron, Memory)
// ============================================================================

export type TurnWakeReason =
  | "user"
  | "user_answer"
  | "task_report"
  | "cron"
  | "self_reminder"
  | "background_task"
  | "peer";

export type UserSteeringMode = "preempt" | "next_turn";
export type SteerOutcome =
  | "preempted"
  | "merged"
  | "waited"
  | "preempt_failed"
  | "handed_back"
  | "turn_ended";

export interface QueuedTurnMessage {
  turnId?: string;
  messageId: string;
  clientMsgId: string;
  sessionId: string;
  origin: TurnWakeReason;
  mode: UserSteeringMode;
  text: string;
  spaceId: string | null;
  effort?: ThinkingEffortPreference | null;
  attachments?: MessageAttachmentRecord[];
  seq: number;
  generation: number;
  claimedBy: string | null;
  consumedAtMs: number | null;
  createdAtMs: number;
}

export interface CronJobRecord {
  jobId: string;
  name: string;
  cronExpression: string | null;
  runAtMs: number | null;
  timezone: string;
  sessionId: string;
  spaceId: string | null;
  prompt: string;
  originChannel: string;
  enabled: boolean;
  lastRunAtMs: number | null;
  nextRunAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CronRunRecord {
  runId: string;
  jobId: string;
  scheduledForMs: number;
  startedAtMs: number;
  finishedAtMs: number | null;
  status: "running" | "succeeded" | "failed" | "skipped";
  error: string | null;
}

export interface MemoryReviewSnapshot {
  enabled: boolean;
  revision: number;
  pending: MemoryEntryRecord[];
  approved: Omit<MemoryEntryRecord, 'tags'>[];
}
export interface MemoryReviewRequest {
  action: 'enable' | 'disable' | 'approve' | 'reject' | 'revoke';
  id?: string;
  baseRevision: number;
}

export type GoalRequestKind = 'work'|'grace'|'decision'|'child'|'assignment'|'review'|'verifier';
export interface GoalResource {attachmentId:string; name:string; sizeBytes:number; mimeType:string}
export interface SunnyThreadGoal {
  accounting?:{version:2; legacyRequests:number; workRequests:number; graceRequests:number; unknownRequests:number; reservedRequests:number; usageIncomplete:boolean; byKind:Partial<Record<GoalRequestKind,{requests:number;tokens:number}>>};
  tokenUsage?:{input:number;output:number;cacheRead:number;cacheWrite:number;unattributed?:number;cacheWriteUnreported?:true};
  resources?:GoalResource[];
  verificationRoute?:string;
  verificationMode?:'subagent'|'confirm';
  children?:Array<{id:string;kind:string;status:string}>;
  goalId: string;
  sessionId: string;
  objective: string;
  revision: number;
  status: 'active' | 'paused' | 'blocked' | 'complete' | 'budget_limited' | 'usage_limited';
  phase: 'queued' | 'working' | 'waiting' | 'verifying' | 'idle';
  tokenBudget: number | null;
  requestLimit: number | null;
  activeSecondsLimit: number | null;
  tokensUsed: number;
  requestsUsed: number;
  activeMs: number;
  rounds: number;
  reason: string;
  review: string;
  summary: string;
  updatedAt: number;
}
export interface SunnyGoalMutation {
  action: 'set' | 'edit' | 'verify' | 'pause' | 'resume' | 'limits' | 'stop';
  resourceIds?:string[];
  goalId?: string;
  revision?: number;
  objective?: string;
  tokenBudget?: number | null;
  requestLimit?: number | null;
  activeSecondsLimit?: number | null;
}

export interface MemoryEntryRecord {
  id: string;
  scope: "global" | "space" | "session";
  spaceId: string | null;
  sessionId: string | null;
  title: string;
  content: string;
  sourceSessionId: string | null;
  tags: string[];
  createdAtMs: number;
  updatedAtMs: number;
}


