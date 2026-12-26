package hostclient

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestReviewIdentityAndGate(t *testing.T) {
	task := TaskNode{SessionID: "worker", AssignerSessionID: "owner", TaskID: "task", ReportKey: "k", Generation: 3, AssignedAt: 123, Review: "awaitingConclusion", VerdictRevision: 4, VerdictResult: "partial"}
	calls := 0
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		var b map[string]any
		if json.NewDecoder(r.Body).Decode(&b) != nil || b["taskId"] != "task" || b["assignerSessionId"] != "owner" || b["assignedAt"] != float64(123) || b["generation"] != float64(3) || b["revision"] != float64(4) || b["reportKey"] != "k" || b["requestId"] != "once" {
			t.Errorf("missing identity: %+v", b)
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer s.Close()
	c := New(s.URL)
	do := func(action string) error { return c.TaskAction(t.Context(), task, action, "rework", "fix", "once") }
	if do("conclude") == nil || do("claim-verdict") != nil {
		t.Fatal("claim gate")
	}
	task.VerdictClaim = 4
	if do("conclude") == nil || do("append") != nil {
		t.Fatal("partial gate")
	}
	task.VerdictResult = "pass"
	if do("conclude") != nil {
		t.Fatal("pass")
	}
	task.Review = "failed"
	if do("retry-review") != nil || calls != 4 {
		t.Fatal("retry")
	}
}
