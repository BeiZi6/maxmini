package app

import (
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
)

// CaptureAuditPages uses the same live MyGo window and views as the desktop.
// Run off the UI thread; publish each navigation before waiting for layout and motion.
func (a *App) CaptureAuditPages(dir string) error {
	if !a.audit {
		return errors.New("audit mode required")
	}
	var baseline *hostclient.SpaceCard
	for _, page := range []string{"chat", "picker", "approval", "questionnaire", "artifacts", "preview", "goal", "controls", "memory", "workbench", "stale", "task", "review", "conclude", "retry", "governance", "settings", "models", "usage", "usage-light", "pairing", "assist", "update"} {
		ready := make(chan struct{})
		a.runOnUI(func() {
			if baseline == nil {
				sp := a.workbench.InProgress[0]
				baseline = &sp
			}
			a.workbench.InProgress[0] = *baseline
			a.workbench.Stale = false
			a.auditPage(page)
			close(ready)
		})
		select {
		case <-ready:
		case <-time.After(5 * time.Second):
			return errors.New("audit window did not update")
		}
		time.Sleep(650 * time.Millisecond)
		data, err := a.CaptureWindowPNG()
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dir, page+".png"), data, 0600); err != nil {
			return err
		}
	}
	return nil
}

func (a *App) auditPage(page string) {
	a.CloseSettings()
	a.detail = nil
	a.approvals, a.questionnaires = nil, nil
	a.SetLightMode(page == "usage-light")
	sp := a.workbench.InProgress[0]
	a.endedOpen[sp.SpaceID] = page == "stale"
	switch page {
	case "picker":
		a.OpenChatModelPickerForAudit()
	case "approval":
		allow := true
		a.addApproval(hostclient.PermissionRequest{RequestID: "audit-permission", SessionID: a.activeSessionID, SpaceID: sp.SpaceID, ToolName: "读取文件", Summary: "读取工作区中的桌面验收清单", CommandLine: "docs/checklist.md", RiskLevel: "low", AllowAlwaysSupported: &allow, CanonicalScope: "docs/checklist.md"})
	case "questionnaire":
		a.addQuestion(hostclient.QuestionnaireRequest{RequestID: "audit-question", SessionID: a.activeSessionID, SpaceID: sp.SpaceID, Title: "确认验收范围", Steps: []hostclient.QuestionnaireStep{
			{ID: "theme", Question: "先检查哪种外观？", Options: []hostclient.QuestionnaireOption{{ID: "dark", Label: "深色", Recommended: true}, {ID: "light", Label: "浅色"}}},
			{ID: "comment", Question: "有需要重点复核的细节吗？", SelectionMode: "single"},
			{ID: "views", Question: "需要检查哪些页面？（可多选）", SelectionMode: "multiple", Options: []hostclient.QuestionnaireOption{{ID: "chat", Label: "会话"}, {ID: "usage", Label: "用量"}}},
		}})
	case "controls":
		a.OpenSettings(TabControls)
		a.controls = controlsPanel{data: &hostclient.Controls{SessionID: a.activeSessionID, Guide: "查看返回的任务报告", ShellPreference: "auto", ShellSelectable: true, Capacity: 32, Used: 1, Flags: map[string]bool{"plan": true, "review": true, "objects": true, "pins": true, "inspector": true, "shell": true}, Objects: []hostclient.ControlObject{{ID: "a", Title: "发布检查清单", Kind: "checklist", Pinned: true}}, Opened: &hostclient.ControlObject{ID: "a", Title: "发布检查清单", Kind: "checklist", Text: "核对文件版本\n检查许可", Done: []int{0}}, Report: &hostclient.ControlReport{Calls: 7, Tokens: 3218, Unattributed: 40}, Inspection: &hostclient.Inspection{Messages: 12, Tools: 4, Chars: 4180, Sources: []string{"host", "plan"}}}}
	case "goal":
		a.OpenSettings(TabGoal)
		a.goal = goalPanel{loaded: true, limits: [3]string{"12000", "24", "600"}, data: &hostclient.ThreadGoal{Accounting: &hostclient.GoalAccounting{UsageIncomplete: true, WorkRequests: 3, GraceRequests: 1, ByKind: map[string]hostclient.GoalCounts{"child": {Requests: 1}, "verifier": {Requests: 2}}}, TokenUsage: &hostclient.GoalTokens{Input: 2100, Output: 566, CacheRead: 512, Unattributed: 40, CacheWriteUnreported: true}, Resources: []hostclient.MessageAttachment{{Name: "发布清单.md"}}, Objective: "复核交付目录，逐项检查文件和版本号", Status: "active", Phase: "verifying", Rounds: 2, TokensUsed: 3218, RequestsUsed: 7, ActiveMs: 48200, Summary: "已重新生成清单，正在比对文件。", Review: "上轮核验：缺少第二个文件的版本号。"}}
	case "memory":
		a.OpenSettings(TabMemory)
		a.memory = memoryPanel{data: &hostclient.MemorySnapshot{Enabled: true, Revision: 3, Pending: []hostclient.MemoryItem{{ID: "pending", Scope: "space", SpaceID: sp.SpaceID, SourceSessionID: a.activeSessionID, Title: "验收流程", Content: "发布前先复核原生窗口。"}}, Approved: []hostclient.MemoryItem{{ID: "saved", Scope: "session", SessionID: a.activeSessionID, SourceSessionID: a.activeSessionID, Title: "输出偏好", Content: "优先给出可复现的步骤和测试结果。"}}}}
	case "preview":
		a.auditPage("artifacts")
		a.detail.files[0].ReadVersion = a.detail.files[0].Version
		a.detail.filePreview = makePreview(a.detail.files[0], []byte("验收清单\n\n确认版本与来源，核对授权有效期。"))
	case "artifacts":
		a.detail = &workspaceDetail{library: true, space: hostclient.SpaceCard{Name: "交付物与证据"}, files: []hostclient.Artifact{
			{ID: "new", Name: "交付验收清单.md", Role: "deliverable", Version: "ac402cab1111eddf", Size: 1256, GrantState: "active", Grants: []hostclient.ArtifactGrant{{ID: "audit-link", ExpiresAtMs: time.Now().Add(time.Hour).UnixMilli()}}},
			{ID: "image", Name: "深色界面截图.png", Role: "evidence", Version: "58eabdbc90c0e3f2", Size: 48129, GrantState: "revoked"},
			{ID: "old", Name: "交付验收清单.md", Role: "evidence", Version: "34197c8613a436cb", Size: 1001, Superseded: true, Revoked: true},
			{ID: "withdrawn", Name: "草稿.pdf", Role: "deliverable", Version: "f177cfbac48486af", Size: 4217, Revoked: true},
		}}
	case "governance":
		rev := int64(3)
		a.spaces = []hostclient.SpaceRecord{{ID: sp.SpaceID, Name: sp.Name, Revision: &rev}}
		a.detail = &workspaceDetail{space: sp, tasks: append(append([]hostclient.TaskNode{}, sp.ActiveTasks...), sp.EndedTasks...), operation: "archive", preview: &hostclient.GovernanceResult{Preview: true, SourceRevision: &rev, Impact: &hostclient.GovernanceImpact{Active: []string{"active"}, SessionIDs: []string{"active", "ended"}, Artifacts: []string{"checklist"}}}}
	case "stale":
		a.workbench.Stale = true
		sp.SuggestedNextSteps = []string{"复核用量", "复核配对"}
		sp.TotalTasks, sp.StalledCount, sp.FailedCount, sp.AwaitingCount, sp.EndedCount = 5, 1, 1, 1, 2
		sp.ActiveTasks = append([]hostclient.TaskNode{}, sp.ActiveTasks...)
		sp.ActiveTasks = append(sp.ActiveTasks, hostclient.TaskNode{SessionID: "blocked", Title: "等待附件同步", State: "stalled"}, hostclient.TaskNode{SessionID: "approval", Title: "保存交付清单", State: "waiting_approval"})
		sp.EndedTasks = []hostclient.TaskNode{{SessionID: "failed", Title: "检查连接", State: "failed"}, {SessionID: "old", Title: "核对模型", State: "taken_over"}}
		a.workbench.InProgress[0] = sp
	case "workbench", "task", "review", "conclude", "retry":
		a.detail = &workspaceDetail{space: sp, tasks: append(append([]hostclient.TaskNode{}, sp.ActiveTasks...), sp.EndedTasks...), reason: "supplement", brief: hostclient.Brief{SpaceID: sp.SpaceID, Content: "核对会话、模型设置与用量页。\n\n验收要求：对照深色和浅色外观，逐页检查 Windows 原生窗口。"}, files: []hostclient.Artifact{{ID: "audit", Version: "ac402cab1111eddf", Name: "界面验收清单.md", Size: 1256, Role: "deliverable", SessionID: sp.ActiveTasks[0].SessionID}}}
		if page != "workbench" {
			a.detail.selected = sp.ActiveTasks[0].SessionID
			if page != "task" {
				t := &a.detail.tasks[0]
				t.State = "completed"
				t.AssignerSessionID = "root"
				t.TaskID = "audit"
				t.Generation = 1
				t.AssignedAt = 1
				t.ReportKey = "audit:1"
				t.Review = "awaitingConclusion"
				t.VerdictResult = "partial"
				t.VerdictRevision = 2
				a.detail.reason = "rework"
				a.detail.prompt = "补充浅色模式下的对比截图。"
				if page == "conclude" {
					t.VerdictClaim = 2
					t.VerdictResult = "pass"
					a.detail.prompt = ""
					a.detail.reason = "supplement"
				}
				if page == "retry" {
					t.State = "review_failed"
					t.Review = "failed"
					t.VerdictResult = ""
					t.ReportID = "audit"
					t.ReportPending = true
					t.ReportAttempts = 6
					a.detail.prompt = ""
				}
				sp.ActiveTasks = append([]hostclient.TaskNode(nil), sp.ActiveTasks...)
				sp.ActiveTasks[0] = *t
				sp.RunningCount, sp.AwaitingCount, sp.FailedCount = 0, 0, 0
				for _, row := range sp.ActiveTasks {
					switch row.State {
					case "running", "queued":
						sp.RunningCount++
					case "failed", "review_failed":
						sp.FailedCount++
					case "waiting_answer", "waiting_approval":
						sp.AwaitingCount++
					}
					if row.Review == "awaitingConclusion" {
						sp.AwaitingCount++
					}
				}
				sp.LatestProgress = t.Title + " · " + taskStatusText(*t)
				a.detail.space, a.workbench.InProgress[0] = sp, sp
			}
		}
	case "settings", "models":
		a.OpenSettings(TabUtility)
		if page == "models" {
			a.OpenModelSheetForAudit("magpie-local")
		}
	case "usage", "usage-light":
		a.OpenSettings(TabUsage)
	case "pairing":
		a.OpenSettings(TabPairing)
	case "assist":
		a.OpenSettings(TabAssist)
	case "update":
		a.OpenSettings(TabUpdate)
	}
}
