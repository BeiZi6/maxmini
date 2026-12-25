package inputlane

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
)

func TestEpochGuardFullScreenAndSingleWindowRules(t *testing.T) {
	disp := protocol.TargetDescriptor{Kind: "display", ID: 0, Title: "Primary"}
	g := NewEpochGuard(disp, protocol.SourceSize{W: 1920, H: 1080, Scale: 1.0})

	// Same display geometry -> no bump
	if st, bumped := g.Update(disp, protocol.SourceSize{W: 1920, H: 1080, Scale: 1.0}, false); bumped || st.EpochID != 1 {
		t.Fatalf("expected no bump on identical geometry, got bumped=%v epoch=%d", bumped, st.EpochID)
	}

	// Full-screen DPI change -> bumps to 2
	if st, bumped := g.Update(disp, protocol.SourceSize{W: 1920, H: 1080, Scale: 1.5}, false); !bumped || st.EpochID != 2 {
		t.Fatalf("expected bump on DPI scale change, got bumped=%v epoch=%d", bumped, st.EpochID)
	}

	// Switch to single window -> bumps to 3
	win := protocol.TargetDescriptor{Kind: "window", ID: 4812, AppName: "Cursor", Title: "maxmini"}
	if st, bumped := g.Update(win, protocol.SourceSize{W: 1200, H: 800, Scale: 1.0}, false); !bumped || st.EpochID != 3 {
		t.Fatalf("expected bump on target switch, got bumped=%v epoch=%d", bumped, st.EpochID)
	}

	// Single window tiny jitter (<= 4px and <= 1%) / pure translation -> NO bump
	if st, bumped := g.Update(win, protocol.SourceSize{W: 1203, H: 802, Scale: 1.0}, false); bumped || st.EpochID != 3 {
		t.Fatalf("pure translation / sub-threshold jitter should not bump epoch, got bumped=%v epoch=%d", bumped, st.EpochID)
	}

	// Single window resize > 1% -> bumps to 4
	if st, bumped := g.Update(win, protocol.SourceSize{W: 1320, H: 800, Scale: 1.0}, false); !bumped || st.EpochID != 4 {
		t.Fatalf("expected bump on window resize > 1%%, got bumped=%v epoch=%d", bumped, st.EpochID)
	}

	// Secure desktop transition -> bumps to 5
	if st, bumped := g.Update(win, protocol.SourceSize{W: 1320, H: 800, Scale: 1.0}, true); !bumped || st.EpochID != 5 {
		t.Fatalf("expected bump on secureDesktop transition, got bumped=%v epoch=%d", bumped, st.EpochID)
	}

	// Validate rejects when secure desktop is active and unprivileged
	if ok, dropped, cur := g.Validate(5, false); ok || dropped != "secure_desktop_blocked" || cur != 5 {
		t.Fatalf("expected secure_desktop_blocked, got ok=%v dropped=%s cur=%d", ok, dropped, cur)
	}
	// Validate rejects stale epochId
	if ok, dropped, cur := g.Validate(3, true); ok || dropped != "epoch_mismatch" || cur != 5 {
		t.Fatalf("expected epoch_mismatch, got ok=%v dropped=%s cur=%d", ok, dropped, cur)
	}
}

func TestInputAckLaneOrderingAntiReplayAndTimeout(t *testing.T) {
	if DefaultAckTimeout != 3500*time.Millisecond {
		t.Fatalf("DefaultAckTimeout must be 3500ms, got %v", DefaultAckTimeout)
	}

	g := NewEpochGuard(protocol.TargetDescriptor{Kind: "display", ID: 0}, protocol.SourceSize{W: 1920, H: 1080, Scale: 1})
	var mu sync.Mutex
	var acks []protocol.InputAck
	doneCh := make(chan protocol.InputAck, 10)

	lane := NewLane(g, 120*time.Millisecond, false, func(ack protocol.InputAck) {
		mu.Lock()
		acks = append(acks, ack)
		mu.Unlock()
		doneCh <- ack
	})
	defer lane.Close()

	// seq=1 valid click
	if !lane.Submit(Task{Seq: 1, EpochID: 1, Exec: func(ctx context.Context) error { return nil }}) {
		t.Fatalf("expected seq=1 accepted")
	}
	// Duplicate replay seq=1 rejected immediately
	if lane.Submit(Task{Seq: 1, EpochID: 1}) {
		t.Fatalf("expected replay seq=1 rejected")
	}
	// Stale epoch seq=2 returns epoch_mismatch
	if !lane.Submit(Task{Seq: 2, EpochID: 99}) {
		t.Fatalf("expected seq=2 accepted into lane for epoch check")
	}
	// Slow exec seq=3 triggers timeout ack
	if !lane.Submit(Task{Seq: 3, EpochID: 1, Exec: func(ctx context.Context) error {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(500 * time.Millisecond):
			return nil
		}
	}}) {
		t.Fatalf("expected seq=3 accepted")
	}

	got := make(map[uint64]protocol.InputAck)
	for i := 0; i < 3; i++ {
		select {
		case ack := <-doneCh:
			got[ack.Seq] = ack
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for acks, got=%+v", got)
		}
	}
	if !got[1].OK || got[1].Dropped != "" {
		t.Fatalf("expected seq=1 ok, got %+v", got[1])
	}
	if got[2].OK || got[2].Dropped != "epoch_mismatch" || got[2].CurrentEpochID != 1 {
		t.Fatalf("expected seq=2 epoch_mismatch, got %+v", got[2])
	}
	if got[3].OK || got[3].Dropped != "timeout" {
		t.Fatalf("expected seq=3 timeout, got %+v", got[3])
	}
}
