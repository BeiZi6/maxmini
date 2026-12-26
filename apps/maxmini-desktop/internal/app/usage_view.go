package app

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
)

func sourceName(src hostclient.UsageSourceBreakdown) string {
	switch src.SourceKind {case "chat":return "主对话"; case "subtask":return "子任务"; case "utility":return "轻量工具";case "decision":return "思考判档"};return src.Label
}

func formatCompactTokens(n int64) string {
	if n >= 1_000_000 {
		return fmt.Sprintf("%.2fM", float64(n)/1_000_000.0)
	}
	if n >= 1_000 {
		return fmt.Sprintf("%.1fk", float64(n)/1_000.0)
	}
	return fmt.Sprintf("%d", n)
}

func formatResetCountdownZH(resetSec *int64) string {
	if resetSec == nil || *resetSec <= 0 {
		return ""
	}
	s := *resetSec
	days := s / 86400
	hours := (s % 86400) / 3600
	mins := (s % 3600) / 60
	if days > 0 {
		return fmt.Sprintf("%d天 %d小时后重置", days, hours)
	}
	if hours > 0 {
		return fmt.Sprintf("%d小时 %d分后重置", hours, mins)
	}
	if mins > 0 {
		return fmt.Sprintf("%d分钟后重置", mins)
	}
	return "即将重置"
}

func quotaBarColor(remainingPct float64, p Palette) ui.Color {
	if remainingPct > 25 {
		return p.Green
	}
	if remainingPct >= 10 {
		return p.Amber
	}
	return p.Destructive
}

func (a *App) SetUsagePopoverOpen(open bool) {
	a.usageOpen = open
	if open {
		a.OpenSettings(TabUsage)
	}
}

func (a *App) viewTopBarUsagePill(c *ui.Context, p Palette) {
	pools := a.usageDashboard.QuotaPools
	if len(pools) == 0 {
		pools = a.usageSummary.QuotaPools
	}
	todayTot := a.usageDashboard.Windows.Today.TotalTokens
	if todayTot == 0 {
		todayTot = a.usageSummary.Windows.Today.TotalTokens
	}

	hasQuota := len(pools) > 0
	var pct float64
	label := fmt.Sprintf("今日 %s", formatCompactTokens(todayTot))
	barColor := p.SecondaryFg
	if hasQuota {
		pct = pools[0].RemainingPercent
		if todayTot > 0 {
			label = fmt.Sprintf("%.0f%% · %s", math.Round(pct), formatCompactTokens(todayTot))
		} else {
			label = fmt.Sprintf("%.0f%%", math.Round(pct))
		}
		barColor = quotaBarColor(pct, p)
	}

	isActive := a.settingsOpen && a.activeTab == TabUsage
	pill := ui.Row(c.Key("topbar-usage-pill")).
		Height(26).
		PaddingX(9).
		Radius(8).
		Background(p.RecessedWell).
		Border(1, p.Border).
		AlignItems(ui.Center).
		Gap(6).
		Shrink(0).
		Cursor(ui.CursorPointer).
		Tooltip("点击查看完整用量与额度大盘")
	if isActive {
		pill.Background(p.Card).Border(1, p.CardEdge)
	} else if pill.Hovered() {
		pill.Background(p.HoverFill)
	}
	applyTactileButtonPose(pill, false, 0.96)
	if pill.Clicked() {
		if isActive {
			a.CloseSettings()
		} else {
			a.OpenSettings(TabUsage)
		}
	}
	pill.Children(func() {
		ui.Box(c).Size(6, 6).Radius(3).Background(barColor)
		ui.Text(c, label).FontSize(11).FontWeight(600).TextColor(p.Foreground).NoWrap()
	})
}

func (a *App) viewUsagePopoverOverlay(c *ui.Context, p Palette) {
	// Replaced by full-canvas 「用量与额度」 page (TabUsage); keep symbol for backward compatibility.
}

// viewFullUsageDashboard renders the complete full-canvas 「用量与额度」 dashboard.
func (a *App) viewFullUsageDashboard(c *ui.Context, p Palette) {
	dash := a.usageDashboard
	if dash.UpdatedAtMs == 0 && a.usageSummary.UpdatedAtMs > 0 {
		dash.SessionContext = a.usageSummary.SessionContext
		dash.QuotaPools = a.usageSummary.QuotaPools
		dash.ByModel = a.usageSummary.ByModel
		dash.Windows.Today.UsageWindowAggregate = a.usageSummary.Windows.Today
		dash.Windows.Week.UsageWindowAggregate = a.usageSummary.Windows.Week
		dash.Windows.Days30.UsageWindowAggregate = a.usageSummary.Windows.Days30
	}

	winKey := a.usageWindow
	if winKey == "" {
		winKey = "days30"
	}
	var activeWin hostclient.ExtendedUsageWindowAggregate
	winTitle := "近 30 天"
	switch winKey {
	case "today":
		activeWin = dash.Windows.Today
		winTitle = "今日"
	case "week":
		activeWin = dash.Windows.Week
		winTitle = "本周"
	default:
		activeWin = dash.Windows.Days30
		winTitle = "近 30 天"
	}

	ui.Scroll(c.Key("usage-full-scroll")).Fill().Children(func() {
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(18, 20, 28, 20).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(860).Gap(14).Children(func() {
				// Top header: single-line title + window selector + refresh
				ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
					ui.Text(c, "用量与额度").FontSize(18).Bold().TextColor(p.Foreground).NoWrap()
					ui.Spacer(c)
					ui.Row(c).Padding(2).Radius(8).Background(p.RecessedWell).Border(1, p.Border).Gap(2).Shrink(0).Children(func() {
						for _, w := range []struct{ id, lbl string }{
							{"today", "今日"},
							{"week", "本周"},
							{"days30", "近 30 天"},
						} {
							if pillActionButton(c, "ufw-"+w.id, w.lbl, winKey == w.id, p, nil).Clicked() {
								a.usageWindow = w.id
							}
						}
					})
					if pillActionButton(c, "uf-refresh", "刷新", false, p, nil).Clicked() {
						go a.refreshUsageAsync(a.activeSessionID)
					}
				})

				// Row 1: 4 KPI cards
				ui.Row(c).FillWidth().Gap(10).Children(func() {
					a.viewUsageKPICard(c, p, winTitle+"总消耗", formatCompactTokens(activeWin.TotalTokens), fmt.Sprintf("共 %d 轮对话",activeWin.Turns), p.Foreground)
					a.viewUsageKPICard(c, p, "缓存命中率", fmt.Sprintf("%.1f%%", activeWin.CacheHitRatePercent), fmt.Sprintf("复用 %s Token", formatCompactTokens(activeWin.CacheReadTokens)), p.Green)
					a.viewUsageKPICard(c, p, "新增输入 / 输出", fmt.Sprintf("%s / %s", formatCompactTokens(activeWin.InputTokens), formatCompactTokens(activeWin.OutputTokens)), fmt.Sprintf("含思维链 %s", formatCompactTokens(activeWin.ReasoningTokens)), p.Foreground)
					a.viewUsageKPICard(c, p, "自动思考判档", formatCompactTokens(activeWin.DecisionTokens), "决策模型独立计量", p.Amber)
				})

				// Row 2: 14-day stacked bar trend chart + Real-time Magpie Quota Pools
				ui.Row(c).FillWidth().Gap(12).AlignItems(ui.Stretch).Children(func() {
					// Left: 14-day stacked bar trend
					ui.Column(c).Grow(3).MinWidth(0).Padding(16).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(10).Children(func() {
						ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
							ui.Text(c, "近 14 天 Token 消耗趋势").FontSize(13.5).FontWeight(600).TextColor(p.Foreground)
							ui.Spacer(c)
							ui.Text(c, "● 缓存命中  ● 新增输入  ● 输出与思维链").FontSize(10.5).TextColor(p.MutedFg)
						})
						series := dash.DailySeries
						if len(series) > 14 {
							series = series[len(series)-14:]
						}
						ui.Box(c.Key("usage-14d-chart")).FillWidth().Height(148).Draw(func(pt *ui.Painter, r ui.Rect) {
							drawDailyStackedChart(pt, r, series, p)
						})
					})

					// Right: Magpie Quota Pools
					ui.Column(c).Grow(2).MinWidth(0).Padding(16).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(10).Children(func() {
						ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
							ui.Text(c, "本机 Magpie 实时额度池").FontSize(13.5).FontWeight(600).TextColor(p.Foreground)
							ui.Spacer(c)
							statusTag(c, fmt.Sprintf("%d 池", len(dash.QuotaPools)), p.SecondaryFg, p.RecessedWell)
						})
						if len(dash.QuotaPools) == 0 {
							ui.Text(c, "暂未探测到本机 Magpie 实时额度池。").FontSize(12).TextColor(p.MutedFg)
						} else {
							for _, pool := range dash.QuotaPools {
								barCol := quotaBarColor(pool.RemainingPercent, p)
								resetTxt := formatResetCountdownZH(pool.ResetInSeconds)
								ui.Column(c.Key("qpool-"+pool.ID)).FillWidth().Gap(4).Children(func() {
									ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(6).Children(func() {
										ui.Text(c, pool.Label).FontSize(12).FontWeight(500).TextColor(p.Foreground).MaxLines(1).Ellipsis("…").Grow(1).MinWidth(0)
										ui.Text(c, fmt.Sprintf("剩余 %.0f%%", pool.RemainingPercent)).FontSize(11.5).FontWeight(600).TextColor(barCol).NoWrap()
									})
									frac := float32(math.Max(0, math.Min(1, pool.RemainingPercent/100.0)))
									fCopy := frac
									cCopy := barCol
									ui.Box(c).FillWidth().Height(5).Radius(2.5).Background(p.RecessedWell).Draw(func(pt *ui.Painter, r ui.Rect) {
										if r.W*fCopy > 1 {
											pt.Fill(ui.Rect{X: r.X, Y: r.Y, W: r.W * fCopy, H: r.H}, cCopy, 2.5)
										}
									})
									if resetTxt != "" {
										ui.Text(c, resetTxt).FontSize(10.5).TextColor(p.MutedFg)
									}
								})
							}
						}
					})
				})

				// Row 3: Model/Provider Ranking + Source Breakdown & Session Context Fill
				ui.Row(c).FillWidth().Gap(12).AlignItems(ui.Stretch).Children(func() {
					// Left: Model / Provider Ranking
					ui.Column(c).Grow(3).MinWidth(0).Padding(16).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(10).Children(func() {
						ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
							ui.Text(c, "模型与渠道消耗排行").FontSize(13.5).FontWeight(600).TextColor(p.Foreground)
							ui.Spacer(c)
							if pillActionButton(c, "ur-model", "按模型", !a.usageRankByProvider, p, nil).Clicked() {
								a.usageRankByProvider = false
							}
							if pillActionButton(c, "ur-prov", "按渠道", a.usageRankByProvider, p, nil).Clicked() {
								a.usageRankByProvider = true
							}
						})
						if a.usageRankByProvider {
							if len(dash.ByProvider) == 0 {
								ui.Text(c, "暂无渠道消耗记录").FontSize(12).TextColor(p.MutedFg)
							} else {
								for _, pv := range dash.ByProvider {
									ui.Row(c.Key("upv-"+pv.ProviderID)).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
										ui.Text(c, pv.ProviderName).FontSize(12).TextColor(p.Foreground).Grow(1).MaxLines(1).Ellipsis("…")
										ui.Text(c, fmt.Sprintf("%s (%.0f%%)", formatCompactTokens(pv.TotalTokens), pv.SharePercent)).FontSize(11.5).TextColor(p.SecondaryFg).NoWrap()
									})
								}
							}
						} else {
							if len(dash.ByModel) == 0 {
								ui.Text(c, "暂无模型消耗记录").FontSize(12).TextColor(p.MutedFg)
							} else {
								for _, bm := range dash.ByModel {
									mRef := bm.Model
									entry:=a.findCatalogModel(mRef)
									if entry!=nil {mRef=entry.Ref}
									ui.Row(c.Key("ubm-"+mRef)).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
										ui.Text(c, bm.Model).FontSize(12).TextColor(p.Foreground).Grow(1).MinWidth(0).MaxLines(1).Ellipsis("…").Tooltip(mRef)
										ui.Text(c, fmt.Sprintf("%s (%.0f%%)", formatCompactTokens(bm.TotalTokens), bm.SharePercent)).FontSize(11.5).TextColor(p.SecondaryFg).NoWrap()
										if entry!=nil && entry.Enabled && !entry.Delisted && pillActionButton(c, "ubm-set-"+mRef, "设为主模型", a.modelCatalog.RoleBindings.Primary == mRef, p, nil).Clicked() {
											a.modelPickerTarget = "primary"
											a.applySelectedModelForTarget(mRef)
										}
									})
								}
							}
						}
					})

					// Right: Source Breakdown + Session Context Watermark
					ui.Column(c).Grow(2).MinWidth(0).Padding(16).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(10).Children(func() {
						ui.Text(c, "按任务来源拆账").FontSize(13.5).FontWeight(600).TextColor(p.Foreground)
						if len(dash.BySource) == 0 {
							ui.Text(c, "暂无来源拆账数据").FontSize(12).TextColor(p.MutedFg)
						} else {
							for _, src := range dash.BySource {
								ui.Row(c.Key("usrc-"+src.SourceKind)).FillWidth().AlignItems(ui.Center).Gap(6).Children(func() {
									ui.Text(c, sourceName(src)).FontSize(12).TextColor(p.Foreground).Grow(1)
									ui.Text(c, fmt.Sprintf("%s · %.1f%%", formatCompactTokens(src.TotalTokens), src.SharePercent)).FontSize(11.5).TextColor(p.SecondaryFg).NoWrap()
								})
							}
						}
						ui.Box(c).FillWidth().Height(1).Background(p.Hairline)
						ctxFill := dash.SessionContext
						ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
							ui.Text(c, "当前会话上下文水位").FontSize(11.5).TextColor(p.MutedFg)
							ui.Spacer(c)
							ui.Text(c, fmt.Sprintf("%s / %s (%.1f%%)", formatCompactTokens(ctxFill.UsedTokens), formatCompactTokens(ctxFill.LimitTokens), ctxFill.FillPercent)).FontSize(11).FontWeight(600).TextColor(p.Foreground)
						})
						frac := float32(math.Max(0, math.Min(1, ctxFill.FillPercent/100.0)))
						fCtx := frac
						ui.Box(c).FillWidth().Height(5).Radius(2.5).Background(p.RecessedWell).Draw(func(pt *ui.Painter, r ui.Rect) {
							if r.W*fCtx > 1 {
								pt.Fill(ui.Rect{X: r.X, Y: r.Y, W: r.W * fCtx, H: r.H}, p.Primary, 2.5)
							}
						})
					})
				})
			})
		})
	})
}

func (a *App) viewUsageKPICard(c *ui.Context, p Palette, title, value, sub string, valCol ui.Color) {
	ui.Column(c).Grow(1).MinWidth(0).Padding(13).Radius(14).Background(p.Card).Border(1, p.CardEdge).Gap(4).Children(func() {
		ui.Text(c, title).FontSize(11.5).TextColor(p.MutedFg).MaxLines(1)
		ui.Text(c, value).FontSize(18).Bold().TextColor(valCol).MaxLines(1)
		ui.Text(c, sub).FontSize(11).TextColor(p.SecondaryFg).MaxLines(1).Ellipsis("…")
	})
}

func drawDailyStackedChart(pt *ui.Painter, r ui.Rect, series []hostclient.UsageDailyPoint, p Palette) {
	if r.W <= 20 || r.H <= 20 {
		return
	}
	// Subtle horizontal baseline
	baseY := r.Y + r.H - 12
	pt.StrokePolyline([][2]float32{{r.X, baseY}, {r.X + r.W, baseY}}, 1, p.Hairline)
	if len(series) == 0 {
		return
	}
	var maxTotal int64 = 1
	for _, d := range series {
		if d.TotalTokens > maxTotal {
			maxTotal = d.TotalTokens
		}
	}
	chartH := baseY - (r.Y + 8)
	colStep := r.W / float32(len(series))
	barW := colStep * 0.56
	if barW > 22 {
		barW = 22
	}
	if barW < 6 {
		barW = 6
	}
	cacheCol := p.Green
	inputCol := p.Amber
	outputCol := p.Primary

	for i, d := range series {
		x := r.X + float32(i)*colStep + (colStep-barW)*0.5
		curY := baseY
		cacheH := float32(d.CacheReadTokens) / float32(maxTotal) * chartH
		inputH := float32(d.InputTokens) / float32(maxTotal) * chartH
		outH := float32(d.OutputTokens+d.ReasoningTokens) / float32(maxTotal) * chartH
		if cacheH > 1 {
			curY -= cacheH
			pt.Fill(ui.Rect{X: x, Y: curY, W: barW, H: cacheH}, cacheCol, 3)
		}
		if inputH > 1 {
			curY -= inputH
			pt.Fill(ui.Rect{X: x, Y: curY, W: barW, H: inputH}, inputCol, 3)
		}
		if outH > 1 {
			curY -= outH
			pt.Fill(ui.Rect{X: x, Y: curY, W: barW, H: outH}, outputCol, 3)
		}
	}
}

func (a *App) syncMagpieCatalogAsync() {
	a.runOnUI(func() { a.magpieProbing = true })
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		cat, err := a.client.SyncMagpieCatalog(ctx, true)
		a.runOnUI(func() {
			a.magpieProbing = false
			if err != nil {
				a.probeMagpieAsync(true, false)
				return
			}
			a.modelCatalog = cat
			a.magpieStatus = cat.MagpieStatus
			if cat.MagpieStatus.Online {
				a.setToast(fmt.Sprintf("已同步本机 Magpie（%d 个模型 · %d 组）", cat.MagpieStatus.ModelCount, len(cat.Groups)))
				go a.refreshUsageAsync(a.activeSessionID)
			} else {
				a.setToast("未检测到在线的本机 Magpie 网关")
			}
		})
	}()
}
