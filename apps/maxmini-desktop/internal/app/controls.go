package app

import (
	"context"
	"fmt"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
	"slices"
	"strings"
	"time"
)

type controlsPanel struct {
	data                                           *hostclient.Controls
	job                                            *int
	notice, prompt, title, draft, editing, confirm string
}

func (a *App) syncControls(b map[string]any) {
	m := &a.controls
	sid, client := a.activeSessionID, a.client
	if a.audit || m.job != nil || sid == "" || a.activeTab != TabControls {
		return
	}
	if b != nil {
		if m.data == nil || m.data.SessionID != sid {
			return
		}
		b["revision"] = m.data.Revision
	}
	job := new(int)
	m.job = job
	m.notice = ""
	m.confirm = ""
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		next, err := client.SessionControls(ctx, sid, b)
		a.runOnUI(func() {
			if a.activeTab != TabControls || m.job != job {
				return
			}
			m.job = nil
			if sid != a.activeSessionID {
				*m = controlsPanel{notice: "会话已切换，请刷新"}
				return
			}
			if err != nil || next.SessionID != sid {
				m.notice = "操作未完成，请检查输入、连接和可用容量"
				if hostclient.IsStatus(err, 409) {
					m.notice = "会话运行中或已在另一端更新，请刷新后重试"
				}
				return
			}
			m.data = next
			m.prompt = next.Prompt
			if b != nil && b["action"] == "create" {
				m.title = ""
				m.draft = ""
			}
			if next.Opened != nil {
				m.editing = next.Opened.Text
			} else {
				m.editing = ""
			}
		})
	}()
}
func (a *App) viewControls(c *ui.Context, p Palette) {
	m := &a.controls
	d := m.data
	btn := func(k, label string, primary bool) bool {
		return pillActionButton(c, "ctrl-"+k, label, primary, p, nil).Clicked() && m.job == nil && !a.audit
	}
	send := func(action string, b map[string]any) { b["action"] = action; a.syncControls(b) }
	note := func(s string) { ui.Text(c, s).FontSize(13).TextColor(p.SecondaryFg) }
	heading := func(s string) { ui.Text(c, s).FontSize(16).Bold().TextColor(p.Foreground) }
	toggle := func(key, off, on string) {
		label := off
		if d.Flags[key] {
			label = on
		}
		if btn(key, label, false) {
			send("flag", map[string]any{"key": key, "value": !d.Flags[key]})
		}
	}
	ui.Scroll(c).Fill().Children(func() {
		ui.Column(c).FillWidth().Padding(24).Gap(13).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(10).Children(func() {
				ui.Text(c, "会话控制").FontSize(22).Bold().TextColor(p.Foreground)
				ui.Spacer(c)
				if m.job != nil {
					note("同步中…")
				}
				if btn("refresh", "刷新状态", false) {
					a.syncControls(nil)
				}
			})
			if m.notice != "" {
				note(m.notice)
			}
			if d == nil || d.SessionID != a.activeSessionID {
				return
			}
			ui.Column(c).FillWidth().Padding(16).Gap(10).Radius(12).Background(p.RecessedWell).Children(func() {
				if d.Flags["plan"] {
					heading("只读计划中")
					note("只允许读取和查找文件、提问与回复。切换后从下一轮执行。")
				} else {
					heading("执行模式")
					note("新一轮可以使用已启用的工具，敏感操作仍需审批。")
				}
				ui.Row(c).Gap(8).Children(func() {
					toggle("plan", "只读计划", "允许执行")
					toggle("review", "逐次审阅写入", "恢复常规审批")
					toggle("inspector", "开启上下文检查", "关闭上下文检查")
				})
				if d.ShellSelectable && d.Flags["shell"] {
					ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
						note("命令环境")
						for _, k := range []string{"auto", "powershell", "git-bash"} {
							if btn("shell-"+k, map[string]string{"auto": "自动", "powershell": "PowerShell", "git-bash": "Git Bash"}[k], d.ShellPreference == k) {
								send("shell", map[string]any{"text": k})
							}
						}
					})
					if d.ShellFamily != "" {
						note("已绑定 · " + d.ShellFamily + " " + d.ShellVersion)
					}
				}
				if r := d.Report; r != nil {
					usage := fmt.Sprintf("当前会话 · %d 次用量记录 · %d Token", r.Calls, r.Tokens)
					if r.Unattributed > 0 {
						usage += fmt.Sprintf("（含未归类 %d）", r.Unattributed)
					}
					note(usage)
				}
				if x := d.Inspection; x != nil {
					note(fmt.Sprintf("最近请求 · %d 条消息 · %d 个工具 · %d 字符 · %s", x.Messages, x.Tools, x.Chars, strings.Join(x.Sources, " / ")))
				}
				if d.Guide != "" {
					note("使用提示 · " + d.Guide)
				}
			})
			if d.Flags["objects"] {
				heading(fmt.Sprintf("会话资料   %d / %d", d.Used, d.Capacity))
				for _, item := range d.Objects {
					ui.Row(c.Key("obj-" + item.ID)).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
						label := item.Title
						if item.Pinned {
							label = "已固定 · " + label
						}
						ui.Text(c, label).Grow(1).TextColor(p.Foreground)
						if btn("open"+item.ID, "打开", false) {
							send("open", map[string]any{"id": item.ID})
						}
						if d.Flags["pins"] {
							pin := "固定"
							if item.Pinned {
								pin = "取消固定"
							}
							if btn("pin"+item.ID, pin, false) {
								send("pin", map[string]any{"id": item.ID})
							}
						}
						del := "移除"
						if m.confirm == item.ID {
							del = "确认移除"
						}
						if btn("del"+item.ID, del, false) {
							if m.confirm == item.ID {
								send("remove", map[string]any{"id": item.ID, "confirm": true})
							} else {
								m.confirm = item.ID
							}
						}
					})
				}
				if o := d.Opened; o != nil {
					if o.Kind == "checklist" {
						for i, line := range strings.Split(o.Text, "\n") {
							ui.Row(c.Key(fmt.Sprint("row-", o.ID, i))).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
								label := "完成"
								if slices.Contains(o.Done, i) {
									label = "撤销完成"
								}
								if btn(fmt.Sprint("check-", o.ID, i), label, false) {
									send("toggle", map[string]any{"id": o.ID, "index": i})
								}
								ui.Text(c, line).Grow(1).TextColor(p.Foreground)
							})
						}
					} else {
						ui.TextInput(c.Key("edit-"+o.ID), &m.editing).FillWidth().Placeholder("画布正文")
						if btn("save", "保存画布", true) {
							send("save", map[string]any{"id": o.ID, "text": m.editing})
						}
					}
				}
				if d.Used < d.Capacity {
					ui.TextInput(c.Key("new-title"), &m.title).FillWidth().Placeholder("新资料标题")
					ui.TextInput(c.Key("new-draft"), &m.draft).FillWidth().Placeholder("画布正文，或用分号分隔清单项")
					ui.Row(c).Gap(8).Children(func() {
						for _, kind := range []string{"canvas", "checklist"} {
							label := "新建画布"
							text := m.draft
							if kind == "checklist" {
								label = "新建清单"
								text = strings.NewReplacer("；", "\n", ";", "\n").Replace(text)
							}
							if btn("new-"+kind, label, false) {
								send("create", map[string]any{"title": m.title, "text": text, "kind": kind})
							}
						}
					})
				} else {
					note("本地容量已满，移除资料后可继续创建。")
				}
			}
			heading("会话偏好")
			ui.TextInput(c.Key("preference"), &m.prompt).FillWidth().Placeholder("本会话的提示，例如用中文回答")
			if btn("prompt", "保存偏好", false) {
				send("prompt", map[string]any{"text": m.prompt})
			}
			if d.MessageID != "" {
				ui.Row(c).AlignItems(ui.Center).Gap(8).Children(func() {
					note("最近回复")
					for _, k := range []string{"up", "down"} {
						label := map[string]string{"up": "有帮助", "down": "没帮助"}[k]
						v := k
						if d.Reaction == k {
							label = "撤销「" + label + "」"
							v = ""
						}
						if btn("react-"+k, label, false) {
							send("react", map[string]any{"id": d.MessageID, "text": v})
						}
					}
				})
			}
			heading("工具与记录")
			for _, pair := range [][2]string{{"shell", "命令执行"}, {"tasks", "任务管理"}, {"schedules", "定时工具"}, {"working", "工作台账"}, {"skills", "技能"}, {"mcp", "MCP"}, {"guard", "重复操作提醒"}, {"reminders", "首次对话提示"}, {"guide", "使用引导"}, {"reports", "用量报告"}, {"feedback", "反馈"}, {"observe", "本地统计"}, {"objects", "会话资料"}, {"pins", "固定功能"}} {
				toggle(pair[0], "开启"+pair[1], "关闭"+pair[1])
			}
			if x := d.Telemetry; x != nil {
				note(fmt.Sprintf("本地统计 · 已提交 %d · 工具 %d · 失败 %d", x.Turns, x.Tools, x.Failed))
			}
			heading("渠道与设备")
			note("渠道 · " + strings.Join(d.Channels, "、"))
			if len(d.Unavailable) > 0 {
				note("无提供方 · " + strings.Join(d.Unavailable, "、"))
			}
			for _, device := range d.Devices {
				note(device.Kind + " · " + device.ID + " · " + strings.Join(device.Capabilities, "、"))
				actions := []string{"grant"}
				if device.Granted {
					actions = []string{"takeover", "revoke"}
				}
				for _, action := range actions {
					if btn(action+device.Kind+device.ID, map[string]string{"grant": "授权此设备", "takeover": "由我接管", "revoke": "撤回授权"}[action], false) {
						send(action, map[string]any{"id": device.ID, "kind": device.Kind, "confirm": true})
					}
				}
			}
			label := "重置会话偏好"
			if m.confirm == "reset" {
				label = "确认重置并撤销授权"
			}
			if btn("reset", label, false) {
				if m.confirm == "reset" {
					send("reset", map[string]any{"confirm": true})
				} else {
					m.confirm = "reset"
				}
			}
			note("清除偏好、反馈和本地统计，保留会话资料、历史与目标。")
		})
	})
}
