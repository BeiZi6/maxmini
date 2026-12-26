package hostclient

import "encoding/json"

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
	SessionID        string `json:"sessionId"`
	SpaceID          string `json:"spaceId"`
	Title            string `json:"title"`
	State            string `json:"state"`
	Kind             string `json:"kind,omitempty"`
	LatestArtifact   string `json:"latestArtifact,omitempty"`
	UpdatedAtMs      int64  `json:"updatedAtMs"`
	RelativeTimeText string `json:"relativeTimeText,omitempty"`
}

type SpaceCard struct {
	SpaceID            string     `json:"spaceId"`
	Name               string     `json:"name"`
	Goal               string     `json:"goal"`
	UIColor            string     `json:"uiColor,omitempty"`
	Section            string     `json:"section"`
	TotalTasks         int        `json:"totalTasks"`
	RunningCount       int        `json:"runningCount"`
	AwaitingCount      int        `json:"awaitingCount"`
	EndedCount         int        `json:"endedCount"`
	LatestProgress     string     `json:"latestProgress"`
	SuggestedNextSteps []string   `json:"suggestedNextSteps"`
	ActiveTasks        []TaskNode `json:"activeTasks"`
	EndedTasks         []TaskNode `json:"endedTasks"`
	UpdatedAtMs        int64      `json:"updatedAtMs"`
	RelativeTimeText   string     `json:"relativeTimeText,omitempty"`
}

type WorkbenchSnapshot struct {
	CursorSeq        int64       `json:"cursorSeq"`
	InProgress       []SpaceCard `json:"inProgress"`
	NoRecentActivity []SpaceCard `json:"noRecentActivity"`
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
	SessionID    string `json:"sessionId"`
	Title        string `json:"title"`
	SpaceID      string `json:"spaceId,omitempty"`
	IsPrimary    bool   `json:"isPrimary"`
	MessageCount int    `json:"messageCount"`
	CreatedAtMs  int64  `json:"createdAtMs"`
	UpdatedAtMs  int64  `json:"updatedAtMs"`
}

type ChatMessage struct {
	ID          string         `json:"id"`
	SessionID   string         `json:"sessionId"`
	Role        string         `json:"role"`
	StewardName string         `json:"stewardName,omitempty"`
	Text        string         `json:"text"`
	Markdown    string         `json:"markdown,omitempty"`
	Streaming   bool           `json:"streaming,omitempty"`
	TurnID      string         `json:"turnId,omitempty"`
	CreatedAtMs     int64          `json:"createdAtMs"`
	Attachments     AttachmentList `json:"attachments,omitempty"`
	ThinkingText    string   `json:"thinkingText,omitempty"`
	EffortMode      string   `json:"effortMode,omitempty"`
	EffortResolved  string   `json:"effortResolved,omitempty"`
	EffortReason    string   `json:"effortReason,omitempty"`
	EffortLatencyMs int      `json:"effortLatencyMs,omitempty"`
	ToolProgress    string   `json:"toolProgress,omitempty"`
}

func (m ChatMessage) Content() string {
	if m.Markdown != "" {
		return m.Markdown
	}
	return m.Text
}

type PermissionRequest struct {
	RequestID   string `json:"requestId"`
	SessionID   string `json:"sessionId"`
	ToolName    string `json:"toolName"`
	Summary     string `json:"summary"`
	CommandLine string `json:"commandLine,omitempty"`
	RiskLevel   string `json:"riskLevel,omitempty"`
}

type QuestionnaireOption struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Recommended bool   `json:"recommended,omitempty"`
}

type QuestionnaireStep struct {
	ID            string                `json:"id"`
	Header        string                `json:"header,omitempty"`
	Question      string                `json:"question"`
	SelectionMode string                `json:"selectionMode,omitempty"`
	Options       []QuestionnaireOption `json:"options"`
}

type QuestionnaireRequest struct {
	QuestionnaireID string              `json:"questionnaireId"`
	SessionID       string              `json:"sessionId"`
	Title           string              `json:"title,omitempty"`
	Steps           []QuestionnaireStep `json:"steps"`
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
	Status              MagpieBridgeStatus    `json:"status"`
	BoundPrimaryModel   string                `json:"boundPrimaryModel,omitempty"`
	BoundUtilityModel   string                `json:"boundUtilityModel,omitempty"`
	BoundDecisionModel  string                `json:"boundDecisionModel,omitempty"`
	BoundMCPSearch      bool                  `json:"boundMcpSearch"`
	Runtime             *RuntimeHealthSummary `json:"runtime,omitempty"`
	UtilityModel        *UtilityModelConfig   `json:"utilityModel,omitempty"`
	Decision            *DecisionModelConfig  `json:"decision,omitempty"`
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
	StewardName             string                 `json:"stewardName"`
	HostName                string                 `json:"hostName"`
	HostVersion             string                 `json:"hostVersion"`
	ProtocolVersion         int                    `json:"protocolVersion"`
	MainSessionID           string                 `json:"mainSessionId"`
	Sessions                []ChatSessionSummary   `json:"sessions,omitempty"`
	ActiveModels            []string               `json:"activeModels"`
	Runtime                 *RuntimeHealthSummary  `json:"runtime,omitempty"`
	Decision                *DecisionModelConfig   `json:"decision,omitempty"`
	Magpie                  *MagpieBridgeStatus    `json:"magpie,omitempty"`
	UsageSummary            *UsageSummaryResponse  `json:"usageSummary,omitempty"`
	UtilityModel            *UtilityModelConfig    `json:"utilityModel,omitempty"`
	Workbench               *WorkbenchSnapshot     `json:"workbench,omitempty"`
	PendingPermissions      []PermissionRequest    `json:"pendingPermissions,omitempty"`
	PendingQuestionnaires   []QuestionnaireRequest `json:"pendingQuestionnaires,omitempty"`
	DynamicModules          []DynamicModuleSchema  `json:"dynamicModules,omitempty"`
	CursorSeq               int64                  `json:"cursorSeq"`
}
