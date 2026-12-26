package app

import (
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
)

// SeedShowcaseData populates deterministic fixture data ONLY when explicitly launched
// with --ui-audit-fixture or --showcase for isolated visual inspection screenshots.
// Normal startup NEVER calls this function and always starts 100% zero-preset clean.
func (a *App) SeedShowcaseData() {
	now := time.Now().UnixMilli()
	resetSec1 := int64(4*86400 + 13*3600)
	resetSec2 := int64(1*86400 + 9*3600)

	a.wsConnected = true
	a.activeSessionID = "mvs_sunny_root"
	a.chatSessions = []hostclient.ChatSessionSummary{
		{SessionID: "mvs_sunny_root", Title: "Sunny", IsPrimary: true, MessageCount: 3, CreatedAtMs: now - 3600_000, UpdatedAtMs: now},
		{SessionID: "mvs_chat_v3ios", Title: "iOS 26 灵动岛", SpaceID: "sp-sunny-v3", IsPrimary: false, MessageCount: 4, CreatedAtMs: now - 1800_000, UpdatedAtMs: now - 120_000},
		{SessionID: "mvs_chat_perf", Title: "附件多模态链路", IsPrimary: false, MessageCount: 2, CreatedAtMs: now - 900_000, UpdatedAtMs: now - 60_000},
	}
	a.draftAttachments = []string{"architecture-v3.png", "host-trace.log"}
	a.hostHealth = hostclient.HealthResponse{
		OK:              true,
		Service:         "maxmini-host",
		StewardName:     "Sunny",
		HostName:        "MSI",
		LanAddress:      "192.168.1.24:18788",
		HostVersion:     "0.3.0",
		ProtocolVersion: 2,
		Channels:        []string{"ios_stream", "wechat"},
	}
	a.runtimeCfg = hostclient.RuntimeHealthSummary{
		Mode:     "live",
		Ready:    true,
		Provider: "local-proxy",
		Model:    "agy-cli/gemini-4-neon",
		BaseURL:  "http://127.0.0.1:3425/v1",
		Effort:   "auto",
		EffortCapability: &hostclient.ModelEffortCapability{
			Kind:                  "multi_tier",
			SupportedEfforts:      []string{"off", "minimal", "low", "medium", "high"},
			SupportsEffortControl: true,
			DefaultEffort:         "auto",
		},
	}
	a.decisionCfg = hostclient.DecisionModelConfig{
		Enabled:   true,
		Provider:  "local-proxy",
		Model:     "opencode-zen-free/deepseek-v4.1-flash-free",
		BaseURL:   "http://127.0.0.1:3425/v1",
		TimeoutMs: 650,
	}
	a.magpieStatus = hostclient.MagpieBridgeStatus{
		Detected:            true,
		Online:              true,
		ConfigDirFound:      true,
		Endpoint:            "http://127.0.0.1:3425",
		Version:             "0.1.7612",
		HostName:            "MSI",
		RoutedPrimaryModel:  "agy-cli/gemini-4-neon",
		RoutedUtilityModel:  "opencode-zen-free/deepseek-v4.1-flash-free",
		RoutedDecisionModel: "opencode-zen-free/deepseek-v4.1-flash-free",
		MCPSearchReady:      true,
		MCPSearchURL:        "http://127.0.0.1:3425/mcp/magpie/tools",
		ModelCount:          29,
		CheckedAtMs:         now,
	}
	a.usageSummary = hostclient.UsageSummaryResponse{
		SessionContext: hostclient.SessionContextFill{
			SessionID:   "mvs_sunny_root",
			UsedTokens:  42850,
			LimitTokens: 922000,
			FillPercent: 4.6,
		},
		QuotaPools: []hostclient.QuotaPoolSummary{
			{
				ID:               "agy-cli:claude_gpt",
				Provider:         "agy-cli",
				Label:            "Antigravity · Claude & GPT",
				Plan:             "Google AI Ultra",
				RemainingPercent: 60.9,
				UsedPercent:      39.1,
				ResetInSeconds:   &resetSec1,
			},
			{
				ID:               "agy-cli:gemini",
				Provider:         "agy-cli",
				Label:            "Antigravity · Gemini",
				Plan:             "Google AI Ultra",
				RemainingPercent: 16.2,
				UsedPercent:      83.8,
				ResetInSeconds:   &resetSec2,
			},
		},
		ByModel: []hostclient.UsageModelBreakdown{
			{Model: "agy-cli/gemini-4-neon", Provider: "local-proxy", TotalTokens: 142000, SharePercent: 67.4},
			{Model: "agy-cli/gemini-4-carbon", Provider: "local-proxy", TotalTokens: 64200, SharePercent: 30.4},
			{Model: "opencode-zen-free/deepseek-v4.1-flash-free", Provider: "local-proxy", TotalTokens: 4620, SharePercent: 2.2},
		},
		UpdatedAtMs: now,
	}
	a.usageSummary.Windows.Today = hostclient.UsageWindowAggregate{
		InputTokens: 12400, OutputTokens: 6020, CacheReadTokens: 192400, TotalTokens: 210820, EstimatedCostUSD: 0.14, Turns: 9,
	}
	a.usageSummary.Windows.Week = hostclient.UsageWindowAggregate{
		InputTokens: 84200, OutputTokens: 39100, CacheReadTokens: 940000, TotalTokens: 1063300, EstimatedCostUSD: 0.82, Turns: 47,
	}
	a.usageSummary.Windows.Days30 = hostclient.UsageWindowAggregate{
		InputTokens: 215000, OutputTokens: 98400, CacheReadTokens: 2410000, TotalTokens: 2723400, EstimatedCostUSD: 2.15, Turns: 126,
	}
	a.utilityCfg = hostclient.UtilityModelConfig{
		Enabled:  true,
		Provider: "openai-compatible",
		Model:    "opencode-zen-free/deepseek-v4.1-flash-free",
		BaseURL:  "http://127.0.0.1:3425/v1",
		Features: hostclient.UtilityModelFeatures{
			AutoTitle: true, PromptOptimize: true, PromptGenerate: true,
			Suggestions: true, Summarize: true, DictationPolish: true,
			Translate: true, ToolGroupSummary: true, GitCommit: true, SlugAndExtract: true,
		},
	}
	a.workbench = hostclient.WorkbenchSnapshot{
		InProgress: []hostclient.SpaceCard{
			{
				SpaceID:          "sp-v3",
				Name:             "Sunny V3 宿主机与桌面端升级",
				TotalTasks:       3,
				RunningCount:     1,
				LatestProgress:   "已完成灰度头像图标、Magpie 原生接入、T3 额度账本与 Auto 思考判档。",
				RelativeTimeText: "刚刚",
				ActiveTasks: []hostclient.TaskNode{
					{SessionID: "t-v3-ui", SpaceID: "sp-v3", Title: "Windows 11 桌面端 V3 实拍验收", State: "running", LatestArtifact: "sunny-grayscale-avatar-icon-check.png", RelativeTimeText: "进行中"},
				},
				EndedTasks: []hostclient.TaskNode{
					{SessionID: "t-v3-host", SpaceID: "sp-v3", Title: "宿主机 Magpie + Decision + 账本落地", State: "completed"},
				},
			},
		},
	}
	a.activeSpaceID = "sp-v3"
	a.selectedEffort = "auto"
	a.thinkingExpanded["audit-a1"] = true
	a.messages = []hostclient.ChatMessage{
		{
			ID:          "audit-u1",
			SessionID:   "mvs_sunny_root",
			Role:        "user",
			Markdown:    "帮我检查本机 Magpie 路由是否已自动接通，并开启全模型 Auto 思考强度判档。",
			CreatedAtMs: now - 45000,
		},
		{
			ID:              "audit-a1",
			SessionID:       "mvs_sunny_root",
			Role:            "assistant",
			StewardName:     "Sunny",
			EffortMode:      "auto",
			EffortResolved:  "high",
			EffortReason:    "跨模块路由与判档核验",
			EffortLatencyMs: 182,
			ThinkingText:    "1. 只读读取 ~/.config/magpie/gateway.json 发现本地回环端口 3425。\n2. 拉取 /v1/models 校验模型能力表并将主模型、工具模型与 Decision 模型无感绑定。\n3. 确认 effort=auto 已按目标模型能力钳位，无非法枚举风险。",
			Markdown:        "已自动只读探测并接入本机 **Magpie v0.1.7612**（`127.0.0.1:3425`），当前链路状态如下：\n\n| 角色 | 绑定路由 | 状态 |\n| --- | --- | --- |\n| 主模型 | `agy-cli/gemini-4-neon` | 已就绪 · `Auto` 思考 |\n| 工具 / 决策模型 | `deepseek-v4.1-flash-free` | 在线低延迟 |\n| 本地 MCP 搜索 | `/mcp/magpie/tools` | 已接通 |\n\n> [!NOTE]\n> 所有配置变更均隔离写入 `~/.maxmini-host`，未修改 `~/.minimax` 或任何敏感凭据。",
			CreatedAtMs:     now - 38000,
		},
	}
	a.pairingBundle = hostclient.PairingBundle{
		Code:               "492817",
		FormattedCode:      "492 817",
		DeviceID:           "host-msi-v3",
		HostName:           "MSI",
		PairingURI:         "maxmini://connect?host=host-msi-v3&lan=192.168.1.24:18788&code=492817",
		PrimaryRelayOrigin: "ws://198.51.100.10:18787",
		LanAddress:         "192.168.1.24:18788",
		TTLSeconds:         600,
	}
	a.ensureQRBitmap(a.pairingBundle.PairingURI)
	a.pairedDevices = []hostclient.PairedClientDevice{
		{
			ClientDeviceID: "ios-iphone-16p",
			ClientName:     "iPhone 16 Pro",
			CreatedAtMs:    now - 86400_000,
			LastSeenAtMs:   now - 120_000,
			Status:         "active",
		},
	}

	q92 := 92.0
	q84 := 84.0
	q71 := 71.0
	q96 := 96.0
	lat42 := 42
	lat138 := 138
	a.sessionModelRef = "group/bunny-astra-auto"
	a.modelCatalog = hostclient.ModelCatalogSnapshot{
		MagpieStatus: a.magpieStatus,
		RoleBindings: hostclient.RoleModelBindings{
			Primary:       "group/bunny-astra-auto",
			Subtask:       "agy-cli/gemini-4-neon",
			Utility:       "gemini-app/gemini-flash-lite",
			Decision:      "gemini-app/gemini-flash-lite",
			DefaultEffort: "auto",
			UpdatedAtMs:   now,
		},
		Providers: []hostclient.ModelProviderRecord{
			{
				ID: "magpie-local", Name: "本机 Magpie 网关", Preset: "magpie-local", Protocol: "openai-chat",
				BaseURL: "http://127.0.0.1:3425/v1", AuthMode: "magpie-bridge", CredentialConfigured: true,
				Enabled: true, Builtin: true, PriceRate: 1.0, PickedFromCount: 29,
				EnabledModels: []string{"group/bunny-astra-auto", "agy-cli/gemini-4-neon", "agy-cli/gemini-4-carbon", "claude/claude-opus-5.5", "gemini-app/gemini-flash-lite"},
				LastLatencyMs: &lat42, UpdatedAtMs: now,
			},
			{
				ID: "xyu-relay", Name: "XYU Responses 中继", Preset: "openai-responses", Protocol: "openai-responses",
				BaseURL: "https://relay.example.com/v1", AuthMode: "os-vault", CredentialConfigured: true,
				MaskedTail: "••••8f2a", Enabled: true, Builtin: false, PriceRate: 1.3, PickedFromCount: 29,
				EnabledModels: []string{"gpt-6.3-astra", "gpt-5.3-codex"},
				LastLatencyMs: &lat138, UpdatedAtMs: now,
			},
		},
		Groups: []hostclient.ModelRoutingGroup{
			{
				ID: "bunny-astra-auto", Ref: "group/bunny-astra-auto", Name: "Bunny Astra 智能路由", Source: "magpie",
				Members: []string{"codex/gpt-6.3-astra", "xyu/gpt-6.3-astra"}, Routing: "order", Affinity: "auto", SinkOnRateLimit: true, DefaultEffort: "auto", UpdatedAtMs: now,
			},
			{
				ID: "coding-ha-pool", Ref: "group/coding-ha-pool", Name: "编程高可用回退组", Source: "local",
				Members: []string{"agy-cli/gemini-4-neon", "claude/claude-opus-5.5"}, Routing: "smart", Affinity: "auto", SinkOnRateLimit: true, DefaultEffort: "auto", UpdatedAtMs: now,
			},
		},
		Models: []hostclient.ModelCatalogEntry{
			{Ref: "group/bunny-astra-auto", ProviderID: "magpie-local", ProviderName: "智能路由组", ModelID: "group/bunny-astra-auto", DisplayName: "bunny-astra-auto", IsGroup: true, Enabled: true, Protocol: "openai-responses", ContextWindow: 922000, MaxOutputTokens: 128000, Modalities: []string{"text", "image", "pdf"}, Reasoning: true, SupportedEfforts: []string{"low", "medium", "high", "xhigh"}, QuotaRemainingPercent: &q92},
			{Ref: "agy-cli/gemini-4-neon", ProviderID: "magpie-local", ProviderName: "本机 Magpie · agy-cli", ModelID: "agy-cli/gemini-4-neon", DisplayName: "Gemini 4 Neon", Enabled: true, Protocol: "openai-chat", ContextWindow: 1000000, MaxOutputTokens: 65536, Modalities: []string{"text", "image", "pdf"}, Reasoning: true, SupportedEfforts: []string{"low", "medium", "high", "xhigh"}, QuotaRemainingPercent: &q84},
			{Ref: "agy-cli/gemini-4-carbon", ProviderID: "magpie-local", ProviderName: "本机 Magpie · agy-cli", ModelID: "agy-cli/gemini-4-carbon", DisplayName: "Gemini 4 Carbon", Enabled: true, Protocol: "openai-chat", ContextWindow: 1000000, MaxOutputTokens: 65536, Modalities: []string{"text", "image"}, Reasoning: true, SupportedEfforts: []string{"low", "medium", "high"}, QuotaRemainingPercent: &q84},
			{Ref: "claude/claude-opus-5.5", ProviderID: "magpie-local", ProviderName: "本机 Magpie · claude", ModelID: "claude/claude-opus-5.5", DisplayName: "Claude Opus 5.5", Enabled: true, Protocol: "anthropic-messages", ContextWindow: 1000000, MaxOutputTokens: 32000, Modalities: []string{"text", "image"}, Reasoning: true, SupportedEfforts: []string{"low", "medium", "high"}, QuotaRemainingPercent: &q71},
			{Ref: "gemini-app/gemini-flash-lite", ProviderID: "magpie-local", ProviderName: "本机 Magpie · gemini-app", ModelID: "gemini-app/gemini-flash-lite", DisplayName: "Gemini Flash Lite", Enabled: true, Protocol: "openai-chat", ContextWindow: 128000, MaxOutputTokens: 16384, Modalities: []string{"text"}, Reasoning: false, QuotaRemainingPercent: &q96},
			{Ref: "xyu-relay/gpt-6.3-astra", ProviderID: "xyu-relay", ProviderName: "XYU Responses 中继", ModelID: "gpt-6.3-astra", DisplayName: "GPT 6.3 Astra", Enabled: true, Protocol: "openai-responses", ContextWindow: 922000, MaxOutputTokens: 128000, Modalities: []string{"text", "image", "pdf"}, Reasoning: true, SupportedEfforts: []string{"low", "medium", "high", "xhigh"}},
		},
		QuotaPools:  a.usageSummary.QuotaPools,
		UpdatedAtMs: now,
	}
	a.usageDashboard = hostclient.FullUsageDashboardResponse{
		SessionContext: a.usageSummary.SessionContext,
		QuotaPools:     a.usageSummary.QuotaPools,
		ByModel:        a.usageSummary.ByModel,
		DailySeries: []hostclient.UsageDailyPoint{
			{DayKey: "12-12", CacheReadTokens: 640000, InputTokens: 210000, OutputTokens: 110000, ReasoningTokens: 48000, TotalTokens: 1008000},
			{DayKey: "12-13", CacheReadTokens: 780000, InputTokens: 240000, OutputTokens: 130000, ReasoningTokens: 54000, TotalTokens: 1204000},
			{DayKey: "12-14", CacheReadTokens: 590000, InputTokens: 190000, OutputTokens: 98000, ReasoningTokens: 42000, TotalTokens: 920000},
			{DayKey: "12-15", CacheReadTokens: 920000, InputTokens: 310000, OutputTokens: 165000, ReasoningTokens: 72000, TotalTokens: 1467000},
			{DayKey: "12-16", CacheReadTokens: 860000, InputTokens: 280000, OutputTokens: 142000, ReasoningTokens: 61000, TotalTokens: 1343000},
			{DayKey: "12-17", CacheReadTokens: 740000, InputTokens: 220000, OutputTokens: 118000, ReasoningTokens: 51000, TotalTokens: 1129000},
			{DayKey: "12-18", CacheReadTokens: 1050000, InputTokens: 340000, OutputTokens: 175000, ReasoningTokens: 79000, TotalTokens: 1644000},
			{DayKey: "12-19", CacheReadTokens: 890000, InputTokens: 270000, OutputTokens: 138000, ReasoningTokens: 62000, TotalTokens: 1360000},
			{DayKey: "12-20", CacheReadTokens: 680000, InputTokens: 210000, OutputTokens: 105000, ReasoningTokens: 44000, TotalTokens: 1039000},
			{DayKey: "12-21", CacheReadTokens: 970000, InputTokens: 315000, OutputTokens: 158000, ReasoningTokens: 68000, TotalTokens: 1511000},
			{DayKey: "12-22", CacheReadTokens: 1120000, InputTokens: 360000, OutputTokens: 184000, ReasoningTokens: 83000, TotalTokens: 1747000},
			{DayKey: "12-23", CacheReadTokens: 990000, InputTokens: 295000, OutputTokens: 152000, ReasoningTokens: 65000, TotalTokens: 1502000},
			{DayKey: "12-24", CacheReadTokens: 1080000, InputTokens: 320000, OutputTokens: 162000, ReasoningTokens: 70000, TotalTokens: 1632000},
			{DayKey: "12-25", CacheReadTokens: 1010000, InputTokens: 284000, OutputTokens: 118000, ReasoningTokens: 61600, TotalTokens: 1473600},
		},
		ByProvider: []hostclient.UsageProviderBreakdown{
			{ProviderID: "magpie-local", ProviderName: "本机 Magpie 网关", TotalTokens: 15420000, CacheHitRatePercent: 72.4, SharePercent: 82.7},
			{ProviderID: "xyu-relay", ProviderName: "XYU Responses 中继", TotalTokens: 3220000, CacheHitRatePercent: 64.1, SharePercent: 17.3},
		},
		BySource: []hostclient.UsageSourceBreakdown{
			{SourceKind: "chat", Label: "主对话 (Chat)", TotalTokens: 11930000, Turns: 312, SharePercent: 64.0},
			{SourceKind: "subtask", Label: "子任务 (Subtask)", TotalTokens: 4470000, Turns: 118, SharePercent: 24.0},
			{SourceKind: "utility", Label: "轻量工具 (Utility)", TotalTokens: 2180000, Turns: 74, SharePercent: 11.7},
			{SourceKind: "decision", Label: "思考判档 (Decision)", TotalTokens: 56800, Turns: 410, SharePercent: 0.3},
		},
		UpdatedAtMs: now,
	}
	a.usageDashboard.Windows.Today = hostclient.ExtendedUsageWindowAggregate{UsageWindowAggregate: hostclient.UsageWindowAggregate{InputTokens: 284000, OutputTokens: 118000, CacheReadTokens: 1010000, TotalTokens: 1473600, Turns: 42}, ReasoningTokens: 61600, DecisionTokens: 6400, CacheHitRatePercent: 68.4}
	a.usageDashboard.Windows.Week = hostclient.ExtendedUsageWindowAggregate{UsageWindowAggregate: hostclient.UsageWindowAggregate{InputTokens: 1480000, OutputTokens: 540000, CacheReadTokens: 5610000, TotalTokens: 7850000, Turns: 196}, ReasoningTokens: 268000, DecisionTokens: 24200, CacheHitRatePercent: 70.6}
	a.usageDashboard.Windows.Days30 = hostclient.ExtendedUsageWindowAggregate{UsageWindowAggregate: hostclient.UsageWindowAggregate{InputTokens: 3420000, OutputTokens: 1180000, CacheReadTokens: 13270000, TotalTokens: 18640000, Turns: 518}, ReasoningTokens: 714000, DecisionTokens: 56800, CacheHitRatePercent: 71.2}
}
