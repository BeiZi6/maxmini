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
	if a.audit || a.updateBusy {
		return
	}
	a.updateBusy = true
	a.updateBanner = "正在检查更新…"
	mURL := a.manifestURL
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		m, err := hotupdate.FetchManifest(ctx, nil, mURL, nil)
		a.runOnUI(func() {
			a.updateBusy = false
			if err != nil {
				a.updateBanner = "检查更新失败：" + err.Error()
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
				a.updateBanner = "当前已是最新版本"
			case hotupdate.LayerHost:
				a.updateBanner = fmt.Sprintf("发现新版本 v%s，可免重启更新", m.Version)
			case hotupdate.LayerShell:
				a.updateBanner = fmt.Sprintf("发现新版本 v%s，可一键更新", m.Version)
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
	a.updateBanner = "正在下载并校验更新包…"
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
				a.updateBanner = "更新已安全回滚：" + err.Error()
				a.setToast(a.updateBanner)
				return
			}
			a.updateBanner = res.Detail
			a.plannedLayer = hotupdate.LayerNone
			a.setToast("更新已完成")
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
	a.updateBanner = "正在下载新版 Sunny…"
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
				a.updateBanner = "更新失败，已保持原版本：" + err.Error()
				a.setToast(a.updateBanner)
				return
			}
			a.updateProgress = 1
			_ = out
			a.updateBanner = fmt.Sprintf("已就绪，正在重启至 v%s…", manifest.Version)
			a.quitting.Store(true)
			if a.cfg.OnQuitRequested != nil {
				a.cfg.OnQuitRequested()
			} else {
				mygo.App.Quit()
			}
		})
	}()
}

func (a *App) viewUpdateSettings(c *ui.Context, p Palette) {
	ui.Scroll(c.Key("update-scroll")).Fill().Children(func() {
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(24, 28, 32, 28).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(740).Gap(16).Children(func() {
				ui.Text(c, "软件更新").FontSize(20).Bold().TextColor(p.Foreground)

				// 极简单卡：一行状态 + 检查更新 / 立即无感更新 + 细进度条（零技术内幕、零版本标签墙）
				ui.Column(c).FillWidth().Padding(18).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(14).Children(func() {
					statusLine := a.updateBanner
					if statusLine == "" {
						statusLine = "尚未检查更新"
					}
					ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(10).Children(func() {
						dot := p.Green
						if a.updateBanner=="" {dot=p.MutedFg}
						if a.updateBusy {
							dot = p.Amber
						}
						ui.Box(c).Size(7, 7).Radius(3.5).Background(dot)
						ui.Text(c, statusLine).FontSize(13).FontWeight(500).TextColor(p.Foreground).Grow(1)
					})

					if a.updateBusy && a.updateProgress > 0 {
						barW := a.updateProgress
						if barW > 1 {
							barW = 1
						}
						ui.Box(c).FillWidth().Height(4).Radius(2).Background(p.RecessedWell).Clip().Children(func() {
							ui.Box(c).Width(barW * 680).Height(4).Radius(2).Background(p.Primary)
						})
					}

					ui.Row(c).Wrap().Gap(8).Children(func() {
						checkLabel := "检查更新"
						if a.updateBusy {
							checkLabel = "检查中…"
						}
						if solidPillButton(c, "upd-check", checkLabel, a.plannedLayer == hotupdate.LayerNone, a.updateBusy, p).Clicked() {
							a.checkUpdatesAsync()
						}
						if a.latestManifest != nil && a.plannedLayer == hotupdate.LayerHost {
							if solidPillButton(c, "upd-host", "立即无感更新", true, a.updateBusy, p).Clicked() {
								a.triggerLayer1HotSwap()
							}
						}
						if a.latestManifest != nil && a.plannedLayer == hotupdate.LayerShell {
							if solidPillButton(c, "upd-shell", "立即无感更新", true, a.updateBusy, p).Clicked() {
								a.triggerLayer2ShellUpdate()
							}
						}
					})
				})
			})
		})
	})
}
