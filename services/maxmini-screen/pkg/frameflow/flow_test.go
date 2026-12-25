package frameflow

import (
	"testing"
	"time"
)

type mockUpgrader struct {
	accept bool
}

func (m mockUpgrader) SupportedCodecs() []string {
	return []string{"video/H265", "video/H264", "image/jpeg"}
}

func (m mockUpgrader) HandleOffer(sdp string, preferred []string) (bool, string, string, string) {
	if !m.accept {
		return false, "image/jpeg", "", "encoder_busy"
	}
	return true, "video/H265", "v=0\r\na=answer", "ok"
}

func TestFrameFlowAdaptiveRTTAndWebRTCFallback(t *testing.T) {
	ctrl := NewController(nil)
	if ctrl.FrameInterval() > 25*time.Millisecond {
		t.Fatalf("first frame interval should be fast for instant first paint, got %v", ctrl.FrameInterval())
	}

	pLow := ctrl.ObserveRTT(12 * time.Millisecond)
	if pLow.FPS < 20 || pLow.JPEGQuality < 75 {
		t.Fatalf("expected high profile at low RTT, got %+v", pLow)
	}

	for i := 0; i < 6; i++ {
		ctrl.ObserveRTT(260 * time.Millisecond)
	}
	pHigh := ctrl.CurrentProfile()
	if pHigh.FPS > 10 || pHigh.JPEGQuality > 60 {
		t.Fatalf("expected reduced profile at high RTT, got %+v", pHigh)
	}

	ctrl.ObserveFrameSent(50*1024, 250*time.Millisecond)
	if ctrl.CurrentProfile().JPEGQuality >= pHigh.JPEGQuality {
		t.Fatalf("expected JPEG quality step-down under write congestion")
	}

	ok, codec, _, fb, _ := ctrl.NegotiateWebRTC("v=0", []string{"video/H265"})
	if ok || codec != "image/jpeg" || fb != string(TransportJPEGWS) {
		t.Fatalf("unexpected fallback negotiation: ok=%v codec=%s fb=%s", ok, codec, fb)
	}

	ctrlUp := NewController(mockUpgrader{accept: true})
	ok, codec, ans, _, _ := ctrlUp.NegotiateWebRTC("v=0", []string{"video/H265"})
	if !ok || codec != "video/H265" || ans == "" || ctrlUp.CurrentProfile().Transport != TransportWebRTCH265 {
		t.Fatalf("expected accepted H265 upgrade, got ok=%v codec=%s transport=%s", ok, codec, ctrlUp.CurrentProfile().Transport)
	}
	pFb := ctrlUp.FallbackToJPEG()
	if pFb.Transport != TransportJPEGWS || !pFb.KeyframeNeeded {
		t.Fatalf("expected freeze fallback to jpeg-ws with keyframe, got %+v", pFb)
	}
}
