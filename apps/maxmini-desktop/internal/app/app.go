package app

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hotupdate"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/memguard"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/screen"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/sidecar"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"
)

const (
	DesktopVersion = "0.2.6"
	AppIdentifier  = "app.maxmini.desktop"
)

type Config struct {
	HostOrigin      string
	DesktopVersion  string
	ManifestURL     string
	AvatarPNG       []byte
	TrayPNG         []byte
	Guard           *memguard.Guard
	Supervisor      *sidecar.Supervisor
	ScreenServer    *screen.Embedded
	HostUpdater     *hotupdate.HostUpdater
	ShellUpdater    *hotupdate.ShellUpdater
	AllowAutoStart  bool
	OnQuitRequested func()
}

type App struct {
	cfg        Config
	client     *hostclient.Client
	guard      *memguard.Guard
	bitmaps    *memguard.BitmapCache
	supervisor *sidecar.Supervisor
	screenSrv  *screen.Embedded
	hostUpd    *hotupdate.HostUpdater
	shellUpd   *hotupdate.ShellUpdater
	tray       *mygo.Tray

	winMu sync.Mutex
	win   *mygo.Window

	reclaimMu    sync.Mutex
	reclaimTimer *time.Timer
	quitting     atomic.Bool

	lightMode       bool
	darkTheme       *ui.Theme
	lightTheme      *ui.Theme
	darkMdTheme     *markdown.Theme
	lightMdTheme    *markdown.Theme
	splitWidth      float32
	activeTab       Tab
	activeSpaceID   string
	activeSessionID string
	showSearchBox   bool
	searchQuery     string
	newSpaceDraft   string
	showNewSpaceBox bool
	endedOpen       map[string]bool
	cursor          ViewCursor

	wsConnected    bool
	hostHealth     hostclient.HealthResponse
	workbench      hostclient.WorkbenchSnapshot
	messages       []hostclient.ChatMessage
	approvals      []hostclient.PermissionRequest
	questionnaires []hostclient.QuestionnaireRequest
	questChoices   map[string]map[string]string

	chatList         ui.ListState
	mdOpts           markdown.Options
	userMdOpts       markdown.Options
	copiedMsgID      string
	copiedMsgAt      time.Time
	draftText        string
	draftAttachments []string
	lastUpClickAt    time.Time
	optimizing       bool
	sunnyTabSpinCount int
	pairRefreshCount  int
	chatInputHandle         ui.Handle
	clipboardMarkdownReader func(fallbackPlain func() string) (string, bool)

	pairingBundle    hostclient.PairingBundle
	setupPrompt      hostclient.SetupPromptResponse
	pairedDevices    []hostclient.PairedClientDevice
	revokingDeviceID string
	qrURI         string
	qrBM          *ui.Bitmap
	avatarBM      *ui.Bitmap

	utilityCfg      hostclient.UtilityModelConfig
	dynamicModules  []hostclient.DynamicModuleSchema
	dynamicStrVals  map[string]map[string]string
	dynamicBoolVals map[string]map[string]bool

	manifestURL    string
	latestManifest *hotupdate.HostManifest
	plannedLayer   hotupdate.UpdateLayer
	updateBusy     bool
	updateProgress float32
	updateBanner   string
	statusToast    string
	statusToastAt  time.Time

	closeToTray  bool
	autoStartOn  bool
	streamCancel context.CancelFunc
}

func New(cfg Config) *App {
	if cfg.DesktopVersion == "" {
		cfg.DesktopVersion = DesktopVersion
	}
	if cfg.HostOrigin == "" {
		cfg.HostOrigin = "http://127.0.0.1:18788"
	}
	if cfg.ManifestURL == "" {
		cfg.ManifestURL = "https://github.com/BeiZi6/maxmini/releases/latest/download/host-manifest.json"
	}
	dTheme := buildUITheme(darkPalette)
	lTheme := buildUITheme(lightPalette)
	dMd := buildMarkdownTheme(darkPalette)
	lMd := buildMarkdownTheme(lightPalette)
	return &App{
		cfg:             cfg,
		client:          hostclient.New(cfg.HostOrigin),
		guard:           cfg.Guard,
		bitmaps:         memguard.NewBitmapCache(memguard.DefaultBitmapCacheMaxEntries, memguard.DefaultBitmapCacheMaxBytes),
		supervisor:      cfg.Supervisor,
		screenSrv:       cfg.ScreenServer,
		hostUpd:         cfg.HostUpdater,
		shellUpd:        cfg.ShellUpdater,
		darkTheme:       dTheme,
		lightTheme:      lTheme,
		darkMdTheme:     dMd,
		lightMdTheme:    lMd,
		splitWidth:      324,
		activeTab:       TabChat,
		activeSessionID: "bunny-main",
		endedOpen:       map[string]bool{},
		questChoices:    map[string]map[string]string{},
		dynamicStrVals:  map[string]map[string]string{},
		dynamicBoolVals: map[string]map[string]bool{},
		manifestURL:     cfg.ManifestURL,
		closeToTray:     true,
		chatList:        ui.ListState{FollowEnd: true},
		mdOpts: markdown.Options{
			Theme: dMd,
			Extensions: parser.GFM |
				parser.ExtFootnotes |
				parser.ExtMath |
				parser.ExtDollarMath |
				parser.ExtAlerts |
				parser.ExtDashRules |
				parser.ExtDoubleTildeStrike,
			Math: renderDisplayMathBlock,
			Reveal: &markdown.Reveal{
				CatchUp: 250 * time.Millisecond,
				Fade:    300 * time.Millisecond,
			},
		},
		userMdOpts: markdown.Options{
			Theme: dMd,
			Extensions: parser.GFM |
				parser.ExtFootnotes |
				parser.ExtMath |
				parser.ExtDollarMath |
				parser.ExtAlerts |
				parser.ExtDashRules |
				parser.ExtDoubleTildeStrike,
			Math: renderDisplayMathBlock,
		},
	}
}

func (a *App) SetLightMode(light bool) {
	a.lightMode = light
	if light {
		a.mdOpts.Theme = a.lightMdTheme
		a.userMdOpts.Theme = a.lightMdTheme
	} else {
		a.mdOpts.Theme = a.darkMdTheme
		a.userMdOpts.Theme = a.darkMdTheme
	}
}

func (a *App) LightMode() bool { return a.lightMode }

func (a *App) StartBackgroundSync() {
	ctx, cancel := context.WithCancel(context.Background())
	a.streamCancel = cancel
	go a.RefreshAll(ctx)
	stream := hostclient.NewEventStream(a.client.Origin(), func(frame hostclient.EventFrame) {
		a.runOnUI(func() {
			a.applyEventFrame(frame)
		})
	}, func(connected bool) {
		a.runOnUI(func() {
			a.wsConnected = connected
			a.updateTrayTooltip()
		})
	})
	go stream.Run(ctx)
}

func (a *App) StopBackgroundSync() {
	if a.streamCancel != nil {
		a.streamCancel()
	}
}

func (a *App) RefreshAll(ctx context.Context) {
	health, herr := a.client.GetHealth(ctx)
	wb, werr := a.client.GetWorkbench(ctx)
	utl, uerr := a.client.GetUtilityConfig(ctx)
	dyn, derr := a.client.GetDynamicModules(ctx)
	prompt, perr := a.client.GetSetupPrompt(ctx)
	devs, devErr := a.client.GetPairedDevices(ctx)

	a.runOnUI(func() {
		if herr == nil {
			a.hostHealth = health
		}
		if werr == nil {
			a.workbench = wb
			if a.activeSpaceID == "" && len(wb.InProgress) > 0 {
				a.activeSpaceID = wb.InProgress[0].SpaceID
			}
		}
		if uerr == nil {
			a.utilityCfg = utl
		}
		if derr == nil {
			a.setDynamicModules(dyn.Modules)
		}
		if perr == nil {
			a.setupPrompt = prompt
		}
		if devErr == nil {
			a.pairedDevices = devs.Devices
		}
		a.updateTrayTooltip()
	})
	a.loadSessionMessages(ctx, a.activeSessionID)
}

func (a *App) loadSessionMessages(ctx context.Context, sessionID string) {
	if sessionID == "" {
		sessionID = "bunny-main"
	}
	msgs, err := a.client.GetMessages(ctx, sessionID)
	if err != nil {
		return
	}
	a.runOnUI(func() {
		if a.activeSessionID == sessionID {
			a.messages = msgs
		}
	})
}

func (a *App) runOnUI(fn func()) {
	a.winMu.Lock()
	w := a.win
	a.winMu.Unlock()
	if w != nil && !w.IsDestroyed() {
		w.Update(fn)
		return
	}
	fn()
}

func (a *App) setToast(msg string) {
	a.statusToast = msg
	a.statusToastAt = time.Now()
}

func (a *App) ensureAvatarBitmap() *ui.Bitmap {
	if a.avatarBM != nil {
		return a.avatarBM
	}
	if bm, ok := a.bitmaps.Get("sunny-avatar"); ok {
		a.avatarBM = bm
		return bm
	}
	if len(a.cfg.AvatarPNG) == 0 {
		return nil
	}
	if bm, err := ui.DecodeBitmap(a.cfg.AvatarPNG); err == nil {
		a.bitmaps.Put("sunny-avatar", bm)
		a.avatarBM = bm
		return bm
	}
	return nil
}

// View renders Alma's exact floating-sidebar-card + integrated mainpane architecture.
func (a *App) View(c *ui.Context) {
	p := a.pal()
	if a.lightMode {
		c.SetTheme(a.lightTheme)
		a.mdOpts.Theme = a.lightMdTheme
		a.userMdOpts.Theme = a.lightMdTheme
	} else {
		c.SetTheme(a.darkTheme)
		a.mdOpts.Theme = a.darkMdTheme
		a.userMdOpts.Theme = a.darkMdTheme
	}

	ui.Row(c).Fill().Background(p.Background).Children(func() {
		// Left: Alma floating rounded sidebar card inset 8px from window edges
		ui.Box(c).Width(a.splitWidth).FillHeight().Padding(8, 0, 8, 8).Shrink(0).Children(func() {
			a.viewWorkbenchPane(c, p)
		})

		// Right: Main canvas with integrated Alma topBar (no harsh bar slicing across sidebar)
		ui.Column(c).Grow(1).MinWidth(0).FillHeight().Clip().Background(p.Background).Children(func() {
			a.viewMainTopBar(c, p)
			if a.statusToast != "" && time.Since(a.statusToastAt) < 7*time.Second {
				ui.Row(c).FillWidth().Justify(ui.Center).PaddingX(24).PaddingY(4).Children(func() {
					ui.Row(c).FillWidth().MaxWidth(760).PaddingX(12).PaddingY(7).Radius(9).Background(p.Card).Border(1, p.Border).AlignItems(ui.Center).Gap(8).Children(func() {
						ui.Box(c).Size(6, 6).Radius(3).Background(p.Green)
						ui.Text(c, a.statusToast).FontSize(12).TextColor(p.Foreground).Grow(1)
						dism := ui.Box(c.Key("toast-dismiss")).Size(20, 20).Radius(5).Center().Cursor(ui.CursorPointer)
						if dism.Hovered() {
							dism.Background(p.HoverFill)
						}
						if dism.Clicked() {
							a.statusToast = ""
						}
						dism.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconWinClose(pt, r, p.MutedFg) })
					})
				})
			}
			a.viewMainRightPane(c, p)
		})
	})
}

func (a *App) viewMainTopBar(c *ui.Context, p Palette) {
	ui.Row(c).FillWidth().Height(46).PaddingStart(18).PaddingEnd(0).AlignItems(ui.Center).DragWindow().Children(func() {
		// Left: Single-line conversation title in Chat; concise eyebrow on subpages (eliminates duplicate H1)
		if a.activeTab == TabChat {
			viewTitle := "Sunny"
			for _, sp := range a.workbench.InProgress {
				if sp.SpaceID == a.activeSpaceID {
					viewTitle = sp.Name
					break
				}
			}
			ui.Text(c, viewTitle).FontSize(13.5).FontWeight(600).TextColor(p.Foreground).MaxLines(1).Ellipsis("…").Shrink(1).MinWidth(0)
		} else {
			statusText := "Sunny · Local Host"
			if a.wsConnected || a.hostHealth.OK {
				statusText = "Sunny · Online"
			}
			ui.Text(c, statusText).FontSize(12).FontWeight(500).TextColor(p.MutedFg).MaxLines(1).Shrink(1).MinWidth(0)
		}

		ui.Spacer(c)

		// Center-right: Alma segmented pill switcher with shared-geometry sliding indicator
		ui.Row(c).Padding(3).Radius(10).Background(p.RecessedWell).Border(1, p.Border).Gap(2).AlignItems(ui.Center).Shrink(0).Children(func() {
			navItems := []struct {
				key   string
				label string
				tab   Tab
				icon  func(*ui.Painter, ui.Rect, ui.Color)
			}{
				{"nav-chat", "Sunny", TabChat, drawIconSunny},
				{"nav-pair", "Pairing", TabPairing, drawIconPairing},
				{"nav-tools", "Settings", TabUtility, drawIconSliders},
				{"nav-upd", "Updates", TabUpdate, drawIconUpdate},
			}
			for _, item := range navItems {
				active := a.activeTab == item.tab
				btn := ui.Box(c.Key(item.key)).Radius(8).Cursor(ui.CursorPointer)
				tc := p.SecondaryFg
				if active {
					tc = p.Foreground
				} else if btn.Hovered() {
					btn.Background(p.HoverFill)
					tc = p.Foreground
				}
				applyTactileButtonPose(btn, false, 0.965)
				if btn.Clicked() {
					if item.tab == TabChat && a.activeTab != TabChat {
						a.sunnyTabSpinCount++
					}
					a.activeTab = item.tab
					if item.tab == TabPairing {
						if a.pairingBundle.Code == "" {
							go a.refreshPairingBundle()
						}
						go a.refreshPairedDevices()
					}
				}
				var sunnyRayRad float64
				if item.tab == TabChat {
					rotDeg := btn.AnimateTo("sunny-ray-rot", float32(a.sunnyTabSpinCount)*45.0, MotionSnappySpring)
					sunnyRayRad = float64(rotDeg) * math.Pi / 180.0
				}
				iconFn := item.icon
				textCol := tc
				tabKind := item.tab
				label := item.label
				renderContent := func() {
					ui.Box(c).Size(14, 14).Draw(func(pt *ui.Painter, r ui.Rect) {
						if tabKind == TabChat {
							drawIconSunnyRotated(pt, r, textCol, sunnyRayRad)
						} else if iconFn != nil {
							iconFn(pt, r, textCol)
						}
					})
					ui.Text(c, label).FontSize(12.5).FontWeight(500).TextColor(textCol).NoWrap()
				}
				btn.Children(func() {
					if active {
						ui.Row(c.Key("nav-active-pill")).PaddingX(9).PaddingY(5).Radius(8).Gap(6).AlignItems(ui.Center).
							Background(p.Card).Border(1, p.CardEdge).
							Transition(ui.ElementTransition{Match: navActivePillMatch{}, Animation: &MotionSnappySpring}).
							Children(renderContent)
					} else {
						ui.Row(c).PaddingX(9).PaddingY(5).Radius(8).Gap(6).AlignItems(ui.Center).
							Border(1, ui.Transparent).
							Children(renderContent)
					}
				})
			}
		})

		ui.Box(c).Width(8)

		// Subtle Dark/Light switch button
		themeBtn := ui.Box(c.Key("win-theme")).Size(30, 30).Shrink(0).Radius(8).Center().Cursor(ui.CursorPointer).Tooltip("Switch Dark / Light theme")
		if themeBtn.Hovered() {
			themeBtn.Background(p.HoverFill)
		}
		if themeBtn.Clicked() {
			a.SetLightMode(!a.lightMode)
		}
		themeBtn.Draw(func(pt *ui.Painter, r ui.Rect) {
			drawIconThemeToggle(pt, ui.Rect{X: r.X + 7, Y: r.Y + 7, W: 16, H: 16}, p.SecondaryFg, a.lightMode)
		})

		ui.Box(c).Width(6)
		ui.Box(c).Width(1).Height(14).Background(p.Border)
		ui.Box(c).Width(2)

		// Native Windows 11 crisp caption buttons (Close calls w.Close() -> OnClose -> w.destroy())
		minBtn := ui.Box(c.Key("win-min")).Size(42, 46).Shrink(0).Center().Cursor(ui.CursorPointer).Tooltip("Minimize")
		if minBtn.Hovered() {
			minBtn.Background(p.HoverFill)
		}
		if minBtn.Clicked() {
			a.winMu.Lock()
			w := a.win
			a.winMu.Unlock()
			if w != nil {
				w.Minimize()
			}
		}
		minBtn.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconWinMin(pt, r, p.SecondaryFg) })

		maxBtn := ui.Box(c.Key("win-max")).Size(42, 46).Shrink(0).Center().Cursor(ui.CursorPointer).Tooltip("Maximize / Restore")
		if maxBtn.Hovered() {
			maxBtn.Background(p.HoverFill)
		}
		if maxBtn.Clicked() {
			a.winMu.Lock()
			w := a.win
			a.winMu.Unlock()
			if w != nil {
				if w.IsMaximized() {
					w.Unmaximize()
				} else {
					w.Maximize()
				}
			}
		}
		maxBtn.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconWinMax(pt, r, p.SecondaryFg) })

		closeBtn := ui.Box(c.Key("win-close")).Size(44, 46).Shrink(0).Center().Cursor(ui.CursorPointer).Tooltip("Close to system tray (releases D3D11 memory)")
		closeFg := p.SecondaryFg
		if closeBtn.Hovered() {
			closeBtn.Background(ui.Hex("#C42B1C"))
			closeFg = ui.Hex("#FFFFFF")
		}
		if closeBtn.Clicked() {
			a.CloseToTray()
		}
		closeBtn.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconWinClose(pt, r, closeFg) })
	})
}

func (a *App) viewMainRightPane(c *ui.Context, p Palette) {
	ui.Column(c.Key(fmt.Sprintf("right-pane-%d", a.activeTab))).FillWidth().Grow(1).Background(p.Background).
		Transition(ui.ElementTransition{Enter: &ui.Motion{Y: 5, Opacity: 0}, Animation: &MotionSettleSpring}).
		Children(func() {
		switch a.activeTab {
		case TabChat:
			a.viewChatPane(c, p)
		case TabPairing:
			a.viewPairingCenter(c, p)
		case TabUtility:
			a.viewUtilityAndModules(c, p)
		case TabUpdate:
			a.viewUpdateSettings(c, p)
		}
	})
}

func (a *App) applyEventFrame(frame hostclient.EventFrame) {
	switch frame.Type {
	case "bunny.workbench.space_updated", "bunny.workbench.task_updated":
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			defer cancel()
			if wb, err := a.client.GetWorkbench(ctx); err == nil {
				a.runOnUI(func() {
					a.workbench = wb
					a.updateTrayTooltip()
				})
			}
		}()
	case "bunny.message.delta":
		var p struct {
			SessionID string `json:"sessionId"`
			TurnID    string `json:"turnId"`
			DeltaText string `json:"deltaText"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil && (p.SessionID == a.activeSessionID || p.SessionID == "") {
			msgID := "stream-" + p.TurnID
			if n := len(a.messages); n > 0 && a.messages[n-1].ID == msgID {
				a.messages[n-1].Markdown += p.DeltaText
				a.messages[n-1].Streaming = true
			} else {
				a.messages = append(a.messages, hostclient.ChatMessage{
					ID:          msgID,
					SessionID:   p.SessionID,
					Role:        "assistant",
					StewardName: "Sunny",
					Markdown:    p.DeltaText,
					Streaming:   true,
					TurnID:      p.TurnID,
					CreatedAtMs: frame.Ts,
				})
			}
		}
	case "bunny.message.final":
		var p struct {
			SessionID string `json:"sessionId"`
			TurnID    string `json:"turnId"`
			Markdown  string `json:"markdown"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil && (p.SessionID == a.activeSessionID || p.SessionID == "") {
			msgID := "stream-" + p.TurnID
			found := false
			for i := len(a.messages) - 1; i >= 0; i-- {
				if a.messages[i].ID == msgID {
					a.messages[i].Markdown = p.Markdown
					a.messages[i].Streaming = false
					found = true
					break
				}
			}
			if !found {
				a.messages = append(a.messages, hostclient.ChatMessage{
					ID:          fmt.Sprintf("msg-%d", frame.Seq),
					SessionID:   p.SessionID,
					Role:        "assistant",
					StewardName: "Sunny",
					Markdown:    p.Markdown,
					CreatedAtMs: frame.Ts,
				})
			}
		}
	case "bunny.permission.ask":
		var req hostclient.PermissionRequest
		if json.Unmarshal(frame.Payload, &req) == nil && req.RequestID != "" {
			a.approvals = append(a.approvals, req)
			a.notifyUser("Sunny Approval Needed", req.ToolName+": "+req.Summary)
		}
	case "bunny.permission.resolved":
		var res struct {
			RequestIDs []string `json:"requestIds"`
		}
		if json.Unmarshal(frame.Payload, &res) == nil {
			resolved := map[string]bool{}
			for _, id := range res.RequestIDs {
				resolved[id] = true
			}
			kept := a.approvals[:0]
			for _, req := range a.approvals {
				if !resolved[req.RequestID] {
					kept = append(kept, req)
				}
			}
			a.approvals = kept
		}
	case "bunny.questionnaire.ask":
		var q hostclient.QuestionnaireRequest
		if json.Unmarshal(frame.Payload, &q) == nil && q.QuestionnaireID != "" {
			a.questionnaires = append(a.questionnaires, q)
			a.notifyUser("Sunny Question", q.Title)
		}
	case "bunny.device.revoked":
		go a.refreshPairedDevices()
	case "bunny.dynamic.modules_updated":
		var p struct {
			Modules []hostclient.DynamicModuleSchema `json:"modules"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil && len(p.Modules) > 0 {
			a.setDynamicModules(p.Modules)
		}
	}
}

func (a *App) switchActiveSession(spaceID, sessionID string) {
	if sessionID == "" {
		sessionID = "bunny-main"
	}
	a.activeSpaceID = spaceID
	a.activeSessionID = sessionID
	a.activeTab = TabChat
	a.messages = nil
	a.chatList.FollowEnd = true
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		a.loadSessionMessages(ctx, sessionID)
	}()
}

func (a *App) SeedWorkbenchForTest(wb hostclient.WorkbenchSnapshot, msgs []hostclient.ChatMessage, approvals []hostclient.PermissionRequest, mods []hostclient.DynamicModuleSchema) {
	a.workbench = wb
	a.messages = msgs
	a.approvals = approvals
	a.setDynamicModules(mods)
	if len(wb.InProgress) > 0 {
		a.activeSpaceID = wb.InProgress[0].SpaceID
	}
}

func (a *App) SeedShowcaseData() {
	a.wsConnected = true
	a.hostHealth = hostclient.HealthResponse{
		OK: true, Service: "maxmini-host", StewardName: "Sunny", HostName: "SUNNY-WIN11",
		LanAddress: "192.168.1.24:18788", HostVersion: "0.2.6", ProtocolVersion: 2,
		Channels: []string{"ios_stream", "wechat"},
	}
	a.workbench = hostclient.WorkbenchSnapshot{
		InProgress: []hostclient.SpaceCard{
			{
				SpaceID:            "sp-maxmini",
				Name:               "Sunny 桌面端与远控",
				TotalTasks:         4,
				RunningCount:       2,
				LatestProgress:     "已同步 Alma 原生色阶与悬浮卡片布局，正在核验低内存实测。",
				SuggestedNextSteps: []string{"实拍 Windows 11 真窗口截图逐张复核"},
				RelativeTimeText:   "Now",
				ActiveTasks: []hostclient.TaskNode{
					{SessionID: "t-ui", SpaceID: "sp-maxmini", Title: "Alma 风格视觉重塑与矢量图标", State: "running", LatestArtifact: "DESKTOP_APP_PLAN.md", RelativeTimeText: "Now"},
					{SessionID: "t-hot", SpaceID: "sp-maxmini", Title: "两层免重装热更新四象限验收", State: "running", LatestArtifact: "host-manifest.json", RelativeTimeText: "Now"},
				},
				EndedTasks: []hostclient.TaskNode{
					{SessionID: "t-m3", SpaceID: "sp-maxmini", Title: "M3 合进程远控引擎", State: "completed"},
					{SessionID: "t-d1", SpaceID: "sp-maxmini", Title: "D1 回环关停与 SQLite PRAGMA", State: "completed"},
				},
			},
			{
				SpaceID:          "sp-study",
				Name:             "数学和英语学习系统",
				TotalTasks:       12,
				RunningCount:     1,
				LatestProgress:   "两科正在本地 main 合并旧版与 AI 教练并联调。",
				RelativeTimeText: "10m ago",
				ActiveTasks: []hostclient.TaskNode{
					{SessionID: "t-eng", SpaceID: "sp-study", Title: "英语学习系统 main 分支合并", State: "running", RelativeTimeText: "Now"},
				},
				EndedTasks: []hostclient.TaskNode{
					{SessionID: "t-math", SpaceID: "sp-study", Title: "数学错题本同步脚本", State: "completed"},
				},
			},
		},
		NoRecentActivity: []hostclient.SpaceCard{
			{SpaceID: "sp-wx", Name: "Sunny 微信消息延迟", TotalTasks: 1, RelativeTimeText: "3m ago"},
			{SpaceID: "sp-magpie", Name: "Sunny 与 Magpie 模型路由", TotalTasks: 1, RelativeTimeText: "6h ago"},
			{SpaceID: "sp-audio", Name: "电脑录音与微信语音接收", TotalTasks: 1, RelativeTimeText: "6h ago"},
		},
	}
	a.activeSpaceID = "sp-maxmini"
	a.messages = []hostclient.ChatMessage{
		{
			ID: "m-1", SessionID: "bunny-main", Role: "user",
			Text: "把 Sunny Windows 桌面端直接对齐极简原生视觉体系，保持零浏览器内核低内存，并支持软件内免重装热更新。",
		},
		{
			ID: "m-2", SessionID: "bunny-main", Role: "assistant", StewardName: "Sunny",
			Markdown: "已完成 **Sunny Desktop (`mygo/ui` 原生 GPU)** 视觉对齐与低内存闭环，关键实测如下：\n\n- **纯原生 GPU 渲染**：全生命周期零浏览器子进程，关窗即销毁 D3D11 SwapChain，托盘休眠全进程树私有工作集实测仅 **42.87 MB**。\n- **合进程远控引擎**：M3 远控引擎直接进程内编译进 Sunny 桌面端，断开 3 秒自动进入 `BackgroundPark`（0 FPS）。\n- **两层软件内热更新**：Sunny 宿主机核心窗口零重启秒切（5s 自动回滚），桌面端支持原位原子替换与 8s 看门狗回滚 `.old`。\n\n```powershell\n# Windows 11 实测 (Win32_PerfRawData_PerfProc_Process)\nActiveWindow : Sunny Desktop 26.41 MB + node.exe 28.14 MB = 54.55 MB\nTrayIdle     : Sunny Desktop 20.66 MB + node.exe 22.21 MB = 42.87 MB\nHotRebuild   : 18.50 ms (20-cycle avg 21.54 ms)\n```\n\n如需批准下一步自动化构建，请在下方确认权限卡片。",
		},
	}
	a.approvals = []hostclient.PermissionRequest{
		{
			RequestID: "req-demo-1", SessionID: "bunny-main", ToolName: "release-host.yml",
			Summary:     "触发 GitHub Actions windows-latest 打包 Sunny Desktop 并生成 host-manifest.json",
			CommandLine: "go tool mygo build -o ../../dist-release/desktop",
		},
	}
	a.pairingBundle = hostclient.PairingBundle{
		Code: "842915", FormattedCode: "842 915", DeviceID: "dev-win11-01", HostName: "SUNNY-WIN11",
		PairingURI:         "maxmini://pair?code=842915&host=SUNNY-WIN11&lan=192.168.1.24:18788",
		PrimaryRelayOrigin: "wss://relay.example.com/e2e",
		BackupRelayOrigin:  "wss://workers-backup.example.com/e2e",
		LanAddress:         "192.168.1.24:18788",
	}
	a.utilityCfg = hostclient.UtilityModelConfig{
		Enabled: true, Provider: "openai-compatible", BaseURL: "https://api.minimax.chat/v1", Model: "MiniMax-Text-01",
		Features: hostclient.UtilityModelFeatures{
			AutoTitle: true, PromptOptimize: true, PromptGenerate: true, Suggestions: true,
			Summarize: true, DictationPolish: true, Translate: true, ToolGroupSummary: true,
			GitCommit: true, SlugAndExtract: true,
		},
	}
	a.setDynamicModules([]hostclient.DynamicModuleSchema{
		{
			ID: "relay-policy", Title: "Dual-Relay HedgedDial Strategy", Version: "1.2",
			Description: "Dynamically pushed from Sunny host without reinstalling Sunny Desktop.",
			Fields: []hostclient.DynamicFieldSchema{
				{Key: "preferLan", Label: "Prefer LAN Direct (Bonjour)", Type: "boolean", DefaultValue: true},
				{Key: "failoverMode", Label: "Relay Failover Policy", Type: "select", Options: []hostclient.DynamicFieldOption{{Value: "hedged-fast", Label: "Hedged Fast"}, {Value: "primary-first", Label: "Primary First"}}, DefaultValue: "hedged-fast"},
				{Key: "wechatGraceMs", Label: "WeChat Fallback Grace Window (ms)", Type: "number", DefaultValue: "3500"},
			},
			Values: map[string]any{"preferLan": true, "failoverMode": "hedged-fast", "wechatGraceMs": "3500"},
			Actions: []hostclient.DynamicActionSchema{{ID: "relay.probe", Label: "Run Health Probe"}},
		},
	})
	a.updateBanner = "Up to date · Desktop Shell v0.2.6 / Host Core v0.2.6 · Ready for zero-restart Layer 1 hot-swap"
}

func (a *App) RefreshFrame()            { a.runOnUI(func() {}) }
func (a *App) ActiveTab() Tab           { return a.activeTab }
func (a *App) SetActiveTab(t Tab)       { a.activeTab = t }
func (a *App) Cursor() ViewCursor       { return a.cursor }
func (a *App) PendingApprovalCount() int { return len(a.approvals) }

func containsFold(haystack, needle string) bool {
	if needle == "" {
		return true
	}
	return strings.Contains(strings.ToLower(haystack), strings.ToLower(needle))
}

func renderDisplayMathBlock(c *ui.Context, tex string) {
	th := c.Theme()
	svc := c.Services()
	clean := strings.TrimSpace(tex)
	ui.Column(c).FillWidth().Padding(10, 14).Radius(10).Background(th.Surface).Border(1, th.Border).Gap(6).Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Text(c, "TeX").FontSize(10.5).FontWeight(600).TextColor(th.TextMuted).Unselectable()
			ui.Spacer(c)
			copyBtn := ui.Box(c).Padding(2, 6).Radius(5).Cursor(ui.CursorPointer).Tooltip("Copy TeX")
			if copyBtn.Hovered() {
				copyBtn.Background(th.SurfaceHover)
			}
			if copyBtn.Clicked() {
				svc.WriteClipboard("$$\n" + clean + "\n$$")
			}
			copyBtn.Children(func() {
				ui.Text(c, "Copy").FontSize(10.5).TextColor(th.TextMuted)
			})
		})
		ui.Text(c, clean).FontSize(13.5).LineHeight(1.45).TextColor(th.Text)
	})
}

func (a *App) SeedPairedDevicesForTest(devices []hostclient.PairedClientDevice) {
	a.pairedDevices = append([]hostclient.PairedClientDevice(nil), devices...)
}

func (a *App) refreshPairedDevices() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	res, err := a.client.GetPairedDevices(ctx)
	if err != nil {
		return
	}
	a.runOnUI(func() {
		a.pairedDevices = res.Devices
	})
}

func (a *App) revokePairedDevice(clientDeviceID string) {
	if clientDeviceID == "" || a.revokingDeviceID == clientDeviceID {
		return
	}
	a.revokingDeviceID = clientDeviceID
	nowMs := time.Now().UnixMilli()
	for i := range a.pairedDevices {
		if a.pairedDevices[i].ClientDeviceID == clientDeviceID {
			a.pairedDevices[i].Status = "revoked"
			a.pairedDevices[i].RevokedAtMs = &nowMs
		}
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		err := a.client.RevokePairedDevice(ctx, clientDeviceID)
		a.runOnUI(func() {
			a.revokingDeviceID = ""
			if err != nil {
				a.setToast("Revoke failed: " + err.Error())
			} else {
				a.setToast("Device revoked: " + clientDeviceID)
			}
		})
		a.refreshPairedDevices()
	}()
}
