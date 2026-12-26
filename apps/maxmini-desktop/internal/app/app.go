package app

import (
	"context"
	"encoding/json"
	"fmt"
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
	AvatarPNG                []byte
	TrayPNG                  []byte
	SunnyNavDarkActivePNG    []byte
	SunnyNavDarkInactivePNG  []byte
	SunnyNavLightActivePNG   []byte
	SunnyNavLightInactivePNG []byte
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
	qrURI                 string
	qrBM                  *ui.Bitmap
	avatarBM              *ui.Bitmap
	sunnyNavDarkActiveBM  *ui.Bitmap
	sunnyNavDarkInactBM   *ui.Bitmap
	sunnyNavLightActiveBM *ui.Bitmap
	sunnyNavLightInactBM  *ui.Bitmap

	magpieStatus            hostclient.MagpieBridgeStatus
	magpieProbing           bool
	runtimeCfg              hostclient.RuntimeHealthSummary
	decisionCfg             hostclient.DecisionModelConfig
	usageSummary            hostclient.UsageSummaryResponse
	usageOpen               bool
	usageWindow             string
	selectedEffort          string
	effortMenuOpen          bool
	thinkingExpanded        map[string]bool
	showManualModelOverride bool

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
		activeTab:        TabChat,
		activeSessionID:  "mvs_sunny_root",
		selectedEffort:   "auto",
		usageWindow:      "today",
		endedOpen:        map[string]bool{},
		thinkingExpanded: map[string]bool{},
		questChoices:     map[string]map[string]string{},
		dynamicStrVals:   map[string]map[string]string{},
		dynamicBoolVals:  map[string]map[string]bool{},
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
	boot, berr := a.client.GetBootstrap(ctx)
	health, herr := a.client.GetHealth(ctx)
	prompt, perr := a.client.GetSetupPrompt(ctx)
	devs, devErr := a.client.GetPairedDevices(ctx)

	targetSession := a.activeSessionID
	if berr == nil && boot.MainSessionID != "" && (targetSession == "" || targetSession == "bunny-main" || targetSession == "mvs_sunny_root") {
		targetSession = boot.MainSessionID
	}

	a.runOnUI(func() {
		if herr == nil {
			a.hostHealth = health
		}
		if berr == nil {
			if targetSession != "" {
				a.activeSessionID = targetSession
			}
			if boot.Workbench != nil {
				a.workbench = *boot.Workbench
				if a.activeSpaceID == "" && len(a.workbench.InProgress) > 0 {
					a.activeSpaceID = a.workbench.InProgress[0].SpaceID
				}
			}
			if boot.UtilityModel != nil {
				a.utilityCfg = *boot.UtilityModel
			}
			if boot.Runtime != nil {
				a.runtimeCfg = *boot.Runtime
				if a.selectedEffort == "" && boot.Runtime.Effort != "" {
					a.selectedEffort = boot.Runtime.Effort
				}
			}
			if boot.Decision != nil {
				a.decisionCfg = *boot.Decision
			}
			if boot.Magpie != nil {
				a.magpieStatus = *boot.Magpie
			}
			if boot.UsageSummary != nil {
				a.usageSummary = *boot.UsageSummary
			}
			if len(boot.DynamicModules) > 0 {
				a.setDynamicModules(boot.DynamicModules)
			}
			a.approvals = boot.PendingPermissions
			a.questionnaires = boot.PendingQuestionnaires
		} else {
			if wb, werr := a.client.GetWorkbench(ctx); werr == nil {
				a.workbench = wb
			}
			if utl, uerr := a.client.GetUtilityConfig(ctx); uerr == nil {
				a.utilityCfg = utl
			}
		}
		if perr == nil {
			a.setupPrompt = prompt
		}
		if devErr == nil {
			a.pairedDevices = devs.Devices
		}
		a.updateTrayTooltip()
	})
	a.loadSessionMessages(ctx, targetSession)
}

func (a *App) refreshUsageAsync() {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	if sum, err := a.client.GetUsageSummary(ctx, a.activeSessionID); err == nil {
		a.runOnUI(func() {
			a.usageSummary = sum
		})
	}
}

func (a *App) probeMagpieAsync(autoBind, force bool) {
	a.runOnUI(func() {
		a.magpieProbing = true
	})
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		res, err := a.client.ProbeMagpie(ctx, autoBind, force)
		a.runOnUI(func() {
			a.magpieProbing = false
			if err != nil {
				a.setToast("探测本机 Magpie 失败：" + err.Error())
				return
			}
			a.magpieStatus = res.Status
			if res.Runtime != nil {
				a.runtimeCfg = *res.Runtime
			}
			if res.UtilityModel != nil {
				a.utilityCfg = *res.UtilityModel
			}
			if res.Decision != nil {
				a.decisionCfg = *res.Decision
			}
			if res.Status.Online {
				a.setToast("已自动接入本机 Magpie (" + res.Status.Endpoint + ")")
				go a.refreshUsageAsync()
			} else {
				a.setToast("未检测到在线的本机 Magpie 服务")
			}
		})
	}()
}

func (a *App) loadSessionMessages(ctx context.Context, sessionID string) {
	if sessionID == "" {
		sessionID = "mvs_sunny_root"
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

func (a *App) ensureSunnyNavBitmap(light, active bool) *ui.Bitmap {
	var key string
	var data []byte
	var slot **ui.Bitmap
	switch {
	case light && active:
		key, data, slot = "sunny-nav-la", a.cfg.SunnyNavLightActivePNG, &a.sunnyNavLightActiveBM
	case light && !active:
		key, data, slot = "sunny-nav-li", a.cfg.SunnyNavLightInactivePNG, &a.sunnyNavLightInactBM
	case !light && active:
		key, data, slot = "sunny-nav-da", a.cfg.SunnyNavDarkActivePNG, &a.sunnyNavDarkActiveBM
	default:
		key, data, slot = "sunny-nav-di", a.cfg.SunnyNavDarkInactivePNG, &a.sunnyNavDarkInactBM
	}
	if *slot != nil {
		return *slot
	}
	if bm, ok := a.bitmaps.Get(key); ok {
		*slot = bm
		return bm
	}
	if len(data) == 0 {
		return nil
	}
	if bm, err := ui.DecodeBitmap(data); err == nil {
		a.bitmaps.Put(key, bm)
		*slot = bm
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
			a.viewUsagePopoverOverlay(c, p)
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
			statusText := "Sunny · 本机宿主机"
			if a.wsConnected || a.hostHealth.OK {
				statusText = "Sunny · 已在线"
			}
			ui.Text(c, statusText).FontSize(12).FontWeight(500).TextColor(p.MutedFg).MaxLines(1).Shrink(1).MinWidth(0)
		}

		ui.Spacer(c)

		// Center-right: Alma segmented pill switcher with grayscale converted Sunny avatar icon
		ui.Row(c).Padding(3).Radius(10).Background(p.RecessedWell).Border(1, p.Border).Gap(2).AlignItems(ui.Center).Shrink(0).Children(func() {
			navItems := []struct {
				key   string
				label string
				tab   Tab
				icon  func(*ui.Painter, ui.Rect, ui.Color)
			}{
				{"nav-chat", "Sunny", TabChat, nil},
				{"nav-pair", "配对", TabPairing, drawIconPairing},
				{"nav-tools", "设置", TabUtility, drawIconSliders},
				{"nav-upd", "更新", TabUpdate, drawIconUpdate},
			}
			for _, item := range navItems {
				active := a.activeTab == item.tab
				btn := ui.Box(c.Key(item.key)).Radius(8).Cursor(ui.CursorPointer)
				tc := p.SecondaryFg
				hovered := btn.Hovered()
				if active {
					tc = p.Foreground
				} else if hovered {
					btn.Background(p.HoverFill)
					tc = p.Foreground
				}
				applyTactileButtonPose(btn, false, 0.965)
				if btn.Clicked() {
					if item.tab == TabChat && a.activeTab != TabChat {
						a.sunnyTabSpinCount++
					}
					a.activeTab = item.tab
					a.usageOpen = false
					if item.tab == TabPairing {
						if a.pairingBundle.Code == "" {
							go a.refreshPairingBundle()
						}
						go a.refreshPairedDevices()
					}
				}
				iconFn := item.icon
				textCol := tc
				tabKind := item.tab
				label := item.label
				isBright := active || hovered
				renderContent := func() {
					if tabKind == TabChat {
						if navBM := a.ensureSunnyNavBitmap(a.lightMode, isBright); navBM != nil {
							ui.Image(c, navBM).Size(15, 15)
						} else {
							ui.Box(c).Size(15, 15).Draw(func(pt *ui.Painter, r ui.Rect) { drawIconSunny(pt, r, textCol) })
						}
					} else {
						ui.Box(c).Size(14, 14).Draw(func(pt *ui.Painter, r ui.Rect) {
							if iconFn != nil {
								iconFn(pt, r, textCol)
							}
						})
					}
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

		// Compact T3 Code-style usage/quota micro-capsule
		a.viewTopBarUsagePill(c, p)

		ui.Box(c).Width(6)

		// Subtle Dark/Light switch button
		themeBtn := ui.Box(c.Key("win-theme")).Size(30, 30).Shrink(0).Radius(8).Center().Cursor(ui.CursorPointer).Tooltip("切换深色 / 浅色外观")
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
	case "bunny.turn.effort_decided":
		var p struct {
			SessionID      string `json:"sessionId"`
			TurnID         string `json:"turnId"`
			Mode           string `json:"mode"`
			ResolvedEffort string `json:"resolvedEffort"`
			Reason         string `json:"reason"`
			LatencyMs      int    `json:"latencyMs"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil && (p.SessionID == a.activeSessionID || p.SessionID == "") {
			msgID := "stream-" + p.TurnID
			idx := -1
			for i := len(a.messages) - 1; i >= 0; i-- {
				if a.messages[i].ID == msgID || a.messages[i].TurnID == p.TurnID {
					idx = i
					break
				}
			}
			if idx >= 0 {
				a.messages[idx].EffortMode = p.Mode
				a.messages[idx].EffortResolved = p.ResolvedEffort
				a.messages[idx].EffortReason = p.Reason
				a.messages[idx].EffortLatencyMs = p.LatencyMs
			} else {
				a.messages = append(a.messages, hostclient.ChatMessage{
					ID:              msgID,
					SessionID:       p.SessionID,
					Role:            "assistant",
					StewardName:     "Sunny",
					Streaming:       true,
					TurnID:          p.TurnID,
					EffortMode:      p.Mode,
					EffortResolved:  p.ResolvedEffort,
					EffortReason:    p.Reason,
					EffortLatencyMs: p.LatencyMs,
					CreatedAtMs:     frame.Ts,
				})
			}
		}
	case "bunny.turn.thinking_delta":
		var p struct {
			SessionID string `json:"sessionId"`
			TurnID    string `json:"turnId"`
			Delta     string `json:"delta"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil && p.Delta != "" && (p.SessionID == a.activeSessionID || p.SessionID == "") {
			msgID := "stream-" + p.TurnID
			if n := len(a.messages); n > 0 && (a.messages[n-1].ID == msgID || a.messages[n-1].TurnID == p.TurnID) {
				a.messages[n-1].ThinkingText += p.Delta
				a.messages[n-1].Streaming = true
			} else {
				a.messages = append(a.messages, hostclient.ChatMessage{
					ID:           msgID,
					SessionID:    p.SessionID,
					Role:         "assistant",
					StewardName:  "Sunny",
					ThinkingText: p.Delta,
					Streaming:    true,
					TurnID:       p.TurnID,
					CreatedAtMs:  frame.Ts,
				})
			}
		}
	case "bunny.turn.tool_progress":
		var p struct {
			SessionID string `json:"sessionId"`
			TurnID    string `json:"turnId"`
			Summary   string `json:"summary"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil && (p.SessionID == a.activeSessionID || p.SessionID == "") {
			for i := len(a.messages) - 1; i >= 0; i-- {
				if a.messages[i].TurnID == p.TurnID {
					a.messages[i].ToolProgress = p.Summary
					break
				}
			}
		}
	case "bunny.usage.updated":
		go a.refreshUsageAsync()
	case "bunny.magpie.status":
		var p struct {
			Status hostclient.MagpieBridgeStatus `json:"status"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil {
			a.magpieStatus = p.Status
		}
	}
}

func (a *App) switchActiveSession(spaceID, sessionID string) {
	if sessionID == "" {
		sessionID = "mvs_sunny_root"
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
