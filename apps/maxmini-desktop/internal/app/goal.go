package app

import (
	"context"
	"fmt"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
	"strconv"
	"strings"
	"time"
)

type goalPanel struct {
	data                  *hostclient.ThreadGoal
	loaded, busy, confirm bool
	objective, notice     string
	limits                [3]string
	job                   *int
}

func (a *App) syncGoal(action string) {
	m := &a.goal
	if a.audit || a.activeTab != TabGoal || m.busy || a.activeSessionID == "" {
		return
	}
	var body map[string]any
	if action != "" {
		body = map[string]any{"action": action}
		if m.data != nil {
			body["goalId"] = m.data.GoalID
			body["revision"] = m.data.Revision
		}
		if action == "set" {
			body["objective"] = strings.TrimSpace(m.objective)
			if body["objective"] == "" {
				m.notice = "请填写目标"
				return
			}
		}
		if action == "limits" || action == "set" {
			for i, key := range []string{"tokenBudget", "requestLimit", "activeSecondsLimit"} {
				s := strings.TrimSpace(m.limits[i])
				if s == "" {
					body[key] = nil
					continue
				}
				n, err := strconv.Atoi(s)
				if err != nil || n < 1 {
					m.notice = "限额请填写正整数或留空"
					return
				}
				body[key] = n
			}
		}
	}
	job := new(int)
	m.job = job
	m.busy = true
	m.confirm = false
	m.notice = ""
	sid, client := a.activeSessionID, a.client
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		next, err := client.Goal(ctx, sid, body)
		conflict := hostclient.IsStatus(err, 409)
		if conflict {
			next, err = client.Goal(ctx, sid, nil)
		}
		a.runOnUI(func() {
			if m.job != job || a.activeTab != TabGoal {
				return
			}
			m.busy = false
			if sid != a.activeSessionID {
				*m = goalPanel{notice: "会话已切换，请刷新"}
				return
			}
			if err != nil {
				m.notice = "无法同步目标，请刷新后重试"
				return
			}
			m.data = next
			m.loaded = true
			m.limits = [3]string{}
			if next != nil {
				for i, v := range []*int{next.TokenBudget, next.RequestLimit, next.ActiveSecondsLimit} {
					if v != nil {
						m.limits[i] = strconv.Itoa(*v)
					}
				}
			}
			if action == "stop" || action == "set" {
				m.objective = ""
			}
			if conflict {
				m.notice = "另一端已更新，请重新审阅"
			}
		})
	}()
}
func (a *App) viewGoal(c *ui.Context, p Palette) {
	m := &a.goal
	g := m.data
	button := func(key, label string, primary bool) bool {
		return pillActionButton(c, "goal-"+key, label, primary, p, nil).Clicked() && !m.busy
	}
	ui.Scroll(c).Fill().Children(func() {
		ui.Column(c).FillWidth().Padding(24).Gap(14).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(10).Children(func() {
				ui.Text(c, "会话目标").FontSize(22).Bold().TextColor(p.Foreground)
				ui.Spacer(c)
				if m.busy {
					ui.Text(c, "同步中…").TextColor(p.MutedFg)
				}
				if button("refresh", "刷新目标", false) {
					a.syncGoal("")
				}
			})
			if m.notice != "" {
				ui.Text(c, m.notice).TextColor(p.SecondaryFg)
			}
			if !m.loaded {
				return
			}
			if g != nil {
				status := map[string]string{"active": "运行中", "paused": "已暂停", "complete": "核验通过 · 已结案", "blocked": "受阻", "budget_limited": "达到限额", "usage_limited": "模型额度受限"}[g.Status]
				if g.Status == "active" {
					switch g.Phase {
					case "verifying":
						status = "独立核验中"
					case "waiting":
						status = "等待当前会话"
					case "queued":
						status = "等待执行"
					}
				}
				ui.Column(c).FillWidth().Padding(16).Gap(10).Background(p.RecessedWell).Radius(12).Children(func() {
					ui.Text(c, status).FontSize(13).TextColor(p.SecondaryFg)
					ui.Text(c, g.Objective).FontSize(16).Bold().TextColor(p.Foreground)
					ui.Text(c, fmt.Sprintf("第 %d 轮    ·    %d Token    ·    %d 次请求    ·    %.1f 秒", g.Rounds, g.TokensUsed, g.RequestsUsed, float64(g.ActiveMs)/1000)).FontSize(13).TextColor(p.SecondaryFg)
					if hint := map[string]string{"token": "Token 已用完", "time": "执行时长已用完", "requests": "请求次数已用完", "model_not_configured": "请先配置模型", "runtime_error": "执行中断，请检查模型后继续", "interrupted": "上次运行中断", "review_stalled": "连续核验未通过", "no_progress": "连续多轮没有进展"}[g.Reason]; hint != "" {
						ui.Text(c, hint).TextColor(p.SecondaryFg)
					}
					if g.Summary != "" {
						ui.Text(c, g.Summary).TextColor(p.Foreground)
					}
					if g.Review != "" {
						ui.Text(c, "核验记录").FontSize(12).TextColor(p.SecondaryFg)
						ui.Text(c, g.Review).TextColor(p.Foreground)
					}
				})
				ui.Row(c).Gap(8).Children(func() {
					if g.Status == "active" {
						if button("pause", "暂停目标", true) {
							a.syncGoal("pause")
						}
					} else if g.Status != "complete" && g.Status != "budget_limited" {
						if button("resume", "继续目标", true) {
							a.syncGoal("resume")
						}
					}
					if m.confirm {
						if button("stop", "确认清除", false) {
							a.syncGoal("stop")
						}
						if button("cancel", "取消", false) {
							m.confirm = false
						}
					} else if button("clear", "清除目标", false) {
						m.confirm = true
					}
				})
			}
			if g == nil || g.Status == "complete" {
				ui.Text(c, "新目标").Bold().TextColor(p.Foreground)
				ui.TextInput(c.Key("goal-text"), &m.objective).FillWidth().Placeholder("希望在当前对话中完成什么？")
			}
			ui.Text(c, "限额 · 留空表示不限制").FontSize(13).TextColor(p.SecondaryFg)
			ui.Row(c).FillWidth().Gap(10).Children(func() {
				for i, label := range []string{"Token", "请求次数", "执行秒数"} {
					ui.Column(c.Key("limit-" + label)).Grow(1).Gap(6).Children(func() {
						ui.Text(c, label).FontSize(12).TextColor(p.SecondaryFg)
						ui.TextInput(c.Key("cap-"+label), &m.limits[i]).FillWidth().Placeholder("不限")
					})
				}
			})
			if g == nil || g.Status == "complete" {
				if button("start", "启动目标", true) {
					a.syncGoal("set")
				}
			} else if button("limits", "保存限额", false) {
				a.syncGoal("limits")
			}
		})
	})
}
