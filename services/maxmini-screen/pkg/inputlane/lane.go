package inputlane

import (
	"context"
	"errors"
	"math"
	"sync"
	"time"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
)

const DefaultAckTimeout = 3500 * time.Millisecond

// GeometryState tracks the active capture geometry for epochId invalidation rules.
type GeometryState struct {
	EpochID       uint64
	Target        protocol.TargetDescriptor
	SourceSize    protocol.SourceSize
	SecureDesktop bool
}

// EpochGuard enforces full-screen and single-window coordinate epoch matching.
// Pure translation of a single window without size change does NOT bump epochId.
type EpochGuard struct {
	mu    sync.RWMutex
	state GeometryState
}

// NewEpochGuard initializes an EpochGuard at epochId = 1.
func NewEpochGuard(initial protocol.TargetDescriptor, size protocol.SourceSize) *EpochGuard {
	if size.W <= 0 {
		size.W = 1920
	}
	if size.H <= 0 {
		size.H = 1080
	}
	if size.Scale <= 0 {
		size.Scale = 1.0
	}
	return &EpochGuard{
		state: GeometryState{
			EpochID:       1,
			Target:        initial,
			SourceSize:    size,
			SecureDesktop: false,
		},
	}
}

// State returns the current GeometryState snapshot.
func (g *EpochGuard) State() GeometryState {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.state
}

// Update evaluates whether the new observation represents a material coordinate mismatch
// and increments epochId only when required by Section 4.3.4 rules.
func (g *EpochGuard) Update(target protocol.TargetDescriptor, size protocol.SourceSize, secureDesktop bool) (GeometryState, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()

	prev := g.state
	bump := false

	// Rule 1: Capture target changed (kind or id).
	if target.Kind != prev.Target.Kind || target.ID != prev.Target.ID {
		bump = true
	}

	// Rule 2: Desktop security transition (normal <-> Winlogon/UAC secure desktop).
	if secureDesktop != prev.SecureDesktop {
		bump = true
	}

	if !bump && size.W > 0 && size.H > 0 {
		if target.Kind == "window" {
			// Rule 4: Single-window mode bumps if width/height changes by > max(4px, 1%).
			// Pure window translation on screen preserves relative [0,1] coords and does not bump.
			wThresh := math.Max(4.0, float64(prev.SourceSize.W)*0.01)
			hThresh := math.Max(4.0, float64(prev.SourceSize.H)*0.01)
			if math.Abs(float64(size.W-prev.SourceSize.W)) > wThresh ||
				math.Abs(float64(size.H-prev.SourceSize.H)) > hThresh {
				bump = true
			}
		} else {
			// Rule 3: Full-screen mode bumps on any resolution or DPI scale change.
			if size.W != prev.SourceSize.W || size.H != prev.SourceSize.H ||
				math.Abs(size.Scale-prev.SourceSize.Scale) > 0.01 {
				bump = true
			}
		}
	}

	if target.Kind != "" {
		g.state.Target = target
	}
	if size.W > 0 && size.H > 0 {
		g.state.SourceSize = size
	}
	g.state.SecureDesktop = secureDesktop

	if bump {
		g.state.EpochID++
	}
	return g.state, bump
}

// BumpExplicit forces an epoch increment (e.g. window closed/minimized or manual reset).
func (g *EpochGuard) BumpExplicit(target protocol.TargetDescriptor, size protocol.SourceSize, secureDesktop bool) GeometryState {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.state.EpochID++
	if target.Kind != "" {
		g.state.Target = target
	}
	if size.W > 0 && size.H > 0 {
		g.state.SourceSize = size
	}
	g.state.SecureDesktop = secureDesktop
	return g.state
}

// Validate checks an incoming event's epochId against current geometry state.
func (g *EpochGuard) Validate(epochID uint64, allowSecureDesktop bool) (ok bool, dropped string, current uint64) {
	g.mu.RLock()
	defer g.mu.RUnlock()
	if g.state.SecureDesktop && !allowSecureDesktop {
		return false, "secure_desktop_blocked", g.state.EpochID
	}
	if epochID != g.state.EpochID {
		return false, "epoch_mismatch", g.state.EpochID
	}
	return true, "", g.state.EpochID
}

// Task represents one ordered input operation executed inside InputAckLane.
type Task struct {
	Seq          uint64
	EpochID      uint64
	Coalesceable bool
	Exec         func(ctx context.Context) error
}

// Lane serializes remote input commands in strict sequence order with anti-replay,
// epoch gating, coalescing for high-frequency pointer moves/scrolls, and 3500ms ACK timeout.
type Lane struct {
	mu                 sync.Mutex
	guard              *EpochGuard
	allowSecureDesktop bool
	ackTimeout         time.Duration
	lastSeq            uint64
	pendingCoalesced   *Task
	queue              []Task
	notify             chan struct{}
	stopCh             chan struct{}
	doneCh             chan struct{}
	onAck              func(protocol.InputAck)
	closed             bool
}

// NewLane starts a background serial worker for one screen WebSocket session.
func NewLane(guard *EpochGuard, ackTimeout time.Duration, allowSecureDesktop bool, onAck func(protocol.InputAck)) *Lane {
	if ackTimeout <= 0 {
		ackTimeout = DefaultAckTimeout
	}
	l := &Lane{
		guard:              guard,
		allowSecureDesktop: allowSecureDesktop,
		ackTimeout:         ackTimeout,
		notify:             make(chan struct{}, 1),
		stopCh:             make(chan struct{}),
		doneCh:             make(chan struct{}),
		onAck:              onAck,
	}
	go l.run()
	return l
}

// Submit enqueues an input task into the ordered non-replay lane.
// Non-monotonic seq values are rejected immediately to guarantee non-replay.
func (l *Lane) Submit(task Task) bool {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return false
	}
	if task.Seq == 0 || task.Seq <= l.lastSeq {
		// Replay or out-of-order stale seq: drop safely without re-executing.
		l.mu.Unlock()
		return false
	}
	l.lastSeq = task.Seq

	if task.Coalesceable {
		// Replace any older queued coalesceable move/scroll instead of replaying stale trails.
		if l.pendingCoalesced != nil {
			prevSeq := l.pendingCoalesced.Seq
			l.pendingCoalesced = &task
			l.mu.Unlock()
			if l.onAck != nil {
				l.onAck(protocol.InputAck{Type: "input_ack", Seq: prevSeq, OK: true})
			}
			l.signal()
			return true
		}
		l.pendingCoalesced = &task
	} else {
		// Flush any coalesced move before executing a discrete click/key so pointer lands accurately.
		if l.pendingCoalesced != nil {
			l.queue = append(l.queue, *l.pendingCoalesced)
			l.pendingCoalesced = nil
		}
		l.queue = append(l.queue, task)
	}
	l.mu.Unlock()
	l.signal()
	return true
}

func (l *Lane) signal() {
	select {
	case l.notify <- struct{}{}:
	default:
	}
}

// Close drains and terminates the lane cleanly on session disconnect.
func (l *Lane) Close() {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return
	}
	l.closed = true
	l.queue = nil
	l.pendingCoalesced = nil
	close(l.stopCh)
	l.mu.Unlock()
	<-l.doneCh
}

func (l *Lane) popNext() (Task, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.queue) > 0 {
		t := l.queue[0]
		l.queue = l.queue[1:]
		return t, true
	}
	if l.pendingCoalesced != nil {
		t := *l.pendingCoalesced
		l.pendingCoalesced = nil
		return t, true
	}
	return Task{}, false
}

func (l *Lane) run() {
	defer close(l.doneCh)
	for {
		task, ok := l.popNext()
		if !ok {
			select {
			case <-l.stopCh:
				return
			case <-l.notify:
				continue
			}
		}
		ack := l.executeOne(task)
		if l.onAck != nil {
			l.onAck(ack)
		}
	}
}

func (l *Lane) executeOne(task Task) protocol.InputAck {
	ok, dropped, curEpoch := l.guard.Validate(task.EpochID, l.allowSecureDesktop)
	if !ok {
		return protocol.InputAck{
			Type:           "input_ack",
			Seq:            task.Seq,
			OK:             false,
			Dropped:        dropped,
			CurrentEpochID: curEpoch,
		}
	}
	if task.Exec == nil {
		return protocol.InputAck{Type: "input_ack", Seq: task.Seq, OK: true}
	}

	ctx, cancel := context.WithTimeout(context.Background(), l.ackTimeout)
	defer cancel()
	errCh := make(chan error, 1)
	go func() {
		errCh <- task.Exec(ctx)
	}()

	select {
	case err := <-errCh:
		if err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				return protocol.InputAck{
					Type:           "input_ack",
					Seq:            task.Seq,
					OK:             false,
					Dropped:        "timeout",
					CurrentEpochID: l.guard.State().EpochID,
				}
			}
			return protocol.InputAck{
				Type:           "input_ack",
				Seq:            task.Seq,
				OK:             false,
				CurrentEpochID: l.guard.State().EpochID,
			}
		}
		return protocol.InputAck{Type: "input_ack", Seq: task.Seq, OK: true}
	case <-ctx.Done():
		return protocol.InputAck{
			Type:           "input_ack",
			Seq:            task.Seq,
			OK:             false,
			Dropped:        "timeout",
			CurrentEpochID: l.guard.State().EpochID,
		}
	case <-l.stopCh:
		return protocol.InputAck{
			Type:           "input_ack",
			Seq:            task.Seq,
			OK:             false,
			Dropped:        "timeout",
			CurrentEpochID: l.guard.State().EpochID,
		}
	}
}
