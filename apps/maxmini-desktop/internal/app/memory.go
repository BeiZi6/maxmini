package app

import (
	"context"
	"fmt"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
	"time"
)

type memoryPanel struct {
	data            *hostclient.MemorySnapshot
	busy            bool
	notice, confirm string
	job             *int
}

func (a *App) syncMemory(action, id string) {
	m := &a.memory
	if a.audit || m.busy || a.activeTab != TabMemory {
		return
	}
	var rev int64
	if m.data != nil {
		rev = m.data.Revision
	} else if action != "" {
		return
	}
	job := new(int)
	m.job = job
	m.busy = true
	m.confirm = ""
	m.notice = ""
	client := a.client
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		result, err := client.MemoryReview(ctx, action, id, rev)
		conflict := hostclient.IsStatus(err, 409)
		if conflict {
			result, err = client.MemoryReview(ctx, "", "", 0)
		}
		a.runOnUI(func() {
			if m.job != job {
				return
			}
			m.busy = false
			if a.activeTab != TabMemory {
				return
			}
			if err != nil {
				m.data = nil
				m.notice = "未同步，请检查连接后刷新"
				return
			}
			m.data = result
			if conflict {
				m.notice = "另一端已更新，请重新审阅"
			}
		})
	}()
}
func (a *App) viewMemory(c *ui.Context, p Palette) {
	m := &a.memory
	ui.Scroll(c).Fill().Children(func() {
		ui.Column(c).FillWidth().Gap(14).Padding(24).Children(func() {
			ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "长期记忆").FontSize(22).Bold().TextColor(p.Foreground)
				ui.Spacer(c)
				if m.busy {
					ui.Text(c, "同步中…").FontSize(12).TextColor(p.MutedFg)
				}
				if pillActionButton(c, "refresh-memory", "刷新", false, p, nil).Clicked() {
					a.syncMemory("", "")
				}
			})
			if m.notice != "" {
				ui.Text(c, m.notice).TextColor(p.SecondaryFg)
			}
			if m.data == nil {
				return
			}
			data := m.data
			ui.Row(c).FillWidth().AlignItems(ui.Center).Background(p.RecessedWell).Radius(12).Padding(14).Gap(10).Children(func() {
				action, label, status := "enable", "开启", "已关闭 · 暂停检索和写入"
				if data.Enabled {
					action, label, status = "disable", "关闭", "已开启 · 写入前需审阅"
				}
				ui.Text(c, status).TextColor(p.Foreground).FontSize(13)
				ui.Spacer(c)
				if pillActionButton(c, "memory-toggle", label, data.Enabled, p, nil).Clicked() {
					a.syncMemory(action, "")
				}
			})
			section := func(title string, entries []hostclient.MemoryItem, pending bool) {
				ui.Text(c, fmt.Sprintf("%s  %d", title, len(entries))).FontSize(13).Bold().TextColor(p.SecondaryFg)
				for _, item := range entries {
					ui.Column(c.Key("memory-" + item.ID)).FillWidth().Padding(14).Radius(12).Gap(9).Background(p.RecessedWell).Children(func() {
						scope := map[string]string{"global": "全局", "space": "事项 · " + item.SpaceID, "session": "会话 · " + item.SessionID}[item.Scope]
						ui.Text(c, item.Title).FontSize(14).Bold().TextColor(p.Foreground)
						ui.Text(c, item.Content).FontSize(13).TextColor(p.Foreground)
						ui.Text(c, scope).FontSize(11).TextColor(p.MutedFg)
						ui.Row(c).FillWidth().Wrap().Gap(6).Children(func() {
							if item.SourceSessionID != "" && pillActionButton(c, "source-"+item.ID, "查看来源", false, p, nil).Clicked() && !a.audit {
								a.CloseSettings()
								a.openNamedSession(item.SpaceID, item.SourceSessionID, item.Title)
							}
							ui.Spacer(c)
							button := func(action, label string) {
								key := action + item.ID
								armed := m.confirm == key
								if armed {
									label = "确认" + label
								}
								if pillActionButton(c, key, label, armed || action == "approve", p, nil).Clicked() {
									if !armed && action != "approve" {
										m.confirm = key
									} else {
										a.syncMemory(action, item.ID)
									}
								}
							}
							if pending {
								button("reject", "拒绝")
								if data.Enabled {
									button("approve", "允许写入")
								}
							} else {
								button("revoke", "撤回")
							}
						})
					})
				}
			}
			section("待审阅", data.Pending, true)
			section("已保存", data.Approved, false)
		})
	})
}
