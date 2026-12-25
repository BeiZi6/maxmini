package input

import (
	"testing"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture"
)

func TestNormalizedCoordinateMappingMultiMonitorAndWindow(t *testing.T) {
	// Two 1920x1080 monitors: left monitor at X=-1920..0, primary at X=0..1920.
	virtual := capture.Rect{X: -1920, Y: 0, W: 3840, H: 1080}
	primary := capture.Rect{X: 0, Y: 0, W: 1920, H: 1080}

	// Center of primary monitor -> pixel (960, 540) -> virtual relX ~= 0.75 -> SendInput ~= 49151
	ax, ay := NormalizedToSendInputAbsolute(0.5, 0.5, primary, virtual)
	if ax < 49000 || ax > 49300 {
		t.Fatalf("expected primary center virtual X near 49151, got %d", ax)
	}
	if ay < 32600 || ay > 32900 {
		t.Fatalf("expected center Y near 32768, got %d", ay)
	}

	// Single window positioned at (200, 100) size 800x600 inside single 1920x1080 display.
	win := capture.Rect{X: 200, Y: 100, W: 800, H: 600}
	singleVirt := capture.Rect{X: 0, Y: 0, W: 1920, H: 1080}
	px, py := NormalizedToPixel(0.5, 0.5, win)
	if px != 600 || py != 400 {
		t.Fatalf("expected window center pixel (600, 400), got (%d, %d)", px, py)
	}
	wx, wy := NormalizedToSendInputAbsolute(0.0, 1.0, win, singleVirt)
	if wx <= 0 || wy <= 0 || wx >= 65535 || wy >= 65535 {
		t.Fatalf("expected window corner inside virtual screen bounds, got (%d, %d)", wx, wy)
	}

	// Out-of-range coordinates clamp safely into [0, 65535].
	cx, cy := NormalizedToSendInputAbsolute(-0.5, 1.8, singleVirt, singleVirt)
	if cx != 0 || cy != 65535 {
		t.Fatalf("expected clamped (0, 65535), got (%d, %d)", cx, cy)
	}
}

func TestEncodeUnicodeChineseAndEmoji(t *testing.T) {
	// 6 BMP CJK runes + 1 non-BMP emoji (UTF-16 surrogate pair = 2 code units) => 8 UTF-16 units => 16 events
	text := "架构方案通过🚀"
	events := EncodeUnicodeTextEvents(text)
	if len(events) != 16 {
		t.Fatalf("expected 16 KEYEVENTF_UNICODE events (8 UTF-16 code units * 2), got %d", len(events))
	}
	for i := 0; i < len(events); i += 2 {
		if !events[i].IsUnicode || events[i].KeyUp {
			t.Fatalf("event %d should be unicode keydown: %+v", i, events[i])
		}
		if !events[i+1].IsUnicode || !events[i+1].KeyUp || events[i+1].Scan != events[i].Scan {
			t.Fatalf("event %d should match keyup scan unit: %+v", i+1, events[i+1])
		}
	}
	// Verify first rune '架' (U+67B6)
	if events[0].Scan != 0x67B6 {
		t.Fatalf("expected first UTF-16 unit 0x67B6, got 0x%X", events[0].Scan)
	}
}

func TestEncodeKeyChords(t *testing.T) {
	// Ctrl+C
	events, err := EncodeKeyChordEvents("c", []string{"ctrl"})
	if err != nil {
		t.Fatalf("EncodeKeyChordEvents(Ctrl+C) failed: %v", err)
	}
	if len(events) != 4 {
		t.Fatalf("expected 4 events for Ctrl+C, got %d", len(events))
	}
	if events[0].VK != VKControl || events[0].KeyUp ||
		events[1].VK != 'C' || events[1].KeyUp ||
		events[2].VK != 'C' || !events[2].KeyUp ||
		events[3].VK != VKControl || !events[3].KeyUp {
		t.Fatalf("unexpected Ctrl+C order: %+v", events)
	}

	// Alt+Tab
	altTab, err := EncodeKeyChordEvents("Tab", []string{"alt"})
	if err != nil || len(altTab) != 4 || altTab[0].VK != VKMenu || altTab[1].VK != VKTab {
		t.Fatalf("unexpected Alt+Tab encoding: %+v err=%v", altTab, err)
	}

	// Win+D
	winD, err := EncodeKeyChordEvents("d", []string{"cmd"})
	if err != nil || len(winD) != 4 || winD[0].VK != VKLWin || !winD[0].Extended {
		t.Fatalf("unexpected Win+D encoding: %+v err=%v", winD, err)
	}
}
