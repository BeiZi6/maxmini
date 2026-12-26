package app

import (
	"context"
	"fmt"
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

func (a *App) viewUtilityAndModules(c *ui.Context, p Palette) {
	svc := c.Services()
	ui.Scroll(c.Key("settings-scroll")).Fill().Children(func() {
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(24, 28, 32, 28).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(740).Gap(16).Children(func() {
				ui.Text(c, "设置").FontSize(20).Bold().TextColor(p.Foreground)

				// 卡片 1：本机 Magpie 与模型托管（极简无废话）
				ui.Column(c).FillWidth().Padding(18).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(14).Children(func() {
					ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(10).Children(func() {
						ui.Text(c, "本机 Magpie 与模型托管").FontSize(14).FontWeight(600).TextColor(p.Foreground)
						ui.Spacer(c)
						if a.magpieStatus.Online {
							label := "已自动接入"
							if a.magpieStatus.Endpoint != "" {
								label = "已自动接入 · " + a.magpieStatus.Endpoint
							}
							statusTag(c, label, p.Green, p.GreenSoft)
						} else {
							statusTag(c, "未检测到本机 Magpie", p.MutedFg, p.Secondary)
						}
					})

					ui.Box(c).FillWidth().Height(1).Background(p.Hairline)

					// 紧凑三行当前托管路由摘要
					primaryModel := fallbackStr(a.runtimeCfg.Model, "未绑定")
					utilityModel := fallbackStr(a.utilityCfg.Model, "未绑定")
					decisionModel := fallbackStr(a.decisionCfg.Model, "本地启发式")
					ui.Column(c).FillWidth().Padding(10, 12).Radius(10).Background(p.RecessedWell).Border(1, p.Hairline).Gap(6).Children(func() {
						rows := []struct {
							k string
							v string
						}{
							{"主模型", primaryModel},
							{"工具模型", utilityModel},
							{"自动思考决策", decisionModel},
						}
						for _, row := range rows {
							ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
								ui.Text(c, row.k).FontSize(12).TextColor(p.MutedFg).Width(104)
								ui.Text(c, row.v).FontSize(12).FontWeight(500).TextColor(p.Foreground).MaxLines(1).Ellipsis("…").Grow(1)
							})
						}
					})

					// 操作行：重新探测 Magpie + 一键交给本机 Agent 自动配置 + 折叠手动覆盖
					ui.Row(c).FillWidth().Wrap().AlignItems(ui.Center).Gap(8).Children(func() {
						probeLabel := "重新探测 Magpie"
						if a.magpieProbing {
							probeLabel = "探测中…"
						}
						if solidPillButton(c, "magpie-probe-btn", probeLabel, true, a.magpieProbing, p).Clicked() && !a.magpieProbing {
							a.probeMagpieAsync(true, true)
						}
						if solidPillButton(c, "copy-agent-cfg-btn", "复制 Agent 自动配置指令", false, false, p).Clicked() {
							a.copyAgentConfigPrompt(svc)
						}
						ui.Spacer(c)
						advLabel := "高级手动覆盖"
						if a.showManualModelOverride {
							advLabel = "收起手动覆盖"
						}
						if pillActionButton(c, "toggle-adv-override", advLabel, a.showManualModelOverride, p, nil).Clicked() {
							a.showManualModelOverride = !a.showManualModelOverride
						}
					})

					// 默认折叠的高级手动覆盖表单
					if a.showManualModelOverride {
						ui.Box(c).FillWidth().Height(1).Background(p.Hairline)
						ui.Row(c).FillWidth().Gap(12).Children(func() {
							ui.Column(c).Grow(1).Gap(5).Children(func() {
								ui.Text(c, "Provider").FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
								ui.TextInput(c.Key("utl-provider"), &a.utilityCfg.Provider).FillWidth().Placeholder("openai-compatible")
							})
							ui.Column(c).Grow(1).Gap(5).Children(func() {
								ui.Text(c, "工具模型 ID").FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
								ui.TextInput(c.Key("utl-model"), &a.utilityCfg.Model).FillWidth().Placeholder("留空由 Magpie 自动托管")
							})
						})
						ui.Column(c).FillWidth().Gap(5).Children(func() {
							ui.Text(c, "Base URL").FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
							ui.TextInput(c.Key("utl-baseurl"), &a.utilityCfg.BaseURL).FillWidth().Placeholder("http://127.0.0.1:3425/v1")
						})
					}
				})

				// 卡片 2：辅助能力开关（紧凑双列纯中文）
				ui.Column(c).FillWidth().Padding(18).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(14).Children(func() {
					ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
						ui.Text(c, "辅助能力").FontSize(14).FontWeight(600).TextColor(p.Foreground)
						ui.Spacer(c)
						iosSwitch(c, "utl-enabled", &a.utilityCfg.Enabled, p)
					})

					leftToggles := []struct {
						key   string
						label string
						ptr   *bool
					}{
						{"f-title", "自动生成会话标题", &a.utilityCfg.Features.AutoTitle},
						{"f-opt", "提示词润色", &a.utilityCfg.Features.PromptOptimize},
						{"f-gen", "提示词生成", &a.utilityCfg.Features.PromptGenerate},
						{"f-sug", "快捷追问建议", &a.utilityCfg.Features.Suggestions},
						{"f-sum", "会话摘要", &a.utilityCfg.Features.Summarize},
					}
					rightToggles := []struct {
						key   string
						label string
						ptr   *bool
					}{
						{"f-dic", "语音转写润色", &a.utilityCfg.Features.DictationPolish},
						{"f-tr", "即时翻译", &a.utilityCfg.Features.Translate},
						{"f-tool", "工具调用摘要", &a.utilityCfg.Features.ToolGroupSummary},
						{"f-git", "提交信息生成", &a.utilityCfg.Features.GitCommit},
						{"f-slug", "记忆与标签提取", &a.utilityCfg.Features.SlugAndExtract},
					}
					ui.Row(c).FillWidth().Gap(14).Children(func() {
						ui.Column(c).Grow(1).Padding(6).Radius(12).Background(p.RecessedWell).Border(1, p.Hairline).Gap(2).Children(func() {
							for _, item := range leftToggles {
								iosSwitchRow(c, item.key, item.label, item.ptr, p)
							}
						})
						ui.Column(c).Grow(1).Padding(6).Radius(12).Background(p.RecessedWell).Border(1, p.Hairline).Gap(2).Children(func() {
							for _, item := range rightToggles {
								iosSwitchRow(c, item.key, item.label, item.ptr, p)
							}
						})
					})

					ui.Row(c).FillWidth().Justify(ui.End).Children(func() {
						if solidPillButton(c, "utl-save", "保存设置", true, false, p).Clicked() {
							cfgCopy := a.utilityCfg
							go func() {
								ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
								defer cancel()
								saved, err := a.client.SaveUtilityConfig(ctx, cfgCopy)
								a.runOnUI(func() {
									if err != nil {
										a.setToast("保存失败：" + err.Error())
										return
									}
									a.utilityCfg = saved
									a.setToast("设置已保存并同步宿主机")
								})
							}()
						}
					})
				})
			})
		})
	})
}
