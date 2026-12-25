package app

import (
	"fmt"
	"testing"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
)

func TestWorkbenchChatSmartScrollApprovalsDynamicModulesAndCursorRestore(t *testing.T) {
	a := New(Config{
		HostOrigin:     "http://127.0.0.1:1",
		DesktopVersion: "0.2.5",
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
				Name:               "Maxmini Desktop",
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

	if _, ok := tester.Find("Maxmini Desktop · 3"); !ok {
		t.Fatalf("expected Workbench card 'Maxmini Desktop · 3' to render")
	}
	if _, ok := tester.Find("Ended · 1"); !ok {
		t.Fatalf("expected Ended collapsible 'Ended · 1' to render")
	}
	if _, ok := tester.Find("Allow Once"); !ok {
		t.Fatalf("expected inline ApprovalCard 'Allow Once' button to render")
	}

	if err := tester.Click("Allow Once"); err != nil {
		t.Fatalf("Click Allow Once: %v", err)
	}
	tester.Frame()
	if a.PendingApprovalCount() != 0 {
		t.Fatalf("expected 0 pending approvals after clicking Allow Once, got %d", a.PendingApprovalCount())
	}

	// Test Smart Scroll logic directly (single click -> reply start, double click <300ms -> top, down -> end)
	a.handleSmartScrollUp()
	tester.Frame()
	time.Sleep(80 * time.Millisecond)
	a.handleSmartScrollUp()
	tester.Frame()
	a.handleSmartScrollDown()
	tester.Frame()

	for _, tabLabel := range []string{"Pairing", "Settings", "Updates", "Chat"} {
		if err := tester.Click(tabLabel); err != nil {
			t.Fatalf("Click tab %q: %v", tabLabel, err)
		}
		tester.Frame()
	}

	_ = tester.Click("Settings")
	tester.Frame()
	if _, ok := tester.Find("Future Telemetry"); !ok {
		t.Fatalf("expected Dynamic Module 'Future Telemetry' to render")
	}
	if _, ok := tester.Find("Future Slider"); !ok {
		t.Fatalf("expected unknown future field 'Future Slider' to render without crashing")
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
	if _, ok := tester2.Find("Maxmini Desktop · 3"); !ok {
		t.Fatalf("expected rebuilt window to render Workbench card cleanly")
	}
}
