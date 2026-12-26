package app

import (
	"fmt"
	"math"
	"strings"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
)

func formatCompactTokens(n int64) string {
	if n >= 1_000_000 {
		return fmt.Sprintf("%.1fM", float64(n)/1_000_000.0)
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
}

func (a *App) viewTopBarUsagePill(c *ui.Context, p Palette) {
	hasQuota := len(a.usageSummary.QuotaPools) > 0
	var pct float64
	label := fmt.Sprintf("今日 %s", formatCompactTokens(a.usageSummary.Windows.Today.TotalTokens))
	barColor := p.SecondaryFg
	if hasQuota {
		pct = a.usageSummary.QuotaPools[0].RemainingPercent
		label = fmt.Sprintf("%.0f%%", math.Round(pct))
		barColor = quotaBarColor(pct, p)
	} else if a.usageSummary.SessionContext.LimitTokens > 0 {
		pct = a.usageSummary.SessionContext.FillPercent
		barColor = p.AccentIce
	}

	pill := ui.Row(c.Key("topbar-usage-pill")).
		Height(26).
		PaddingX(9).
		Radius(8).
		Background(p.RecessedWell).
		Border(1, p.Border).
		AlignItems(ui.Center).
		Gap(7).
		Shrink(0).
		Cursor(ui.CursorPointer).
		Tooltip("额度与用量统计")
	if a.usageOpen {
		pill.Background(p.Card).Border(1, p.Border)
	} else if pill.Hovered() {
		pill.Background(p.HoverFill)
	}
	if pill.Clicked() {
		a.usageOpen = !a.usageOpen
		if a.usageOpen {
			go a.refreshUsageAsync()
		}
	}
	pill.Children(func() {
		frac := float32(pct / 100.0)
		if !hasQuota && a.usageSummary.SessionContext.LimitTokens == 0 {
			if a.usageSummary.Windows.Today.TotalTokens > 0 {
				frac = 0.35
			} else {
				frac = 0.0
			}
		}
		if frac < 0 {
			frac = 0
		}
		if frac > 1 {
			frac = 1
		}
		ui.Box(c).Width(32).Height(4).Radius(2).Background(p.Border).Clip().Children(func() {
			if frac > 0 {
				fillW := float32(math.Max(3, float64(32*frac)))
				ui.Box(c).Width(fillW).Height(4).Radius(2).Background(barColor)
			}
		})
		ui.Text(c, label).FontSize(11.5).FontWeight(500).TextColor(p.Foreground).NoWrap()
	})
}

func (a *App) viewUsagePopoverOverlay(c *ui.Context, p Palette) {
	if !a.usageOpen {
		return
	}
	ui.Column(c.Key("usage-popover-card")).
		Absolute().
		Top(52).
		Right(16).
		Width(340).
		Padding(16).
		Radius(14).
		Background(p.Popover).
		Border(1, p.Border).
		Shadow(0, 12, 32, -6, p.CardShadow).
		Gap(12).
		Transition(ui.ElementTransition{
			Enter:     &ui.Motion{Y: -6, Scale: 0.97, Opacity: 0},
			Exit:      &ui.Motion{Y: -4, Scale: 0.98, Opacity: 0},
			Animation: &MotionSnappySpring,
		}).
		Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
				ui.Text(c, "额度与用量").FontSize(13.5).FontWeight(600).TextColor(p.Foreground)
				ui.Spacer(c)
				if pillActionButton(c, "usage-refresh", "刷新", false, p, nil).Clicked() {
					go a.refreshUsageAsync()
				}
				closeBtn := ui.Box(c.Key("usage-close")).Size(22, 22).Radius(6).Center().Cursor(ui.CursorPointer)
				if closeBtn.Hovered() {
					closeBtn.Background(p.HoverFill)
				}
				if closeBtn.Clicked() {
					a.usageOpen = false
				}
				closeBtn.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconWinClose(pt, r, p.MutedFg) })
			})

			if len(a.usageSummary.QuotaPools) > 0 {
				ui.Column(c).FillWidth().Gap(10).Children(func() {
					limit := len(a.usageSummary.QuotaPools)
					if limit > 3 {
						limit = 3
					}
					for idx := 0; idx < limit; idx++ {
						pool := a.usageSummary.QuotaPools[idx]
						barCol := quotaBarColor(pool.RemainingPercent, p)
						ui.Column(c.Key("qpool-"+pool.ID)).FillWidth().Gap(4).Children(func() {
							ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
								ui.Text(c, pool.Label).FontSize(12).FontWeight(500).TextColor(p.Foreground).MaxLines(1).Ellipsis("…").Shrink(1).MinWidth(0)
								ui.Spacer(c)
								ui.Text(c, fmt.Sprintf("剩余 %.1f%%", pool.RemainingPercent)).FontSize(12).FontWeight(600).TextColor(p.Foreground).NoWrap()
							})
							frac := float32(pool.RemainingPercent / 100.0)
							if frac < 0 {
								frac = 0
							}
							if frac > 1 {
								frac = 1
							}
							ui.Box(c).FillWidth().Height(4).Radius(2).Background(p.RecessedWell).Clip().Children(func() {
								if frac > 0 {
									ui.Box(c).Width(float32(math.Max(4, float64(306*frac)))).Height(4).Radius(2).Background(barCol)
								}
							})
							resetTxt := formatResetCountdownZH(pool.ResetInSeconds)
							if resetTxt != "" || pool.Plan != "" {
								ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
									if pool.Plan != "" {
										ui.Text(c, pool.Plan).FontSize(10.5).TextColor(p.MutedFg)
									}
									ui.Spacer(c)
									if resetTxt != "" {
										ui.Text(c, resetTxt).FontSize(10.5).TextColor(p.MutedFg)
									}
								})
							}
						})
					}
				})
				ui.Box(c).FillWidth().Height(1).Background(p.Hairline)
			}

			ctxFill := a.usageSummary.SessionContext
			ui.Column(c).FillWidth().Gap(4).Children(func() {
				ctxRight := "暂无上下文统计"
				if ctxFill.LimitTokens > 0 {
					ctxRight = fmt.Sprintf("%s / %s (%.1f%%)", formatCompactTokens(ctxFill.UsedTokens), formatCompactTokens(ctxFill.LimitTokens), ctxFill.FillPercent)
				} else if ctxFill.UsedTokens > 0 {
					ctxRight = formatCompactTokens(ctxFill.UsedTokens)
				}
				ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
					ui.Text(c, "当前会话上下文").FontSize(11.5).TextColor(p.SecondaryFg)
					ui.Spacer(c)
					ui.Text(c, ctxRight).FontSize(11.5).FontWeight(500).TextColor(p.Foreground)
				})
				fillFrac := float32(ctxFill.FillPercent / 100.0)
				if fillFrac < 0 {
					fillFrac = 0
				}
				if fillFrac > 1 {
					fillFrac = 1
				}
				ui.Box(c).FillWidth().Height(4).Radius(2).Background(p.RecessedWell).Clip().Children(func() {
					if fillFrac > 0 {
						ui.Box(c).Width(float32(math.Max(4, float64(306*fillFrac)))).Height(4).Radius(2).Background(p.SecondaryFg)
					}
				})
			})

			ui.Box(c).FillWidth().Height(1).Background(p.Hairline)

			if a.usageWindow == "" {
				a.usageWindow = "today"
			}
			ui.Row(c).FillWidth().Padding(3).Radius(8).Background(p.RecessedWell).Border(1, p.Hairline).Gap(2).Children(func() {
				windows := []struct {
					id    string
					label string
				}{
					{"today", "今日"},
					{"week", "本周"},
					{"days30", "近 30 天"},
				}
				for _, w := range windows {
					active := a.usageWindow == w.id
					seg := ui.Box(c.Key("uw-"+w.id)).Grow(1).PaddingY(4).Radius(6).Center().Cursor(ui.CursorPointer)
					tc := p.MutedFg
					if active {
						seg.Background(p.Card).Border(1, p.Border)
						tc = p.Foreground
					}
					if seg.Clicked() {
						a.usageWindow = w.id
					}
					seg.Children(func() {
						ui.Text(c, w.label).FontSize(11.5).FontWeight(500).TextColor(tc)
					})
				}
			})

			var agg hostclient.UsageWindowAggregate
			switch a.usageWindow {
			case "week":
				agg = a.usageSummary.Windows.Week
			case "days30":
				agg = a.usageSummary.Windows.Days30
			default:
				agg = a.usageSummary.Windows.Today
			}

			ui.Row(c).FillWidth().Gap(6).Children(func() {
				metrics := []struct {
					label string
					val   string
				}{
					{"总计", formatCompactTokens(agg.TotalTokens)},
					{"输入", formatCompactTokens(agg.InputTokens)},
					{"输出", formatCompactTokens(agg.OutputTokens)},
					{"缓存命中", formatCompactTokens(agg.CacheReadTokens)},
				}
				for _, m := range metrics {
					ui.Column(c).Grow(1).Padding(8, 6).Radius(8).Background(p.RecessedWell).Border(1, p.Hairline).AlignItems(ui.Center).Gap(2).Children(func() {
						ui.Text(c, m.val).FontSize(12.5).FontWeight(600).TextColor(p.Foreground)
						ui.Text(c, m.label).FontSize(10).TextColor(p.MutedFg)
					})
				}
			})

			if len(a.usageSummary.ByModel) > 0 {
				ui.Column(c).FillWidth().Gap(6).Children(func() {
					maxModels := len(a.usageSummary.ByModel)
					if maxModels > 4 {
						maxModels = 4
					}
					for i := 0; i < maxModels; i++ {
						mb := a.usageSummary.ByModel[i]
						name := mb.Model
						if idx := strings.LastIndex(name, "/"); idx >= 0 && idx+1 < len(name) {
							name = name[idx+1:]
						}
						ui.Row(c.Key("umb-"+mb.Model)).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
							ui.Text(c, name).FontSize(11).TextColor(p.SecondaryFg).Width(118).MaxLines(1).Ellipsis("…")
							frac := float32(mb.SharePercent / 100.0)
							if frac < 0.04 {
								frac = 0.04
							}
							if frac > 1 {
								frac = 1
							}
							ui.Box(c).Grow(1).Height(4).Radius(2).Background(p.RecessedWell).Clip().Children(func() {
								ui.Box(c).Width(float32(math.Max(4, float64(110*frac)))).Height(4).Radius(2).Background(p.SecondaryFg)
							})
							ui.Text(c, formatCompactTokens(mb.TotalTokens)).FontSize(11).FontWeight(500).TextColor(p.Foreground).NoWrap()
						})
					}
				})
			}
		})
}
