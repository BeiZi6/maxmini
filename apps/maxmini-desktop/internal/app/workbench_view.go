package app

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
)

func (a *App) viewWorkbenchPane(c *ui.Context, p Palette) {
	// Alma floating rounded sidebar card (Radius 12 + 1px CardEdge + soft shadow)
	ui.Column(c.Key("sbCard")).Fill().Radius(12).Background(p.Card).Border(1, p.CardEdge).Shadow(0, 4, 16, -2, p.CardShadow).Clip().Children(func() {
		// Top drag header inside floating sidebar card: ultra-clean Avatar + Sunny + status dot
		ui.Row(c).FillWidth().Height(42).PaddingX(12).AlignItems(ui.Center).Gap(8).DragWindow().Children(func() {
			ui.Row(c).Gap(7).AlignItems(ui.Center).Children(func() {
				if bm := a.ensureAvatarBitmap(); bm != nil {
					ui.Image(c, bm).Size(20, 20).Radius(10)
				} else {
					ui.Box(c).Size(20, 20).Radius(10).Background(p.Secondary)
				}
				ui.Text(c, "Sunny").FontSize(13).FontWeight(600).TextColor(p.Foreground).NoWrap()
				dot := p.Amber
				if a.wsConnected {
					dot = p.Green
				}
				ui.Box(c).Size(6, 6).Radius(3).Background(dot)
			})
			ui.Spacer(c)
			searchBtn := ui.Box(c.Key("wb-search-toggle")).Size(26, 26).Radius(7).Center().Cursor(ui.CursorPointer).Tooltip("筛选事项")
			if a.showSearchBox || a.searchQuery != "" {
				searchBtn.Background(p.Secondary)
			} else if searchBtn.Hovered() {
				searchBtn.Background(p.HoverFill)
			}
			if searchBtn.Clicked() {
				a.showSearchBox = !a.showSearchBox
				if !a.showSearchBox {
					a.searchQuery = ""
				}
			}
			searchBtn.Draw(func(pt *ui.Painter, r ui.Rect) {
				drawIconSearch(pt, ui.Rect{X: r.X + 5, Y: r.Y + 5, W: 16, H: 16}, p.SecondaryFg)
			})

			addBtn := ui.Box(c.Key("wb-new-toggle")).Size(26, 26).Radius(7).Center().Cursor(ui.CursorPointer).Tooltip("新建事项")
			if a.showNewSpaceBox {
				addBtn.Background(p.Secondary)
			} else if addBtn.Hovered() {
				addBtn.Background(p.HoverFill)
			}
			if addBtn.Clicked() {
				a.showNewSpaceBox = !a.showNewSpaceBox
			}
			addBtn.Draw(func(pt *ui.Painter, r ui.Rect) {
				drawIconPlus(pt, ui.Rect{X: r.X + 5, Y: r.Y + 5, W: 16, H: 16}, p.SecondaryFg)
			})
		})

		// Section heading: My items
		ui.Column(c).FillWidth().Grow(1).PaddingX(12).PaddingY(6).Gap(10).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
				ui.Text(c, "我的事项").FontSize(16).Bold().TextColor(p.Foreground).PaddingStart(2)
				ui.Spacer(c)
				if pillActionButton(c, "library", "交付物", false, p, nil).Clicked() && !a.audit {
					a.CloseSettings()
					a.detail = &workspaceDetail{library:true, space:hostclient.SpaceCard{Name:"交付物与证据"}}
					a.refreshArtifacts(a.detail)
				}
			})

			if a.showSearchBox || a.searchQuery != "" {
				ui.Row(c).FillWidth().PaddingX(10).PaddingY(6).Radius(8).Background(p.RecessedWell).Border(1, p.Border).AlignItems(ui.Center).Gap(7).Children(func() {
					ui.Box(c).Size(13, 13).Draw(func(pt *ui.Painter, r ui.Rect) { drawIconSearch(pt, r, p.MutedFg) })
					ui.TextInputBase(c.Key("wb-search"), &a.searchQuery).Grow(1).Placeholder("筛选事项…").TextColor(p.Foreground).PlaceholderColor(p.MutedFg)
				})
			}

			if a.showNewSpaceBox {
				ui.Row(c).FillWidth().Padding(7).Radius(9).Background(p.RecessedWell).Border(1, p.Border).Gap(7).AlignItems(ui.Center).Children(func() {
					ui.TextInputBase(c.Key("wb-new-name"), &a.newSpaceDraft).Grow(1).Placeholder("新事项名称…").TextColor(p.Foreground).PlaceholderColor(p.MutedFg)
					if solidPillButton(c, "wb-new-submit", "添加", true, strings.TrimSpace(a.newSpaceDraft) == "", p).Clicked() {
						name := strings.TrimSpace(a.newSpaceDraft)
						if name != "" {
							a.newSpaceDraft = ""
							a.showNewSpaceBox = false
							go func() {
								ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
								defer cancel()
								if _, err := a.client.CreateSpace(ctx, name, ""); err != nil {
									a.runOnUI(func() {
										if a.newSpaceDraft == "" {
											a.newSpaceDraft = name
											a.showNewSpaceBox = true
										}
										a.setToast("创建事项失败，请重试")
									})
									return
								}
								a.RefreshAll(ctx)
							}()
						}
					}
				})
			}

			ui.Scroll(c).FillWidth().Grow(1).Children(func() {
				ui.Column(c).FillWidth().Gap(10).PaddingY(2).Children(func() {
					ui.Text(c, "进行中").FontSize(11.5).FontWeight(500).TextColor(p.MutedFg).PaddingStart(2)
					if a.workbench.Stale || a.workbench.Partial {
						label := "上次同步的事项，可能已过期"
						if a.workbench.Partial {
							label = "事项尚未同步"
						}
						ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(6).Children(func() {
							ui.Text(c, label).Grow(1).MinWidth(0).FontSize(11.5).TextColor(p.Amber)
							if pillActionButton(c, "workbench-retry", "重新同步", false, p, nil).Clicked() && !a.audit {
								a.refreshWorkbench()
							}
						})
					}
					if len(a.workbench.InProgress) == 0 && !a.workbench.Partial {
						ui.Column(c).FillWidth().Padding(14).Radius(12).Background(p.RecessedWell).Border(1, p.Hairline).Gap(4).Children(func() {
							ui.Text(c, "暂无进行中的事项").FontSize(12.5).FontWeight(600).TextColor(p.Foreground)
							ui.Text(c, "发消息给 Sunny 即可自动推进并追踪任务。").FontSize(11.5).TextColor(p.MutedFg)
						})
					}
					for _, sp := range a.workbench.InProgress {
						if !containsFold(sp.Name+" "+sp.LatestProgress, a.searchQuery) {
							continue
						}
						a.viewSpaceCardInProgress(c, p, sp)
					}

					archived := false
					for _, s := range a.spaces {
						if s.ArchivedAtMs != nil && s.MergedInto == "" && containsFold(s.Name, a.searchQuery) {
							if !archived {
								ui.Text(c, "已归档").FontSize(11.5).TextColor(p.MutedFg)
								archived = true
							}
							a.viewSpaceCardCompact(c, p, hostclient.SpaceCard{SpaceID: s.ID, Name: s.Name, Goal: s.Goal})
						}
					}
					if len(a.workbench.NoRecentActivity) > 0 {
						ui.Box(c).Height(4)
						ui.Text(c, "近期无活动").FontSize(11.5).FontWeight(500).TextColor(p.MutedFg).PaddingStart(2)
						for _, sp := range a.workbench.NoRecentActivity {
							if !containsFold(sp.Name, a.searchQuery) {
								continue
							}
							a.viewSpaceCardCompact(c, p, sp)
						}
					}
				})
			})
		})

		// Bottom-left footer: quiet host status + unified Settings entry (models/pairing/updates)
		ui.Row(c).FillWidth().PaddingX(10).PaddingY(7).BorderWidth(1, 0, 0, 0).BorderColor(p.Hairline).AlignItems(ui.Center).Gap(6).Children(func() {
			dot := p.MutedFg
			label := "未连接"
			if a.wsConnected {
				dot = p.Green
				if a.hostHealth.HostName != "" {
					label = "已连接 · " + a.hostHealth.HostName
				} else {
					label = "已连接"
				}
			}
			ui.Box(c).Size(6, 6).Radius(3).Background(dot)
			if a.wsConnected && a.magpieStatus.Online {
				label = fmt.Sprintf("Magpie · %d 个模型", a.magpieStatus.ModelCount)
			}
			ui.Text(c, label).FontSize(11).TextColor(p.MutedFg).MaxLines(1).Ellipsis("…").Shrink(1).MinWidth(0)
			ui.Spacer(c)
			settingsActive := a.settingsOpen || a.activeTab != TabChat
			setBtn := ui.Row(c.Key("btn-sidebar-settings")).Height(26).PaddingX(8).Radius(7).AlignItems(ui.Center).Gap(5).Cursor(ui.CursorPointer).Shrink(0).Tooltip("打开统一设置（模型 / 配对 / 更新）")
			setFg := p.SecondaryFg
			if settingsActive {
				setBtn.Background(p.Secondary).Border(1, p.Border)
				setFg = p.Foreground
			} else if setBtn.Hovered() {
				setBtn.Background(p.HoverFill)
				setFg = p.Foreground
			}
			applyTactileButtonPose(setBtn, false, 0.96)
			if setBtn.Clicked() {
				if settingsActive {
					a.CloseSettings()
				} else {
					a.OpenSettings(a.currentSettingsSubTab())
				}
			}
			setBtn.Children(func() {
				ui.Box(c).Size(13, 13).Draw(func(pt *ui.Painter, r ui.Rect) { drawIconGear(pt, r, setFg) })
				ui.Text(c, "设置").FontSize(11.5).FontWeight(500).TextColor(setFg).NoWrap()
			})
		})
	})
}

func (a *App) hasActiveStream() bool {
	if a.optimizing {
		return true
	}
	for _, m := range a.messages {
		if m.Streaming {
			return true
		}
	}
	return false
}

func (a *App) viewSpaceCardInProgress(c *ui.Context, p Palette, sp hostclient.SpaceCard) {
	selected := a.activeSpaceID == sp.SpaceID
	if a.detail != nil {
		selected = a.detail.space.SpaceID == sp.SpaceID
	}
	card := ui.Column(c.Key("space-" + sp.SpaceID)).FillWidth().Padding(12).Radius(14).Gap(8)
	targetBg := p.RecessedWell
	targetBorder := p.Hairline
	if selected {
		targetBg = p.CardHover
		targetBorder = p.Border
	} else if card.Hovered() {
		targetBg = p.CardHover
	}
	cardBg := card.AnimateColor("card-bg", targetBg, MotionColorFade)
	borderCol := card.AnimateColor("card-border", targetBorder, MotionColorFade)
	card.Background(cardBg).Border(1, borderCol).Children(func() {
		if selected {
			ui.Box(c.Key("sel-bar-"+sp.SpaceID)).Absolute().Left(3).Top(13).Size(2.5, 18).Radius(1.5).Background(p.Primary)
		}
		hdr := ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(6).Cursor(ui.CursorPointer)
		if hdr.Clicked() {
			a.openDetail(sp, "")
		}
		hdr.Children(func() {
			ui.Text(c, fmt.Sprintf("%s · %d", sp.Name, sp.TotalTasks)).FontSize(13).FontWeight(600).TextColor(p.Foreground).Grow(1).MinWidth(0).MaxLines(1).Ellipsis("…").Tooltip(sp.Name)
			if sp.RunningCount > 0 {
				ui.Box(c).Size(9, 9).Draw(func(pt *ui.Painter, r ui.Rect) {
					pt.Stroke(ui.Rect{X: r.X + 0.5, Y: r.Y + 0.5, W: 8, H: 8}, p.MutedFg, 4, 1.1)
				})
				ui.Text(c, fmt.Sprintf("%d 运行中", sp.RunningCount)).FontSize(11).TextColor(p.SecondaryFg)
			}
			if sp.RunningCount == 0 && sp.RelativeTimeText != "" {
				ui.Text(c, sp.RelativeTimeText).FontSize(10.5).TextColor(p.MutedFg)
			}
		})

		if sp.LatestProgress != "" {
			ui.Text(c, sp.LatestProgress).FontSize(12).LineHeight(1.42).TextColor(p.SecondaryFg)
		}

		if len(sp.SuggestedNextSteps) > 0 {
			steps := "建议：" + strings.Join(sp.SuggestedNextSteps, "；")
			ui.Text(c, steps).FillWidth().MaxLines(2).Ellipsis("…").Tooltip(steps).FontSize(11.5).TextColor(p.SecondaryFg)
		}
		if sp.ReleasedCount+sp.ReviewPassedCount+sp.ReportPendingCount > 0 {
			ui.Text(c, fmt.Sprintf("异常释放 %d · 核验通过 %d · 待回传 %d", sp.ReleasedCount, sp.ReviewPassedCount, sp.ReportPendingCount)).FontSize(11).TextColor(p.SecondaryFg)
		}
		if sp.FailedCount+sp.StalledCount+sp.AwaitingCount > 0 {
			ui.Text(c, fmt.Sprintf("待处理 %d · 失败 %d · 停滞 %d", sp.AwaitingCount, sp.FailedCount, sp.StalledCount)).FontSize(11).TextColor(p.Amber)
		}
		if len(sp.ActiveTasks) > 0 {
			ui.Column(c).FillWidth().PaddingX(9).PaddingY(6).Radius(10).Background(p.Background).Border(1, p.Hairline).Gap(0).Children(func() {
				for idx, task := range sp.ActiveTasks {
					a.viewTaskTreeRow(c, p, sp.SpaceID, task, idx == len(sp.ActiveTasks)-1)
				}
			})
		}

		if len(sp.EndedTasks) > 0 {
			open := a.endedOpen[sp.SpaceID]
			ui.Column(c.Key("ended-"+sp.SpaceID)).FillWidth().Radius(9).Background(p.FooterPill).Border(1, p.Hairline).Children(func() {
				tog := ui.Row(c).FillWidth().PaddingX(10).PaddingY(7).AlignItems(ui.Center).Gap(5).Cursor(ui.CursorPointer)
				if tog.Hovered() {
					tog.Background(p.HoverFill).Radius(9)
				}
				if tog.Clicked() {
					a.endedOpen[sp.SpaceID] = !open
				}
				chevTarget := float32(0)
				if open {
					chevTarget = 90
				}
				chevDeg := tog.AnimateTo("ended-chev", chevTarget, MotionSnappySpring)
				applyTactileButtonPose(tog, false, 0.985)
				tog.Children(func() {
					ui.Text(c, fmt.Sprintf("已结束 · %d", len(sp.EndedTasks))).FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
					ui.Box(c).Size(12, 12).Draw(func(pt *ui.Painter, r ui.Rect) {
						drawIconChevronRotated(pt, r, p.MutedFg, float64(chevDeg))
					})
					ui.Spacer(c)
				})
				if open {
					ui.Column(c.Key("ended-list-" + sp.SpaceID)).FillWidth().PaddingX(9).PaddingY(4).Gap(2).
						Transition(ui.ElementTransition{Enter: &ui.Motion{Collapse: true}, Exit: &ui.Motion{Collapse: true}, Animation: &MotionMorphSpring}).
						Children(func() {
							for _, t := range sp.EndedTasks {
								erow := ui.Row(c.Key("et-" + t.SessionID)).FillWidth().PaddingX(6).PaddingY(4).Radius(6).AlignItems(ui.Center).Gap(6).Cursor(ui.CursorPointer)
								if erow.Hovered() {
									erow.Background(p.HoverFill)
								}
								if erow.Clicked() {
									a.openNamedSession(sp.SpaceID, t.SessionID, t.Title)
								}
								erow.Children(func() {
									ui.Box(c).Size(4, 4).Radius(2).Background(p.MutedFg)
									ui.Text(c, t.Title).FontSize(11.5).TextColor(p.SecondaryFg).Grow(1).MinWidth(0).MaxLines(1).Ellipsis("…").Tooltip(t.Title)
									ui.Text(c, taskStatusText(t)).FontSize(11).TextColor(p.SecondaryFg).NoWrap().Shrink(0)
								})
							}
						})
				}
			})
		}
	})
}

func (a *App) viewTaskTreeRow(c *ui.Context, p Palette, spaceID string, task hostclient.TaskNode, isLast bool) {
	isRunning := task.State == "running"
	row := ui.Row(c.Key("task-" + task.SessionID)).FillWidth().AlignItems(ui.Center).Gap(7).PaddingY(4).PaddingX(4).Radius(7).Cursor(ui.CursorPointer)
	if row.Hovered() {
		row.Background(p.HoverFill)
	}
	if row.Clicked() {
		a.openNamedSession(spaceID, task.SessionID, task.Title)
	}
	row.Children(func() {
		ui.Box(c).Size(22, 34).Draw(func(pt *ui.Painter, r ui.Rect) {
			trunkTop := r.Y - 4
			trunkBot := r.Y + r.H + 4
			if isLast {
				trunkBot = r.Y + r.H*0.5
			}
			pt.Line(r.X+3.5, trunkTop, r.X+3.5, trunkBot, 1.0, p.TreeLine)
			pt.Line(r.X+3.5, r.Y+r.H*0.5, r.X+10, r.Y+r.H*0.5, 1.0, p.TreeLine)
			cx, cy := r.X+15.5, r.Y+r.H*0.5
			if isRunning {
				if a.hasActiveStream() {
					phase := float64(pt.Now().UnixMilli()%1400) / 1400.0 * 2 * math.Pi
					alpha := float32(0.45 + 0.40*math.Sin(phase))
					pt.Stroke(ui.Rect{X: cx - 4, Y: cy - 4, W: 8, H: 8}, ui.RGBA(p.Green.R, p.Green.G, p.Green.B, alpha), 4, 1.15)
					pt.FillCircle(cx, cy, 1.6, p.Green)
					pt.AnimationFrameRate(24)
					pt.AnimationFrame()
				} else {
					// Zero-wakeup crisp static double ring when host is idle (0.0% CPU)
					pt.Stroke(ui.Rect{X: cx - 4, Y: cy - 4, W: 8, H: 8}, p.Green, 4, 1.15)
					pt.FillCircle(cx, cy, 1.6, p.Foreground)
				}
			} else {
				pt.Stroke(ui.Rect{X: cx - 4, Y: cy - 4, W: 8, H: 8}, p.Amber, 4, 1.15)
			}
		})
		ui.Column(c).Grow(1).MinWidth(0).Gap(4).Children(func() {
			ui.Text(c, task.Title).FontSize(12).FontWeight(500).TextColor(p.Foreground).MaxLines(2).Ellipsis("…").Tooltip(task.Title)
			if task.LatestArtifact != "" {
				ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(4).Children(func() {
					ui.Box(c).Size(11, 11).Shrink(0).Draw(func(pt *ui.Painter, r ui.Rect) { drawIconDoc(pt, r, p.MutedFg) })
					ui.Text(c, task.LatestArtifact).Grow(1).MinWidth(0).FontSize(10.5).TextColor(p.MutedFg).MaxLines(1).Ellipsis("…").Tooltip(task.LatestArtifact)
				})
			}
		})
		if pillActionButton(c, "task-detail-"+task.SessionID, taskStatusText(task), false, p, nil).Clicked() {
			for _, sp := range a.workbench.InProgress {
				if sp.SpaceID == spaceID {
					a.openDetail(sp, task.SessionID)
				}
			}
		}

	})
}

func (a *App) viewSpaceCardCompact(c *ui.Context, p Palette, sp hostclient.SpaceCard) {
	row := ui.Row(c.Key("compact-"+sp.SpaceID)).FillWidth().Height(42).PaddingX(12).Radius(10).Background(p.RecessedWell).Border(1, p.Hairline).AlignItems(ui.Center).Gap(5).Cursor(ui.CursorPointer)
	if row.Hovered() {
		row.Background(p.CardHover)
	}
	if row.Clicked() {
		a.openDetail(sp, "")
	}
	row.Children(func() {
		label := sp.Name
		if sp.TotalTasks > 0 {
			label = fmt.Sprintf("%s · %d", sp.Name, sp.TotalTasks)
		}
		ui.Text(c, label).FontSize(12.5).FontWeight(500).TextColor(p.Foreground)
		ui.Box(c).Size(11, 11).Draw(func(pt *ui.Painter, r ui.Rect) { drawIconChevronRight(pt, r, p.MutedFg) })
		ui.Spacer(c)
		if sp.RelativeTimeText != "" {
			ui.Text(c, sp.RelativeTimeText).FontSize(10.5).TextColor(p.MutedFg)
		}
	})
}
