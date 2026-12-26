package app

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
)

func TestWorkbenchChatSmartScrollApprovalsDynamicModulesAndCursorRestore(t *testing.T) {
	a := New(Config{
		HostOrigin:     "http://127.0.0.1:1",
		DesktopVersion: "0.3.0",
		AllowAutoStart: false,
	})

	msgs := make([]hostclient.ChatMessage, 0, 500)
	for i := 0; i < 500; i++ {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		msgs = append(msgs, hostclient.ChatMessage{
			ID:        fmt.Sprintf("msg-%03d", i),
			SessionID: "bunny-main",
			Role:      role,
			Text:      fmt.Sprintf("Message #%d from %s with **markdown** support.", i, role),
			Streaming: i == 499,
		})
	}

	wb := hostclient.WorkbenchSnapshot{
		InProgress: []hostclient.SpaceCard{
			{
				SpaceID:            "sp-1",
				Name:               "Sunny Desktop",
				TotalTasks:         3,
				RunningCount:       1,
				LatestProgress:     "Building mygo GPU shell",
				SuggestedNextSteps: []string{"Run Windows 11 memory benchmark"},
				ActiveTasks: []hostclient.TaskNode{
					{SessionID: "t-1", SpaceID: "sp-1", Title: "Neon D1-D4", State: "running", LatestArtifact: "DESKTOP_APP_PLAN.md"},
				},
				EndedTasks: []hostclient.TaskNode{
					{SessionID: "t-0", SpaceID: "sp-1", Title: "M3 Screen", State: "completed"},
				},
			},
		},
		NoRecentActivity: []hostclient.SpaceCard{
			{SpaceID: "sp-2", Name: "Archive Item", RelativeTimeText: "2d ago"},
		},
	}

	approvals := []hostclient.PermissionRequest{
		{RequestID: "req-1", SessionID: "bunny-main", ToolName: "shell", Summary: "Run go test"},
	}

	dynMods := []hostclient.DynamicModuleSchema{
		{
			ID:          "future-mod",
			Title:       "Future Telemetry",
			Description: "Injected future schema module",
			Version:     "2.0",
			Fields: []hostclient.DynamicFieldSchema{
				{Key: "enabled", Label: "Enable Future Mode", Type: "boolean", DefaultValue: true},
				{Key: "tier", Label: "Tier", Type: "select", Options: []hostclient.DynamicFieldOption{{Value: "fast", Label: "Fast"}, {Value: "deep", Label: "Deep"}}, DefaultValue: "fast"},
				{Key: "unknownWidget", Label: "Future Slider", Type: "future_slider_v9", DefaultValue: "77"},
			},
			Values: map[string]any{"enabled": true, "tier": "fast", "unknownWidget": "77"},
			Actions: []hostclient.DynamicActionSchema{
				{ID: "future.ping", Label: "Ping Future"},
			},
		},
	}

	a.SeedWorkbenchForTest(wb, msgs, approvals, dynMods)

	tester := ui.NewTester(a.View, 1200, 800)
	tester.Frame()

	if _, ok := tester.Find("Sunny Desktop · 3"); !ok {
		t.Fatalf("expected Workbench card 'Sunny Desktop · 3' to render")
	}
	if _, ok := tester.Find("已结束 · 1"); !ok {
		t.Fatalf("expected Ended collapsible '已结束 · 1' to render")
	}
	if _, ok := tester.Find("批准一次"); !ok {
		t.Fatalf("expected inline ApprovalCard '批准一次' button to render")
	}
	// P1 rule: clicking when server unreachable keeps card pending until server confirms via WS/HTTP
	if err := tester.Click("批准一次"); err != nil {
		t.Fatalf("Click 批准一次: %v", err)
	}
	tester.Frame()
	if a.PendingApprovalCount() != 1 {
		t.Fatalf("expected pending approval to remain until server confirms, got %d", a.PendingApprovalCount())
	}
	a.applyEventFrame(hostclient.EventFrame{Type: "bunny.permission.resolved", Payload: []byte(`{"resolvedIds":["req-1"]}`)})
	tester.Frame()
	if a.PendingApprovalCount() != 0 {
		t.Fatalf("expected 0 pending approvals after server resolved event, got %d", a.PendingApprovalCount())
	}

	// Test Smart Scroll logic directly (single click -> reply start, double click <300ms -> top, down -> end)
	a.handleSmartScrollUp()
	tester.Frame()
	time.Sleep(80 * time.Millisecond)
	a.handleSmartScrollUp()
	tester.Frame()
	a.handleSmartScrollDown()
	tester.Frame()

	for _, tabLabel := range []string{"设置", "设备配对", "软件更新", "模型与渠道", "返回对话"} {
		if err := tester.Click(tabLabel); err != nil {
			t.Fatalf("Click %q: %v", tabLabel, err)
		}
		tester.Frame()
	}

	_ = tester.Click("设置")
	tester.Frame()
	if _, ok := tester.Find("角色模型指派"); !ok {
		t.Fatalf("expected Magpie model hosting card to render in Settings")
	}
	if _, ok := tester.Find("复制 Agent 自动配置指令"); !ok {
		t.Fatalf("expected Agent auto-config prompt button in Settings")
	}
	if _, ok := tester.Find("Dynamic Host Modules"); ok {
		t.Fatalf("legacy Dynamic Host Modules debug card must be removed in V3")
	}

	// Test Light / Dark theme toggle cleanly
	a.SetLightMode(true)
	tester.Frame()
	a.SetLightMode(false)
	tester.Frame()

	a.SaveCursor()
	if a.Cursor().ActiveTab != TabUtility || a.Cursor().ActiveSpaceID != "sp-1" {
		t.Fatalf("unexpected saved cursor: %+v", a.Cursor())
	}
	a.SetActiveTab(TabChat)
	a.RestoreCursor()
	if a.ActiveTab() != TabUtility {
		t.Fatalf("expected RestoreCursor to restore TabUtility, got %v", a.ActiveTab())
	}

	// Full window destroy -> fresh ui.NewTester window rebuild regression check
	a.SetActiveTab(TabChat)
	a.SaveCursor()
	a.onWindowDestroyedToTray()
	a.RestoreCursor()
	tester2 := ui.NewTester(a.View, 1200, 800)
	tester2.Frame()
	if _, ok := tester2.Find("Sunny Desktop · 3"); !ok {
		t.Fatalf("expected rebuilt window to render Workbench card cleanly")
	}
}

func TestFullMarkdownIconOnlyOptimizeAndDeviceRevocationUI(t *testing.T) {
	a := New(Config{
		HostOrigin:     "http://127.0.0.1:1",
		DesktopVersion: "0.3.0",
		AllowAutoStart: false,
	})
	richMd := "# Heading One\n\n- [x] Task done\n- [ ] Pending item\n\n| Col A | Col B |\n| --- | --- |\n| Relay | Active |\n\n> Quoted insight\n\n```go\nfmt.Println(\"sunny\")\n```\n\n$$\nE = mc^2\n$$\n\n[Sunny](https://example.com)"
	a.SeedWorkbenchForTest(
		hostclient.WorkbenchSnapshot{},
		[]hostclient.ChatMessage{
			{ID: "u-md", SessionID: "bunny-main", Role: "user", Text: "Check **this** list:\n- item 1"},
			{ID: "a-md", SessionID: "bunny-main", Role: "assistant", StewardName: "Sunny", Markdown: richMd},
		},
		nil,
		nil,
	)
	a.SeedPairedDevicesForTest([]hostclient.PairedClientDevice{
		{
			ClientDeviceID: "ios-sunny-17",
			ClientName:     "Sunny's iPhone 17 Pro",
			CreatedAtMs:    time.Now().UnixMilli(),
			LastSeenAtMs:   time.Now().UnixMilli(),
			Status:         "active",
		},
	})

	tester := ui.NewTester(a.View, 1200, 820)
	tester.Frame()

	// Composer must NOT contain 'Optimize Prompt' text label (wand icon only)
	if _, ok := tester.Find("Optimize Prompt"); ok {
		t.Fatalf("expected 'Optimize Prompt' text to be removed from composer")
	}
	if _, ok := tester.Find("Heading One"); !ok {
		t.Fatalf("expected full Markdown heading to render in Sunny message")
	}
	if _, ok := tester.Find("TeX"); !ok {
		t.Fatalf("expected display math TeX block to render in Sunny message")
	}

	// Open bottom-left unified Settings -> 设备配对 and verify device whitelist & 移除 button
	if err := tester.Click("设置"); err != nil {
		t.Fatalf("Click 设置: %v", err)
	}
	tester.Frame()
	if err := tester.Click("设备配对"); err != nil {
		t.Fatalf("Click 设备配对: %v", err)
	}
	tester.Frame()
	if _, ok := tester.Find("已授权设备"); !ok {
		t.Fatalf("expected 已授权设备 card to render")
	}
	if _, ok := tester.Find("Sunny's iPhone 17 Pro"); !ok {
		t.Fatalf("expected paired device name to render")
	}
	if err := tester.Click("移除"); err != nil {
		t.Fatalf("Click 移除: %v", err)
	}
	tester.Frame()
	if _, ok := tester.Find("已吊销"); !ok {
		t.Fatalf("expected device status badge to update to 已吊销 immediately")
	}
}

func TestSunnyBrandingInDesktopUI(t *testing.T) {
	a := New(Config{
		HostOrigin:     "http://127.0.0.1:1",
		DesktopVersion: "0.3.0",
		AllowAutoStart: false,
	})
	if got := a.mainWindowOptions().Title; got != "Sunny" {
		t.Fatalf("expected main window title 'Sunny', got %q", got)
	}
	a.SeedWorkbenchForTest(hostclient.WorkbenchSnapshot{}, nil, nil, nil)
	tester := ui.NewTester(a.View, 1200, 800)
	tester.Frame()

	if _, ok := tester.Find("Sunny"); !ok {
		t.Fatalf("expected sidebar header to display clean 'Sunny'")
	}
	if _, ok := tester.Find("Sunny 工作台"); ok {
		t.Fatalf("sidebar header must drop redundant '工作台' suffix")
	}
	if _, ok := tester.Find("Sunny v0.2.6"); ok {
		t.Fatalf("version clutter must not appear in V3 sidebar footer")
	}
	if _, ok := tester.Find("Maxmini"); ok {
		t.Fatalf("unexpected legacy 'Maxmini' label in desktop UI")
	}
}

func TestChatComposerCtrlVDispatchesNativeMarkdownPaste(t *testing.T) {
	a := New(Config{
		HostOrigin:     "http://127.0.0.1:1",
		DesktopVersion: "0.3.0",
		AllowAutoStart: false,
	})

	cfhtml := "Version:0.9\r\nStartFragment:00000000\r\n<!--StartFragment-->" +
		"<h2>Sprint Notes</h2>" +
		"<p>Paste <strong>native</strong> <code>Markdown</code> and <a href=\"https://example.com\">link</a>.</p>" +
		"<ul><li><input type=\"checkbox\" checked> OnTextKey wired</li></ul>" +
		"<!--EndFragment-->"

	var readerCalls int
	var activeHTML string
	a.clipboardMarkdownReader = func(fallbackPlain func() string) (string, bool) {
		readerCalls++
		return ResolveClipboardMarkdown(activeHTML, fallbackPlain())
	}

	tester := ui.NewTester(a.View, 1200, 820)
	tester.Frame()

	// Focus the real chat composer widget via click
	if err := tester.Click("向 Sunny 发消息"); err != nil {
		t.Fatalf("Click chat composer: %v", err)
	}
	tester.Type("Prefix: ")

	// 1. Dispatch real Cmd/Ctrl+V with rich HTML clipboard -> must convert to Markdown instead of plain fallback
	activeHTML = cfhtml
	tester.SetClipboard("PLAIN_FALLBACK_SHOULD_NOT_BE_PASTED")
	tester.Key(ui.Cmd, ui.KeyV)
	tester.Frame()

	if readerCalls != 1 {
		t.Fatalf("expected handleNativeMarkdownPaste reader to be invoked once on Ctrl+V, got %d", readerCalls)
	}
	if strings.Contains(a.draftText, "PLAIN_FALLBACK_SHOULD_NOT_BE_PASTED") {
		t.Fatalf("expected Ctrl+V to bypass default plain-text paste, got draftText=%q", a.draftText)
	}
	for _, want := range []string{"Prefix: ", "## Sprint Notes", "**native**", "`Markdown`", "[link](https://example.com)", "- [x] OnTextKey wired"} {
		if !strings.Contains(a.draftText, want) {
			t.Fatalf("expected draftText after Ctrl+V to contain %q, got %q", want, a.draftText)
		}
	}

	// 2. Dispatch real Cmd/Ctrl+V with plain Markdown (no semantic HTML) -> must fall back safely & preserve raw Markdown
	a.draftText = ""
	tester.Frame()
	if err := tester.Click("向 Sunny 发消息"); err != nil {
		t.Fatalf("Click chat composer (second pass): %v", err)
	}
	activeHTML = "<!--StartFragment--><div style=\"color:#ccc\"><span># Raw MD</span></div><!--EndFragment-->"
	rawMd := "# Raw MD\n\n- [ ] keep **verbatim**"
	tester.SetClipboard(rawMd)
	tester.Key(ui.Cmd, ui.KeyV)
	tester.Frame()

	if readerCalls != 2 {
		t.Fatalf("expected handleNativeMarkdownPaste reader to be invoked on second Ctrl+V, got %d", readerCalls)
	}
	if a.draftText != rawMd {
		t.Fatalf("expected lossless plain Markdown fallback %q, got %q", rawMd, a.draftText)
	}
}

func TestResolveDisplayLanLabelPrefersRealLanOverLoopbackAndWildcard(t *testing.T) {
	if got := resolveDisplayLanLabel("192.168.0.115:18788", "127.0.0.1:18788"); got != "LAN Direct · http://192.168.0.115:18788" {
		t.Fatalf("unexpected LAN label: %q", got)
	}
	if got := resolveDisplayLanLabel("127.0.0.1:18788", "192.168.0.115:18788"); got != "LAN Direct · http://192.168.0.115:18788" {
		t.Fatalf("expected health real LAN IP to override loopback bundle LAN, got %q", got)
	}
	if got := resolveDisplayLanLabel("0.0.0.0:18788", ""); got != "LAN Direct · 正在探测局域网地址…" {
		t.Fatalf("expected wildcard 0.0.0.0 to never be displayed, got %q", got)
	}
}

func TestV3ZeroPresetUsagePopoverAndAutoEffortUI(t *testing.T) {
	a := New(Config{
		HostOrigin:     "http://127.0.0.1:1",
		DesktopVersion: "0.3.0",
		AllowAutoStart: false,
	})
	// 1. Fresh app must start 100% zero-preset clean with effort=auto
	if len(a.messages) != 0 || len(a.workbench.InProgress) != 0 {
		t.Fatalf("expected zero-preset initial state, got %d messages and %d spaces", len(a.messages), len(a.workbench.InProgress))
	}
	if a.selectedEffort != "auto" || a.activeSessionID != "mvs_sunny_root" {
		t.Fatalf("expected selectedEffort=auto & activeSessionID=mvs_sunny_root, got %q / %q", a.selectedEffort, a.activeSessionID)
	}

	// 2. Seed isolated audit fixture and verify V3 Usage popover, Auto Effort badge, and clean Update page
	a.SeedShowcaseData()
	tester := ui.NewTester(a.View, 1280, 820)
	tester.Frame()
	if _, ok := tester.Find("思考过程 · Auto · 高"); !ok {
		t.Fatalf("expected Auto effort thinking header badge to render")
	}
	if _, ok := tester.Find("Auto"); !ok {
		t.Fatalf("expected Auto effort capsule in composer")
	}
	a.SetUsagePopoverOpen(true)
	tester.Frame()
	if _, ok := tester.Find("用量与额度"); !ok {
		t.Fatalf("expected full Usage Dashboard to render")
	}
	if _, ok := tester.Find("Antigravity · Claude & GPT"); !ok {
		t.Fatalf("expected Magpie quota pool label to render")
	}

	// 3. Verify Update page has zero Layer 1 / Layer 2 technical clutter
	a.CloseSettings()
	if err := tester.Click("设置"); err != nil {
		t.Fatalf("Click 设置: %v", err)
	}
	tester.Frame()
	if err := tester.Click("软件更新"); err != nil {
		t.Fatalf("Click 软件更新: %v", err)
	}
	tester.Frame()
	if _, ok := tester.Find("软件更新"); !ok {
		t.Fatalf("expected 软件更新 title")
	}
	if _, ok := tester.Find("Layer 1"); ok {
		t.Fatalf("Layer 1 technical blurb must be removed in V3")
	}
}

func TestV3MultiChatTabsUnifiedSettingsAndDraftAttachments(t *testing.T) {
	a := New(Config{
		HostOrigin:     "http://127.0.0.1:1",
		DesktopVersion: "0.3.0",
		AllowAutoStart: false,
	})
	if len(a.ChatSessions()) != 1 || a.ChatSessions()[0].SessionID != "mvs_sunny_root" {
		t.Fatalf("expected primary Sunny tab initially, got %+v", a.ChatSessions())
	}
	a.CreateNewChatSession()
	if len(a.ChatSessions()) != 2 {
		t.Fatalf("expected 2 chat tabs after create, got %d", len(a.ChatSessions()))
	}
	newID := a.ChatSessions()[1].SessionID
	if a.activeSessionID != newID {
		t.Fatalf("expected active session %q, got %q", newID, a.activeSessionID)
	}
	a.CloseChatSession("mvs_sunny_root")
	if len(a.ChatSessions()) != 2 {
		t.Fatalf("primary session should not close")
	}
	a.CloseChatSession(newID)
	if len(a.ChatSessions()) != 1 || a.activeSessionID != "mvs_sunny_root" {
		t.Fatalf("expected fallback to primary after close, got sessions=%d active=%s", len(a.ChatSessions()), a.activeSessionID)
	}
	a.OpenSettings(TabUtility)
	if !a.SettingsOpen() || a.ActiveTab() != TabUtility {
		t.Fatalf("expected settings open on TabUtility")
	}
	a.OpenSettings(TabPairing)
	if !a.SettingsOpen() || a.ActiveTab() != TabPairing {
		t.Fatalf("expected settings open on TabPairing")
	}
	a.OpenSettings(TabUpdate)
	if !a.SettingsOpen() || a.ActiveTab() != TabUpdate {
		t.Fatalf("expected settings open on TabUpdate")
	}
	a.selectChatSessionTab("", "mvs_sunny_root")
	if a.SettingsOpen() || a.ActiveTab() != TabChat {
		t.Fatalf("clicking a chat tab must return from settings to chat")
	}
	a.AddDraftAttachments([]string{"photo.png", "notes.md", "photo.png"})
	if len(a.draftAttachments) != 2 {
		t.Fatalf("expected 2 deduped draft attachments, got %d", len(a.draftAttachments))
	}
	a.RemoveDraftAttachment(0)
	if len(a.draftAttachments) != 1 || a.draftAttachments[0] != "notes.md" {
		t.Fatalf("expected notes.md remaining, got %+v", a.draftAttachments)
	}
}

func TestV3MagpieModelCenterUsageTabAppearanceAndQuestionnaire(t *testing.T) {
	a := New(Config{
		HostOrigin:     "http://127.0.0.1:1",
		DesktopVersion: "0.3.0",
		AllowAutoStart: false,
	})
	a.SeedShowcaseData()
	tester := ui.NewTester(a.View, 1280, 820)
	tester.Frame()

	// 1. Quick model switcher capsule visible in chat composer
	if _, ok := tester.Find("bunny-astra-auto"); !ok {
		t.Fatalf("expected chat quick model switcher capsule to display active model")
	}
	// 2. Open Settings -> 模型与渠道 (3-mode appearance + role matrix + providers + groups)
	if err := tester.Click("设置"); err != nil {
		t.Fatalf("Click 设置: %v", err)
	}
	tester.Frame()
	for _, label := range []string{"模型与渠道", "角色模型指派", "服务商与渠道", "智能路由组与 429 自动回退链", "跟随系统", "明", "暗"} {
		if _, ok := tester.Find(label); !ok {
			t.Fatalf("expected %q in Magpie Model Center", label)
		}
	}
	// Test 3-mode appearance switch
	a.SetAppearanceMode("light")
	if !a.LightMode() || a.AppearanceMode() != "light" {
		t.Fatalf("expected light mode")
	}
	a.SetAppearanceMode("dark")
	if a.LightMode() || a.AppearanceMode() != "dark" {
		t.Fatalf("expected dark mode")
	}
	a.SetAppearanceMode("system")
	if a.AppearanceMode() != "system" {
		t.Fatalf("expected system appearance mode")
	}
	// 3. Switch to full-canvas 用量与额度 tab
	if err := tester.Click("用量与额度"); err != nil {
		t.Fatalf("Click 用量与额度: %v", err)
	}
	tester.Frame()
	for _, label := range []string{"近 14 天 Token 消耗趋势", "本机 Magpie 实时额度池", "模型与渠道消耗排行", "按任务来源拆账"} {
		if _, ok := tester.Find(label); !ok {
			t.Fatalf("expected %q in full Usage Dashboard", label)
		}
	}
	// 4. Independent Model Sheet overlay opens and renders
	a.OpenModelSheetForAudit("magpie-local")
	tester.Frame()
	if _, ok := tester.Find("本机 Magpie 网关 · 模型管理"); !ok {
		t.Fatalf("expected Model Sheet overlay to render")
	}
}


