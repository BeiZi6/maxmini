package app

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
)

func (a *App) setDynamicModules(mods []hostclient.DynamicModuleSchema) {
	a.dynamicModules = mods
	for _, m := range mods {
		if a.dynamicStrVals[m.ID] == nil {
			a.dynamicStrVals[m.ID] = map[string]string{}
		}
		if a.dynamicBoolVals[m.ID] == nil {
			a.dynamicBoolVals[m.ID] = map[string]bool{}
		}
		for _, f := range m.Fields {
			val, exists := m.Values[f.Key]
			if !exists {
				val = f.DefaultValue
			}
			if f.Type == "boolean" {
				b, _ := val.(bool)
				a.dynamicBoolVals[m.ID][f.Key] = b
			} else if val != nil {
				a.dynamicStrVals[m.ID][f.Key] = fmt.Sprint(val)
			}
		}
	}
}

func (a *App) copyAgentConfigPrompt(svc ui.Services) {
	promptText := a.setupPrompt.PromptText
	if promptText == "" {
		promptText = "请在本机运行 `npx maxmini doctor --json` 与 `npx maxmini config auto --json` 自动完成 Sunny 宿主机配置（优先只读接入本机 Magpie 路由与本地 MCP 搜索），严禁触碰 ~/.minimax 或输出明文密钥。"
	}
	svc.WriteClipboard(promptText)
	a.setToast("已复制配置指令，贴给电脑端 Agent 即可自动配好")
}

// viewUtilityAndModules renders the Magpie-faithful 「模型与渠道」 primary Settings page
// plus the 3-mode Appearance selector (跟随系统 / 浅色 / 深色).
func (a *App) viewUtilityAndModules(c *ui.Context, p Palette) {
	svc := c.Services()
	ui.Scroll(c.Key("settings-models-scroll")).Fill().Children(func() {
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(18, 20, 28, 20).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(820).Gap(14).Children(func() {
				// Header row: single-line title + compact actions (zero wrapping at 944px)
				ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
					ui.Text(c, "模型与渠道").FontSize(18).Bold().TextColor(p.Foreground).NoWrap()
					ui.Spacer(c)
					if pillActionButton(c, "btn-copy-agent-cfg", "复制 Agent 自动配置指令", false, p, drawIconCopy).Clicked() {
						a.copyAgentConfigPrompt(svc)
					}
					probeLabel := "探测 Magpie"
					if a.magpieProbing {
						probeLabel = "探测中…"
					}
					if solidPillButton(c, "btn-probe-magpie", probeLabel, true, a.magpieProbing, p).Clicked() {
						a.syncMagpieCatalogAsync()
					}
				})

				// Card 0: Compact 3-mode Appearance selector (跟随系统 / 浅色 / 深色)
				ui.Row(c).FillWidth().PaddingX(16).PaddingY(11).Radius(14).Background(p.Card).Border(1, p.CardEdge).AlignItems(ui.Center).Gap(10).Children(func() {
					ui.Text(c, "界面外观").FontSize(13).FontWeight(600).TextColor(p.Foreground)
					ui.Spacer(c)
					ui.Row(c).Padding(3).Radius(9).Background(p.RecessedWell).Border(1, p.Border).Gap(2).Children(func() {
						modes := []struct {
							id    string
							label string
						}{
							{"system", "跟随系统"},
							{"light", "明"},
							{"dark", "暗"},
						}
						cur := a.AppearanceMode()
						for _, m := range modes {
							if pillActionButton(c, "app-mode-"+m.id, m.label, cur == m.id, p, nil).Clicked() {
								a.SetAppearanceMode(m.id)
							}
						}
					})
				})

				// Card 1: 4-Role Model Assignment Matrix (2x2)
				ui.Column(c).FillWidth().Padding(16).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(12).Children(func() {
					ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
						ui.Text(c, "角色模型指派").FontSize(14).FontWeight(600).TextColor(p.Foreground)
						ui.Spacer(c)
						statusTag(c, "主对话默认思考: 自动 (Auto)", p.SecondaryFg, p.RecessedWell)
					})

					primaryRef := a.modelCatalog.RoleBindings.Primary
					if primaryRef == "" {
						primaryRef = a.runtimeCfg.Model
					}
					subtaskRef := a.modelCatalog.RoleBindings.Subtask
					if subtaskRef == "" {
						subtaskRef = primaryRef
					}
					utilityRef := a.modelCatalog.RoleBindings.Utility
					if utilityRef == "" {
						utilityRef = a.utilityCfg.Model
					}
					decisionRef := a.modelCatalog.RoleBindings.Decision
					if decisionRef == "" {
						decisionRef = a.decisionCfg.Model
					}

					ui.Row(c).FillWidth().Gap(10).Children(func() {
						a.viewRoleBindingTile(c, p, "primary", "主对话模型", primaryRef, "对话主力")
						a.viewRoleBindingTile(c, p, "subtask", "子任务默认模型", subtaskRef, "后台子代理")
					})
					ui.Row(c).FillWidth().Gap(10).Children(func() {
						a.viewRoleBindingTile(c, p, "utility", "轻量工具模型", utilityRef, "宿主机托管")
						a.viewRoleBindingTile(c, p, "decision", "自动思考决策模型", decisionRef, "亚秒判档")
					})
				})

				// Card 2: Service Providers & Local Magpie Gateway
				ui.Column(c).FillWidth().Padding(16).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(10).Children(func() {
					ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
						ui.Text(c, "服务商与渠道").FontSize(14).FontWeight(600).TextColor(p.Foreground)
						ui.Spacer(c)
						if pillActionButton(c, "btn-add-provider", "+ 添加渠道", false, p, nil).Clicked() {
							a.provEditID = ""
							a.provEditName = ""
							a.provEditProtocol = "openai-responses"
							a.provEditBaseURL = ""
							a.provEditAuthMode = "os-vault"
							a.provEditRawKey = ""
							a.provEditEnvVar = ""
							a.providerEditorOpen = true
						}
					})

					providers := a.modelCatalog.Providers
					if len(providers) == 0 {
						providers = []hostclient.ModelProviderRecord{{
							ID:                   "magpie-local",
							Name:                 "本机 Magpie 网关",
							Protocol:             "openai-chat",
							BaseURL:              a.magpieStatus.Endpoint,
							AuthMode:             "magpie-bridge",
							CredentialConfigured: a.magpieStatus.Online,
							Enabled:              true,
							Builtin:              true,
							PickedFromCount:      a.magpieStatus.ModelCount,
						}}
					}

					for _, prov := range providers {
						a.viewProviderRowCard(c, p, prov)
					}
				})

				// Card 3: Smart Routing Groups (group/*) & 429 Failover
				ui.Column(c).FillWidth().Padding(16).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(10).Children(func() {
					ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
						ui.Text(c, "智能路由组与 429 自动回退链").FontSize(14).FontWeight(600).TextColor(p.Foreground)
						ui.Spacer(c)
						statusTag(c, fmt.Sprintf("%d 组", len(a.modelCatalog.Groups)), p.SecondaryFg, p.RecessedWell)
					})
					if len(a.modelCatalog.Groups) == 0 {
						ui.Text(c, "暂未同步到路由组，点击上方「探测本机 Magpie」自动同步 group/* 智能线路。").FontSize(12).TextColor(p.MutedFg)
					} else {
						for _, grp := range a.modelCatalog.Groups {
							ui.Row(c.Key("grp-"+grp.ID)).FillWidth().PaddingX(12).PaddingY(10).Radius(11).Background(p.RecessedWell).Border(1, p.Hairline).AlignItems(ui.Center).Gap(8).Children(func() {
								ui.Column(c).Grow(1).MinWidth(0).Gap(3).Children(func() {
									ui.Row(c).AlignItems(ui.Center).Gap(6).Children(func() {
										ui.Text(c, grp.Ref).FontSize(12.5).FontWeight(600).TextColor(p.Foreground)
										srcLbl := "Sunny 自建"
										if grp.Source == "magpie" {
											srcLbl = "Magpie 同步"
										}
										statusTag(c, srcLbl, p.SecondaryFg, p.Secondary)
									})
									chain := strings.Join(grp.Members, " → ")
									if chain == "" {
										chain = "由本机 Magpie 网关动态路由与 429 自动回退"
									}
									ui.Text(c, chain).FontSize(11).TextColor(p.MutedFg).MaxLines(1).Ellipsis("…")
								})
								if pillActionButton(c, "grp-use-"+grp.ID, "设为主模型", a.modelCatalog.RoleBindings.Primary == grp.Ref, p, nil).Clicked() {
									a.modelPickerTarget = "primary"
									a.applySelectedModelForTarget(grp.Ref)
								}
							})
						}
					}
				})
			})
		})
	})
}

func (a *App) viewRoleBindingTile(c *ui.Context, p Palette, roleKey, title, modelRef, badge string) {
	entry := a.findCatalogModel(modelRef)
	tile := ui.Column(c.Key("role-tile-"+roleKey)).Grow(1).MinWidth(0).Padding(12).Radius(12).Background(p.RecessedWell).Border(1, p.Hairline).Gap(6).Cursor(ui.CursorPointer)
	if tile.Hovered() {
		tile.Background(p.HoverFill).Border(1, p.Border)
	}
	if tile.Clicked() {
		a.modelPickerTarget = roleKey
		a.modelPickerFilter = "all"
		a.modelPickerSearch = ""
		a.modelPickerOpen = true
	}
	tile.Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(6).Children(func() {
			ui.Text(c, title).FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
			ui.Spacer(c)
			if entry != nil && entry.QuotaRemainingPercent != nil {
				pct := *entry.QuotaRemainingPercent
				statusTag(c, fmt.Sprintf("余量 %.0f%%", pct), quotaBarColor(pct, p), p.Card)
			} else {
				statusTag(c, badge, p.MutedFg, p.Card)
			}
		})
		dsp := modelRef
		if dsp == "" {
			dsp = "未指派 · 点击选择"
		}
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(6).Children(func() {
			ui.Text(c, dsp).FontSize(13).FontWeight(600).TextColor(p.Foreground).MaxLines(1).Ellipsis("…").Grow(1).MinWidth(0)
			ui.Text(c, "▾").FontSize(11).TextColor(p.MutedFg)
		})
		if entry != nil {
			var tags []string
			if entry.IsGroup {
				tags = append(tags, "路由组")
			}
			if entry.ContextWindow > 0 {
				tags = append(tags, formatContextWindowShort(entry.ContextWindow))
			}
			if hasModality(entry.Modalities, "image") {
				tags = append(tags, "视觉")
			}
			if entry.Reasoning {
				tags = append(tags, "思考")
			}
			if len(tags) > 0 {
				ui.Text(c, strings.Join(tags, " · ")).FontSize(11).TextColor(p.MutedFg)
			}
		}
	})
}

func (a *App) viewProviderRowCard(c *ui.Context, p Palette, prov hostclient.ModelProviderRecord) {
	pid := prov.ID
	ui.Column(c.Key("prov-card-"+pid)).FillWidth().Padding(12).Radius(12).Background(p.RecessedWell).Border(1, p.Hairline).Gap(8).Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(7).Children(func() {
			dotCol := p.MutedFg
			if prov.Enabled && prov.CredentialConfigured {
				dotCol = p.Green
			}
			ui.Box(c).Size(7, 7).Radius(3.5).Background(dotCol).Shrink(0)
			ui.Text(c, prov.Name).FontSize(13).FontWeight(600).TextColor(p.Foreground).NoWrap()
			if prov.Builtin {
				if prov.CredentialConfigured {
					statusTag(c, "在线 · 127.0.0.1:3425", p.Green, p.GreenSoft)
				} else {
					statusTag(c, "离线", p.Amber, p.AmberSoft)
				}
			} else {
				statusTag(c, prov.Protocol, p.SecondaryFg, p.Secondary)
				if prov.MaskedTail != "" {
					statusTag(c, "凭据 "+prov.MaskedTail, p.Green, p.GreenSoft)
				}
			}
			ui.Spacer(c)
			if prov.LastLatencyMs != nil {
				ui.Text(c, fmt.Sprintf("%d ms", *prov.LastLatencyMs)).FontSize(11).TextColor(p.MutedFg).NoWrap()
			}
		})
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(6).Children(func() {
			sub := fmt.Sprintf("已启用 %d / %d 个模型", len(prov.EnabledModels), prov.PickedFromCount)
			if prov.Builtin {
				sub = fmt.Sprintf("自动同步 %d 个模型 · %d 路由组", prov.PickedFromCount, len(a.modelCatalog.Groups))
			}
			ui.Text(c, sub).FontSize(11.5).TextColor(p.MutedFg).MaxLines(1).Ellipsis("…").Grow(1).MinWidth(0)
			if pillActionButton(c, "prov-models-"+pid, fmt.Sprintf("管理模型 (%d)", maxInt(len(prov.EnabledModels), prov.PickedFromCount)), false, p, nil).Clicked() {
				a.openProviderModelSheet(pid)
			}
			if pillActionButton(c, "prov-test-"+pid, "测速", false, p, nil).Clicked() {
				go func() {
					ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
					defer cancel()
					lat, ok, errMsg, err := a.client.TestProviderConnectivity(ctx, pid)
					a.runOnUI(func() {
						if err != nil || !ok {
							a.setToast("测速失败：" + errMsg)
						} else {
							a.setToast(fmt.Sprintf("%s 连通正常（%d ms）", prov.Name, lat))
						}
					})
				}()
			}
			if !prov.Builtin {
				if pillActionButton(c, "prov-edit-"+pid, "编辑", false, p, nil).Clicked() {
					a.provEditID = prov.ID
					a.provEditName = prov.Name
					a.provEditProtocol = prov.Protocol
					a.provEditBaseURL = prov.BaseURL
					a.provEditAuthMode = prov.AuthMode
					a.provEditEnvVar = prov.APIKeyEnvVar
					a.provEditRawKey = ""
					a.providerEditorOpen = true
				}
			}
		})
	})
}

// viewAssistCapabilities renders the clean 10-toggle 「辅助能力」 sub-tab.
func (a *App) viewAssistCapabilities(c *ui.Context, p Palette) {
	ui.Scroll(c.Key("settings-assist-scroll")).Fill().Children(func() {
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(22, 28, 32, 28).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(760).Gap(16).Children(func() {
				ui.Text(c, "辅助能力").FontSize(19).Bold().TextColor(p.Foreground)
				ui.Column(c).FillWidth().Padding(16).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(10).Children(func() {
					flags := []struct {
						key   string
						label string
						val   *bool
					}{
						{"f-title", "自动对话标题", &a.utilityCfg.Features.AutoTitle},
						{"f-opt", "提示词润色", &a.utilityCfg.Features.PromptOptimize},
						{"f-gen", "提示词生成", &a.utilityCfg.Features.PromptGenerate},
						{"f-sug", "快捷追问建议", &a.utilityCfg.Features.Suggestions},
						{"f-sum", "对话摘要", &a.utilityCfg.Features.Summarize},
						{"f-dic", "语音文本润色", &a.utilityCfg.Features.DictationPolish},
						{"f-tra", "宿主机翻译回退", &a.utilityCfg.Features.Translate},
						{"f-tgs", "工具调用聚合摘要", &a.utilityCfg.Features.ToolGroupSummary},
						{"f-git", "Git 提交说明生成", &a.utilityCfg.Features.GitCommit},
						{"f-ext", "记忆与风险提取", &a.utilityCfg.Features.SlugAndExtract},
					}
					for i := 0; i < len(flags); i += 2 {
						f1 := flags[i]
						ui.Row(c).FillWidth().Gap(10).Children(func() {
							a.viewAssistToggleRow(c, p, f1.key, f1.label, f1.val)
							if i+1 < len(flags) {
								f2 := flags[i+1]
								a.viewAssistToggleRow(c, p, f2.key, f2.label, f2.val)
							} else {
								ui.Box(c).Grow(1)
							}
						})
					}
				})
			})
		})
	})
}

func (a *App) viewAssistToggleRow(c *ui.Context, p Palette, key, label string, val *bool) {
	ui.Row(c.Key(key)).Grow(1).PaddingX(12).PaddingY(9).Radius(10).Background(p.RecessedWell).Border(1, p.Hairline).AlignItems(ui.Center).Children(func() {
		ui.Text(c, label).FontSize(12.5).TextColor(p.Foreground)
		ui.Spacer(c)
		prev := *val
		ui.Switch(c.Key(key+"-sw"), val)
		if *val != prev {
			cfg := a.utilityCfg
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				_, _ = a.client.SaveUtilityConfig(ctx, cfg)
			}()
		}
	})
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
