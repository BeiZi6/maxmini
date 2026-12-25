package capture

import (
	"runtime"
	"testing"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
)

func TestReadOnlyEnumAndCaptureSingleFrame(t *testing.T) {
	backend := NewDefaultBackend()
	displays, err := backend.EnumDisplays()
	if err != nil {
		t.Fatalf("EnumDisplays failed: %v", err)
	}
	if len(displays) == 0 {
		t.Fatalf("expected at least 1 display")
	}
	if displays[0].Bounds.W <= 0 || displays[0].Bounds.H <= 0 {
		t.Fatalf("invalid display bounds: %+v", displays[0].Bounds)
	}

	// Read-only window enumeration should succeed cleanly.
	if _, err := backend.EnumWindows(); err != nil {
		t.Fatalf("EnumWindows failed: %v", err)
	}

	frame, err := backend.Capture(protocol.TargetDescriptor{Kind: "display", ID: displays[0].ID})
	if err != nil {
		t.Fatalf("Capture failed: %v", err)
	}
	if frame.Image == nil || frame.SourceSize.W <= 0 || frame.SourceSize.H <= 0 {
		t.Fatalf("invalid captured frame: %+v", frame)
	}
	jpegData, err := frame.EncodeJPEG(72)
	if err != nil {
		t.Fatalf("EncodeJPEG failed: %v", err)
	}
	if len(jpegData) < 100 || jpegData[0] != 0xFF || jpegData[1] != 0xD8 {
		t.Fatalf("expected valid JPEG header, got len=%d prefix=%x", len(jpegData), jpegData[:min(4, len(jpegData))])
	}
	if !frame.IsNonBlack() {
		if runtime.GOOS == "windows" {
			t.Logf("warning: captured desktop appears black (headless/locked session); JPEG encoded %d bytes", len(jpegData))
		} else {
			t.Fatalf("expected non-black frame on stub backend")
		}
	}
	t.Logf("captured %s %dx%d JPEG=%d bytes nonBlack=%v secureDesktop=%v",
		frame.BackendName, frame.SourceSize.W, frame.SourceSize.H, len(jpegData), frame.IsNonBlack(), frame.SecureDesktop)
}
