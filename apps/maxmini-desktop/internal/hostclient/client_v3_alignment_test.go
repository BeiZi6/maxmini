package hostclient

import (
	"encoding/json"
	"testing"
)

func TestCanonicalHostWorkbenchAndQuestionnaireDecoding(t *testing.T) {
	// Real host WorkbenchProjector JSON payload (inProgressSpaces / inactiveSpaces / asOfSeq / totalTaskCount / latestDeliverableName / string suggestedNextSteps)
	rawWB := `{
		"asOfSeq": 42,
		"inProgressSpaces": [{
			"spaceId": "sp-real",
			"name": "Sunny V3",
			"goal": "全量移植",
			"totalTaskCount": 5,
			"runningCount": 1,
			"awaitingCount": 1,
			"endedCount": 2,
			"failedCount": 1,
			"stalledCount": 0,
			"latestProgress": "已完成宿主机协议对齐",
			"suggestedNextSteps": "运行双端单测；核验 Windows 实拍",
			"activeTasks": [{
				"sessionId": "t-1",
				"spaceId": "sp-real",
				"title": "P1 安全审批",
				"state": "waiting_approval",
				"orbState": "awaiting",
				"latestDeliverableName": "SECURITY_AUDIT.md"
			}],
			"endedTasks": [{
				"sessionId": "t-0",
				"spaceId": "sp-real",
				"title": "协议表",
				"state": "completed"
			}]
		}],
		"inactiveSpaces": [{
			"spaceId": "sp-old",
			"name": "归档事项",
			"totalTaskCount": 2
		}]
	}`
	var wb WorkbenchSnapshot
	if err := json.Unmarshal([]byte(rawWB), &wb); err != nil {
		t.Fatalf("unmarshal workbench: %v", err)
	}
	if wb.CursorSeq != 42 || len(wb.InProgress) != 1 || len(wb.NoRecentActivity) != 1 {
		t.Fatalf("canonical workbench fields not decoded: %+v", wb)
	}
	sp := wb.InProgress[0]
	if sp.TotalTasks != 5 || sp.FailedCount != 1 || len(sp.EndedTasks) != 1 {
		t.Fatalf("unexpected space counts: %+v", sp)
	}
	if sp.ActiveTasks[0].LatestArtifact != "SECURITY_AUDIT.md" {
		t.Fatalf("expected latestDeliverableName mapped to LatestArtifact, got %q", sp.ActiveTasks[0].LatestArtifact)
	}
	if len(sp.SuggestedNextSteps) != 2 {
		t.Fatalf("expected string suggestedNextSteps split into 2 chips, got %+v", sp.SuggestedNextSteps)
	}

	// Real host questionnaire payload uses `requestId` (not `questionnaireId`)
	rawQ := `{"requestId":"ask-real-1","sessionId":"mvs_sunny_root","title":"发布确认","steps":[{"id":"s1","question":"选择模式","selectionMode":"single","options":[{"id":"opt-a","label":"方案A"}]}]}`
	var q QuestionnaireRequest
	if err := json.Unmarshal([]byte(rawQ), &q); err != nil {
		t.Fatalf("unmarshal questionnaire: %v", err)
	}
	if q.ID() != "ask-real-1" || q.RequestID != "ask-real-1" {
		t.Fatalf("expected canonical requestId=ask-real-1, got %+v", q)
	}
}
