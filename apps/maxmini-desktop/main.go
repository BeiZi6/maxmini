package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/app"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hotupdate"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/memguard"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/screen"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/sidecar"
	"github.com/egoist/mygo"
)

func main() {
	// Flag parsing (watch-upgrade runs BEFORE GUI/single-instance lock so watchdog stays ultra-light)
	watchUpgradePID := flag.Int("watch-upgrade", 0, "Internal Layer 2 upgrade watchdog target PID")
	pendingPath := flag.String("pending", "", "Path to update-pending.json for upgrade watchdog")
	timeoutMs := flag.Int("timeout-ms", 8000, "Upgrade watchdog timeout in ms")
	minimized := flag.Bool("minimized", false, "Start collapsed to system tray without opening a window")
	dataDirFlag := flag.String("data-dir", "", "Isolated Sunny data directory (must never be inside .minimax)")
	baseDirFlag := flag.String("base-dir", "", "Isolated Sunny base directory")
	hostBind := flag.String("host", "0.0.0.0", "Bind address for maxmini-host (0.0.0.0 allows LAN pairing)")
	hostPort := flag.Int("port", 18788, "Listen port for maxmini-host")
	screenPort := flag.Int("screen-port", 18789, "Loopback port for embedded M3 maxmini-screen")
	manifestURL := flag.String("manifest-url", "", "Override host-manifest.json URL")
	updatedFrom := flag.String("updated-from", "", "Previous version when relaunched after Layer 2 self-update")
	rollbackFrom := flag.String("rollback-from", "", "Bad version when relaunched after watchdog rollback")
	allowAutoStart := flag.Bool("allow-autostart", true, "Allow toggling Windows login autostart from tray")
	smokeCycleFile := flag.String("smoke-metrics-out", "", "Internal automated smoke-test metrics JSON output path")
	smokeCycles := flag.Int("smoke-tray-cycles", 0, "Internal automated open->close-to-tray->reopen cycle count")
	smokeControlDir := flag.String("smoke-control-dir", "", "Internal automated smoke-test control directory")
	showcase := flag.Bool("showcase", false, "Seed visual audit fixture data in isolated visual audit mode")
	uiAuditFixture := flag.Bool("ui-audit-fixture", false, "Seed isolated UI audit fixture data (never enabled in normal startup)")
	auditOut := flag.String("ui-audit-out", "", "Capture the isolated native audit window to this directory")
	flag.Parse()

	// Never hand audit arguments to a live instance or start a watchdog, tray or server.
	if *uiAuditFixture || *showcase || *auditOut != "" {
		if !*uiAuditFixture && !*showcase {
			log.Fatal("--ui-audit-out requires --ui-audit-fixture")
		}
		if err := runUIAudit(*auditOut, *smokeControlDir); err != nil {
			log.Fatal(err)
		}
		return
	}

	// Detached Layer 2 crash-rollback watchdog mode (<5 MB, no GUI)
	if *watchUpgradePID > 0 && *pendingPath != "" {
		res, err := hotupdate.RunUpgradeWatchdog(
			context.Background(),
			*watchUpgradePID,
			*pendingPath,
			time.Duration(*timeoutMs)*time.Millisecond,
			true,
		)
		if err != nil {
			log.Printf("maxmini upgrade watchdog error: %v", err)
			os.Exit(1)
		}
		log.Printf("maxmini upgrade watchdog finished: committed=%v rolledBack=%v reason=%s", res.Committed, res.RolledBack, res.Reason)
		return
	}

	// Single-instance lock (skip only if running isolated smoke test with custom port)
	mygo.App.SetName("Sunny")
	mygo.App.SetVersion(app.DesktopVersion)
	isolatedSmoke := *smokeCycleFile != "" || *smokeControlDir != ""
	if !isolatedSmoke {
		if !mygo.App.RequestSingleInstanceLock() {
			return
		}
	}

	// Stamp Windows 11 AppUserModelID before creating any window or notification
	_ = app.SetWindowsIdentity(app.AppIdentifier)

	// Adaptive 64/128 MiB GOMEMLIMIT + periodic OS page reclamation
	guard := memguard.New()
	defer guard.Close()

	baseDir := *baseDirFlag
	if baseDir == "" {
		baseDir = sidecar.DefaultBaseDir()
	}
	dataDir := *dataDirFlag
	if dataDir == "" {
		dataDir = filepath.Join(baseDir, "data")
	}
	cleanDataDir, err := sidecar.ValidateIsolatedDataDir(dataDir)
	if err != nil {
		log.Fatalf("dataDir isolation error: %v", err)
	}

	// Start M3 remote desktop server IN-PROCESS inside Sunny.exe (zero second Go process!)
	screenListen := fmt.Sprintf("127.0.0.1:%d", *screenPort)
	embScreen := screen.NewEmbedded(screen.EmbeddedConfig{
		ListenAddr: screenListen,
		ParkDelay:  3 * time.Second,
	})
	boundScreenAddr, screenErr := embScreen.Start(context.Background())
	if screenErr != nil {
		log.Printf("embedded screenserver standby (%v)", screenErr)
	} else {
		screenListen = boundScreenAddr
	}

	// Supervise or attach to maxmini-host Node.js sidecar inside Windows Job Object (CREATE_NO_WINDOW)
	sup, err := sidecar.New(sidecar.Config{
		BaseDir:          baseDir,
		DataDir:          cleanDataDir,
		Host:             *hostBind,
		Port:             *hostPort,
		ScreenListenAddr: screenListen,
		ScreenAuthToken:  embScreen.AuthToken(),
		AttachExisting:   !isolatedSmoke,
	})
	if err != nil {
		log.Fatalf("sidecar init error: %v", err)
	}

	exePath, _ := os.Executable()
	exeDir := filepath.Dir(exePath)
	exeName := filepath.Base(exePath)

	hostUpd := &hotupdate.HostUpdater{
		Supervisor:    sup,
		HealthTimeout: 5 * time.Second,
	}
	shellUpd := &hotupdate.ShellUpdater{
		ExeDir:          exeDir,
		ExeName:         exeName,
		BaseDir:         baseDir,
		CurrentVersion:  app.DesktopVersion,
		WatchdogTimeout: 8 * time.Second,
		BeforeSwap: func() error {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			_ = embScreen.Stop(ctx)
			return sup.Shutdown()
		},
	}

	var desktopApp *app.App
	shutdownAll := func() {
		if desktopApp != nil {
			desktopApp.StopBackgroundSync()
			desktopApp.DestroyTray()
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = embScreen.Stop(ctx)
		cancel()
		_ = sup.Shutdown()
		mygo.App.Quit()
	}

	desktopApp = app.New(app.Config{
		HostOrigin:      sup.Origin(),
		DesktopVersion:  app.DesktopVersion,
		ManifestURL:     *manifestURL,
		AvatarPNG:               embeddedAvatarPNG,
		TrayPNG:                 embeddedTrayPNG,
		SunnyNavDarkActivePNG:   embeddedSunnyNavDarkActivePNG,
		SunnyNavDarkInactivePNG: embeddedSunnyNavDarkInactivePNG,
		SunnyNavLightActivePNG:  embeddedSunnyNavLightActivePNG,
		SunnyNavLightInactivePNG: embeddedSunnyNavLightInactivePNG,
		Guard:           guard,
		Supervisor:      sup,
		ScreenServer:    embScreen,
		HostUpdater:     hostUpd,
		ShellUpdater:    shellUpd,
		AllowAutoStart:  *allowAutoStart && !isolatedSmoke,
		OnQuitRequested: shutdownAll,
	})

	// Keep event loop & system tray alive when main window is destroyed to release D3D11 GPU memory!
	mygo.App.OnWindowAllClosed(func() {})

	mygo.App.OnSecondInstance(func(args []string, wd string) {
		_, _ = desktopApp.EnsureWindow()
	})

	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		desktopApp.StopBackgroundSync()
		desktopApp.DestroyTray()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = embScreen.Stop(ctx)
		cancel()
		_ = sup.Shutdown()
	})

	mygo.App.OnReady(func() {
		// Launch sidecar off the UI thread so window opens instantaneously
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			if err := sup.Start(ctx); err != nil {
				log.Printf("maxmini-host start warning: %v", err)
			} else {
				// Commit any pending Layer 2 upgrade once host is healthy
				_, _ = hotupdate.CommitPendingUpgrade(baseDir)
				go hotupdate.CleanupOldLeftovers(exeDir, 10*time.Minute)
			}
			desktopApp.StartBackgroundSync()
		}()
		_ = desktopApp.SetupTray()
		if !*minimized {
			_, _ = desktopApp.EnsureWindow()
		}
		_ = updatedFrom
		_ = rollbackFrom

		if *smokeCycleFile != "" {
			go runAutomatedSmokeCycles(desktopApp, sup, *smokeCycleFile, *smokeCycles, shutdownAll)
		}
		if *smokeControlDir != "" {
			go runSmokeController(desktopApp, sup, *smokeControlDir, shutdownAll)
		}
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatalf("mygo run: %v", err)
	}
}

func runAutomatedSmokeCycles(a *app.App, sup *sidecar.Supervisor, outFile string, cycles int, quit func()) {
	if cycles <= 0 {
		cycles = 3
	}
	// Wait for host sidecar readiness & initial D3D11 frame
	time.Sleep(2500 * time.Millisecond)
	var maxRebuildMs float64
	var totalRebuildMs float64
	for i := 0; i < cycles; i++ {
		a.CloseToTray()
		time.Sleep(350 * time.Millisecond)
		d, _ := a.EnsureWindow()
		ms := float64(d.Microseconds()) / 1000.0
		totalRebuildMs += ms
		if ms > maxRebuildMs {
			maxRebuildMs = ms
		}
		time.Sleep(250 * time.Millisecond)
	}
	// Final collapse to tray and wait 3.2s so tray idle GC + FreeOSMemory settles
	a.CloseToTray()
	time.Sleep(3200 * time.Millisecond)
	summary := fmt.Sprintf("{\"cycles\":%d,\"avgRebuildMs\":%.2f,\"maxRebuildMs\":%.2f,\"sidecarPID\":%d,\"windowAliveInTray\":%v}\n",
		cycles, totalRebuildMs/float64(cycles), maxRebuildMs, sup.PID(), a.HasVisibleWindow())
	_ = os.WriteFile(outFile, []byte(summary), 0o644)
	quit()
}

func runSmokeController(a *app.App, sup *sidecar.Supervisor, dir string, quit func()) {
	cmdPath := filepath.Join(dir, "cmd.txt")
	ackPath := filepath.Join(dir, "ack.txt")
	for {
		raw, err := os.ReadFile(cmdPath)
		if err != nil {
			time.Sleep(100 * time.Millisecond)
			continue
		}
		_ = os.Remove(cmdPath)
		cmd := strings.TrimSpace(string(raw))
		if sup==nil && (cmd=="open" || cmd=="close" || cmd=="cycle20") {
			_ = os.WriteFile(ackPath,[]byte("lifecycle unavailable during UI audit"),0600)
			continue
		}
		switch cmd {
		case "close":
			a.CloseToTray()
			_ = os.WriteFile(ackPath, []byte(fmt.Sprintf("closed sidecarPID=%d visible=%v", sup.PID(), a.HasVisibleWindow())), 0o644)
		case "open":
			d, _ := a.EnsureWindow()
			_ = os.WriteFile(ackPath, []byte(fmt.Sprintf("opened rebuildMs=%.2f sidecarPID=%d visible=%v", float64(d.Microseconds())/1000.0, sup.PID(), a.HasVisibleWindow())), 0o644)
		case "cycle20":
			var totalMs, maxMs float64
			for i := 0; i < 20; i++ {
				a.CloseToTray()
				time.Sleep(150 * time.Millisecond)
				d, _ := a.EnsureWindow()
				ms := float64(d.Microseconds()) / 1000.0
				totalMs += ms
				if ms > maxMs {
					maxMs = ms
				}
				time.Sleep(120 * time.Millisecond)
			}
			a.CloseToTray()
			_ = os.WriteFile(ackPath, []byte(fmt.Sprintf("{\"cycles\":20,\"avgRebuildMs\":%.2f,\"maxRebuildMs\":%.2f,\"sidecarPID\":%d}", totalMs/20.0, maxMs, sup.PID())), 0o644)
		case "tab:chat":
			a.SetActiveTab(app.TabChat)
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("tab=chat"), 0o644)
		case "tab:pairing":
			a.OpenSettings(app.TabPairing)
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("tab=pairing"), 0o644)
		case "tab:utility":
			a.OpenSettings(app.TabUtility)
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("tab=utility"), 0o644)
		case "tab:update":
			a.OpenSettings(app.TabUpdate)
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("tab=update"), 0o644)
		case "tab:usage":
			a.OpenSettings(app.TabUsage)
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("tab=usage"), 0o644)
		case "sheet:models":
			a.OpenSettings(app.TabUtility)
			a.OpenModelSheetForAudit("magpie-local")
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("sheet=models"), 0o644)
		case "picker:chat":
			a.CloseSettings()
			a.OpenChatModelPickerForAudit()
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("picker=chat"), 0o644)
		case "theme:light":
			a.SetLightMode(true)
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("theme=light"), 0o644)
		case "theme:dark":
			a.SetLightMode(false)
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("theme=dark"), 0o644)
		case "usage:open":
			a.SetUsagePopoverOpen(true)
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("usage=open"), 0o644)
		case "usage:close":
			a.SetUsagePopoverOpen(false)
			a.RefreshFrame()
			_ = os.WriteFile(ackPath, []byte("usage=close"), 0o644)
		case "quit":
			_ = os.WriteFile(ackPath, []byte("quitting"), 0o644)
			quit()
			return
		default:
			if strings.HasPrefix(cmd, "shot:") {
				outPath := strings.TrimSpace(strings.TrimPrefix(cmd, "shot:"))
				pngBytes, err := a.CaptureWindowPNG()
				if err != nil {
					_ = os.WriteFile(ackPath, []byte("shot_err="+err.Error()), 0o644)
				} else if werr := os.WriteFile(outPath, pngBytes, 0o644); werr != nil {
					_ = os.WriteFile(ackPath, []byte("shot_err="+werr.Error()), 0o644)
				} else {
					_ = os.WriteFile(ackPath, []byte(fmt.Sprintf("shot_ok bytes=%d", len(pngBytes))), 0o644)
				}
			}
		}
	}
}
