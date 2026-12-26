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

func blockedImpact(op string, i *hostclient.GovernanceImpact) bool {
	return i == nil || op != "restore" && (len(i.Active)+len(i.Pending)+len(i.Schedules)+len(i.Reports) > 0 || op != "archive" && len(i.Dependencies) > 0)
}
func (a *App) governancePanel(c *ui.Context, p Palette, d *workspaceDetail) {
	var rev *int64
	for _, s := range a.spaces {
		if s.ID == d.space.SpaceID && s.MergedInto == "" {
			rev = s.Revision
		}
	}
	if rev == nil {
		return
	}
	labels := map[string]string{"archive": "归档", "restore": "恢复", "split": "拆分", "merge": "合并", "migrate": "迁移"}
	ui.Text(c, "事项管理").Bold().FontSize(14).TextColor(p.Foreground)
	if v := d.preview; v != nil {
		i := v.Impact
		name := d.splitName
		for _, s := range a.spaces {
			if s.ID == d.target {
				name = s.Name
			}
		}
		ui.Text(c, labels[d.operation]+"影响预览  "+name).TextColor(p.Foreground)
		ui.Text(c, fmt.Sprintf("会话 %d · 文件 %d · 活动任务 %d · 待处理 %d · 计划 %d · 报告 %d · 依赖 %d", len(i.SessionIDs), len(i.Artifacts), len(i.Active), len(i.Pending), len(i.Schedules), len(i.Reports), len(i.Dependencies))).FontSize(12).TextColor(p.SecondaryFg)
		if blockedImpact(d.operation, i) {
			ui.Text(c, "请先处理活动任务、待办或关联依赖，再重新预览。 ").TextColor(p.Amber)
		} else if pillActionButton(c, "go-confirm", "确认"+labels[d.operation], true, p, nil).Clicked() {
			a.govern(d, rev)
		}
		if pillActionButton(c, "go-back", "取消预览", false, p, nil).Clicked() {
			d.preview = nil
		}
		return
	}
	ui.Row(c).Wrap().Gap(6).Children(func() {
		for _, op := range []string{"archive", "restore", "merge", "migrate", "split"} {
			if d.archived != (op == "restore") {
				continue
			}
			if pillActionButton(c, "go-"+op, labels[op], d.operation == op, p, nil).Clicked() {
				d.operation = op
				d.target = ""
				d.splitName = ""
				d.selectedTasks = nil
				d.mergeSummary = ""
			}
		}
	})
	if d.operation == "" {
		return
	}
	if d.operation == "merge" || d.operation == "migrate" {
		ui.Text(c, "选择目标事项").TextColor(p.SecondaryFg)
		for _, s := range a.spaces {
			if s.ID != d.space.SpaceID && s.ArchivedAtMs == nil && s.MergedInto == "" && s.Revision != nil {
				if pillActionButton(c, "dest-"+s.ID, s.Name, d.target == s.ID, p, nil).Clicked() {
					d.target = s.ID
					d.mergeSummary = ""
				}
			}
		}
		if d.target == "" {
			return
		}
	}
	if d.operation == "merge" {
		ui.TextArea(c.Key("merged-"+d.target), &d.mergeSummary).FillWidth().Height(92).Placeholder("填写合并后的完整简报，将覆盖目标简报并归档来源事项")
		if strings.TrimSpace(d.mergeSummary) == "" {
			return
		}
	}
	if d.operation == "split" {
		ui.TextInput(c.Key("split-name"), &d.splitName).FillWidth().Placeholder("新事项名称")
		if strings.TrimSpace(d.splitName) == "" {
			return
		}
	}
	if d.operation == "split" || d.operation == "migrate" {
		ui.Text(c, "选择要移动的任务").TextColor(p.SecondaryFg)
		for _, t := range d.tasks {
			idx := slices.Index(d.selectedTasks, t.SessionID)
			if pillActionButton(c, "move-"+t.SessionID, t.Title, idx >= 0, p, nil).Clicked() {
				if idx >= 0 {
					d.selectedTasks = slices.Delete(d.selectedTasks, idx, idx+1)
				} else {
					d.selectedTasks = append(d.selectedTasks, t.SessionID)
				}
			}
		}
		if len(d.selectedTasks) == 0 {
			return
		}
	}
	if pillActionButton(c, "go-preview", "预览影响", true, p, nil).Clicked() {
		a.govern(d, rev)
	}
}
func (a *App) govern(d *workspaceDetail, rev *int64) {
	if a.audit || d.busy {
		return
	}
	in := hostclient.GovernanceInput{SourceSpaceID: d.space.SpaceID, SourceRevision: rev, OpKind: d.operation, TargetSpaceID: d.target, TargetName: strings.TrimSpace(d.splitName), SessionIDs: slices.Clone(d.selectedTasks), Preview: d.preview == nil, OperationID: fmt.Sprintf("desktop-%d", time.Now().UnixNano())}
	if d.target != "" {
		for _, s := range a.spaces {
			if s.ID == d.target && s.ArchivedAtMs == nil && s.MergedInto == "" {
				in.TargetRevision = s.Revision
			}
		}
	}
	if d.operation == "merge" {
		summary := d.mergeSummary
		in.TargetSummary = &summary
	}
	if v := d.preview; v != nil {
		if blockedImpact(d.operation, v.Impact) {
			return
		}
		if d.operation == "split" {
			in.TargetSpaceID = v.TargetSpaceID
		}
		in.OperationID = v.OperationID
		in.SourceRevision = v.SourceRevision
		in.TargetRevision = v.TargetRevision
		in.SourceContextRevision = v.Impact.SourceContextRevision
		in.TargetContextRevision = v.Impact.TargetContextRevision
	}
	d.busy = true
	d.notice = ""
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		out, err := a.client.Govern(ctx, in)
		if err != nil || in.Preview {
			a.runOnUI(func() {
				if a.detail != d {
					return
				}
				d.busy = false
				if err != nil {
					d.notice = "未获确认，请重新打开事项核对最新状态"
					return
				}
				d.preview = &out
			})
			return
		}
		spaces, se := a.client.Spaces(ctx)
		wb, we := a.client.GetWorkbench(ctx)
		a.runOnUI(func() {
			if se == nil {
				a.spaces = spaces
			}
			if we == nil && wb.CursorSeq >= a.workbench.CursorSeq {
				a.workbench = wb
			}
			if a.detail == d {
				a.detail = nil
			}
			if se != nil || we != nil {
				a.setToast("事项已更新，列表刷新失败")
			} else {
				a.setToast("事项已更新")
			}
		})
	}()
}
