package app

import (
	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"testing"
)

func TestTaskStatusReflectsReviewAndDelivery(t *testing.T) {
	for _, c := range []struct {
		row   hostclient.TaskNode
		label string
	}{
		{hostclient.TaskNode{State: "running"}, "执行中"},
		{hostclient.TaskNode{State: "completed", Review: "awaitingConclusion", VerdictResult: "partial"}, "待返工"},
		{hostclient.TaskNode{State: "completed", Review: "awaitingConclusion", VerdictResult: "pass"}, "待确认结论"},
		{hostclient.TaskNode{State: "completed", AwaitingSync: true}, "待同步"},
		{hostclient.TaskNode{State: "completed", ReportPending: true}, "待回传"},
		{hostclient.TaskNode{State: "completed", CompletionReason: "stalled"}, "异常停滞，已释放"},
		{hostclient.TaskNode{State: "future"}, "未知状态：future"},
	} {
		if label := taskStatusText(c.row); label != c.label {
			t.Errorf("%v => %q; want %q", c.row, label, c.label)
		}
	}
}
