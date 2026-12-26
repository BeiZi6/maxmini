package app

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
)

func (a *App) OpenModelSheetForAudit(providerID string) {
	a.openProviderModelSheet(providerID)
}

func (a *App) OpenChatModelPickerForAudit() {
	a.modelPickerTarget = "chat"
	a.modelPickerFilter = "all"
	a.modelPickerSearch = ""
	a.modelPickerOpen = true
}

func (a *App) allCatalogModelsForPicker() []hostclient.ModelCatalogEntry {
	return a.modelCatalog.Models
}

func (a *App) findCatalogModel(ref string) *hostclient.ModelCatalogEntry {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil
	}
	for i := range a.modelCatalog.Models {
		if a.modelCatalog.Models[i].Ref == ref || a.modelCatalog.Models[i].ModelID == ref {
			return &a.modelCatalog.Models[i]
		}
	}
	return nil
}

func (a *App) activeChatModelRef() string {
	if a.sessionModelRef != "" {
		return a.sessionModelRef
	}
	if a.modelCatalog.RoleBindings.Primary != "" {
		return a.modelCatalog.RoleBindings.Primary
	}
	if a.runtimeCfg.Model != "" {
		return a.runtimeCfg.Model
	}
	return "未配置模型"
}

func (a *App) activeChatModelShortName() string {
	ref := a.activeChatModelRef()
	if m := a.findCatalogModel(ref); m != nil && m.DisplayName != "" {
		return strings.TrimPrefix(m.DisplayName, "group/")
	}
	if idx := strings.LastIndex(ref, "/"); idx >= 0 && idx+1 < len(ref) {
		return ref[idx+1:]
	}
	return ref
}

func (a *App) applySelectedModelForTarget(modelRef string) {
	target := a.modelPickerTarget
	a.modelPickerOpen = false
	a.modelPickerSearch = ""

	if target == "chat" {
		a.sessionModelRef = modelRef
		a.modelCatalog.RoleBindings.Primary = modelRef
		a.runtimeCfg.Model = modelRef
		// Real-time effort clamping against new model capabilities
		if entry := a.findCatalogModel(modelRef); entry != nil {
			a.clampSelectedEffortForEntry(entry)
		}
		eff := a.selectedEffort
		if eff == "" {
			eff = "auto"
		}
		sessID := a.activeSessionID
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			defer cancel()
			if err := a.client.SetSessionModel(ctx, sessID, modelRef, eff, true); err != nil {
				a.runOnUI(func() { a.setToast("切换模型失败：" + err.Error()) })
				return
			}
			a.runOnUI(func() { a.setToast("已切换模型为 " + modelRef) })
		}()
		return
	}

	// Role matrix assignment: primary / subtask / utility / decision
	patch := map[string]any{}
	switch target {
	case "primary":
		a.modelCatalog.RoleBindings.Primary = modelRef
		a.sessionModelRef = modelRef
		a.runtimeCfg.Model = modelRef
		patch["primary"] = modelRef
	case "subtask":
		a.modelCatalog.RoleBindings.Subtask = modelRef
		patch["subtask"] = modelRef
	case "utility":
		a.modelCatalog.RoleBindings.Utility = modelRef
		patch["utility"] = modelRef
	case "decision":
		a.modelCatalog.RoleBindings.Decision = modelRef
		patch["decision"] = modelRef
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		if cat, err := a.client.UpdateModelRoles(ctx, patch); err == nil {
			a.runOnUI(func() {
				a.modelCatalog = cat
				a.setToast("已更新角色模型：" + modelRef)
			})
		}
	}()
}

func (a *App) clampSelectedEffortForEntry(entry *hostclient.ModelCatalogEntry) {
	if entry == nil {
		return
	}
	if a.selectedEffort == "" || a.selectedEffort == "auto" {
		a.selectedEffort = "auto"
		return
	}
	if !entry.Reasoning || len(entry.SupportedEfforts) == 0 {
		a.selectedEffort = "auto"
		return
	}
	for _, e := range entry.SupportedEfforts {
		if strings.EqualFold(e, a.selectedEffort) {
			return
		}
	}
	// Clamp smoothly to closest supported tier
	a.selectedEffort = entry.SupportedEfforts[len(entry.SupportedEfforts)-1]
}

func (a *App) openProviderModelSheet(providerID string) {
	a.modelSheetProviderID = providerID
	a.modelSheetOpen = true
	a.modelSheetSearch = ""
	a.modelSheetFilter = "all"
	a.modelSheetCustomID = ""
	a.modelSheetExpandedID = ""
	a.modelSheetSelected = map[string]bool{}
	for _, prov := range a.modelCatalog.Providers {
		if prov.ID == providerID {
			for _, id := range prov.EnabledModels {
				a.modelSheetSelected[id] = true
			}
			break
		}
	}
	// Seed from current catalog immediately so UI renders instantly
	var localItems []hostclient.ModelCatalogEntry
	for _, m := range a.modelCatalog.Models {
		if m.ProviderID == providerID {
			localItems = append(localItems, m)
			if m.Enabled {
				a.modelSheetSelected[m.ModelID] = true
			}
		}
	}
	a.modelSheetItems = localItems
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		if sheet, err := a.client.GetProviderSheet(ctx, providerID); err == nil {
			a.runOnUI(func() {
				if a.modelSheetProviderID != providerID {
					return
				}
				if len(sheet.PickedFrom) > 0 {
					a.modelSheetItems = sheet.PickedFrom
				}
				sel := map[string]bool{}
				for _, id := range sheet.EnabledIDs {
					sel[id] = true
				}
				if len(sel) > 0 {
					a.modelSheetSelected = sel
				}
			})
		}
	}()
}

// viewModelPickerOverlay renders the Magpie-style grouped searchable model picker popover
// shared by both the 4-Role Matrix and the Chat Composer quick-switch capsule.
func (a *App) viewModelPickerOverlay(c *ui.Context, p Palette) {
	if !a.modelPickerOpen {
		return
	}
	ui.Box(c.Key("model-picker-backdrop")).Absolute().Fill().Background(ui.RGBA(0, 0, 0, 0.36)).Center().Children(func() {
		card := ui.Column(c.Key("model-picker-card")).Width(440).MaxHeight(470).Padding(14).Radius(16).Background(p.Popover).Border(1, p.Border).Shadow(0, 16, 36, -6, p.CardShadow).Gap(10)
		card.Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
				title := "选择模型"
				switch a.modelPickerTarget {
				case "chat":
					title = "切换当前对话模型"
				case "primary":
					title = "指派主对话模型"
				case "subtask":
					title = "指派子任务默认模型"
				case "utility":
					title = "指派轻量工具模型"
				case "decision":
					title = "指派自动思考决策模型"
				}
				ui.Text(c, title).FontSize(13.5).FontWeight(600).TextColor(p.Foreground)
				ui.Spacer(c)
				closeBtn := ui.Box(c.Key("mp-close")).Size(24, 24).Radius(6).Center().Cursor(ui.CursorPointer)
				if closeBtn.Hovered() {
					closeBtn.Background(p.HoverFill)
				}
				if closeBtn.Clicked() {
					a.modelPickerOpen = false
				}
				closeBtn.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconCloseSmall(pt, r, p.SecondaryFg) })
			})

			ui.TextInput(c.Key("mp-search"), &a.modelPickerSearch).
				FillWidth().
				Placeholder("搜索模型、渠道或能力（如 1M / 视觉 / astra）…")

			// Filter tabs: 全部 | 路由组 | 思考 | 视觉
			ui.Row(c).FillWidth().Gap(5).AlignItems(ui.Center).Children(func() {
				filters := []struct{ id, label string }{
					{"all", "全部"},
					{"group", "路由组"},
					{"reasoning", "思考"},
					{"vision", "视觉"},
				}
				cur := a.modelPickerFilter
				if cur == "" {
					cur = "all"
				}
				for _, f := range filters {
					if pillActionButton(c, "mpf-"+f.id, f.label, cur == f.id, p, nil).Clicked() {
						a.modelPickerFilter = f.id
					}
				}
			})

			curSelected := a.activeChatModelRef()
			switch a.modelPickerTarget {
			case "primary":
				curSelected = a.modelCatalog.RoleBindings.Primary
			case "subtask":
				curSelected = a.modelCatalog.RoleBindings.Subtask
			case "utility":
				curSelected = a.modelCatalog.RoleBindings.Utility
			case "decision":
				curSelected = a.modelCatalog.RoleBindings.Decision
			}

			ui.Scroll(c.Key("mp-scroll")).FillWidth().MaxHeight(330).Children(func() {
				ui.Column(c).FillWidth().Gap(6).Children(func() {
					if a.modelPickerTarget == "decision" {
						a.viewModelPickerItemRow(c, p, hostclient.ModelCatalogEntry{
							Ref:           "heuristic-local",
							DisplayName:   "本地零延迟启发式判档",
							ProviderName:  "内置规则引擎",
							ContextWindow: 0,
						}, curSelected == "heuristic-local")
					}

					var groups []hostclient.ModelCatalogEntry
					var normals []hostclient.ModelCatalogEntry
					for _, m := range a.modelCatalog.Models {
						if !m.Enabled {
							continue
						}
						if !matchesModelFilter(m, a.modelPickerSearch, a.modelPickerFilter) {
							continue
						}
						if m.IsGroup {
							groups = append(groups, m)
						} else {
							normals = append(normals, m)
						}
					}

					if len(groups) > 0 {
						ui.Text(c, "智能路由组 (group/*)").FontSize(11).FontWeight(600).TextColor(p.MutedFg).PaddingStart(4)
						for _, m := range groups {
							a.viewModelPickerItemRow(c, p, m, curSelected == m.Ref)
						}
					}
					if len(normals) > 0 {
						ui.Text(c, "已启用模型").FontSize(11).FontWeight(600).TextColor(p.MutedFg).PaddingStart(4)
						for _, m := range normals {
							a.viewModelPickerItemRow(c, p, m, curSelected == m.Ref)
						}
					}
					if len(groups) == 0 && len(normals) == 0 {
						ui.Text(c, "未找到匹配的模型，请先在「模型与渠道」中启用或同步本机 Magpie。").FontSize(12).TextColor(p.MutedFg).Padding(12)
					}
				})
			})
		})
	})
}

func (a *App) viewModelPickerItemRow(c *ui.Context, p Palette, m hostclient.ModelCatalogEntry, selected bool) {
	row := ui.Row(c.Key("mpi-"+m.Ref)).FillWidth().PaddingX(10).PaddingY(8).Radius(9).AlignItems(ui.Center).Gap(8).Cursor(ui.CursorPointer)
	if selected {
		row.Background(p.Secondary).Border(1, p.Border)
	} else if row.Hovered() {
		row.Background(p.HoverFill).Border(1, ui.Transparent)
	} else {
		row.Border(1, ui.Transparent)
	}
	if row.Clicked() {
		a.applySelectedModelForTarget(m.Ref)
	}
	row.Children(func() {
		ui.Column(c).Grow(1).MinWidth(0).Gap(2).Children(func() {
			ui.Row(c).AlignItems(ui.Center).Gap(6).Children(func() {
				ui.Text(c, m.DisplayName).FontSize(12.5).FontWeight(600).TextColor(p.Foreground).MaxLines(1).Ellipsis("…")
				if m.IsGroup {
					statusTag(c, "路由组", p.Amber, p.AmberSoft)
				}
			})
			meta := m.ProviderName
			if m.ContextWindow > 0 {
				meta += " · " + formatContextWindowShort(m.ContextWindow)
			}
			if m.Reasoning {
				meta += " · 思考"
			}
			if hasModality(m.Modalities, "image") {
				meta += " · 视觉"
			}
			ui.Text(c, meta).FontSize(11).TextColor(p.MutedFg).MaxLines(1).Ellipsis("…")
		})
		if m.QuotaRemainingPercent != nil {
			pct := *m.QuotaRemainingPercent
			ui.Text(c, fmt.Sprintf("%.0f%%", pct)).FontSize(11).FontWeight(600).TextColor(quotaBarColor(pct, p)).NoWrap()
		}
		if selected {
			ui.Box(c).Size(14, 14).Draw(func(pt *ui.Painter, r ui.Rect) { drawIconCheck(pt, r, p.Green) })
		}
	})
}

// viewProviderModelSheetOverlay renders the independent Magpie-style Model Management Sheet.
func (a *App) viewProviderModelSheetOverlay(c *ui.Context, p Palette) {
	if !a.modelSheetOpen {
		return
	}
	provName := a.modelSheetProviderID
	for _, prov := range a.modelCatalog.Providers {
		if prov.ID == a.modelSheetProviderID {
			provName = prov.Name
			break
		}
	}
	ui.Box(c.Key("model-sheet-backdrop")).Absolute().Fill().Background(ui.RGBA(0, 0, 0, 0.42)).Center().Children(func() {
		ui.Column(c.Key("model-sheet-card")).Width(560).MaxHeight(560).Padding(18).Radius(16).Background(p.Card).Border(1, p.Border).Shadow(0, 20, 42, -8, p.CardShadow).Gap(12).Children(func() {
			// Sheet header
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
				ui.Column(c).Grow(1).Gap(2).Children(func() {
					ui.Text(c, provName+" · 模型管理").FontSize(15).FontWeight(600).TextColor(p.Foreground)
					enabledCnt := 0
					for _, on := range a.modelSheetSelected {
						if on {
							enabledCnt++
						}
					}
					ui.Text(c, fmt.Sprintf("候选 %d 个 · 已勾选启用 %d 个", len(a.modelSheetItems), enabledCnt)).FontSize(11.5).TextColor(p.MutedFg)
				})
				if pillActionButton(c, "ms-fetch", "拉取远端", false, p, nil).Clicked() {
					pid := a.modelSheetProviderID
					go func() {
						ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
						defer cancel()
						if list, err := a.client.FetchProviderModels(ctx, pid); err == nil {
							a.runOnUI(func() {
								a.modelSheetItems = list
								a.setToast(fmt.Sprintf("已拉取 %d 个远端模型", len(list)))
							})
						} else {
							a.runOnUI(func() { a.setToast("拉取失败：" + err.Error()) })
						}
					}()
				}
				if solidPillButton(c, "ms-done", "完成", true, false, p).Clicked() {
					pid := a.modelSheetProviderID
					var enabled []string
					for id, on := range a.modelSheetSelected {
						if on {
							enabled = append(enabled, id)
						}
					}
					a.modelSheetOpen = false
					go func() {
						ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
						defer cancel()
						_, _ = a.client.UpdateProviderEnabledModels(ctx, pid, enabled, nil)
						if cat, err := a.client.GetModelCatalog(ctx); err == nil {
							a.runOnUI(func() {
								a.modelCatalog = cat
								a.setToast("已保存启用模型列表")
							})
						}
					}()
				}
			})

			// Search + manual add
			ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
				ui.TextInput(c.Key("ms-search"), &a.modelSheetSearch).Grow(1).Placeholder("筛选模型 ID 或名称…")
				if pillActionButton(c, "ms-selall", "全选", false, p, nil).Clicked() {
					for _, item := range a.modelSheetItems {
						a.modelSheetSelected[item.ModelID] = true
					}
				}
				if pillActionButton(c, "ms-clear", "清空", false, p, nil).Clicked() {
					a.modelSheetSelected = map[string]bool{}
				}
			})

			ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
				ui.TextInput(c.Key("ms-custom"), &a.modelSheetCustomID).Grow(1).Placeholder("手动输入未列出的自定义模型 ID…")
				if pillActionButton(c, "ms-add-custom", "+ 添加", false, p, nil).Clicked() {
					id := strings.TrimSpace(a.modelSheetCustomID)
					if id != "" {
						a.modelSheetSelected[id] = true
						a.modelSheetItems = append([]hostclient.ModelCatalogEntry{{
							Ref:           a.modelSheetProviderID + "/" + id,
							ProviderID:    a.modelSheetProviderID,
							ModelID:       id,
							DisplayName:   id,
							Enabled:       true,
							ContextWindow: 128000,
							Modalities:    []string{"text"},
						}}, a.modelSheetItems...)
						a.modelSheetCustomID = ""
					}
				}
			})

			// Scrollable model list with inline capability override panel
			ui.Scroll(c.Key("ms-list")).FillWidth().MaxHeight(330).Children(func() {
				ui.Column(c).FillWidth().Gap(6).Children(func() {
					for _, item := range a.modelSheetItems {
						if !matchesModelFilter(item, a.modelSheetSearch, a.modelSheetFilter) {
							continue
						}
						checked := a.modelSheetSelected[item.ModelID]
						expanded := a.modelSheetExpandedID == item.ModelID
						mID := item.ModelID
						ui.Column(c.Key("msr-"+mID)).FillWidth().Padding(10).Radius(10).Background(p.RecessedWell).Border(1, p.Hairline).Gap(8).Children(func() {
							ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
								chk := ui.Box(c.Key("mschk-"+mID)).Size(18, 18).Radius(5).Center().Cursor(ui.CursorPointer)
								if checked {
									chk.Background(p.Primary).Border(1, p.Primary)
								} else {
									chk.Background(p.Card).Border(1, p.Border)
								}
								if chk.Clicked() {
									a.modelSheetSelected[mID] = !checked
								}
								if checked {
									chk.Draw(func(pt *ui.Painter, r ui.Rect) { drawIconCheck(pt, r, p.PrimaryFg) })
								}
								ui.Text(c, item.ModelID).FontSize(12.5).FontWeight(600).TextColor(p.Foreground).Grow(1).MaxLines(1).Ellipsis("…")
								if item.ContextWindow > 0 {
									statusTag(c, formatContextWindowShort(item.ContextWindow), p.SecondaryFg, p.Secondary)
								}
								if item.Delisted {
									statusTag(c, "已下架", p.Amber, p.AmberSoft)
								}
								if pillActionButton(c, "msov-"+mID, "覆写", expanded, p, nil).Clicked() {
									if expanded {
										a.modelSheetExpandedID = ""
									} else {
										a.modelSheetExpandedID = mID
										a.overrideCtxInput = strconv.Itoa(item.ContextWindow)
										a.overrideOutInput = strconv.Itoa(item.MaxOutputTokens)
									}
								}
							})
							if expanded {
								ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
									ui.Text(c, "上下文").FontSize(11).TextColor(p.MutedFg)
									ui.TextInput(c.Key("ov-ctx-"+mID), &a.overrideCtxInput).Width(100)
									ui.Text(c, "最大输出").FontSize(11).TextColor(p.MutedFg)
									ui.TextInput(c.Key("ov-out-"+mID), &a.overrideOutInput).Width(90)
									ui.Spacer(c)
									if solidPillButton(c, "ov-save-"+mID, "保存覆写", true, false, p).Clicked() {
										ctxN, _ := strconv.Atoi(strings.TrimSpace(a.overrideCtxInput))
										outN, _ := strconv.Atoi(strings.TrimSpace(a.overrideOutInput))
										ov := hostclient.ModelCapabilityOverride{ProviderID: a.modelSheetProviderID, ModelID: mID}
										if ctxN > 0 {
											ov.ContextWindow = &ctxN
										}
										if outN > 0 {
											ov.MaxOutputTokens = &outN
										}
										go func() {
											ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
											defer cancel()
											_ = a.client.UpsertModelOverride(ctx, ov)
											a.runOnUI(func() {
												a.modelSheetExpandedID = ""
												a.setToast("已保存单模型能力覆写")
											})
										}()
									}
								})
							}
						})
					}
				})
			})
		})
	})
}

// viewProviderEditorOverlay renders the Add/Edit custom provider drawer (DPAPI os-vault / env / loopback-none).
func (a *App) viewProviderEditorOverlay(c *ui.Context, p Palette) {
	if !a.providerEditorOpen {
		return
	}
	ui.Box(c.Key("prov-ed-backdrop")).Absolute().Fill().Background(ui.RGBA(0, 0, 0, 0.42)).Center().Children(func() {
		ui.Column(c.Key("prov-ed-card")).Width(480).Padding(18).Radius(16).Background(p.Card).Border(1, p.Border).Shadow(0, 20, 42, -8, p.CardShadow).Gap(12).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
				ui.Text(c, "添加 / 编辑自定义渠道").FontSize(15).FontWeight(600).TextColor(p.Foreground)
				ui.Spacer(c)
				if pillActionButton(c, "pe-cancel", "取消", false, p, nil).Clicked() {
					a.providerEditorOpen = false
				}
			})
			ui.Row(c).FillWidth().Gap(6).Children(func() {
				protos := []struct{ id, label string }{
					{"openai-responses", "Responses"},
					{"anthropic-messages", "Anthropic"},
					{"openai-chat", "OpenAI Chat"},
					{"google-gemini", "Gemini"},
				}
				for _, pr := range protos {
					if pillActionButton(c, "pe-p-"+pr.id, pr.label, a.provEditProtocol == pr.id, p, nil).Clicked() {
						a.provEditProtocol = pr.id
					}
				}
			})
			ui.TextInput(c.Key("pe-name"), &a.provEditName).FillWidth().Placeholder("渠道名称（如 XYU Responses 中继）")
			ui.TextInput(c.Key("pe-url"), &a.provEditBaseURL).FillWidth().Placeholder("接口地址 Base URL（如 https://api.example.com/v1）")
			ui.Row(c).FillWidth().Gap(6).Children(func() {
				auths := []struct{ id, label string }{
					{"os-vault", "本机安全保险箱"},
					{"env", "环境变量名"},
					{"loopback-none", "回环免密"},
				}
				for _, au := range auths {
					if pillActionButton(c, "pe-a-"+au.id, au.label, a.provEditAuthMode == au.id, p, nil).Clicked() {
						a.provEditAuthMode = au.id
					}
				}
			})
			if a.provEditAuthMode == "os-vault" {
				ui.TextInput(c.Key("pe-key"), &a.provEditRawKey).FillWidth().Placeholder("输入 API Key（加密写入本机保险箱，绝不明文回显）")
			} else if a.provEditAuthMode == "env" {
				ui.TextInput(c.Key("pe-env"), &a.provEditEnvVar).FillWidth().Placeholder("环境变量名（如 OPENAI_API_KEY）")
			}
			ui.Row(c).FillWidth().Justify(ui.End).Gap(8).Children(func() {
				if solidPillButton(c, "pe-save", "保存渠道", true, false, p).Clicked() {
					payload := map[string]any{
						"id":       a.provEditID,
						"name":     strings.TrimSpace(a.provEditName),
						"protocol": a.provEditProtocol,
						"baseUrl":  strings.TrimSpace(a.provEditBaseURL),
						"authMode": a.provEditAuthMode,
						"enabled":  true,
					}
					if a.provEditAuthMode == "os-vault" && strings.TrimSpace(a.provEditRawKey) != "" {
						payload["rawApiKey"] = strings.TrimSpace(a.provEditRawKey)
					}
					if a.provEditAuthMode == "env" {
						payload["apiKeyEnvVar"] = strings.TrimSpace(a.provEditEnvVar)
					}
					a.provEditRawKey = ""
					a.providerEditorOpen = false
					go func() {
						ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
						defer cancel()
						if _, err := a.client.UpsertModelProvider(ctx, payload); err != nil {
							a.runOnUI(func() { a.setToast("保存渠道失败：" + err.Error()) })
							return
						}
						if cat, err := a.client.GetModelCatalog(ctx); err == nil {
							a.runOnUI(func() {
								a.modelCatalog = cat
								a.setToast("渠道已保存")
							})
						}
					}()
				}
			})
		})
	})
}

func matchesModelFilter(m hostclient.ModelCatalogEntry, search, filter string) bool {
	if filter == "group" && !m.IsGroup {
		return false
	}
	if filter == "reasoning" && !m.Reasoning {
		return false
	}
	if filter == "vision" && !hasModality(m.Modalities, "image") {
		return false
	}
	q := strings.TrimSpace(strings.ToLower(search))
	if q == "" {
		return true
	}
	return strings.Contains(strings.ToLower(m.Ref), q) ||
		strings.Contains(strings.ToLower(m.DisplayName), q) ||
		strings.Contains(strings.ToLower(m.ProviderName), q)
}

func hasModality(list []string, target string) bool {
	for _, s := range list {
		if strings.EqualFold(s, target) {
			return true
		}
	}
	return false
}

func formatContextWindowShort(tokens int) string {
	if tokens >= 1_000_000 {
		return fmt.Sprintf("%.0fM", float64(tokens)/1_000_000.0)
	}
	if tokens >= 1000 {
		return fmt.Sprintf("%dK", tokens/1000)
	}
	return fmt.Sprintf("%d", tokens)
}
