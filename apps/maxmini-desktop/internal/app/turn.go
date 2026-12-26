package app

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient"
	"github.com/egoist/mygo/ui"
)

type stopState uint8

const (
	stopIdle stopState = iota
	stopSending
	stopAccepted
	stopConflict
)

// Only live generation owns a stop action. A send receipt (even with a turnId)
// may still be queued, and an assignment's lifecycle is independent of a turn.
type chatTurn struct {
	id   string
	stop stopState
}

func (a *App) turnToast(sessionID, text string) {
	if sessionID == a.activeSessionID {
		a.setToast(text)
		a.toastSessionID = sessionID
	}
}

func (a *App) viewStopGeneration(c *ui.Context, p Palette) {
	sid := a.activeSessionID
	turn := a.turns[sid]
	if turn == nil {
		return
	}
	ui.Row(c.Key("generation-actions")).FillWidth().Justify(ui.Center).AlignItems(ui.Center).Gap(8).Children(func() {
		label := "停止生成"
		switch turn.stop {
		case stopSending:
			label = "正在提交…"
		case stopAccepted, stopConflict:
			text := "正在停止生成…"
			if turn.stop == stopConflict {
				text = "本轮已结束或正在停止"
			}
			ui.Text(c, text).FontSize(12).TextColor(p.SecondaryFg)
			ui.Button(c.Key("refresh-generation"), "刷新对话").Disabled(a.audit).OnClick(func() {
				if a.turns[sid] == turn {
					a.loadSessionMessages(sid, false)
				}
			})
			return
		}
		ui.Button(c.Key("stop-generation-"+sid+"\x00"+turn.id), label).
			Disabled(a.audit || turn.stop != stopIdle).Tooltip("仅停止本轮生成，保留已交付内容和排队消息").
			OnClick(func() { a.stopGeneration(sid, turn) })
	})
}

func (a *App) stopGeneration(sid string, turn *chatTurn) {
	if a.audit || a.activeSessionID != sid || turn == nil || a.turns[sid] != turn || turn.stop != stopIdle {
		return
	}
	turn.stop = stopSending
	client, id := a.client, turn.id
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		err := client.CancelTurn(ctx, sid, id)
		a.runOnUI(func() { a.applyStopReply(sid, turn, err) })
	}()
}

func (a *App) applyStopReply(sid string, turn *chatTurn, err error) {
	// A terminal event (possibly followed by the next queued turn) can win
	// the race with HTTP. Never apply that response to its successor.
	if a.quitting.Load() || a.turns[sid] != turn || turn.stop != stopSending {
		return
	}
	switch {
	case err == nil:
		turn.stop = stopAccepted
		a.turnToast(sid, "停止请求已受理，等待本轮结束")
	case hostclient.IsStatus(err, http.StatusConflict):
		turn.stop = stopConflict
		a.turnToast(sid, "本轮已结束或正在停止，正在刷新对话")
		a.loadSessionMessages(sid, false)
	default:
		turn.stop = stopIdle
		a.turnToast(sid, "停止请求未获确认，请重试")
	}
}

// A tab can start receiving WS messages while its history is loading. Keep
// those live rows, including multiple delivered segments of the same turn,
// rather than replacing them with the host's single aggregated answer.
func (a *App) applySessionMessages(sid string, turn *chatTurn, refreshStop, reconcile bool, msgs []hostclient.ChatMessage) {
	if a.turns[sid] == turn && turn != nil && (refreshStop || reconcile && turn.stop == stopIdle && !a.wsConnected) {
		a.discardDraft(turnEvent{SessionID: sid, TurnID: turn.id})
		delete(a.turns, sid)
		if refreshStop {
			text := "对话已刷新"
			if turn.stop == stopConflict {
				text = "本轮已结束或正在停止，已刷新对话"
			}
			a.turnToast(sid, text)
		}
	}
	if len(a.messages) == 0 {
		a.messages = msgs
		return
	}
	if !refreshStop && a.turns[sid] == nil && turn == nil && !a.sending[sid] && !a.hasActiveStream() {
		a.messages = msgs
		return
	}
	// A user send and a turn ending can also win the race with this GET.
	ids, delivered := map[string]bool{}, map[string]bool{}
	for _, m := range a.messages {
		ids[m.ID] = true
		if m.Role == "assistant" && !m.Streaming && m.TurnID != "" {
			delivered[m.TurnID] = true
		}
	}
	for _, m := range msgs {
		if ids[m.ID] || m.Role == "assistant" && delivered[m.TurnID] {
			continue
		}
		a.messages = append(a.messages, m)
	}
	slices.SortStableFunc(a.messages, func(x, y hostclient.ChatMessage) int {
		return cmp.Compare(x.CreatedAtMs, y.CreatedAtMs)
	})
}

type turnEvent struct {
	SessionID, TurnID, Status    string
	DeltaText, Delta, Summary    string
	Mode, ResolvedEffort, Reason string
	LatencyMs                    int
	Markdown, ToolCallID         string
	SegmentIndex                 int
}

func (p turnEvent) isDraft(m hostclient.ChatMessage) bool {
	return m.SessionID == p.SessionID && m.TurnID == p.TurnID && m.Role == "assistant" && m.Streaming
}

func (a *App) discardDraft(p turnEvent) {
	a.messages = slices.DeleteFunc(a.messages, func(m hostclient.ChatMessage) bool {
		if !p.isDraft(m) {
			return false
		}
		delete(a.thinkingExpanded, m.ID)
		return true
	})
}

func (a *App) applyTurnFrame(frame hostclient.EventFrame) {
	var p turnEvent
	if json.Unmarshal(frame.Payload, &p) != nil || strings.TrimSpace(p.SessionID) == "" || strings.TrimSpace(p.TurnID) == "" {
		return
	}
	sid, id := p.SessionID, p.TurnID
	turn := a.turns[sid]
	visible := sid == a.activeSessionID
	switch frame.Type {
	case "bunny.turn.started":
		if turn == nil || turn.id != id {
			if a.toastSessionID == sid {
				a.setToast("")
			}
			if visible && turn != nil {
				a.discardDraft(turnEvent{SessionID: sid, TurnID: turn.id})
			}
			a.turns[sid] = &chatTurn{id: id}
		}
		return
	case "bunny.turn.ended":
		if p.Status != "completed" && p.Status != "cancelled" && p.Status != "failed" {
			return
		}
		if visible {
			a.discardDraft(p)
		}
		if turn == nil || turn.id != id {
			return
		}
		delete(a.turns, sid)
		if a.toastSessionID == sid {
			a.setToast("")
		}
		if p.Status == "cancelled" {
			a.turnToast(sid, "已停止生成")
		} else if turn.stop != stopIdle {
			a.turnToast(sid, "本轮已结束")
		}
		return
	case "bunny.assistant.response_discarded":
		if visible {
			a.discardDraft(p)
		}
		return
	case "bunny.message.committed", "bunny.message.final":
		if visible && p.Markdown != "" {
			a.commitSegment(p, frame)
		}
		return
	}
	if (frame.Type == "bunny.message.delta" && p.DeltaText == "") || (frame.Type == "bunny.turn.thinking_delta" && p.Delta == "") {
		return
	}
	// Reconnecting mid-turn can miss started. Only actual generation events
	// can restore that state, never the last user message or queue metadata.
	if turn == nil {
		a.turns[sid] = &chatTurn{id: id}
	} else if turn.id != id {
		return
	}
	if !visible {
		return
	}
	i := len(a.messages) - 1
	for i >= 0 && !p.isDraft(a.messages[i]) {
		i--
	}
	if i == -1 {
		i = len(a.messages)
		a.messages = append(a.messages, hostclient.ChatMessage{
			ID: "stream-" + id, SessionID: sid, TurnID: id, Role: "assistant", StewardName: "Sunny",
			CreatedAtMs: frame.Ts, Streaming: true,
		})
	}
	m := &a.messages[i]
	switch frame.Type {
	case "bunny.message.delta":
		m.Markdown += p.DeltaText
	case "bunny.turn.thinking_delta":
		m.ThinkingText += p.Delta
	case "bunny.turn.effort_decided":
		m.EffortMode, m.EffortResolved = p.Mode, p.ResolvedEffort
		m.EffortReason, m.EffortLatencyMs = p.Reason, p.LatencyMs
	case "bunny.turn.tool_progress":
		m.ToolProgress = p.Summary
	}
}

func (a *App) commitSegment(p turnEvent, frame hostclient.EventFrame) {
	// Tool call IDs such as __final__ can repeat on every turn.
	id := fmt.Sprintf("msg-%s-%d", p.TurnID, frame.Seq)
	if p.ToolCallID != "" {
		id = fmt.Sprintf("msg-%s:%s:%d", p.TurnID, p.ToolCallID, p.SegmentIndex)
	}
	for _, m := range a.messages {
		if m.SessionID == p.SessionID && m.TurnID == p.TurnID && m.ID == id && !m.Streaming {
			return
		}
	}
	i := slices.IndexFunc(a.messages, p.isDraft)
	if i < 0 {
		i = len(a.messages)
		a.messages = append(a.messages, hostclient.ChatMessage{SessionID: p.SessionID, TurnID: p.TurnID, Role: "assistant", StewardName: "Sunny", CreatedAtMs: frame.Ts})
	}
	m := &a.messages[i]
	if a.thinkingExpanded[m.ID] {
		a.thinkingExpanded[id] = true
	}
	delete(a.thinkingExpanded, m.ID)
	m.ID, m.Markdown, m.Streaming, m.ToolProgress = id, p.Markdown, false, ""
}
