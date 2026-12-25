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

func (a *App) viewUtilityAndModules(c *ui.Context, p Palette) {
	ui.Scroll(c).Fill().Children(func() {
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(24, 28, 32, 28).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(740).Gap(18).Children(func() {
				ui.Column(c).Gap(4).Children(func() {
					ui.Text(c, "Tools & Dynamic Modules").FontSize(20).Bold().TextColor(p.Foreground)
					ui.Text(c, "Configure the dedicated lightweight utility model and server-pushed dynamic host capabilities.").FontSize(13).TextColor(p.MutedFg)
				})

				// Section 1: 10 Utility Models Card
				ui.Column(c).FillWidth().Padding(18).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(14).Children(func() {
					ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
						ui.Column(c).Grow(1).Gap(2).Children(func() {
							ui.Text(c, "Utility & Helper Model (10 Capabilities)").FontSize(14).FontWeight(600).TextColor(p.Foreground)
							ui.Text(c, "Fast sidecar model for auto-titles, prompt optimization, summaries, translation, and extraction.").FontSize(12).TextColor(p.MutedFg)
						})
						iosSwitch(c, "utl-enabled", &a.utilityCfg.Enabled, p)
					})

					ui.Box(c).FillWidth().Height(1).Background(p.Hairline)

					ui.Row(c).FillWidth().Gap(12).Children(func() {
						ui.Column(c).Grow(1).Gap(5).Children(func() {
							ui.Text(c, "Provider").FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
							ui.TextInput(c.Key("utl-provider"), &a.utilityCfg.Provider).FillWidth().Placeholder("openai-compatible")
						})
						ui.Column(c).Grow(1).Gap(5).Children(func() {
							ui.Text(c, "Model").FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
							ui.TextInput(c.Key("utl-model"), &a.utilityCfg.Model).FillWidth().Placeholder("MiniMax-Text-01")
						})
					})
					ui.Column(c).FillWidth().Gap(5).Children(func() {
						ui.Text(c, "Base URL").FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
						ui.TextInput(c.Key("utl-baseurl"), &a.utilityCfg.BaseURL).FillWidth().Placeholder("https://api.openai.com/v1")
					})

					ui.Box(c).FillWidth().Height(1).Background(p.Hairline)

					// Two-column compact toggle matrix for all 10 capabilities
					leftToggles := []struct {
						key, label string
						ptr        *bool
					}{
						{"f-title", "Auto Title Generation", &a.utilityCfg.Features.AutoTitle},
						{"f-popt", "Prompt Optimizer", &a.utilityCfg.Features.PromptOptimize},
						{"f-pgen", "Prompt Generator", &a.utilityCfg.Features.PromptGenerate},
						{"f-sugg", "Smart Follow-up Suggestions", &a.utilityCfg.Features.Suggestions},
						{"f-sum", "Conversation Summarizer", &a.utilityCfg.Features.Summarize},
					}
					rightToggles := []struct {
						key, label string
						ptr        *bool
					}{
						{"f-dict", "Dictation Polish", &a.utilityCfg.Features.DictationPolish},
						{"f-tr", "Instant Translation", &a.utilityCfg.Features.Translate},
						{"f-tool", "Tool-Group Summary", &a.utilityCfg.Features.ToolGroupSummary},
						{"f-git", "Git Commit Message", &a.utilityCfg.Features.GitCommit},
						{"f-slug", "Slug & Memory Extraction", &a.utilityCfg.Features.SlugAndExtract},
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
						if solidPillButton(c, "utl-save", "Save Utility Config", true, false, p).Clicked() {
							cfgCopy := a.utilityCfg
							go func() {
								ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
								defer cancel()
								saved, err := a.client.SaveUtilityConfig(ctx, cfgCopy)
								a.runOnUI(func() {
									if err != nil {
										a.setToast("Save utility config failed: " + err.Error())
									} else {
										a.utilityCfg = saved
										a.setToast("Utility model config saved")
									}
								})
							}()
						}
					})
				})

				// Section 2: Server-Driven Dynamic Schema Modules
				ui.Column(c).FillWidth().Padding(18).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(12).Children(func() {
					ui.Column(c).Gap(2).Children(func() {
						ui.Text(c, "Dynamic Host Modules (Schema-Driven)").FontSize(14).FontWeight(600).TextColor(p.Foreground)
						ui.Text(c, "Capabilities advertised by the Sunny host render automatically with forward-compatible unknown fields.").FontSize(12).TextColor(p.MutedFg)
					})

					if len(a.dynamicModules) == 0 {
						ui.Text(c, "No dynamic modules reported yet.").FontSize(12).TextColor(p.MutedFg)
					}
					for _, mod := range a.dynamicModules {
						a.viewDynamicModuleCard(c, p, mod)
					}
				})
			})
		})
	})
}

func (a *App) viewDynamicModuleCard(c *ui.Context, p Palette, mod hostclient.DynamicModuleSchema) {
	ui.Column(c.Key("dmod-"+mod.ID)).FillWidth().Padding(14).Radius(12).Background(p.RecessedWell).Border(1, p.Hairline).Gap(10).Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
			ui.Text(c, mod.Title).FontSize(13.5).FontWeight(600).TextColor(p.Foreground).Grow(1)
			if mod.Version != "" {
				statusTag(c, "v"+mod.Version, p.SecondaryFg, p.Secondary)
			}
		})
		if mod.Description != "" {
			ui.Text(c, mod.Description).FontSize(11.5).TextColor(p.MutedFg)
		}

		for _, f := range mod.Fields {
			fieldKey := "df-" + mod.ID + "-" + f.Key
			switch f.Type {
			case "boolean":
				val := a.dynamicBoolVals[mod.ID][f.Key]
				if iosSwitchRow(c, fieldKey, f.Label, &val, p) {
					a.dynamicBoolVals[mod.ID][f.Key] = val
				}
			case "select":
				cur := a.dynamicStrVals[mod.ID][f.Key]
				opts := make([]string, 0, len(f.Options))
				for _, o := range f.Options {
					opts = append(opts, o.Value)
				}
				ui.Column(c).FillWidth().Gap(4).Children(func() {
					ui.Text(c, f.Label).FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
					cb := ui.Combobox(c.Key(fieldKey), &cur, opts).FillWidth()
					if cb.Changed() {
						a.dynamicStrVals[mod.ID][f.Key] = cur
					}
				})
			default:
				cur := a.dynamicStrVals[mod.ID][f.Key]
				ui.Column(c).FillWidth().Gap(4).Children(func() {
					ui.Text(c, f.Label).FontSize(11.5).FontWeight(500).TextColor(p.SecondaryFg)
					inp := ui.TextInput(c.Key(fieldKey), &cur).FillWidth()
					if inp.Changed() {
						a.dynamicStrVals[mod.ID][f.Key] = cur
					}
				})
			}
		}

		ui.Row(c).Wrap().Gap(8).Children(func() {
			if solidPillButton(c, "dsave-"+mod.ID, "Save Module", true, false, p).Clicked() {
				values := map[string]any{}
				for _, f := range mod.Fields {
					if f.Type == "boolean" {
						values[f.Key] = a.dynamicBoolVals[mod.ID][f.Key]
					} else {
						values[f.Key] = a.dynamicStrVals[mod.ID][f.Key]
					}
				}
				modID := mod.ID
				go func() {
					ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer cancel()
					_, err := a.client.SaveDynamicModuleConfig(ctx, modID, values)
					a.runOnUI(func() {
						if err != nil {
							a.setToast("Save module failed: " + err.Error())
						} else {
							a.setToast("Module saved: " + modID)
						}
					})
				}()
			}
			for _, act := range mod.Actions {
				actID := act.ID
				actLabel := act.Label
				if solidPillButton(c, "dact-"+mod.ID+"-"+actID, actLabel, false, false, p).Clicked() {
					go func() {
						ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
						defer cancel()
						_, err := a.client.ExecuteDynamicAction(ctx, actID)
						a.runOnUI(func() {
							if err != nil {
								a.setToast(actLabel + " failed: " + err.Error())
							} else {
								a.setToast(actLabel + " completed")
							}
						})
					}()
				}
			}
		})
	})
}
