package screenserver

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/frameflow"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/input"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/inputlane"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/secdesk"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/wsconn"
)

// Config configures an embeddable Maxmini screen server (can be mounted inside mygo or run standalone).
type Config struct {
	ListenAddr         string
	AuthToken          string
	CaptureBackend     capture.Backend
	InputInjector      input.Injector
	CurtainDriver      secdesk.CurtainDriver
	WebRTCUpgrader     frameflow.WebRTCUpgrader
	AckTimeout         time.Duration
	CurtainRestoreTime time.Duration
	// AllowInputInjection controls whether real OS input injection runs (true by default for production;
	// can be replaced with a mock injector in automated tests).
}

// Server is the modular, embeddable remote desktop server for both standalone CLI and future mygo desktop embedding.
type Server struct {
	cfg        Config
	backend    capture.Backend
	injector   input.Injector
	guard      *inputlane.EpochGuard
	curtain    *secdesk.PrivacyCurtainWatchdog
	mux        *http.ServeMux
	httpServer *http.Server
	ln         net.Listener

	mu           sync.RWMutex
	currentTarget protocol.TargetDescriptor
	lastBounds   capture.Rect
	lastVirtual  capture.Rect
	sessionSeq   atomic.Uint64
	frameSeq     atomic.Uint32
	activeConns  map[string]*wsconn.Conn
}

// New constructs a ready-to-embed Server without binding any network port yet.
func New(cfg Config) *Server {
	if cfg.ListenAddr == "" {
		cfg.ListenAddr = "127.0.0.1:18789"
	}
	if cfg.CaptureBackend == nil {
		cfg.CaptureBackend = capture.NewDefaultBackend()
	}
	if cfg.InputInjector == nil {
		cfg.InputInjector = input.NewDefaultInjector()
	}
	if cfg.CurtainDriver == nil {
		cfg.CurtainDriver = &secdesk.NoopCurtainDriver{}
	}
	if cfg.AckTimeout <= 0 {
		cfg.AckTimeout = inputlane.DefaultAckTimeout
	}

	initialTarget := protocol.TargetDescriptor{
		Kind:    "display",
		ID:      0,
		AppName: "Windows 11 Desktop",
		Title:   "Primary Display",
	}
	initialSize := protocol.SourceSize{W: 1920, H: 1080, Scale: 1.0}
	initialBounds := capture.Rect{X: 0, Y: 0, W: 1920, H: 1080}
	if displays, err := cfg.CaptureBackend.EnumDisplays(); err == nil && len(displays) > 0 {
		d := displays[0]
		initialTarget = protocol.TargetDescriptor{
			Kind:    "display",
			ID:      d.ID,
			AppName: "Windows 11 Desktop",
			Title:   d.Name,
		}
		initialSize = protocol.SourceSize{W: d.Bounds.W, H: d.Bounds.H, Scale: d.Scale}
		initialBounds = d.Bounds
	}

	s := &Server{
		cfg:           cfg,
		backend:       cfg.CaptureBackend,
		injector:      cfg.InputInjector,
		guard:         inputlane.NewEpochGuard(initialTarget, initialSize),
		curtain:       secdesk.NewPrivacyCurtainWatchdog(cfg.CurtainDriver, cfg.CurtainRestoreTime, nil),
		currentTarget: initialTarget,
		lastBounds:    initialBounds,
		lastVirtual:   cfg.CaptureBackend.VirtualDesktopBounds(),
		activeConns:   make(map[string]*wsconn.Conn),
	}
	s.mux = http.NewServeMux()
	s.Mount(s.mux)
	return s
}

// Handler returns the http.Handler so an outer Go application (such as mygo) can embed it directly.
func (s *Server) Handler() http.Handler {
	return s.mux
}

// Mount registers all screen HTTP and WebSocket routes onto an existing ServeMux.
func (s *Server) Mount(mux *http.ServeMux) {
	mux.HandleFunc("/healthz", s.withAuth(s.handleHealthz))
	mux.HandleFunc("/api/v1/screen/status", s.withAuth(s.handleStatusHTTP))
	mux.HandleFunc("/api/v1/screen/targets", s.withAuth(s.handleTargetsHTTP))
	mux.HandleFunc("/api/v1/screen/curtain", s.withAuth(s.handleCurtainHTTP))
	mux.HandleFunc("/ws/screen", s.withAuth(s.handleScreenWS))
}

// CurtainWatchdog exposes the privacy curtain watchdog for diagnostics and tests.
func (s *Server) CurtainWatchdog() *secdesk.PrivacyCurtainWatchdog {
	return s.curtain
}

// EpochGuard exposes the active frame-epoch geometry guard.
func (s *Server) EpochGuard() *inputlane.EpochGuard {
	return s.guard
}

// Start binds ListenAddr and serves HTTP/WS requests until Stop is called or ctx is cancelled.
func (s *Server) Start(ctx context.Context) (string, error) {
	ln, err := net.Listen("tcp", s.cfg.ListenAddr)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	s.ln = ln
	s.httpServer = &http.Server{
		Handler:           s.mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	s.mu.Unlock()

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = s.Stop(shutCtx)
	}()

	go func() {
		_ = s.httpServer.Serve(ln)
	}()
	return ln.Addr().String(), nil
}

// Addr returns the bound listener address after Start.
func (s *Server) Addr() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.ln == nil {
		return ""
	}
	return s.ln.Addr().String()
}

// Stop gracefully closes all active WebSocket sessions (restoring any privacy curtain) and shuts down HTTP.
func (s *Server) Stop(ctx context.Context) error {
	s.mu.Lock()
	conns := make([]*wsconn.Conn, 0, len(s.activeConns))
	for id, c := range s.activeConns {
		conns = append(conns, c)
		delete(s.activeConns, id)
		s.curtain.DetachSession(id)
	}
	hs := s.httpServer
	s.mu.Unlock()

	for _, c := range conns {
		_ = c.Close()
	}
	if hs != nil {
		return hs.Shutdown(ctx)
	}
	return nil
}

func (s *Server) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.AuthToken != "" {
			provided := extractToken(r)
			if subtle.ConstantTimeCompare([]byte(provided), []byte(s.cfg.AuthToken)) != 1 {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnauthorized)
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "unauthorized"})
				return
			}
		}
		next(w, r)
	}
}

func extractToken(r *http.Request) string {
	if auth := strings.TrimSpace(r.Header.Get("Authorization")); strings.HasPrefix(strings.ToLower(auth), "bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	if hdr := strings.TrimSpace(r.Header.Get("X-Maxmini-Screen-Token")); hdr != "" {
		return hdr
	}
	return strings.TrimSpace(r.URL.Query().Get("token"))
}

func (s *Server) buildStatusFrame(flow *frameflow.Controller) protocol.StatusFrame {
	gst := s.guard.State()
	secSvc := secdesk.QueryServiceStatus()
	var prof frameflow.Profile
	codecs := []string{"video/H265", "video/H264", "image/jpeg"}
	if flow != nil {
		prof = flow.CurrentProfile()
		codecs = flow.SupportedCodecs()
	} else {
		prof = frameflow.Profile{FPS: 15, JPEGQuality: 74, Transport: frameflow.TransportJPEGWS}
	}
	return protocol.StatusFrame{
		Type:                 "status",
		EpochID:              gst.EpochID,
		Target:               gst.Target,
		SourceSize:           gst.SourceSize,
		SecureDesktop:        gst.SecureDesktop,
		CursorHiddenInStream: true,
		Codecs:               codecs,
		CurtainActive:        s.curtain.IsActive(),
		Transport:            string(prof.Transport),
		FPS:                  prof.FPS,
		Quality:              prof.JPEGQuality,
		RTTMs:                prof.RTTMs,
		SecdeskReady:         secSvc.Running || secSvc.PipeReachable,
	}
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	secSvc := secdesk.QueryServiceStatus()
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":            true,
		"service":       "maxmini-screen",
		"backend":       s.backend.Name(),
		"epochId":       s.guard.State().EpochID,
		"curtainActive": s.curtain.IsActive(),
		"secdesk":       secSvc,
	})
}

func (s *Server) handleStatusHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(s.buildStatusFrame(nil))
}

func (s *Server) collectTargets() protocol.TargetsListFrame {
	displays, _ := s.backend.EnumDisplays()
	windows, _ := s.backend.EnumWindows()
	dList := make([]protocol.TargetDescriptor, 0, len(displays))
	for _, d := range displays {
		dList = append(dList, protocol.TargetDescriptor{
			Kind:    "display",
			ID:      d.ID,
			AppName: "Desktop",
			Title:   d.Name,
		})
	}
	wList := make([]protocol.TargetDescriptor, 0, len(windows))
	for _, win := range windows {
		wList = append(wList, protocol.TargetDescriptor{
			Kind:    "window",
			ID:      win.ID,
			AppName: win.AppName,
			Title:   win.Title,
		})
	}
	return protocol.TargetsListFrame{
		Type:     "targets",
		Displays: dList,
		Windows:  wList,
	}
}

func (s *Server) handleTargetsHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(s.collectTargets())
}

func (s *Server) handleCurtainHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req protocol.SetCurtainRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid json", http.StatusBadRequest)
		return
	}
	var err error
	if !req.Enabled {
		err = s.curtain.SetEnabled("", false)
	} else {
		err = s.curtain.SetEnabled("http-control", true)
	}
	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		w.WriteHeader(http.StatusConflict)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "curtainActive": s.curtain.IsActive()})
}

func (s *Server) handleScreenWS(w http.ResponseWriter, r *http.Request) {
	conn, err := wsconn.Upgrade(w, r)
	if err != nil {
		return
	}
	sessionID := fmt.Sprintf("scr-%d", s.sessionSeq.Add(1))
	s.mu.Lock()
	s.activeConns[sessionID] = conn
	s.mu.Unlock()
	s.curtain.AttachSession(sessionID)

	flow := frameflow.NewController(s.cfg.WebRTCUpgrader)
	stopStream := make(chan struct{})

	sendJSON := func(v any) {
		if b, err := json.Marshal(v); err == nil {
			_ = conn.WriteText(b)
		}
	}

	secSvc := secdesk.QueryServiceStatus()
	lane := inputlane.NewLane(s.guard, s.cfg.AckTimeout, secSvc.PipeReachable, func(ack protocol.InputAck) {
		sendJSON(ack)
	})

	defer func() {
		close(stopStream)
		lane.Close()
		s.mu.Lock()
		delete(s.activeConns, sessionID)
		s.mu.Unlock()
		s.curtain.DetachSession(sessionID)
		_ = conn.Close()
	}()

	// Push initial status immediately.
	sendJSON(s.buildStatusFrame(flow))

	// Frame capture & adaptive JPEG stream goroutine.
	go s.streamFramesLoop(conn, flow, sendJSON, stopStream)

	// Inbound command read loop.
	for {
		op, payload, err := conn.ReadMessage()
		if err != nil {
			return
		}
		if op != wsconn.OpcodeText {
			continue
		}
		s.dispatchClientMessage(sessionID, payload, lane, flow, sendJSON)
	}
}

func (s *Server) streamFramesLoop(conn *wsconn.Conn, flow *frameflow.Controller, sendJSON func(any), stopCh <-chan struct{}) {
	for {
		interval := flow.FrameInterval()
		select {
		case <-stopCh:
			return
		case <-time.After(interval):
		}

		s.mu.RLock()
		target := s.currentTarget
		s.mu.RUnlock()

		frame, err := s.backend.Capture(target)
		if err != nil {
			// If a tracked single window closed/minimized, bump epoch and fall back to primary display.
			if target.Kind == "window" {
				fallback := protocol.TargetDescriptor{Kind: "display", ID: 0, AppName: "Desktop", Title: "Primary Display"}
				s.mu.Lock()
				s.currentTarget = fallback
				s.mu.Unlock()
				s.guard.BumpExplicit(fallback, protocol.SourceSize{}, s.backend.IsSecureDesktop())
				sendJSON(s.buildStatusFrame(flow))
			}
			continue
		}

		s.mu.Lock()
		s.lastBounds = frame.Bounds
		s.lastVirtual = frame.VirtualBounds
		s.mu.Unlock()

		gst, bumped := s.guard.Update(frame.Target, frame.SourceSize, frame.SecureDesktop)
		if bumped {
			flow.RequestKeyframe()
			sendJSON(s.buildStatusFrame(flow))
		}

		prof := flow.CurrentProfile()
		jpegBytes, err := frame.EncodeJPEG(prof.JPEGQuality)
		if err != nil {
			continue
		}
		flags := protocol.FrameFlagCursorHidden
		if prof.KeyframeNeeded {
			flags |= protocol.FrameFlagKeyframe
		}
		if gst.SecureDesktop {
			flags |= protocol.FrameFlagSecureDesktop
		}
		bin := protocol.EncodeBinaryFrame(protocol.BinaryFrameHeader{
			Version:     protocol.BinaryFrameVersion,
			Flags:       flags,
			Codec:       protocol.CodecCodeJPEG,
			EpochID:     uint32(gst.EpochID),
			FrameSeq:    s.frameSeq.Add(1),
			Width:       uint16(frame.SourceSize.W),
			Height:      uint16(frame.SourceSize.H),
			TimestampMs: uint64(frame.CapturedAt.UnixMilli()),
		}, jpegBytes)

		writeStart := time.Now()
		if err := conn.WriteBinary(bin); err != nil {
			return
		}
		flow.ObserveFrameSent(len(bin), time.Since(writeStart))
	}
}

func (s *Server) dispatchClientMessage(sessionID string, payload []byte, lane *inputlane.Lane, flow *frameflow.Controller, sendJSON func(any)) {
	var env struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(payload, &env); err != nil {
		return
	}
	switch env.Type {
	case "ping":
		var hb protocol.Heartbeat
		if json.Unmarshal(payload, &hb) == nil {
			now := time.Now().UnixMilli()
			if hb.T > 0 && now >= hb.T && (now-hb.T) < 60000 {
				flow.ObserveRTT(time.Duration(now-hb.T) * time.Millisecond)
			}
			sendJSON(protocol.Heartbeat{Type: "pong", T: hb.T})
		}

	case "list_targets":
		sendJSON(s.collectTargets())

	case "select_target":
		var req protocol.SelectTargetRequest
		if json.Unmarshal(payload, &req) == nil {
			kind := req.Kind
			if kind != "window" {
				kind = "display"
			}
			next := protocol.TargetDescriptor{Kind: kind, ID: req.ID}
			s.mu.Lock()
			s.currentTarget = next
			s.mu.Unlock()
			s.guard.BumpExplicit(next, protocol.SourceSize{}, s.backend.IsSecureDesktop())
			flow.RequestKeyframe()
			sendJSON(s.buildStatusFrame(flow))
		}

	case "set_curtain":
		var req protocol.SetCurtainRequest
		if json.Unmarshal(payload, &req) == nil {
			_ = s.curtain.SetEnabled(sessionID, req.Enabled)
			sendJSON(s.buildStatusFrame(flow))
		}

	case "request_keyframe":
		flow.FallbackToJPEG()
		sendJSON(s.buildStatusFrame(flow))

	case "webrtc_offer":
		var req protocol.WebRTCOfferRequest
		if json.Unmarshal(payload, &req) == nil {
			ok, codec, ans, fb, reason := flow.NegotiateWebRTC(req.SDP, req.Codecs)
			sendJSON(protocol.WebRTCAnswerResponse{
				Type:     "webrtc_answer",
				Accepted: ok,
				Codec:    codec,
				Fallback: fb,
				SDP:      ans,
				Reason:   reason,
				EpochID:  s.guard.State().EpochID,
			})
		}

	case "pointer":
		var ev protocol.PointerInput
		if json.Unmarshal(payload, &ev) != nil {
			return
		}
		coalesce := ev.Coalesceable || ev.Action == "move" || ev.Action == "scroll"
		lane.Submit(inputlane.Task{
			Seq:          ev.Seq,
			EpochID:      ev.EpochID,
			Coalesceable: coalesce,
			Exec: func(ctx context.Context) error {
				s.mu.RLock()
				tb := s.lastBounds
				vb := s.lastVirtual
				s.mu.RUnlock()
				return s.injector.InjectPointer(ev, tb, vb)
			},
		})

	case "text_commit":
		var ev protocol.TextCommitInput
		if json.Unmarshal(payload, &ev) != nil {
			return
		}
		lane.Submit(inputlane.Task{
			Seq:          ev.Seq,
			EpochID:      ev.EpochID,
			Coalesceable: false,
			Exec: func(ctx context.Context) error {
				return s.injector.InjectTextCommit(ev.Text)
			},
		})

	case "key_chord":
		var ev protocol.KeyChordInput
		if json.Unmarshal(payload, &ev) != nil {
			return
		}
		key, mods := ev.Normalized()
		lane.Submit(inputlane.Task{
			Seq:          ev.Seq,
			EpochID:      ev.EpochID,
			Coalesceable: false,
			Exec: func(ctx context.Context) error {
				if key == "" {
					return errors.New("empty key chord")
				}
				return s.injector.InjectKeyChord(key, mods)
			},
		})
	}
}
