package app

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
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
	DesktopVersion = "0.3.0"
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

	postUI func(func())
	pickSavePath func(string) (string,error)
	winMu sync.Mutex
	win   *mygo.Window

	reclaimMu    sync.Mutex
	reclaimTimer *time.Timer
	quitting     atomic.Bool

	appearanceMode  string
	lightMode       bool
	darkTheme       *ui.Theme
	lightTheme      *ui.Theme
	darkMdTheme     *markdown.Theme
	lightMdTheme    *markdown.Theme
	splitWidth      float32
	activeTab       Tab
	settingsOpen    bool
	settingsSubTab  Tab
	activeSpaceID   string
	activeSessionID string
	chatSessions    []hostclient.ChatSessionSummary
	showSearchBox   bool
	searchQuery     string
	newSpaceDraft   string
	showNewSpaceBox bool
	endedOpen       map[string]bool
	cursor          ViewCursor

	wsConnected    bool
	hostHealth     hostclient.HealthResponse
	workbench      hostclient.WorkbenchSnapshot
	workbenchEpoch string
	workbenchRead  uint64
	messages       []hostclient.ChatMessage
	approvals      []hostclient.PermissionRequest
 pendingBusy map[string]bool
 detail *workspaceDetail
 tabs map[string]tabDraft
 closedTabs map[string]hostclient.ChatSessionSummary
 tabListOpen bool
 mainSessionID string
 spaces []hostclient.SpaceRecord
 sending map[string]bool
	turns           map[string]*chatTurn
	messageRevision uint64
	toastSessionID  string
 nextTurn bool
 audit bool
 modelBusy bool
 sheetBusy bool
	questionnaires []hostclient.QuestionnaireRequest
	questChoices     map[string]map[string]string
	questSelectedIDs map[string]map[string][]string
	questFreeText    map[string]map[string]*string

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
	modelCatalog            hostclient.ModelCatalogSnapshot
	sessionModelRef         string
	modelPickerOpen         bool
	modelPickerTarget       string
	modelPickerSearch       string
	modelPickerFilter       string
	modelSheetOpen          bool
	modelSheetProviderID    string
	modelSheetSearch        string
	modelSheetFilter        string
	modelSheetCustomID      string
	modelSheetExpandedID    string
	modelSheetItems         []hostclient.ModelCatalogEntry
	modelSheetSelected      map[string]bool
	overrideCtxInput        string
	overrideOutInput        string
	providerEditorOpen      bool
	provEditID              string
	provEditName            string
	provEditProtocol        string
	provEditBaseURL         string
	provEditAuthMode        string
	provEditRawKey          string
	provEditEnvVar          string
	usageSummary            hostclient.UsageSummaryResponse
	usageDashboard          hostclient.FullUsageDashboardResponse
	usageRankByProvider     bool
	usageOpen               bool
	usageWindow             string
	selectedEffort          string
	effortMenuOpen          bool
	thinkingExpanded        map[string]bool
	showManualModelOverride bool

	utilityCfg      hostclient.UtilityModelConfig
	memory memoryPanel
	goal goalPanel
	controls controlsPanel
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
		turns:           make(map[string]*chatTurn),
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
		activeSessionID: "mvs_sunny_root",
		settingsSubTab:  TabUtility,
		chatSessions: []hostclient.ChatSessionSummary{
			{SessionID: "mvs_sunny_root", Title: "Sunny", IsPrimary: true},
		},
		selectedEffort:   "auto",
		usageWindow:      "today",
		endedOpen:        map[string]bool{},
 pendingBusy:map[string]bool{},tabs:map[string]tabDraft{},closedTabs:map[string]hostclient.ChatSessionSummary{},mainSessionID:"mvs_sunny_root",sending:map[string]bool{},
		thinkingExpanded: map[string]bool{},
		appearanceMode:   "system",
		lightMode:        detectSystemPrefersLight(),
		questChoices:     map[string]map[string]string{},
		questSelectedIDs: map[string]map[string][]string{},
		questFreeText:    map[string]map[string]*string{},
		modelSheetSelected: map[string]bool{},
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

func (a *App) AppearanceMode() string {
	if a.appearanceMode == "" {
		return "system"
	}
	return a.appearanceMode
}

func (a *App) SetAppearanceMode(mode string) {
	switch mode {
	case "light":
		a.appearanceMode = "light"
		a.applyResolvedLightMode(true)
	case "dark":
		a.appearanceMode = "dark"
		a.applyResolvedLightMode(false)
	default:
		a.appearanceMode = "system"
		a.applyResolvedLightMode(detectSystemPrefersLight())
	}
}

func (a *App) SetLightMode(light bool) {
	if light {
		a.appearanceMode = "light"
	} else {
		a.appearanceMode = "dark"
	}
	a.applyResolvedLightMode(light)
}

func (a *App) applyResolvedLightMode(light bool) {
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

func (a *App) currentWindow() *mygo.Window {
	a.winMu.Lock()
	defer a.winMu.Unlock()
	return a.win
}

func (a *App) StartBackgroundSync() {
	if a.audit {return}
	ctx, cancel := context.WithCancel(context.Background())
	a.streamCancel = cancel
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
	stream.BeforeConnect=a.reconcile
 go stream.Run(ctx)
}

func (a *App) StopBackgroundSync() {
	if a.streamCancel != nil {
		a.streamCancel()
	}
}

func (a *App) RefreshAll(ctx context.Context) { _,_,_=a.reconcile(ctx) }
func (a *App) reconcile(ctx context.Context)(int64,string,error){
 if a.audit {return 0,"",fmt.Errorf("审计模式禁止连接宿主机")}
 boot,berr:=a.client.GetBootstrap(ctx)
 if berr!=nil {return 0,"",berr}
	health, herr := a.client.GetHealth(ctx)
	prompt, perr := a.client.GetSetupPrompt(ctx)
	devs, devErr := a.client.GetPairedDevices(ctx)
	spaces, spacesErr:=a.client.Spaces(ctx)

	a.runOnUI(func() {
 if spacesErr==nil {a.spaces=spaces}
 targetSession:=a.activeSessionID
 if boot.MainSessionID!="" {
 if targetSession=="" || targetSession==a.mainSessionID {targetSession=boot.MainSessionID}
 a.mainSessionID=boot.MainSessionID
 }
 if herr == nil {
			a.hostHealth = health
		}
a.activeSessionID=targetSession
		if boot.Workbench != nil {
			if a.workbenchEpoch != boot.ServerEpoch || boot.Workbench.CursorSeq >= a.workbench.CursorSeq {
				a.workbenchRead++
				a.workbenchEpoch = boot.ServerEpoch
				a.workbench = *boot.Workbench
			}
		}
			a.syncChatSessions(boot.Sessions)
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
			if boot.ModelCatalog != nil {
				a.modelCatalog = *boot.ModelCatalog
			}
			if boot.UsageSummary != nil {
				a.usageSummary = *boot.UsageSummary
			}
			if boot.UsageDashboard != nil {
				a.usageDashboard = *boot.UsageDashboard
			}
			if len(boot.DynamicModules) > 0 {
				a.setDynamicModules(boot.DynamicModules)
			}
			a.refreshArtifacts(a.detail)
			a.approvals=nil;a.questionnaires=nil
 for _,v:=range boot.PendingPermissions {a.addApproval(v)}
 for _,v:=range boot.PendingQuestionnaires {a.addQuestion(v)}
 if perr == nil {
			a.setupPrompt = prompt
		}
		if devErr == nil {
			a.pairedDevices = devs.Devices
		}
		a.updateTrayTooltip()
		a.loadSessionMessages(targetSession, true)
 if targetSession!=boot.MainSessionID {go a.refreshUsageAsync(targetSession)}
 })
 return boot.CursorSeq,boot.ServerEpoch,nil
}

func (a *App) refreshUsageAsync(id string) {
 if a.audit {return}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	if dash, err := a.client.GetFullUsageDashboard(ctx, id); err == nil {
		a.runOnUI(func() {
			if a.activeSessionID==id {a.usageDashboard=dash}
		})
	}
	if sum, err := a.client.GetUsageSummary(ctx, id); err == nil {
		a.runOnUI(func() {
			if a.activeSessionID==id {a.usageSummary=sum}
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
				go a.refreshUsageAsync(a.activeSessionID)
			} else {
				a.setToast("未检测到在线的本机 Magpie 服务")
			}
		})
	}()
}

// A snapshot must not replace a newer request for the same tab.
func (a *App) loadSessionMessages(sessionID string, reconcile bool) {
	if sessionID == "" || a.audit || sessionID != a.activeSessionID {
		return
	}
	a.messageRevision++
	revision := a.messageRevision
	turn := a.turns[sessionID]
	refreshStop := turn != nil && (turn.stop == stopAccepted || turn.stop == stopConflict)
	client := a.client
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		msgs, err := client.GetMessages(ctx, sessionID)
		a.runOnUI(func() {
			if a.quitting.Load() || a.activeSessionID != sessionID || a.messageRevision != revision {
				return
			}
			if err != nil {
				if refreshStop && a.turns[sessionID] == turn {
					a.turnToast(sessionID, "对话刷新失败，请重试")
				}
				return
			}
			a.applySessionMessages(sessionID, turn, refreshStop, reconcile, msgs)
		})
	}()
}

func (a *App) runOnUI(fn func()) {
	if a.postUI != nil {
		a.postUI(fn)
		return
	}
	a.winMu.Lock()
	w := a.win
	a.winMu.Unlock()
	if w != nil && !w.IsDestroyed() {
		w.Update(fn)
		return
	}
	if a.streamCancel!=nil { mygo.RunOnMain(fn) } else {fn()}
}

func (a *App) setToast(msg string) {
	a.toastSessionID = ""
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
			if a.statusToast != "" && (a.toastSessionID == "" || a.toastSessionID == a.activeSessionID) && time.Since(a.statusToastAt) < 7*time.Second {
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
			if a.detail!=nil && !a.settingsOpen {a.viewDetail(c,p)}else{a.viewMainRightPane(c, p)}
			a.viewUsagePopoverOverlay(c, p)
			if a.tabListOpen {a.viewTabList(c,p)}
			a.viewModelPickerOverlay(c, p)
			a.viewProviderModelSheetOverlay(c, p)
			a.viewProviderEditorOverlay(c, p)
		})
	})
}

func (a *App) viewMainTopBar(c *ui.Context, p Palette) {
	ui.Row(c).FillWidth().Height(46).PaddingStart(12).PaddingEnd(0).AlignItems(ui.Center).DragWindow().Children(func() {
		a.ensurePrimarySessionTab()

		// Left: Restrained Alma/browser-style multi-conversation tab bar + '+' new tab
		ui.Row(c).Padding(3).Radius(10).Background(p.RecessedWell).Border(1, p.Border).Gap(2).AlignItems(ui.Center).Shrink(1).MinWidth(0).Children(func() {
			width,_:=c.Size()
			limit:=max(1,int((width-a.splitWidth-355)/150))
			visible:=a.chatSessions
			if len(visible)>limit {
				visible=append([]hostclient.ChatSessionSummary(nil),visible[:limit]...)
				for _,s:=range a.chatSessions[limit:] {if s.SessionID==a.activeSessionID {visible[limit-1]=s}}
			}
			for idx, sess := range visible {
				isSelected := !a.settingsOpen && a.activeTab == TabChat && a.activeSessionID == sess.SessionID
				tabKey := "chat-tab-" + sess.SessionID
				btn := ui.Row(c.Key(tabKey)).Height(30).PaddingX(9).Radius(8).Gap(6).AlignItems(ui.Center).Cursor(ui.CursorPointer).Shrink(0)
				tc := p.SecondaryFg
				hovered := btn.Hovered()
				if isSelected {
					btn.Background(p.Card).Border(1, p.CardEdge)
					tc = p.Foreground
				} else if hovered {
					btn.Background(p.HoverFill).Border(1, ui.Transparent)
					tc = p.Foreground
				} else {
					btn.Border(1, ui.Transparent)
				}
				applyTactileButtonPose(btn, false, 0.97)
				sID := sess.SessionID
				sSpace := sess.SpaceID
				sTitle := sess.Title
				if sTitle == "" {
					if sess.IsPrimary {
						sTitle = "Sunny"
					} else {
						sTitle = fmt.Sprintf("对话 %d", idx+1)
					}
				}
				isPrimary := sess.IsPrimary
				isBright := isSelected || hovered
				if btn.Clicked() {
					a.selectChatSessionTab(sSpace, sID)
				}
				btn.Children(func() {
					if isPrimary {
						if navBM := a.ensureSunnyNavBitmap(a.lightMode, isBright); navBM != nil {
							ui.Image(c, navBM).Size(15, 15)
						} else {
							ui.Box(c).Size(15, 15).Draw(func(pt *ui.Painter, r ui.Rect) { drawIconSunny(pt, r, tc) })
						}
					}
					labelNode := ui.Text(c, sTitle).FontSize(12.5).FontWeight(500).TextColor(tc).MaxLines(1).Ellipsis("…")
					if isPrimary {
						labelNode.MaxWidth(100)
					} else {
						labelNode.MaxWidth(120)
					}
					if !isPrimary && (isSelected || hovered) {
						closeTab := ui.Box(c.Key("chat-tab-close-"+sID)).Size(16, 16).Radius(5).Center().Cursor(ui.CursorPointer).Tooltip("关闭此对话标签")
						if closeTab.Hovered() {
							closeTab.Background(p.HoverFill)
						}
						closeTab.OnClick(func(){a.CloseChatSession(sID)})
						closeTab.Draw(func(pt *ui.Painter, r ui.Rect) {
							drawIconCloseSmall(pt, ui.Rect{X: r.X + 3, Y: r.Y + 3, W: 10, H: 10}, p.MutedFg)
						})
					}
				})
			}

			if len(a.closedTabs)>0 || len(visible)<len(a.chatSessions) {
				if pillActionButton(c,"chat-tab-list","全部对话",a.tabListOpen,p,nil).Clicked(){a.tabListOpen=!a.tabListOpen}
			}
			addBtn := ui.Box(c.Key("btn-new-chat-tab")).Size(28, 28).Radius(7).Center().Cursor(ui.CursorPointer).Shrink(0).Tooltip("新建独立对话")
			if addBtn.Hovered() {
				addBtn.Background(p.HoverFill)
			}
			applyTactileButtonPose(addBtn, false, 0.94)
			if addBtn.Clicked() {
				a.CreateNewChatSession()
			}
			addBtn.Draw(func(pt *ui.Painter, r ui.Rect) {
				drawIconPlus(pt, ui.Rect{X: r.X + 7, Y: r.Y + 7, W: 14, H: 14}, p.SecondaryFg)
			})
		})

		ui.Spacer(c)

		// Compact T3 Code-style usage/quota micro-capsule
		a.viewTopBarUsagePill(c, p)



		ui.Box(c).Width(6)
		ui.Box(c).Width(1).Height(14).Background(p.Border)
		ui.Box(c).Width(2)

		// Native Windows 11 crisp caption buttons
		minBtn := ui.Box(c.Key("win-min")).Size(44, 46).Shrink(0).Center().Cursor(ui.CursorPointer).Tooltip("最小化")
		if minBtn.Hovered() {
			minBtn.Background(p.HoverFill)
		}
		if minBtn.Clicked() {
			if w := a.currentWindow(); w != nil {
				w.Minimize()
			}
		}
		minBtn.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconWinMin(pt, r, p.SecondaryFg) })

		maxBtn := ui.Box(c.Key("win-max")).Size(44, 46).Shrink(0).Center().Cursor(ui.CursorPointer).Tooltip("最大化 / 还原")
		if maxBtn.Hovered() {
			maxBtn.Background(p.HoverFill)
		}
		if maxBtn.Clicked() {
			if w := a.currentWindow(); w != nil {
				if w.IsMaximized() {
					w.Unmaximize()
				} else {
					w.Maximize()
				}
			}
		}
		maxBtn.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconWinMax(pt, r, p.SecondaryFg) })

		closeBtn := ui.Box(c.Key("win-close")).Size(44, 46).Shrink(0).Center().Cursor(ui.CursorPointer).Tooltip("收起到系统托盘")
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

func (a *App) viewTabList(c *ui.Context,p Palette){
	ui.Column(c.Key("tab-list")).Absolute().Top(46).Left(12).Width(300).MaxHeight(430).Padding(10).Background(p.Popover).Border(1,p.Border).Radius(12).Children(func(){
		ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func(){ui.Text(c,"全部对话").FontSize(13).Bold().TextColor(p.Foreground);ui.Spacer(c);if pillActionButton(c,"tab-list-close","收起",false,p,nil).Clicked(){a.tabListOpen=false}})
		ui.Scroll(c).FillWidth().MaxHeight(365).Children(func(){ui.Column(c).FillWidth().Gap(4).Children(func(){
			row:=func(s hostclient.ChatSessionSummary,closed bool){label:=s.Title;if closed{label="重新打开 · "+label};if pillActionButton(c,"reopen-"+s.SessionID,label,s.SessionID==a.activeSessionID,p,nil).Clicked(){a.openNamedSession(s.SpaceID,s.SessionID,s.Title)}}
			for _,s:=range a.chatSessions {row(s,false)}
			for _,id:=range slices.Sorted(maps.Keys(a.closedTabs)) {row(a.closedTabs[id],true)}
		})})
	})
}

func (a *App) viewMainRightPane(c *ui.Context, p Palette) {
	if !a.settingsOpen && a.activeTab == TabChat {
		ui.Column(c.Key("right-pane-chat")).FillWidth().Grow(1).Background(p.Background).Children(func() {
			a.viewChatPane(c, p)
		})
		return
	}

	ui.Row(c.Key("right-pane-settings-shell")).FillWidth().Grow(1).Background(p.Background).Children(func() {
		ui.Column(c.Key("settings-left-rail")).Width(142).FillHeight().Padding(14, 10, 14, 10).BorderWidth(0, 1, 0, 0).BorderColor(p.Hairline).Gap(4).Children(func() {
			backBtn := ui.Row(c.Key("btn-settings-back")).FillWidth().Height(32).PaddingX(10).Radius(8).AlignItems(ui.Center).Gap(6).Cursor(ui.CursorPointer)
			if backBtn.Hovered() {
				backBtn.Background(p.HoverFill)
			}
			if backBtn.Clicked() {
				a.CloseSettings()
			}
			backBtn.Children(func() {
				ui.Box(c).Size(13, 13).Draw(func(pt *ui.Painter, r ui.Rect) { drawIconArrowLeft(pt, r, p.SecondaryFg) })
				ui.Text(c, "返回对话").FontSize(12.5).FontWeight(500).TextColor(p.Foreground)
			})

			ui.Box(c).FillWidth().Height(1).Background(p.Hairline).Margin(4, 0, 6, 0)

			railItems := []struct {
				key   string
				label string
				tab   Tab
			}{
				{"rail-models", "模型与渠道", TabUtility},
				{"rail-usage", "用量与额度", TabUsage},
				{"rail-goal", "会话目标", TabGoal},
				{"rail-controls", "会话控制", TabControls},
				{"rail-memory", "长期记忆", TabMemory},
				{"rail-assist", "辅助能力", TabAssist},
				{"rail-pairing", "设备配对", TabPairing},
				{"rail-update", "软件更新", TabUpdate},
			}
			for _, item := range railItems {
				active := a.activeTab == item.tab
				row := ui.Row(c.Key(item.key)).FillWidth().Height(34).PaddingX(10).Radius(8).AlignItems(ui.Center).Cursor(ui.CursorPointer)
				tc := p.SecondaryFg
				if active {
					row.Background(p.Card).Border(1, p.CardEdge)
					tc = p.Foreground
				} else if row.Hovered() {
					row.Background(p.HoverFill).Border(1, ui.Transparent)
					tc = p.Foreground
				} else {
					row.Border(1, ui.Transparent)
				}
				tabTarget := item.tab
				if row.Clicked() {
					a.OpenSettings(tabTarget)
				}
				row.Children(func() {
					ui.Text(c, item.label).FontSize(12.5).FontWeight(500).TextColor(tc)
				})
			}
		})

		ui.Column(c.Key(fmt.Sprintf("settings-content-%d", a.activeTab))).Grow(1).FillHeight().MinWidth(0).Children(func() {
			switch a.activeTab {
			case TabUsage:
				a.viewFullUsageDashboard(c, p)
			case TabControls:
				a.viewControls(c, p)
			case TabGoal:
				a.viewGoal(c, p)
			case TabMemory:
				a.viewMemory(c, p)
			case TabAssist:
				a.viewAssistCapabilities(c, p)
			case TabPairing:
				a.viewPairingCenter(c, p)
			case TabUpdate:
				a.viewUpdateSettings(c, p)
			default:
				a.viewUtilityAndModules(c, p)
			}
		})
	})
}

func (a *App) refreshWorkbench() {
	if a.audit {
		return
	}
	a.workbenchRead++
	read := a.workbenchRead
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		wb, err := a.client.GetWorkbench(ctx)
		a.runOnUI(func() {
			if read != a.workbenchRead {
				return
			}
			if err != nil {
				a.workbench.Stale = true
				a.workbench.Partial = a.workbench.AsOfMs == 0 && len(a.workbench.InProgress)+len(a.workbench.NoRecentActivity) == 0
			} else if wb.CursorSeq >= a.workbench.CursorSeq {
				a.workbench = wb
			}
			a.updateTrayTooltip()
		})
	}()
}

func (a *App) applyEventFrame(frame hostclient.EventFrame) {
	switch frame.Type {
	case "bunny.deliverables.attached":
		a.refreshArtifacts(a.detail)
	case "bunny.workbench.space_updated", "bunny.workbench.task_updated":
		a.refreshWorkbench()
	case "bunny.turn.started", "bunny.turn.ended", "bunny.assistant.response_discarded",
		"bunny.message.delta", "bunny.message.committed", "bunny.message.final",
		"bunny.turn.effort_decided", "bunny.turn.thinking_delta", "bunny.turn.tool_progress":
		a.applyTurnFrame(frame)
	case "bunny.permission.ask":
		var req hostclient.PermissionRequest
		if json.Unmarshal(frame.Payload, &req) == nil && a.addApproval(req) {
 a.notifyUser("Sunny 需要授权", "请打开 Sunny 查看操作详情")
		}
	case "bunny.permission.resolved":
		var res struct {
			ResolvedIDs []string `json:"resolvedIds"`
			RequestIDs  []string `json:"requestIds"`
		}
		if json.Unmarshal(frame.Payload, &res) == nil {
			resolved := map[string]bool{}
			for _, id := range res.ResolvedIDs {
				resolved[id] = true
			}
			if res.ResolvedIDs==nil {for _,id:=range res.RequestIDs {resolved[id]=true}}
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
		if json.Unmarshal(frame.Payload, &q) == nil && a.addQuestion(q) {
			a.notifyUser("Sunny 需要你确认", q.Title)
		}
	case "bunny.questionnaire.state":
		var st struct {
			RequestID string `json:"requestId"`
			Status    string `json:"status"`
		}
		if json.Unmarshal(frame.Payload, &st) == nil && st.RequestID != "" && (st.Status=="answered"||st.Status=="dismissed"||st.Status=="expired") {
			a.removeQuestionnaire(st.RequestID)
		}
	case "bunny.thread.title_updated":
		var summary hostclient.ChatSessionSummary
		if json.Unmarshal(frame.Payload,&summary)==nil && summary.Title!="" {for i,s:=range a.chatSessions {if s.SessionID==summary.SessionID {a.chatSessions[i].Title=summary.Title}}}
	case "bunny.models.updated":
		var override hostclient.ChatSessionSummary
		if json.Unmarshal(frame.Payload,&override)==nil && override.SessionID!="" && override.ModelRef!="" {a.applySessionModel(override);return}
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if cat, err := a.client.GetModelCatalog(ctx); err == nil {
				a.runOnUI(func() { a.modelCatalog = cat })
			}
		}()
	case "bunny.turn.failover_notice":
		var fn struct {
			ToRef string `json:"toRef"`
		}
		if json.Unmarshal(frame.Payload, &fn) == nil && fn.ToRef != "" {
			a.setToast("已自动切至备用线路：" + fn.ToRef)
		}
	case "bunny.seq_expired":
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			defer cancel()
			a.RefreshAll(ctx)
		}()
	case "bunny.device.revoked":
		go a.refreshPairedDevices()
	case "bunny.dynamic.modules_updated":
		var p struct {
			Modules []hostclient.DynamicModuleSchema `json:"modules"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil && len(p.Modules) > 0 {
			a.setDynamicModules(p.Modules)
		}
	case "bunny.usage.updated":
		go a.refreshUsageAsync(a.activeSessionID)
	case "bunny.magpie.status":
		var p struct {
			Status hostclient.MagpieBridgeStatus `json:"status"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil {
			a.magpieStatus = p.Status
		}
	case "bunny.sessions.updated":
		var p struct {
			Sessions []hostclient.ChatSessionSummary `json:"sessions"`
		}
		if json.Unmarshal(frame.Payload, &p) == nil && len(p.Sessions) > 0 {
			a.syncChatSessions(p.Sessions)
		}
	}
}

func (a *App) ensurePrimarySessionTab() {
	for _,s:=range a.chatSessions {if s.IsPrimary {return}}
	a.chatSessions=append([]hostclient.ChatSessionSummary{{SessionID:a.mainSessionID,Title:"Sunny",IsPrimary:true}},a.chatSessions...)
}

func (a *App) syncChatSessions(incoming []hostclient.ChatSessionSummary) {
	seen:=map[string]bool{}
	var open []hostclient.ChatSessionSummary
	for _,s:=range incoming {
		if s.SessionID=="" || seen[s.SessionID] {continue}
		seen[s.SessionID]=true
		if s.IsPrimary {a.mainSessionID=s.SessionID}
		if _,closed:=a.closedTabs[s.SessionID];closed && !s.IsPrimary {a.closedTabs[s.SessionID]=s;continue}
		open=append(open,s)
		if s.SessionID==a.activeSessionID {a.activeSpaceID=s.SpaceID}
		if s.ModelRef!="" {a.applySessionModel(s)}
	}
	// A task conversation may not be part of the host's named chat list.
	for _,s:=range a.chatSessions {if !seen[s.SessionID] && !s.IsPrimary && (s.SpaceID!="" || s.SessionID==a.activeSessionID || a.sending[s.SessionID]) {open=append(open,s)}}
	a.chatSessions=open
	a.ensurePrimarySessionTab()
}

func (a *App) currentSettingsSubTab() Tab {
	if a.activeTab != TabChat {
		return a.activeTab
	}
	if a.settingsSubTab != TabChat {
		return a.settingsSubTab
	}
	return TabUtility
}

func (a *App) OpenSettings(sub Tab) {
	if sub == TabChat {
		sub = TabUtility
	}
	if sub == TabUsage && !a.audit {
		go a.refreshUsageAsync(a.activeSessionID)
	}
	a.detail=nil
 a.tabListOpen=false
 a.settingsOpen = true
	a.modelPickerOpen = false
	a.modelSheetOpen = false
	a.providerEditorOpen = false
	a.provEditRawKey=""
	a.settingsSubTab = sub
	a.activeTab = sub
	if sub == TabControls && !a.audit { a.controls = controlsPanel{}; a.syncControls(nil) }
	if sub == TabGoal && !a.audit { a.goal = goalPanel{}; a.syncGoal("") }
	if sub == TabMemory && !a.audit { a.memory = memoryPanel{}; a.syncMemory("", "") }
	a.usageOpen = false
	if sub == TabPairing && !a.audit {
		if a.pairingBundle.Code == "" {
			go a.refreshPairingBundle()
		}
		go a.refreshPairedDevices()
	}
}

func (a *App) CloseSettings() {
	a.settingsOpen = false
	a.modelPickerOpen = false
	a.modelSheetOpen = false
	a.providerEditorOpen = false
	a.provEditRawKey=""
	a.activeTab = TabChat
}

func (a *App) selectChatSessionTab(spaceID, sessionID string) {
	a.detail=nil
	a.tabListOpen=false
	a.CloseSettings()
	a.usageOpen=false
	if a.activeSessionID==sessionID && a.activeSpaceID==spaceID {return}
	a.switchActiveSession(spaceID, sessionID)
}

func (a *App) openNamedSession(spaceID, sessionID, title string) {
	if sessionID == "" {
		sessionID = a.mainSessionID
	}
	a.ensurePrimarySessionTab()
	if s,ok:=a.closedTabs[sessionID];ok {delete(a.closedTabs,sessionID);a.chatSessions=append(a.chatSessions,s)}
	found := false
	for _, s := range a.chatSessions {
		if s.SessionID == sessionID {
			found = true
			break
		}
	}
	if !found {
		if strings.TrimSpace(title) == "" {
			title = "事项对话"
		}
		a.chatSessions = append(a.chatSessions, hostclient.ChatSessionSummary{
			SessionID: sessionID,
			Title:     title,
			SpaceID:   spaceID,
			IsPrimary: sessionID == a.mainSessionID,
		})
	}
	a.selectChatSessionTab(spaceID, sessionID)
}

func (a *App) CreateNewChatSession() {
	a.ensurePrimarySessionTab()
	a.settingsOpen = false
	a.activeTab = TabChat
	localID := fmt.Sprintf("mvs_chat_%x", time.Now().UnixNano())
	label := fmt.Sprintf("新对话 %d", len(a.chatSessions))
	a.chatSessions = append(a.chatSessions, hostclient.ChatSessionSummary{
		SessionID:   localID,
		Title:       label,
		IsPrimary:   false,
		CreatedAtMs: time.Now().UnixMilli(),
		UpdatedAtMs: time.Now().UnixMilli(),
	})
	a.switchActiveSession("",localID)
	if a.audit{return}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if created, err := a.client.CreateSessionWithID(ctx,localID,label,""); err == nil && created.SessionID != "" {
			a.runOnUI(func() {
				for i := range a.chatSessions {
					if a.chatSessions[i].SessionID == localID {
						a.chatSessions[i] = created
						break
					}
				}
				if a.activeSessionID == localID {
					a.activeSessionID = created.SessionID
				}
			})
		}
	}()
}

func (a *App) CloseChatSession(sessionID string) {
	if a.sending[sessionID] {a.setToast("请等待发送完成");return}
 for _,s:=range a.chatSessions {if s.SessionID==sessionID && s.IsPrimary {return}}
 if sessionID == "" || sessionID == a.mainSessionID {
		return
	}
	kept := make([]hostclient.ChatSessionSummary, 0, len(a.chatSessions))
	for _, s := range a.chatSessions {
		if s.SessionID != sessionID || s.IsPrimary {
			kept = append(kept, s)
		} else {a.closedTabs[s.SessionID]=s}
	}
	a.chatSessions = kept
	a.ensurePrimarySessionTab()
	if a.activeSessionID == sessionID {
		fallback := a.chatSessions[len(a.chatSessions)-1]
		a.switchActiveSession(fallback.SpaceID, fallback.SessionID)
	}

}

func (a *App) ChatSessions() []hostclient.ChatSessionSummary {
	a.ensurePrimarySessionTab()
	return append([]hostclient.ChatSessionSummary(nil), a.chatSessions...)
}

func (a *App) SettingsOpen() bool { return a.settingsOpen || a.activeTab != TabChat }

func (a *App) switchActiveSession(spaceID, sessionID string) {
	if sessionID == "" {
		sessionID = a.mainSessionID
	}
	a.saveDraft();a.detail=nil;a.CloseSettings();a.effortMenuOpen=false
 a.activeSpaceID = spaceID
	a.activeSessionID = sessionID
 a.restoreDraft(sessionID)
 a.usageSummary.SessionContext=hostclient.SessionContextFill{};a.usageDashboard.SessionContext=hostclient.SessionContextFill{}
	a.settingsOpen = false
	a.activeTab = TabChat
	a.messages = nil
	a.chatList.FollowEnd = true
 if a.audit {return};go a.refreshUsageAsync(sessionID)
	a.loadSessionMessages(sessionID, false)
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
func (a *App) SetActiveTab(t Tab) {
	if t == TabChat {
		a.CloseSettings()
	} else {
		a.OpenSettings(t)
	}
}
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
