package app

import (
	"context"
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"strings"
	"time"
)

func (a *App) requestSource(id, space string) string {
	title := id
	for _, s := range a.chatSessions {
		if s.SessionID == id {
			title = s.Title
			break
		}
	}
	for _, sp := range a.workbench.InProgress {
		if sp.SpaceID == space {
			return sp.Name + " · " + title
		}
	}
	return title
}
func (a *App) questionAnswers(q hostclient.QuestionnaireRequest) []map[string]any {
	answers := make([]map[string]any, 0, len(q.Steps))
	seen := map[string]bool{}
	for _, s := range q.Steps {
		if seen[s.ID] || s.ID == "" {
			return nil
		}
		seen[s.ID] = true
		ids := append([]string{}, a.questSelectedIDs[q.ID()][s.ID]...)
		var text string
		if value := a.questFreeText[q.ID()][s.ID]; value != nil {
			text = strings.TrimSpace(*value)
		}
		if text != "" && (s.AllowFreeText != nil && !*s.AllowFreeText || s.AllowFreeText == nil && len(ids) == 0 && len(s.Options) > 0) {
			return nil
		}
		if len(ids) == 0 && text == "" || len(ids) > 1 && s.SelectionMode != "multiple" {
			return nil
		}
		valid := map[string]bool{}
		for _, o := range s.Options {
			valid[o.ID] = o.ID != ""
		}
		for _, id := range ids {
			if !valid[id] {
				return nil
			}
			delete(valid, id)
		}
		answers = append(answers, map[string]any{"stepId": s.ID, "selectedOptionIds": ids, "freeText": text})
	}
	return answers
}
func (a *App) submitQuestions(q hostclient.QuestionnaireRequest, answers []map[string]any) {
	id := q.ID()
	if a.audit || a.pendingBusy[id] || q.ExpiresAtMs > 0 && time.Now().UnixMilli() >= q.ExpiresAtMs {
		return
	}
	a.pendingBusy[id] = true
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		reply, err := a.client.SubmitQuestionnaire(ctx, q, answers)
		a.runOnUI(func() {
			delete(a.pendingBusy, id)
			for _, current := range a.questionnaires {
				if current.ID() == id && current.Version != q.Version {
					return
				}
			}
			if reply.AlreadyAnswered {
				a.removeQuestionnaire(id)
				a.setToast("该问卷已由其他设备提交")
				return
			}
			if err != nil {
				a.setToast("问卷处理失败，已保留回答：" + err.Error())
				return
			}
			a.removeQuestionnaire(id)
		})
	}()
}
func (a *App) addQuestion(q hostclient.QuestionnaireRequest) bool {
	if q.ID() == "" || (q.Status != "" && q.Status != "pending") {
		return false
	}
	for i, v := range a.questionnaires {
		if v.ID() == q.ID() {
			if q.Version > v.Version {
				a.questionnaires[i] = q
				delete(a.questSelectedIDs, q.ID())
				delete(a.questFreeText, q.ID())
			}
			return false
		}
	}
	a.questionnaires = append(a.questionnaires, q)
	return true
}
func (a *App) addApproval(r hostclient.PermissionRequest) bool {
	if r.RequestID == "" || (r.Status != "" && r.Status != "pending") {
		return false
	}
	for i, v := range a.approvals {
		if v.RequestID == r.RequestID {
			if r.Version > v.Version {
				a.approvals[i] = r
			}
			return false
		}
	}
	a.approvals = append(a.approvals, r)
	return true
}
