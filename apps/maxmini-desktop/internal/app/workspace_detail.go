package app

import (
	"context"
	"fmt"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
	"strings"
	"time"
)

type workspaceDetail struct {
	library                                                                   bool
	fileSeq                                                                   int
	fileConfirm                                                               string
	filePreview                                                               *artifactPreview
	space                                                                     hostclient.SpaceCard
	tasks                                                                     []hostclient.TaskNode
	files                                                                     []hostclient.Artifact
	brief                                                                     hostclient.Brief
	remote                                                                    *hostclient.Brief
	selected, prompt, reason, operation, target, confirm, operationID, notice string
	busy                                                                      bool
	archived                                                                  bool
	splitName                                                                 string
	selectedTasks                                                             []string
	preview                                                                   *hostclient.GovernanceResult
	mergeSummary                                                              string
}

func taskStatusText(t hostclient.TaskNode) string {
	if t.CompletionReason == "stalled" {
		return "异常停滞，已释放"
	}
	if t.CompletionReason == "" {
		switch t.Review {
		case "awaitingConclusion":
			if t.VerdictResult == "partial" || t.VerdictResult == "fail" {
				return "待返工"
			}
			return "待确认结论"
		case "reviewing", "verdictReviewing":
			return "核验中"
		case "stopped":
			return "核验已中止"
		case "failed":
			return "核验失败"
		}
		if t.ReportPending {
			return "待回传"
		}
		if t.State == "completed" && t.HasIdentity() {
			return "本轮已结束"
		}
	}
	if t.AwaitingSync {
		return "待同步"
	}
	return taskLabel(t.State)
}
func taskLabel(state string) string {
	s := map[string]string{"queued": "排队中", "running": "执行中", "waiting_approval": "待审批", "waiting_answer": "待回答", "failed": "失败", "review_failed": "核验失败", "stalled": "停滞", "stopped": "已停止", "completed": "已完成", "taken_over": "已接管", "cancelled": "已取消"}[state]
	if s == "" {
		return "未知状态：" + state
	}
	return s
}
func (a *App) openDetail(sp hostclient.SpaceCard, task string) {
	if a.audit {
		return
	}
	a.CloseSettings()
	d := &workspaceDetail{space: sp, selected: task, busy: true, reason: "supplement"}
	a.detail = d
	for _, s := range a.spaces {
		if s.ID == sp.SpaceID {
			d.archived = s.ArchivedAtMs != nil
		}
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		b, err := a.client.ReadBrief(ctx, sp.SpaceID)
		tasks, te := a.client.Assignments(ctx, sp.SpaceID)
		files, fe := a.client.Artifacts(ctx, sp.SpaceID)
		a.runOnUI(func() {
			if a.detail != d {
				return
			}
			d.busy = false
			d.brief = b
			d.tasks = tasks
			if d.fileSeq == 0 {
				d.files = files
			}
			if err != nil || te != nil || fe != nil {
				d.notice = "部分内容未能载入，请重新打开事项"
			}
		})
	}()
}
func (a *App) saveBrief(d *workspaceDetail) {
	if a.audit {
		return
	}
	b := d.brief
	d.busy = true
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		out, err := a.client.SaveBrief(ctx, b)
		var remote *hostclient.Brief
		if hostclient.IsStatus(err, 409) {
			if latest, e := a.client.ReadBrief(ctx, b.SpaceID); e == nil {
				remote = &latest
			}
		}
		a.runOnUI(func() {
			if a.detail != d {
				return
			}
			d.busy = false
			d.remote = remote
			if err != nil {
				d.notice = "保存失败，已保留本地简报"
				return
			}
			d.brief = out
			d.notice = "简报已保存"
		})
	}()
}
func (a *App) performAction(d *workspaceDetail) {
	if a.audit {
		return
	}
	action, id, reason, prompt := d.confirm, d.selected, d.reason, d.prompt
	operationID := d.operationID
	var snapshot hostclient.TaskNode
	for _, task := range d.tasks {
		if task.SessionID == id {
			snapshot = task
			break
		}
	}
	if snapshot.SessionID == "" || d.busy {
		return
	}
	d.busy = true
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		var err error
		err = a.client.TaskAction(ctx, snapshot, action, reason, prompt, operationID)
		a.runOnUI(func() {
			if a.detail != d {
				return
			}
			d.busy = false
			if err != nil {
				d.notice = "操作未获确认，请检查任务状态和目标事项"
				return
			}
			a.openDetail(d.space, id)
			a.setToast("电脑端已确认操作")
		})
		if err == nil {
			if wb, e := a.client.GetWorkbench(ctx); e == nil {
				a.runOnUI(func() {
					if wb.CursorSeq >= a.workbench.CursorSeq {
						a.workbench = wb
					}
				})
			}
		}
	}()
}
func (a *App) viewDetail(c *ui.Context, p Palette) {
	d := a.detail
	ui.Scroll(c.Key("space-detail-" + d.space.SpaceID)).Fill().Children(func() {
		ui.Column(c).FillWidth().Padding(24).Gap(13).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
				ui.Text(c, d.space.Name).FontSize(18).Bold().TextColor(p.Foreground)
				ui.Spacer(c)
				if pillActionButton(c, "return", "返回对话", false, p, nil).Clicked() {
					a.detail = nil
				}
			})
			if d.notice != "" {
				ui.Text(c, d.notice).FontSize(12).TextColor(p.Amber)
			}
			if d.busy {
				ui.Text(c, "正在同步…").FontSize(12).TextColor(p.MutedFg)
				return
			}
			if d.library {
				a.artifactList(c, p, d, "")
				return
			}
			if d.selected != "" {
				for _, t := range d.tasks {
					if t.SessionID == d.selected {
						a.taskPanel(c, p, d, t)
						return
					}
				}
				d.selected = ""
			}
			if d.space.Goal != "" {
				ui.Text(c, d.space.Goal).FontSize(13).TextColor(p.SecondaryFg)
			}
			if !d.archived && d.brief.SpaceID != "" {
				ui.Column(c).FillWidth().Padding(14).Gap(9).Radius(12).Background(p.Card).Border(1, p.Border).Children(func() {
					ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
						ui.Text(c, "事项简报").FontSize(14).Bold().TextColor(p.Foreground)
						ui.Spacer(c)
						if solidPillButton(c, "brief-save", "保存简报", true, d.remote != nil, p).Clicked() && d.remote == nil {
							a.saveBrief(d)
						}
					})
					ui.TextArea(c.Key("brief-text"), &d.brief.Content).FillWidth().Height(146).Placeholder("填写项目目标、进展和约定…")
					if d.remote != nil {
						ui.Text(c, "简报已被修改，请将下方最新内容合并到上方草稿").TextColor(p.Amber).FontSize(12)
						ui.Text(c, d.remote.Content).FontSize(12).TextColor(p.SecondaryFg)
						if pillActionButton(c, "merge-confirm", "已合并，使用最新版本号", false, p, nil).Clicked() {
							d.brief.Revision = d.remote.Revision
							d.remote = nil
							d.notice = "请核对合并结果后保存"
						}
					}
				})
			}
			ui.Text(c, fmt.Sprintf("任务 · %d", len(d.tasks))).FontSize(14).Bold().TextColor(p.Foreground)
			for _, t := range d.tasks {
				ui.Row(c.Key("detail-" + t.SessionID)).FillWidth().AlignItems(ui.Center).Radius(9).Padding(9).Background(p.Card).Children(func() {
					ui.Text(c, t.Title).Grow(1).FontSize(13).TextColor(p.Foreground)
					if pillActionButton(c, "open-"+t.SessionID, taskStatusText(t)+"  ›", false, p, nil).Clicked() {
						d.selected = t.SessionID
						d.confirm = ""
						d.prompt = ""
					}
				})
			}
			a.artifactList(c, p, d, "")
			a.governancePanel(c, p, d)
		})
	})
}
func (a *App) actionButton(c *ui.Context, p Palette, d *workspaceDetail, key, label string) {
	if d.confirm == key {
		label = "确认" + label
	}
	if pillActionButton(c, "action-"+key, label, d.confirm == key, p, nil).Clicked() {
		if d.confirm == key {
			a.performAction(d)
		} else {
			d.confirm = key
			d.operationID = fmt.Sprintf("desktop-%d", time.Now().UnixNano())
		}
	}
}
func (a *App) taskPanel(c *ui.Context, p Palette, d *workspaceDetail, t hostclient.TaskNode) {
	ui.Row(c).FillWidth().Gap(8).Children(func() {
		if pillActionButton(c, "back-space", "返回事项", false, p, nil).Clicked() {
			d.selected = ""
			d.confirm = ""
		}
		if pillActionButton(c, "open-session", "查看任务对话", false, p, nil).Clicked() {
			a.openNamedSession(d.space.SpaceID, t.SessionID, t.Title)
		}
	})
	ui.Column(c).FillWidth().Padding(16).Gap(10).Radius(12).Background(p.Card).Border(1, p.Border).Children(func() {
		ui.Text(c, t.Title+" · "+taskStatusText(t)).FontSize(15).Bold().TextColor(p.Foreground)
		for _, s := range []string{t.Model, t.WorkspaceDir, t.Verdict} {
			if s != "" {
				ui.Text(c, s).FontSize(12).TextColor(p.SecondaryFg)
			}
		}
		a.artifactList(c, p, d, t.SessionID)
		if d.archived {
			return
		}
		if t.ReportPending && t.HasIdentity() {
			ui.Text(c, fmt.Sprintf("报告待送达 · 已尝试 %d 次", t.ReportAttempts)).FontSize(12).TextColor(p.Amber)
			if t.ReportAttempts >= 6 {
				a.actionButton(c, p, d, "retry-report", "重新发送报告")
			}
		}
		if t.CompletionReason != "" {
			return
		}
		if result := map[string]string{"pass": "核验通过", "partial": "部分通过，请补充或返工", "fail": "未通过，请返工"}[t.VerdictResult]; result != "" {
			ui.Text(c, fmt.Sprintf("%s · 第 %d 版", result, t.VerdictRevision)).FontSize(13).TextColor(p.Foreground)
		}
		if key, label := t.ReviewAction(); key != "" {
			a.actionButton(c, p, d, key, label)
		}
		if t.Review == "reviewing" || t.Review == "verdictReviewing" {
			a.actionButton(c, p, d, "stop", "中止核验")
			return
		}
		switch t.State {
		case "completed":
			if !t.HasIdentity() {
				return
			}
		case "queued", "running", "waiting_approval", "waiting_answer", "review_failed", "failed", "stalled", "stopped":
		default:
			return
		}
		ui.TextArea(c.Key("task-prompt-"+t.SessionID), &d.prompt).FillWidth().Height(90).Placeholder("补充要求或填写接管目标…")
		ui.Row(c).Wrap().Gap(6).Children(func() {
			for _, r := range []struct{ k, l string }{{"supplement", "补充"}, {"decision", "决定"}, {"rework", "返工"}, {"next_turn", "下一轮"}} {
				if pillActionButton(c, "reason-"+r.k, r.l, d.reason == r.k, p, nil).Clicked() {
					d.reason = r.k
					d.confirm = ""
				}
			}
		})
		ui.Row(c).Wrap().Gap(8).Children(func() {
			if strings.TrimSpace(d.prompt) != "" && t.State != "queued" {
				label := "追加"
				if d.reason == "rework" {
					label = "提交返工"
				}
				a.actionButton(c, p, d, "append", label)
				a.actionButton(c, p, d, "takeover", "接管")
			}
			if t.State == "running" || strings.HasPrefix(t.State, "waiting_") {
				a.actionButton(c, p, d, "stop", "停止")
			}
			if t.State == "running" || t.State == "queued" || strings.HasPrefix(t.State, "waiting_") {
				a.actionButton(c, p, d, "cancel", "取消任务")
			}
		})
	})
}
