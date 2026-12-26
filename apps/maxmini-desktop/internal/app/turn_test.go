package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
)

func turnFrame(a *App, kind, session, turn string, fields map[string]any) {
	if fields == nil {
		fields = map[string]any{}
	}
	fields["sessionId"], fields["turnId"] = session, turn
	payload, _ := json.Marshal(fields)
	a.applyEventFrame(hostclient.EventFrame{Type: "bunny." + kind, Payload: payload})
}

func TestDiscardOnlyUncommittedTurnStream(t *testing.T) {
	a := New(Config{HostOrigin: "audit://offline"})
	sid := a.activeSessionID
	turnFrame(a, "turn.started", sid, "turn", nil)
	turnFrame(a, "message.delta", sid, "turn", map[string]any{"deltaText": "草稿"})
	turnFrame(a, "message.committed", sid, "turn", map[string]any{"toolCallId": "send", "segmentIndex": 0, "markdown": "已交付"})
	turnFrame(a, "turn.thinking_delta", sid, "turn", map[string]any{"delta": "待废弃的思考"})
	turnFrame(a, "message.delta", sid, "turn", map[string]any{"deltaText": "待废弃的正文"})
	turnFrame(a, "turn.tool_progress", sid, "turn", map[string]any{"summary": "工具进度"})
	turnFrame(a, "assistant.response_discarded", "other", "turn", nil)
	turnFrame(a, "assistant.response_discarded", sid, "other", nil)
	if len(a.messages) != 2 || a.messages[0].Streaming || a.messages[1].Markdown != "待废弃的正文" {
		t.Fatalf("committed message and retry must be independent: %+v", a.messages)
	}
	a.messages = append(a.messages, hostclient.ChatMessage{ID: "next", SessionID: sid, TurnID: "queued", Role: "user", Text: "排队中"})
	turnFrame(a, "assistant.response_discarded", sid, "turn", nil)
	if len(a.messages) != 2 || a.messages[0].Markdown != "已交付" || a.messages[0].ThinkingText != "" || a.messages[1].ID != "next" {
		t.Fatalf("discard lost delivered content or leaked provisional content: %+v", a.messages)
	}
	turnFrame(a, "message.delta", sid, "turn", map[string]any{"deltaText": "重试成功"})
	turnFrame(a, "message.committed", sid, "turn", map[string]any{"toolCallId": "send", "segmentIndex": 1, "markdown": "重试成功"})
	turnFrame(a, "turn.ended", sid, "turn", map[string]any{"status": "completed"})
	if len(a.messages) != 3 || a.messages[2].Streaming || a.messages[2].Markdown != "重试成功" || a.messages[0].ID == a.messages[2].ID {
		t.Fatalf("subsequent segment overwrote an earlier delivery: %+v", a.messages)
	}
}

func TestStopGenerationFollowsCurrentSessionTurn(t *testing.T) {
	a := New(Config{HostOrigin: "audit://offline"})
	sid := a.activeSessionID
	a.optimizing, a.nextTurn, a.sending[sid] = true, true, true
	a.messages = []hostclient.ChatMessage{{SessionID: sid, ID: "q", TurnID: "queued", Role: "user", Text: "下一轮"}}
	tester := ui.NewTester(a.View, 1200, 800)
	check := func(want bool) {
		t.Helper()
		tester.Frame()
		tester.Frame()
		if _, ok := tester.Find("停止生成"); ok != want {
			t.Fatalf("stop visible = %t, want %t", ok, want)
		}
	}
	turnFrame(a, "turn.started", "other", "live", nil)
	check(false)
	turnFrame(a, "turn.started", sid, "live", nil)
	check(true)
	turnFrame(a, "turn.ended", "other", "live", map[string]any{"status": "cancelled"})
	turnFrame(a, "turn.ended", sid, "old", map[string]any{"status": "cancelled"})
	check(true)
	turnFrame(a, "turn.ended", sid, "live", map[string]any{"status": "cancelled"})
	check(false)
	if a.statusToast != "已停止生成" || !a.nextTurn || !a.sending[sid] || len(a.messages) != 1 {
		t.Fatalf("wrong terminal feedback or queue mutated: %q %+v", a.statusToast, a.messages)
	}
	turnFrame(a, "turn.started", sid, "queued", nil)
	check(true)
}

func TestStopGenerationClickSendsOnceForLiveTurn(t *testing.T) {
	var count atomic.Int32
	requested := make(chan string, 2)
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		requested <- r.Method + " " + r.URL.Path
		<-release
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte(`{"accepted":true,"sessionId":"mvs_sunny_root","turnId":"live"}`))
	}))
	defer srv.Close()
	defer close(release)
	a := New(Config{HostOrigin: srv.URL})
	sid := a.activeSessionID
	a.draftText, a.nextTurn = "不要清空我", true
	turnFrame(a, "turn.started", sid, "live", nil)
	a.messages = append(a.messages, hostclient.ChatMessage{SessionID: sid, ID: "queued", Role: "user", TurnID: "later"})
	tester := ui.NewTester(a.View, 1200, 800)
	tester.Frame()
	if err := tester.Click("停止生成"); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-requested:
		if got != "POST /api/v1/bunny/sessions/mvs_sunny_root/turns/live/cancel" {
			t.Fatal(got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no cancellation sent")
	}
	tester.Frame()
	if err := tester.Click("正在提交…"); err != nil {
		t.Fatal(err)
	}
	turnFrame(a, "turn.ended", sid, "live", map[string]any{"status": "cancelled"})
	turnFrame(a, "turn.started", sid, "later", nil)
	tester.Frame()
	if count.Load() != 1 || a.draftText != "不要清空我" || !a.nextTurn || !tester.HasText("停止生成") {
		t.Fatal("duplicate request, draft lost or next turn blocked")
	}
}

func TestStopGenerationWaitsForMatchingEnd(t *testing.T) {
	a := New(Config{HostOrigin: "audit://offline"})
	sid := a.activeSessionID
	turnFrame(a, "message.delta", sid, "t1", map[string]any{"deltaText": "尚未交付"})
	first := a.turns[sid]
	first.stop = stopSending
	a.applyStopReply(sid, first, nil)
	if first.stop != stopAccepted || a.statusToast != "停止请求已受理，等待本轮结束" || len(a.messages) != 1 || !a.messages[0].Streaming {
		t.Fatal("accepted request was treated as completion")
	}
	turnFrame(a, "turn.started", sid, "t1", nil)
	turnFrame(a, "turn.ended", sid, "t1", map[string]any{"status": "unknown"})
	turnFrame(a, "assistant.response_discarded", sid, "t1", nil)
	if a.turns[sid] != first || first.stop != stopAccepted || len(a.messages) != 0 {
		t.Fatal("discard must not end the turn or re-enable cancellation")
	}
	turnFrame(a, "turn.ended", sid, "t1", map[string]any{"status": "completed"})
	if a.statusToast == "已停止生成" || a.turns[sid] != nil {
		t.Fatal("normal completion was reported as cancelled")
	}
	turnFrame(a, "turn.started", sid, "t2", nil)
	second := a.turns[sid]
	first.stop = stopSending
	a.applyStopReply(sid, first, nil)
	if a.turns[sid] != second || second.stop != stopIdle || a.statusToast != "" {
		t.Fatal("late response changed a subsequent turn")
	}
	second.stop = stopSending
	a.applyStopReply(sid, second, &hostclient.HTTPError{Status: 503})
	if second.stop != stopIdle || a.statusToast != "停止请求未获确认，请重试" {
		t.Fatal("failed stop did not allow retry")
	}
	a.activeSessionID = "another"
	second.stop = stopSending
	a.applyStopReply(sid, second, &hostclient.HTTPError{Status: 409})
	if second.stop != stopConflict || a.turns["another"] != nil || a.toastSessionID == "another" {
		t.Fatal("conflict for hidden tab affected current session")
	}
}

func TestTurnCommitIdentityAcrossTurns(t *testing.T) {
	a := New(Config{HostOrigin: "audit://offline"})
	sid := a.activeSessionID
	for _, id := range []string{"one", "two"} {
		turnFrame(a, "turn.started", sid, id, nil)
		for range 2 {
			turnFrame(a, "message.committed", sid, id, map[string]any{"toolCallId": "__final__", "markdown": id})
		}
		turnFrame(a, "turn.ended", sid, id, map[string]any{"status": "completed"})
	}
	if len(a.messages) != 2 || a.messages[0].ID == a.messages[1].ID || a.messages[0].Markdown != "one" || a.messages[1].Markdown != "two" {
		t.Fatalf("delivery identity lost: %+v", a.messages)
	}
}

func TestStopGenerationRefreshKeepsDeliveredAndNewerTurns(t *testing.T) {
	a := New(Config{HostOrigin: "audit://offline"})
	sid := a.activeSessionID
	turnFrame(a, "turn.started", sid, "first", nil)
	turnFrame(a, "message.committed", sid, "first", map[string]any{"toolCallId": "send", "markdown": "已交付"})
	turnFrame(a, "message.delta", sid, "first", map[string]any{"deltaText": "临时"})
	first := a.turns[sid]
	first.stop = stopConflict
	a.applySessionMessages(sid, first, true, false, nil)
	if len(a.messages) != 1 || a.messages[0].Markdown != "已交付" || a.turns[sid] != nil || a.statusToast == "已停止生成" {
		t.Fatalf("bad conflict resolution: %+v, %q", a.messages, a.statusToast)
	}
	turnFrame(a, "turn.started", sid, "second", nil)
	turnFrame(a, "message.delta", sid, "second", map[string]any{"deltaText": "新回合"})
	a.applySessionMessages(sid, first, true, false, []hostclient.ChatMessage{
		{SessionID: sid, ID: "history", TurnID: "past", Role: "user", Text: "更早的消息", CreatedAtMs: -1},
		{SessionID: sid, ID: "snapshot", TurnID: "first", Role: "assistant", Markdown: "已交付"},
	})
	if len(a.messages) != 3 || a.messages[0].ID != "history" || a.messages[2].Markdown != "新回合" || a.turns[sid].id != "second" {
		t.Fatalf("late refresh erased new turn or duplicated old delivery: %+v", a.messages)
	}
}
