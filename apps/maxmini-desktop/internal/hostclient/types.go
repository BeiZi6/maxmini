package hostclient

import (
	"encoding/json"
	"fmt"
	"strings"
)

type ModelEffortCapability struct {
	Kind                  string   `json:"kind"`
	SupportedEfforts      []string `json:"supportedEfforts"`
	SupportsEffortControl bool     `json:"supportsEffortControl"`
	DefaultEffort         string   `json:"defaultEffort"`
}

type RuntimeHealthSummary struct {
	Mode             string                 `json:"mode"`
	Ready            bool                   `json:"ready"`
	Provider         string                 `json:"provider"`
	Model            string                 `json:"model"`
	BaseURL          string                 `json:"baseUrl,omitempty"`
	Effort           string                 `json:"effort,omitempty"`
	EffortCapability *ModelEffortCapability `json:"effortCapability,omitempty"`
	APIKeyEnvVar     string                 `json:"apiKeyEnvVar"`
	APIKeyConfigured bool                   `json:"apiKeyConfigured"`
	MissingReason    string                 `json:"missingReason,omitempty"`
	LoadedTools      []string               `json:"loadedTools,omitempty"`
}

type SearchHealthSummary struct {
	Enabled          bool     `json:"enabled"`
	Ready            bool     `json:"ready"`
	DefaultPlugin    string   `json:"defaultPlugin"`
	AvailablePlugins []string `json:"availablePlugins,omitempty"`
}

type ExtensionsHealthSummary struct {
	CompatibilityReadOnlyEnabled bool `json:"compatibilityReadOnlyEnabled"`
	PluginsTotal                 int  `json:"pluginsTotal"`
	PluginsEnabled               int  `json:"pluginsEnabled"`
	SkillsTotal                  int  `json:"skillsTotal"`
	SkillsEnabled                int  `json:"skillsEnabled"`
	MCPServersReady              int  `json:"mcpServersReady"`
	SubagentsCount               int  `json:"subagentsCount"`
	HooksCount                   int  `json:"hooksCount"`
	DiagnosticsErrorCount        int  `json:"diagnosticsErrorCount"`
}

type HealthResponse struct {
	OK                       bool                     `json:"ok"`
	Service                  string                   `json:"service"`
	StewardName              string                   `json:"stewardName"`
	HostName                 string                   `json:"hostName"`
	DeviceID                 string                   `json:"deviceId"`
	LanAddress               string                   `json:"lanAddress"`
	PairingCodeActive        bool                     `json:"pairingCodeActive"`
	ProtocolVersion          int                      `json:"protocolVersion"`
	MinClientProtocolVersion int                      `json:"minClientProtocolVersion"`
	HostVersion              string                   `json:"hostVersion"`
	Capabilities             []string                 `json:"capabilities"`
	Runtime                  *RuntimeHealthSummary    `json:"runtime,omitempty"`
	Search                   *SearchHealthSummary     `json:"search,omitempty"`
	Extensions               *ExtensionsHealthSummary `json:"extensions,omitempty"`
	Channels                 []string                 `json:"channels"`
	CursorSeq                int64                    `json:"cursorSeq"`
}

type TaskNode struct {
	AwaitingSync          bool   `json:"awaitingSync"`
	TaskID                string `json:"taskId"`
	Generation            int64  `json:"generation"`
	AssignedAt            int64  `json:"assignedAt"`
	ReportKey             string `json:"reportKey"`
	Review                string `json:"review"`
	VerdictResult         string `json:"verdictResult"`
	VerdictRevision       int64  `json:"verdictRevision"`
	VerdictClaim          int64  `json:"verdictClaim"`
	CompletionReason      string `json:"completionReason"`
	ReportID              string `json:"reportId"`
	ReportAttempts        int    `json:"reportAttempts"`
	ReportPending         bool   `json:"reportPending"`
	AssignerSessionID     string `json:"assignerSessionId"`
	Model                 string `json:"model"`
	Verdict               string `json:"verdict"`
	WorkspaceDir          string `json:"workspaceDir"`
	SessionID             string `json:"sessionId"`
	SpaceID               string `json:"spaceId"`
	Title                 string `json:"title"`
	State                 string `json:"state"`
	OrbState              string `json:"orbState,omitempty"`
	Kind                  string `json:"kind,omitempty"`
	LatestArtifact        string `json:"latestArtifact,omitempty"`
	LatestDeliverableName string `json:"latestDeliverableName,omitempty"`
	UpdatedAtMs           int64  `json:"updatedAtMs"`
	RelativeTimeText      string `json:"relativeTimeText,omitempty"`
}

func (t *TaskNode) UnmarshalJSON(data []byte) error {
	type alias TaskNode
	var raw alias
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if raw.LatestArtifact == "" && raw.LatestDeliverableName != "" {
		raw.LatestArtifact = raw.LatestDeliverableName
	}
	if raw.LatestDeliverableName == "" && raw.LatestArtifact != "" {
		raw.LatestDeliverableName = raw.LatestArtifact
	}
	*t = TaskNode(raw)
	return nil
}

type StringOrList []string

func (s *StringOrList) UnmarshalJSON(data []byte) error {
	var arr []string
	if err := json.Unmarshal(data, &arr); err == nil {
		*s = arr
		return nil
	}
	var single string
	if err := json.Unmarshal(data, &single); err == nil {
		parts := strings.FieldsFunc(single, func(r rune) bool {
			return r == '\n' || r == '；' || r == ';'
		})
		out := make([]string, 0, len(parts))
		for _, p := range parts {
			p = strings.TrimSpace(strings.TrimLeft(p, "-*• "))
			if p != "" {
				out = append(out, p)
			}
		}
		*s = out
		return nil
	}
	return fmt.Errorf("无法识别推进建议格式")
}

type SpaceCard struct {
	ReleasedCount      int          `json:"releasedCount,omitempty"`
	ReviewPassedCount  int          `json:"reviewPassedCount,omitempty"`
	ReportPendingCount int          `json:"reportPendingCount,omitempty"`
	ReviewingCount     int          `json:"reviewingCount,omitempty"`
	StoppedCount       int          `json:"stoppedCount,omitempty"`
	SpaceID            string       `json:"spaceId"`
	Name               string       `json:"name"`
	Goal               string       `json:"goal"`
	UIColor            string       `json:"uiColor,omitempty"`
	Section            string       `json:"section"`
	TotalTasks         int          `json:"totalTasks"`
	TotalTaskCount     int          `json:"totalTaskCount,omitempty"`
	RunningCount       int          `json:"runningCount"`
	AwaitingCount      int          `json:"awaitingCount"`
	EndedCount         int          `json:"endedCount"`
	FailedCount        int          `json:"failedCount,omitempty"`
	StalledCount       int          `json:"stalledCount,omitempty"`
	LatestProgress     string       `json:"latestProgress"`
	SuggestedNextSteps StringOrList `json:"suggestedNextSteps"`
	ActiveTasks        []TaskNode   `json:"activeTasks"`
	EndedTasks         []TaskNode   `json:"endedTasks"`
	UpdatedAtMs        int64        `json:"updatedAtMs"`
	LastActivityAtMs   int64        `json:"lastActivityAtMs,omitempty"`
	RelativeTimeText   string       `json:"relativeTimeText,omitempty"`
}

func (s *SpaceCard) UnmarshalJSON(data []byte) error {
	type alias SpaceCard
	var raw alias
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	for _, tasks := range [][]TaskNode{raw.ActiveTasks, raw.EndedTasks} {
		for i := range tasks {
			tasks[i].SpaceID = raw.SpaceID
		}
	}
	if raw.TotalTasks == 0 && raw.TotalTaskCount > 0 {
		raw.TotalTasks = raw.TotalTaskCount
	}
	if raw.UpdatedAtMs == 0 && raw.LastActivityAtMs > 0 {
		raw.UpdatedAtMs = raw.LastActivityAtMs
	}
	*s = SpaceCard(raw)
	return nil
}

type WorkbenchSnapshot struct {
	AsOfMs           int64       `json:"asOfMs,omitempty"`
	Stale            bool        `json:"stale,omitempty"`
	Partial          bool        `json:"partial,omitempty"`
	CursorSeq        int64       `json:"cursorSeq"`
	AsOfSeq          int64       `json:"asOfSeq,omitempty"`
	InProgress       []SpaceCard `json:"inProgress"`
	InProgressSpaces []SpaceCard `json:"inProgressSpaces,omitempty"`
	NoRecentActivity []SpaceCard `json:"noRecentActivity"`
	InactiveSpaces   []SpaceCard `json:"inactiveSpaces,omitempty"`
}

func (w *WorkbenchSnapshot) UnmarshalJSON(data []byte) error {
	type alias WorkbenchSnapshot
	var raw alias
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if raw.InProgressSpaces != nil && raw.InactiveSpaces != nil {
		raw.CursorSeq = raw.AsOfSeq
		raw.InProgress = raw.InProgressSpaces
		raw.NoRecentActivity = raw.InactiveSpaces
	} else if raw.InProgress == nil || raw.NoRecentActivity == nil {
		return fmt.Errorf("无法识别工作台快照，请检查宿主版本")
	}
	*w = WorkbenchSnapshot(raw)
	return nil
}

type MessageAttachment struct {
	AttachmentID string `json:"attachmentId,omitempty"`
	Name         string `json:"name"`
	MimeType     string `json:"mimeType,omitempty"`
	SizeBytes    int64  `json:"sizeBytes,omitempty"`
	LocalPath    string `json:"localPath,omitempty"`
	Path         string `json:"path,omitempty"`
	IsImage      bool   `json:"isImage,omitempty"`
	UploadedAtMs int64  `json:"uploadedAtMs,omitempty"`
}

type AttachmentList []MessageAttachment

func (a *AttachmentList) UnmarshalJSON(data []byte) error {
	var objs []MessageAttachment
	if err := json.Unmarshal(data, &objs); err == nil {
		*a = objs
		return nil
	}
	var names []string
	if err := json.Unmarshal(data, &names); err == nil {
		out := make([]MessageAttachment, 0, len(names))
		for _, n := range names {
			out = append(out, MessageAttachment{Name: n, LocalPath: n})
		}
		*a = out
		return nil
	}
	return nil
}

type ChatSessionSummary struct {
	ModelRef     string `json:"modelRef,omitempty"`
	Effort       string `json:"effort,omitempty"`
	SessionID    string `json:"sessionId"`
	Title        string `json:"title"`
	SpaceID      string `json:"spaceId,omitempty"`
	IsPrimary    bool   `json:"isPrimary"`
	MessageCount int    `json:"messageCount"`
	CreatedAtMs  int64  `json:"createdAtMs"`
	UpdatedAtMs  int64  `json:"updatedAtMs"`
}

type ChatMessage struct {
	ID              string         `json:"id"`
	SessionID       string         `json:"sessionId"`
	Role            string         `json:"role"`
	StewardName     string         `json:"stewardName,omitempty"`
	Text            string         `json:"text"`
	Markdown        string         `json:"markdown,omitempty"`
	Streaming       bool           `json:"streaming,omitempty"`
	TurnID          string         `json:"turnId,omitempty"`
	CreatedAtMs     int64          `json:"createdAtMs"`
	Attachments     AttachmentList `json:"attachments,omitempty"`
	ThinkingText    string         `json:"thinkingText,omitempty"`
	EffortMode      string         `json:"effortMode,omitempty"`
	EffortResolved  string         `json:"effortResolved,omitempty"`
	EffortReason    string         `json:"effortReason,omitempty"`
	EffortLatencyMs int            `json:"effortLatencyMs,omitempty"`
	ToolProgress    string         `json:"toolProgress,omitempty"`
}

func (m ChatMessage) Content() string {
	if m.Markdown != "" {
		return m.Markdown
	}
	return m.Text
}

type PermissionRequest struct {
	OriginTaskID         string `json:"originTaskId"`
	Status               string `json:"status"`
	ExpiresAtMs          int64  `json:"expiresAtMs"`
	RequestID            string `json:"requestId"`
	SessionID            string `json:"sessionId"`
	SpaceID              string `json:"spaceId,omitempty"`
	TurnID               string `json:"turnId,omitempty"`
	ToolCallID           string `json:"toolCallId,omitempty"`
	ToolName             string `json:"toolName"`
	Summary              string `json:"summary"`
	CommandLine          string `json:"commandLine,omitempty"`
	RiskLevel            string `json:"riskLevel,omitempty"`
	AllowAlwaysSupported *bool  `json:"allowAlwaysSupported,omitempty"`
	CanonicalScope       string `json:"canonicalScope,omitempty"`
	Version              int    `json:"version,omitempty"`
}

func (p PermissionRequest) CanAllowAlways() bool {
	return p.AllowAlwaysSupported != nil && *p.AllowAlwaysSupported &&
		(p.RiskLevel == "low" || p.RiskLevel == "medium") && p.SessionID != "" && p.CanonicalScope != ""
}

type QuestionnaireOption struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Recommended bool   `json:"recommended,omitempty"`
}

type QuestionnaireStep struct {
	AllowFreeText *bool                 `json:"allowFreeText,omitempty"`
	ID            string                `json:"id"`
	Header        string                `json:"header,omitempty"`
	Question      string                `json:"question"`
	SelectionMode string                `json:"selectionMode,omitempty"`
	Options       []QuestionnaireOption `json:"options"`
}

type QuestionnaireRequest struct {
	ExpiresAtMs     int64               `json:"expiresAtMs"`
	Status          string              `json:"status"`
	OriginTaskID    string              `json:"originTaskId"`
	RequestID       string              `json:"requestId"`
	QuestionnaireID string              `json:"questionnaireId,omitempty"`
	SessionID       string              `json:"sessionId"`
	SpaceID         string              `json:"spaceId,omitempty"`
	Title           string              `json:"title,omitempty"`
	Async           bool                `json:"async,omitempty"`
	Version         int                 `json:"version,omitempty"`
	Steps           []QuestionnaireStep `json:"steps"`
}

func (q QuestionnaireRequest) ID() string {
	if strings.TrimSpace(q.RequestID) != "" {
		return q.RequestID
	}
	return q.QuestionnaireID
}

type PairingBundle struct {
	Code               string `json:"code"`
	FormattedCode      string `json:"formattedCode"`
	DeviceID           string `json:"deviceId"`
	HostName           string `json:"hostName"`
	PairingURI         string `json:"pairingUri"`
	PrimaryRelayOrigin string `json:"primaryRelayOrigin"`
	BackupRelayOrigin  string `json:"backupRelayOrigin"`
	LanAddress         string `json:"lanAddress"`
	ExpiresAtMs        int64  `json:"expiresAtMs"`
	TTLSeconds         int    `json:"ttlSeconds"`
}

type SetupPromptResponse struct {
	Version         string `json:"version"`
	PromptText      string `json:"promptText"`
	Markdown        string `json:"markdown"`
	HostVersion     string `json:"hostVersion"`
	ProtocolVersion int    `json:"protocolVersion"`
}

type UtilityModelFeatures struct {
	AutoTitle        bool `json:"autoTitle"`
	PromptOptimize   bool `json:"promptOptimize"`
	PromptGenerate   bool `json:"promptGenerate"`
	Suggestions      bool `json:"suggestions"`
	Summarize        bool `json:"summarize"`
	DictationPolish  bool `json:"dictationPolish"`
	Translate        bool `json:"translate"`
	ToolGroupSummary bool `json:"toolGroupSummary"`
	GitCommit        bool `json:"gitCommit"`
	SlugAndExtract   bool `json:"slugAndExtract"`
}

type UtilityModelConfig struct {
	Enabled       bool                       `json:"enabled"`
	Provider      string                     `json:"provider"`
	BaseURL       string                     `json:"baseUrl"`
	Model         string                     `json:"model"`
	APIKey        string                     `json:"apiKey,omitempty"`
	TimeoutMs     int                        `json:"timeoutMs,omitempty"`
	Features      UtilityModelFeatures       `json:"features"`
	UpdatedAtMs   int64                      `json:"updatedAtMs,omitempty"`
	UnknownExtras map[string]json.RawMessage `json:"-"`
}

type DynamicFieldOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type DynamicFieldSchema struct {
	Key          string               `json:"key"`
	Label        string               `json:"label"`
	Type         string               `json:"type"`
	Description  string               `json:"description,omitempty"`
	Options      []DynamicFieldOption `json:"options,omitempty"`
	DefaultValue any                  `json:"defaultValue,omitempty"`
	Extra        map[string]any       `json:"-"`
}

type DynamicActionSchema struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Style       string `json:"style,omitempty"`
}

type DynamicModuleSchema struct {
	ID          string                     `json:"id"`
	Title       string                     `json:"title"`
	Description string                     `json:"description,omitempty"`
	Category    string                     `json:"category,omitempty"`
	Version     string                     `json:"version,omitempty"`
	Fields      []DynamicFieldSchema       `json:"fields"`
	Values      map[string]any             `json:"values"`
	Actions     []DynamicActionSchema      `json:"actions,omitempty"`
	RawExtra    map[string]json.RawMessage `json:"-"`
}

func (m *DynamicModuleSchema) UnmarshalJSON(data []byte) error {
	type alias DynamicModuleSchema
	var aux alias
	if err := json.Unmarshal(data, &aux); err != nil {
		return err
	}
	*m = DynamicModuleSchema(aux)
	var all map[string]json.RawMessage
	if err := json.Unmarshal(data, &all); err == nil {
		known := map[string]bool{"id": true, "title": true, "description": true, "category": true, "version": true, "fields": true, "values": true, "actions": true}
		for k := range known {
			delete(all, k)
		}
		if len(all) > 0 {
			m.RawExtra = all
		}
	}
	if m.Values == nil {
		m.Values = map[string]any{}
	}
	return nil
}

type DynamicModulesResponse struct {
	ProtocolVersion int                   `json:"protocolVersion"`
	HostVersion     string                `json:"hostVersion"`
	Capabilities    []string              `json:"capabilities"`
	Modules         []DynamicModuleSchema `json:"modules"`
}

type EventFrame struct {
	Seq            int64           `json:"seq"`
	Ts             int64           `json:"ts"`
	Type           string          `json:"type"`
	IdempotencyKey string          `json:"idempotencyKey,omitempty"`
	Payload        json.RawMessage `json:"payload"`
}

type PairedClientDevice struct {
	ClientDeviceID string `json:"clientDeviceId"`
	ClientName     string `json:"clientName"`
	CreatedAtMs    int64  `json:"createdAtMs"`
	LastSeenAtMs   int64  `json:"lastSeenAtMs"`
	RevokedAtMs    *int64 `json:"revokedAtMs"`
	Status         string `json:"status"`
}

type PairedDevicesResponse struct {
	Devices      []PairedClientDevice `json:"devices"`
	ActiveCount  int                  `json:"activeCount"`
	RevokedCount int                  `json:"revokedCount"`
}

type MagpieBridgeStatus struct {
	Detected            bool   `json:"detected"`
	Online              bool   `json:"online"`
	ConfigDirFound      bool   `json:"configDirFound"`
	Endpoint            string `json:"endpoint,omitempty"`
	Version             string `json:"version,omitempty"`
	HostName            string `json:"hostName,omitempty"`
	RoutedPrimaryModel  string `json:"routedPrimaryModel,omitempty"`
	RoutedUtilityModel  string `json:"routedUtilityModel,omitempty"`
	RoutedDecisionModel string `json:"routedDecisionModel,omitempty"`
	MCPSearchReady      bool   `json:"mcpSearchReady"`
	MCPSearchURL        string `json:"mcpSearchUrl,omitempty"`
	ModelCount          int    `json:"modelCount"`
	CheckedAtMs         int64  `json:"checkedAtMs"`
	Error               string `json:"error,omitempty"`
}

type DecisionModelConfig struct {
	Enabled   bool   `json:"enabled"`
	Provider  string `json:"provider"`
	Model     string `json:"model"`
	BaseURL   string `json:"baseUrl,omitempty"`
	TimeoutMs int    `json:"timeoutMs"`
}

type MagpieProbeResponse struct {
	Status             MagpieBridgeStatus    `json:"status"`
	BoundPrimaryModel  string                `json:"boundPrimaryModel,omitempty"`
	BoundUtilityModel  string                `json:"boundUtilityModel,omitempty"`
	BoundDecisionModel string                `json:"boundDecisionModel,omitempty"`
	BoundMCPSearch     bool                  `json:"boundMcpSearch"`
	Runtime            *RuntimeHealthSummary `json:"runtime,omitempty"`
	UtilityModel       *UtilityModelConfig   `json:"utilityModel,omitempty"`
	Decision           *DecisionModelConfig  `json:"decision,omitempty"`
}

type SessionContextFill struct {
	SessionID   string  `json:"sessionId"`
	UsedTokens  int64   `json:"usedTokens"`
	LimitTokens int64   `json:"limitTokens"`
	FillPercent float64 `json:"fillPercent"`
}

type QuotaPoolSummary struct {
	ID               string  `json:"id"`
	Provider         string  `json:"provider"`
	Label            string  `json:"label"`
	Plan             string  `json:"plan,omitempty"`
	Balance          string  `json:"balance,omitempty"`
	RemainingPercent float64 `json:"remainingPercent"`
	UsedPercent      float64 `json:"usedPercent"`
	ResetsAt         string  `json:"resetsAt,omitempty"`
	ResetInSeconds   *int64  `json:"resetInSeconds,omitempty"`
}

type UsageWindowAggregate struct {
	InputTokens      int64   `json:"inputTokens"`
	OutputTokens     int64   `json:"outputTokens"`
	CacheReadTokens  int64   `json:"cacheReadTokens"`
	CacheWriteTokens int64   `json:"cacheWriteTokens"`
	TotalTokens      int64   `json:"totalTokens"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
	Turns            int     `json:"turns"`
}

type UsageModelBreakdown struct {
	Model            string  `json:"model"`
	Provider         string  `json:"provider"`
	TotalTokens      int64   `json:"totalTokens"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
	SharePercent     float64 `json:"sharePercent"`
}

type UsageSummaryResponse struct {
	SessionContext SessionContextFill `json:"sessionContext"`
	QuotaPools     []QuotaPoolSummary `json:"quotaPools"`
	Windows        struct {
		Today  UsageWindowAggregate `json:"today"`
		Week   UsageWindowAggregate `json:"week"`
		Days30 UsageWindowAggregate `json:"days30"`
	} `json:"windows"`
	ByModel     []UsageModelBreakdown `json:"byModel"`
	UpdatedAtMs int64                 `json:"updatedAtMs"`
}

type BootstrapResponse struct {
	StewardName           string                      `json:"stewardName"`
	HostName              string                      `json:"hostName"`
	HostVersion           string                      `json:"hostVersion"`
	ProtocolVersion       int                         `json:"protocolVersion"`
	MainSessionID         string                      `json:"mainSessionId"`
	Sessions              []ChatSessionSummary        `json:"sessions,omitempty"`
	ActiveModels          []string                    `json:"activeModels"`
	Runtime               *RuntimeHealthSummary       `json:"runtime,omitempty"`
	Decision              *DecisionModelConfig        `json:"decision,omitempty"`
	Magpie                *MagpieBridgeStatus         `json:"magpie,omitempty"`
	ServerEpoch           string                      `json:"serverEpoch,omitempty"`
	ModelCatalog          *ModelCatalogSnapshot       `json:"modelCatalog,omitempty"`
	UsageSummary          *UsageSummaryResponse       `json:"usageSummary,omitempty"`
	UsageDashboard        *FullUsageDashboardResponse `json:"usageDashboard,omitempty"`
	UtilityModel          *UtilityModelConfig         `json:"utilityModel,omitempty"`
	Workbench             *WorkbenchSnapshot          `json:"workbench,omitempty"`
	PendingPermissions    []PermissionRequest         `json:"pendingPermissions,omitempty"`
	PendingQuestionnaires []QuestionnaireRequest      `json:"pendingQuestionnaires,omitempty"`
	DynamicModules        []DynamicModuleSchema       `json:"dynamicModules,omitempty"`
	CursorSeq             int64                       `json:"cursorSeq"`
}

type ModelProviderEndpoints struct {
	Responses string `json:"responses,omitempty"`
	Anthropic string `json:"anthropic,omitempty"`
	Chat      string `json:"chat,omitempty"`
	Gemini    string `json:"gemini,omitempty"`
}

type ModelProviderRecord struct {
	ID                   string                 `json:"id"`
	Name                 string                 `json:"name"`
	Preset               string                 `json:"preset"`
	IconKey              string                 `json:"iconKey"`
	Protocol             string                 `json:"protocol"`
	BaseURL              string                 `json:"baseUrl"`
	Endpoints            ModelProviderEndpoints `json:"endpoints,omitempty"`
	AuthMode             string                 `json:"authMode"`
	APIKeyEnvVar         string                 `json:"apiKeyEnvVar,omitempty"`
	CredentialConfigured bool                   `json:"credentialConfigured"`
	MaskedTail           string                 `json:"maskedTail,omitempty"`
	Enabled              bool                   `json:"enabled"`
	Builtin              bool                   `json:"builtin"`
	PriceRate            float64                `json:"priceRate"`
	FallbackRefs         []string               `json:"fallbackRefs,omitempty"`
	EnabledModels        []string               `json:"enabledModels,omitempty"`
	PickedFromCount      int                    `json:"pickedFromCount"`
	DelistedModels       []string               `json:"delistedModels,omitempty"`
	LastLatencyMs        *int                   `json:"lastLatencyMs,omitempty"`
	LastTestedAtMs       *int64                 `json:"lastTestedAtMs,omitempty"`
	LastTestError        string                 `json:"lastTestError,omitempty"`
	SortOrder            int                    `json:"sortOrder"`
	UpdatedAtMs          int64                  `json:"updatedAtMs"`
}

type ModelCapabilityOverride struct {
	ProviderID       string   `json:"providerId"`
	ModelID          string   `json:"modelId"`
	DisplayName      string   `json:"displayName,omitempty"`
	ContextWindow    *int     `json:"contextWindow,omitempty"`
	MaxOutputTokens  *int     `json:"maxOutputTokens,omitempty"`
	Modalities       []string `json:"modalities,omitempty"`
	Reasoning        *bool    `json:"reasoning,omitempty"`
	SupportedEfforts []string `json:"supportedEfforts,omitempty"`
	Note             string   `json:"note,omitempty"`
	UpdatedAtMs      int64    `json:"updatedAtMs,omitempty"`
}

type ModelCatalogEntry struct {
	Ref                   string   `json:"ref"`
	ProviderID            string   `json:"providerId"`
	ProviderName          string   `json:"providerName"`
	SubProvider           string   `json:"subProvider,omitempty"`
	ModelID               string   `json:"modelId"`
	DisplayName           string   `json:"displayName"`
	IsGroup               bool     `json:"isGroup"`
	Enabled               bool     `json:"enabled"`
	CustomAdded           bool     `json:"customAdded"`
	Delisted              bool     `json:"delisted"`
	Protocol              string   `json:"protocol"`
	ContextWindow         int      `json:"contextWindow"`
	MaxOutputTokens       int      `json:"maxOutputTokens"`
	Modalities            []string `json:"modalities"`
	Reasoning             bool     `json:"reasoning"`
	SupportedEfforts      []string `json:"supportedEfforts"`
	HasOverride           bool     `json:"hasOverride"`
	Note                  string   `json:"note,omitempty"`
	QuotaPoolID           string   `json:"quotaPoolId,omitempty"`
	QuotaRemainingPercent *float64 `json:"quotaRemainingPercent,omitempty"`
	LatencyMs             *int     `json:"latencyMs,omitempty"`
}

type ModelRoutingGroup struct {
	ID               string   `json:"id"`
	Ref              string   `json:"ref"`
	Name             string   `json:"name"`
	Source           string   `json:"source"`
	Members          []string `json:"members"`
	DisabledMembers  []string `json:"disabledMembers,omitempty"`
	Routing          string   `json:"routing"`
	ManualPick       string   `json:"manualPick,omitempty"`
	Affinity         string   `json:"affinity"`
	SinkOnRateLimit  bool     `json:"sinkOnRateLimit"`
	DefaultEffort    string   `json:"defaultEffort"`
	Note             string   `json:"note,omitempty"`
	ActiveMemberRef  string   `json:"activeMemberRef,omitempty"`
	FailoverCount24h int      `json:"failoverCount24h,omitempty"`
	UpdatedAtMs      int64    `json:"updatedAtMs"`
}

type RoleModelBindings struct {
	Primary       string `json:"primary"`
	Subtask       string `json:"subtask"`
	Utility       string `json:"utility"`
	Decision      string `json:"decision"`
	DefaultEffort string `json:"defaultEffort"`
	UpdatedAtMs   int64  `json:"updatedAtMs"`
}

type ModelCatalogSnapshot struct {
	MagpieStatus MagpieBridgeStatus    `json:"magpieStatus"`
	Providers    []ModelProviderRecord `json:"providers"`
	Models       []ModelCatalogEntry   `json:"models"`
	Groups       []ModelRoutingGroup   `json:"groups"`
	RoleBindings RoleModelBindings     `json:"roleBindings"`
	QuotaPools   []QuotaPoolSummary    `json:"quotaPools"`
	UpdatedAtMs  int64                 `json:"updatedAtMs"`
}

type ProviderSheetResponse struct {
	ProviderID string                             `json:"providerId"`
	PickedFrom []ModelCatalogEntry                `json:"pickedFrom"`
	EnabledIDs []string                           `json:"enabledIds"`
	Overrides  map[string]ModelCapabilityOverride `json:"overrides"`
}

type ExtendedUsageWindowAggregate struct {
	UsageWindowAggregate
	ReasoningTokens     int64   `json:"reasoningTokens"`
	DecisionTokens      int64   `json:"decisionTokens"`
	CacheHitRatePercent float64 `json:"cacheHitRatePercent"`
}

type UsageDailyPoint struct {
	DayKey          string `json:"dayKey"`
	InputTokens     int64  `json:"inputTokens"`
	OutputTokens    int64  `json:"outputTokens"`
	CacheReadTokens int64  `json:"cacheReadTokens"`
	ReasoningTokens int64  `json:"reasoningTokens"`
	TotalTokens     int64  `json:"totalTokens"`
}

type UsageProviderBreakdown struct {
	ProviderID          string  `json:"providerId"`
	ProviderName        string  `json:"providerName"`
	TotalTokens         int64   `json:"totalTokens"`
	CacheHitRatePercent float64 `json:"cacheHitRatePercent"`
	SharePercent        float64 `json:"sharePercent"`
}

type UsageSourceBreakdown struct {
	SourceKind   string  `json:"sourceKind"`
	Label        string  `json:"label"`
	TotalTokens  int64   `json:"totalTokens"`
	Turns        int     `json:"turns"`
	SharePercent float64 `json:"sharePercent"`
}

type FullUsageDashboardResponse struct {
	SessionContext SessionContextFill `json:"sessionContext"`
	QuotaPools     []QuotaPoolSummary `json:"quotaPools"`
	Windows        struct {
		Today  ExtendedUsageWindowAggregate `json:"today"`
		Week   ExtendedUsageWindowAggregate `json:"week"`
		Days30 ExtendedUsageWindowAggregate `json:"days30"`
	} `json:"windows"`
	ByModel     []UsageModelBreakdown    `json:"byModel"`
	DailySeries []UsageDailyPoint        `json:"dailySeries"`
	ByProvider  []UsageProviderBreakdown `json:"byProvider"`
	BySource    []UsageSourceBreakdown   `json:"bySource"`
	UpdatedAtMs int64                    `json:"updatedAtMs"`
}

type PermissionReplyResult struct {
	ResolvedIDs           []string `json:"resolvedIds"`
	Decision              string   `json:"decision"`
	Deduplicated          bool     `json:"deduplicated,omitempty"`
	Conflict              bool     `json:"conflict,omitempty"`
	AuthoritativeDecision string   `json:"authoritativeDecision,omitempty"`
	RejectedReason        string   `json:"rejectedReason,omitempty"`
}
