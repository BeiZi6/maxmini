package app

import (
	"context"
	"fmt"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hotupdate"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

func (a *App) checkUpdatesAsync() {
	if a.updateBusy {
		return
	}
	a.updateBusy = true
	a.updateBanner = "Checking host-manifest.json..."
	mURL := a.manifestURL
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		m, err := hotupdate.FetchManifest(ctx, nil, mURL, nil)
		a.runOnUI(func() {
			a.updateBusy = false
			if err != nil {
				a.updateBanner = "Update check failed: " + err.Error()
				return
			}
			a.latestManifest = &m
			hostVer := a.hostHealth.HostVersion
			if hostVer == "" && a.supervisor != nil {
				hostVer = a.supervisor.ActiveVersion()
			}
			if hostVer == "" {
				hostVer = a.cfg.DesktopVersion
			}
			a.plannedLayer = hotupdate.PlanUpdate(a.cfg.DesktopVersion, hostVer, m)
			switch a.plannedLayer {
			case hotupdate.LayerNone:
				a.updateBanner = fmt.Sprintf("Up to date · Desktop v%s / Host v%s", a.cfg.DesktopVersion, hostVer)
			case hotupdate.LayerHost:
				a.updateBanner = fmt.Sprintf("Sunny core v%s ready for zero-restart hot update", m.Version)
			case hotupdate.LayerShell:
				a.updateBanner = fmt.Sprintf("Sunny Desktop v%s ready for in-place self-update", m.Version)
			}
		})
	}()
}

func (a *App) triggerLayer1HotSwap() {
	if a.updateBusy || a.latestManifest == nil || a.hostUpd == nil {
		return
	}
	a.updateBusy = true
	a.updateProgress = 0
	a.updateBanner = "Downloading & verifying hostBundle (SHA-256)..."
	manifest := *a.latestManifest
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		res, err := a.hostUpd.ApplyHostBundle(ctx, manifest, func(rx, total int64) {
			if total > 0 {
				p := float32(rx) / float32(total)
				a.runOnUI(func() { a.updateProgress = p })
			}
		})
		a.runOnUI(func() {
			a.updateBusy = false
			a.updateProgress = 1
			if err != nil {
				a.updateBanner = "Hot update rolled back safely: " + err.Error()
				a.setToast(a.updateBanner)
				return
			}
			a.updateBanner = res.Detail
			a.plannedLayer = hotupdate.LayerNone
			a.setToast(res.Detail)
		})
		go a.RefreshAll(context.Background())
	}()
}

func (a *App) triggerLayer2ShellUpdate() {
	if a.updateBusy || a.latestManifest == nil || a.shellUpd == nil {
		return
	}
	a.updateBusy = true
	a.updateProgress = 0
	a.updateBanner = "Downloading & verifying Sunny Desktop portable package..."
	manifest := *a.latestManifest
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		out, err := a.shellUpd.ApplyShellUpdate(ctx, manifest, func(rx, total int64) {
			if total > 0 {
				p := float32(rx) / float32(total)
				a.runOnUI(func() { a.updateProgress = p })
			}
		})
		a.runOnUI(func() {
			a.updateBusy = false
			if err != nil {
				a.updateBanner = "Self-update aborted cleanly: " + err.Error()
				a.setToast(a.updateBanner)
				return
			}
			if out.Mode == "fallback_nsis_installer" {
				a.updateBanner = "Verified installer ready (read-only install dir): " + out.InstallerPath
				_ = mygo.Shell.OpenPath(out.InstallerPath)
				return
			}
			a.updateBanner = "Updated binary launched with 8s rollback watchdog; exiting old shell..."
			if a.cfg.OnQuitRequested != nil {
				a.cfg.OnQuitRequested()
			}
		})
	}()
}

func (a *App) viewUpdateSettings(c *ui.Context, p Palette) {
	ui.Scroll(c).Fill().Children(func() {
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(24, 28, 32, 28).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(740).Gap(18).Children(func() {
				ui.Column(c).Gap(4).Children(func() {
					ui.Text(c, "Software Updates").FontSize(20).Bold().TextColor(p.Foreground)
					ui.Text(c, "Two-layer in-app hot updates with SHA-256 verification and automatic rollback.").FontSize(13).TextColor(p.MutedFg)
				})

				hostVer := a.hostHealth.HostVersion
				if hostVer == "" && a.supervisor != nil {
					hostVer = a.supervisor.ActiveVersion()
				}
				if hostVer == "" {
					hostVer = a.cfg.DesktopVersion
				}

				ui.Column(c).FillWidth().Padding(18).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(14).Children(func() {
					ui.Row(c).FillWidth().Wrap().Gap(8).AlignItems(ui.Center).Children(func() {
						statusTag(c, "Desktop Shell v"+a.cfg.DesktopVersion, p.Foreground, p.Secondary)
						statusTag(c, "Host Core v"+hostVer, p.Foreground, p.Secondary)
						if a.screenSrv != nil {
							state := "M3 Screen · Parked (0 FPS)"
							if !a.screenSrv.Parked() {
								state = "M3 Screen · Active"
							}
							statusTag(c, state, p.Green, p.GreenSoft)
						}
					})

					ui.Column(c).FillWidth().Gap(5).Children(func() {
						ui.Text(c, "Manifest Source (host-manifest.json)").FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
						ui.TextInput(c.Key("upd-manifest-url"), &a.manifestURL).FillWidth()
					})

					if a.updateBanner != "" {
						ui.Row(c).FillWidth().PaddingX(12).PaddingY(10).Radius(10).Background(p.RecessedWell).Border(1, p.Hairline).AlignItems(ui.Center).Gap(8).Children(func() {
							ui.Box(c).Size(6, 6).Radius(3).Background(p.Green)
							ui.Text(c, a.updateBanner).FontSize(12).TextColor(p.Foreground)
						})
					}

					ui.Row(c).Wrap().Gap(8).Children(func() {
						if solidPillButton(c, "upd-check", "Check for Updates", true, a.updateBusy, p).Clicked() {
							a.checkUpdatesAsync()
						}
						if a.latestManifest != nil && a.latestManifest.Assets.HostBundle != nil {
							if solidPillButton(c, "upd-apply-host", "Hot-Update Host Core (Zero Restart)", false, a.updateBusy, p).Clicked() {
								a.triggerLayer1HotSwap()
							}
						}
						if a.latestManifest != nil && (a.latestManifest.Assets.DesktopPortable != nil || a.latestManifest.Assets.NSISSetup != nil) {
							if solidPillButton(c, "upd-apply-shell", "Self-Update Sunny Desktop", false, a.updateBusy, p).Clicked() {
								a.triggerLayer2ShellUpdate()
							}
						}
					})
				})

				// Two-Layer Architecture Overview Cards (equal stretched height)
				ui.Row(c).FillWidth().Gap(14).AlignItems(ui.Stretch).Children(func() {
					ui.Column(c).Grow(1).Padding(16).Radius(14).Background(p.Card).Border(1, p.CardEdge).Gap(6).Children(func() {
						ui.Text(c, "Layer 1 · Host Core Hot-Swap").FontSize(13).FontWeight(600).TextColor(p.Foreground)
						ui.Text(c, "Swaps Sunny host core via ReplaceFileW without closing the desktop window or touching data/. Auto-rolls back if /healthz fails within 5s.").FontSize(12).LineHeight(1.48).TextColor(p.MutedFg)
					})
					ui.Column(c).Grow(1).Padding(16).Radius(14).Background(p.Card).Border(1, p.CardEdge).Gap(6).Children(func() {
						ui.Text(c, "Layer 2 · Shell In-Place Self-Update").FontSize(13).FontWeight(600).TextColor(p.Foreground)
						ui.Text(c, "Atomically replaces the running Sunny Desktop binary inside your Per-User install dir (zero UAC). Detached 8s watchdog restores .old on crash.").FontSize(12).LineHeight(1.48).TextColor(p.MutedFg)
					})
				})
			})
		})
	})
}
