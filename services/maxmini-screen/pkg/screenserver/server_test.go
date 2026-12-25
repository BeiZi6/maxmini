package screenserver

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/secdesk"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/wsconn"
)

type recordingInjector struct {
	mu       sync.Mutex
	pointers []protocol.PointerInput
	texts    []string
	chords   []string
}

func (r *recordingInjector) InjectPointer(ev protocol.PointerInput, tb, vb capture.Rect) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.pointers = append(r.pointers, ev)
	return nil
}

func (r *recordingInjector) InjectTextCommit(text string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.texts = append(r.texts, text)
	return nil
}

func (r *recordingInjector) InjectKeyChord(key string, mods []string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.chords = append(r.chords, key)
	return nil
}

func TestScreenServerLoopbackEndToEnd(t *testing.T) {
	rec := &recordingInjector{}
	curtainDriver := &secdesk.NoopCurtainDriver{}
	token := "loopback-test-token-42"

	srv := New(Config{
		ListenAddr:     "127.0.0.1:0",
		AuthToken:      token,
		CaptureBackend: capture.NewDefaultBackend(), // real read-only Windows capture on Win11!
		InputInjector:  rec,                         // safe mock injector (never touches real desktop)
		CurtainDriver:  curtainDriver,
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addr, err := srv.Start(ctx)
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	defer func() {
		shutCtx, c := context.WithTimeout(context.Background(), 2*time.Second)
		defer c()
		_ = srv.Stop(shutCtx)
	}()

	// 1. Unauthorized /healthz rejected
	respUnauth, err := http.Get("http://" + addr + "/healthz")
	if err != nil {
		t.Fatalf("unauth healthz request failed: %v", err)
	}
	_ = respUnauth.Body.Close()
	if respUnauth.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", respUnauth.StatusCode)
	}

	// 2. Authorized /healthz & /api/v1/screen/targets
	req, _ := http.NewRequest(http.MethodGet, "http://"+addr+"/healthz", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	respAuth, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("auth healthz failed: %v", err)
	}
	_ = respAuth.Body.Close()
	if respAuth.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 with bearer token, got %d", respAuth.StatusCode)
	}

	// 3. Connect /ws/screen with Bearer token
	hdrs := http.Header{"Authorization": []string{"Bearer " + token}}
	ws, err := wsconn.Dial("ws://"+addr+"/ws/screen", hdrs)
	if err != nil {
		t.Fatalf("WS dial failed: %v", err)
	}

	// Expect initial status + at least one binary MXSF JPEG frame
	var currentEpoch uint64
	gotStatus := false
	gotBinaryFrame := false
	deadline := time.Now().Add(4 * time.Second)
	for (!gotStatus || !gotBinaryFrame) && time.Now().Before(deadline) {
		_ = ws.SetReadDeadline(deadline)
		op, data, err := ws.ReadMessage()
		if err != nil {
			t.Fatalf("ReadMessage failed while awaiting status/frame: %v", err)
		}
		if op == wsconn.OpcodeText {
			var st protocol.StatusFrame
			if json.Unmarshal(data, &st) == nil && st.Type == "status" {
				gotStatus = true
				currentEpoch = st.EpochID
			}
		} else if op == wsconn.OpcodeBinary {
			h, jpegPayload, err := protocol.DecodeBinaryFrame(data)
			if err != nil {
				t.Fatalf("DecodeBinaryFrame failed: %v", err)
			}
			if h.Codec != protocol.CodecCodeJPEG || len(jpegPayload) < 100 || jpegPayload[0] != 0xFF || jpegPayload[1] != 0xD8 {
				t.Fatalf("expected valid MXSF JPEG payload, header=%+v len=%d", h, len(jpegPayload))
			}
			gotBinaryFrame = true
		}
	}
	if !gotStatus || !gotBinaryFrame {
		t.Fatalf("missing initial status=%v or binary frame=%v", gotStatus, gotBinaryFrame)
	}

	// Helper to send JSON and wait for matching text message type
	sendMsg := func(v any) {
		b, _ := json.Marshal(v)
		if err := ws.WriteText(b); err != nil {
			t.Fatalf("WriteText failed: %v", err)
		}
	}
	readUntil := func(wantType string, wantSeq uint64) map[string]any {
		dl := time.Now().Add(3 * time.Second)
		for time.Now().Before(dl) {
			_ = ws.SetReadDeadline(dl)
			op, data, err := ws.ReadMessage()
			if err != nil {
				t.Fatalf("ReadMessage failed waiting for %s: %v", wantType, err)
			}
			if op != wsconn.OpcodeText {
				continue
			}
			var m map[string]any
			if json.Unmarshal(data, &m) == nil && m["type"] == wantType {
				if wantSeq == 0 {
					return m
				}
				if seqF, ok := m["seq"].(float64); ok && uint64(seqF) == wantSeq {
					return m
				}
			}
		}
		t.Fatalf("timed out waiting for %s seq=%d", wantType, wantSeq)
		return nil
	}

	// 4. Valid click + Chinese Unicode text_commit + key_chord
	sendMsg(protocol.PointerInput{Type: "pointer", Seq: 1, EpochID: currentEpoch, Action: "click", X: 0.5, Y: 0.5})
	ack1 := readUntil("input_ack", 1)
	if ack1["ok"] != true {
		t.Fatalf("expected seq=1 ok=true, got %+v", ack1)
	}

	sendMsg(protocol.TextCommitInput{Type: "text_commit", Seq: 2, EpochID: currentEpoch, Text: "架构方案通过"})
	ack2 := readUntil("input_ack", 2)
	if ack2["ok"] != true {
		t.Fatalf("expected seq=2 ok=true, got %+v", ack2)
	}

	sendMsg(protocol.KeyChordInput{Type: "key_chord", Seq: 3, EpochID: currentEpoch, Key: "c", Mods: []string{"ctrl"}})
	ack3 := readUntil("input_ack", 3)
	if ack3["ok"] != true {
		t.Fatalf("expected seq=3 ok=true, got %+v", ack3)
	}

	// 5. Stale epochId rejected with epoch_mismatch
	sendMsg(protocol.PointerInput{Type: "pointer", Seq: 4, EpochID: currentEpoch + 99, Action: "click", X: 0.2, Y: 0.2})
	ack4 := readUntil("input_ack", 4)
	if ack4["dropped"] != "epoch_mismatch" {
		t.Fatalf("expected epoch_mismatch for seq=4, got %+v", ack4)
	}

	// 6. WebRTC offer negotiation returns clean fallback contract
	sendMsg(protocol.WebRTCOfferRequest{Type: "webrtc_offer", SDP: "v=0", Codecs: []string{"video/H265", "video/H264"}})
	wr := readUntil("webrtc_answer", 0)
	if wr["fallback"] != "jpeg-ws" {
		t.Fatalf("expected fallback=jpeg-ws, got %+v", wr)
	}

	// 7. Privacy curtain engages and auto-restores in <200ms upon WS disconnect
	sendMsg(protocol.SetCurtainRequest{Type: "set_curtain", Enabled: true})
	stCurtain := readUntil("status", 0)
	if stCurtain["curtainActive"] != true || !curtainDriver.Enabled() {
		t.Fatalf("expected curtainActive=true, got %+v", stCurtain)
	}

	closeStart := time.Now()
	_ = ws.Close()
	deadlineRestore := time.Now().Add(200 * time.Millisecond)
	for time.Now().Before(deadlineRestore) {
		if !srv.CurtainWatchdog().IsActive() && !curtainDriver.Enabled() {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if srv.CurtainWatchdog().IsActive() || curtainDriver.Enabled() {
		t.Fatalf("privacy curtain did not auto-restore within 200ms after WS close (elapsed=%v)", time.Since(closeStart))
	}

	// Verify mock injector recorded exactly the valid inputs
	rec.mu.Lock()
	defer rec.mu.Unlock()
	if len(rec.pointers) != 1 || len(rec.texts) != 1 || rec.texts[0] != "架构方案通过" || len(rec.chords) != 1 {
		t.Fatalf("unexpected recorded inputs: pointers=%d texts=%v chords=%v", len(rec.pointers), rec.texts, rec.chords)
	}
}
