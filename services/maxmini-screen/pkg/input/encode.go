package input

import (
	"errors"
	"math"
	"strings"
	"unicode/utf16"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture"
)

// Windows Virtual-Key constants used for cross-platform deterministic key chord encoding.
const (
	VKBack    uint16 = 0x08
	VKTab     uint16 = 0x09
	VKReturn  uint16 = 0x0D
	VKShift   uint16 = 0x10
	VKControl uint16 = 0x11
	VKMenu    uint16 = 0x12 // Alt
	VKEscape  uint16 = 0x1B
	VKSpace   uint16 = 0x20
	VKPrior   uint16 = 0x21 // PageUp
	VKNext    uint16 = 0x22 // PageDown
	VKEnd     uint16 = 0x23
	VKHome    uint16 = 0x24
	VKLeft    uint16 = 0x25
	VKUp      uint16 = 0x26
	VKRight   uint16 = 0x27
	VKDown    uint16 = 0x28
	VKDelete  uint16 = 0x2E
	VKLWin    uint16 = 0x5B
	VKF1      uint16 = 0x70
)

// Clamp01 clamps a normalized coordinate into [0, 1].
func Clamp01(v float64) float64 {
	if math.IsNaN(v) || v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}

// NormalizedToPixel maps target-relative [0,1] coordinates to absolute desktop pixel coordinates.
func NormalizedToPixel(nx, ny float64, targetBounds capture.Rect) (int, int) {
	nx = Clamp01(nx)
	ny = Clamp01(ny)
	w := targetBounds.W
	h := targetBounds.H
	if w <= 1 {
		w = 1
	}
	if h <= 1 {
		h = 1
	}
	px := targetBounds.X + int(math.Round(nx*float64(w-1)))
	py := targetBounds.Y + int(math.Round(ny*float64(h-1)))
	return px, py
}

// PixelToSendInputAbsolute converts desktop pixels to Windows SendInput MOUSEEVENTF_VIRTUALDESK
// normalized coordinates in [0, 65535].
func PixelToSendInputAbsolute(px, py int, virtualBounds capture.Rect) (int32, int32) {
	vw := virtualBounds.W
	vh := virtualBounds.H
	if vw <= 1 {
		vw = 1920
	}
	if vh <= 1 {
		vh = 1080
	}
	relX := float64(px-virtualBounds.X) / float64(vw-1)
	relY := float64(py-virtualBounds.Y) / float64(vh-1)
	relX = Clamp01(relX)
	relY = Clamp01(relY)
	return int32(math.Round(relX * 65535.0)), int32(math.Round(relY * 65535.0))
}

// NormalizedToSendInputAbsolute combines target-relative [0,1] mapping and virtual-desktop 0..65535 scaling.
func NormalizedToSendInputAbsolute(nx, ny float64, targetBounds, virtualBounds capture.Rect) (int32, int32) {
	px, py := NormalizedToPixel(nx, ny, targetBounds)
	return PixelToSendInputAbsolute(px, py, virtualBounds)
}

// EncodeUnicodeTextEvents turns any UTF-8 string (including Chinese CJK & emoji surrogate pairs)
// into ordered KEYEVENTF_UNICODE keydown/keyup pairs so Windows injects text atomically
// independent of the active host IME state and without touching the clipboard.
func EncodeUnicodeTextEvents(text string) []EncodedKeyEvent {
	if text == "" {
		return nil
	}
	units := utf16.Encode([]rune(text))
	events := make([]EncodedKeyEvent, 0, len(units)*2)
	for _, u := range units {
		events = append(events,
			EncodedKeyEvent{Scan: u, IsUnicode: true, KeyUp: false},
			EncodedKeyEvent{Scan: u, IsUnicode: true, KeyUp: true},
		)
	}
	return events
}

// EncodeKeyChordEvents builds press-modifiers -> press-key -> release-key -> release-modifiers order.
func EncodeKeyChordEvents(key string, mods []string) ([]EncodedKeyEvent, error) {
	modVKs := make([]uint16, 0, len(mods))
	seen := make(map[uint16]bool, len(mods))
	for _, m := range mods {
		vk := modifierToVK(m)
		if vk != 0 && !seen[vk] {
			seen[vk] = true
			modVKs = append(modVKs, vk)
		}
	}

	keyVK, extended, ok := keyNameToVK(key)
	if !ok {
		return nil, errors.New("unsupported key name: " + key)
	}

	events := make([]EncodedKeyEvent, 0, len(modVKs)*2+2)
	for _, mv := range modVKs {
		events = append(events, EncodedKeyEvent{VK: mv, KeyUp: false, Extended: mv == VKLWin})
	}
	events = append(events,
		EncodedKeyEvent{VK: keyVK, KeyUp: false, Extended: extended},
		EncodedKeyEvent{VK: keyVK, KeyUp: true, Extended: extended},
	)
	for i := len(modVKs) - 1; i >= 0; i-- {
		mv := modVKs[i]
		events = append(events, EncodedKeyEvent{VK: mv, KeyUp: true, Extended: mv == VKLWin})
	}
	return events, nil
}

func modifierToVK(m string) uint16 {
	switch strings.ToLower(strings.TrimSpace(m)) {
	case "ctrl", "control":
		return VKControl
	case "alt", "option", "opt":
		return VKMenu
	case "shift":
		return VKShift
	case "cmd", "win", "super", "meta":
		return VKLWin
	default:
		return 0
	}
}

func keyNameToVK(raw string) (uint16, bool, bool) {
	k := strings.ToLower(strings.TrimSpace(raw))
	if k == "" {
		return 0, false, false
	}
	switch k {
	case "esc", "escape":
		return VKEscape, false, true
	case "tab":
		return VKTab, false, true
	case "enter", "return":
		return VKReturn, false, true
	case "backspace", "back":
		return VKBack, false, true
	case "space", " ":
		return VKSpace, false, true
	case "delete", "del":
		return VKDelete, true, true
	case "home":
		return VKHome, true, true
	case "end":
		return VKEnd, true, true
	case "pageup", "pgup":
		return VKPrior, true, true
	case "pagedown", "pgdn":
		return VKNext, true, true
	case "left", "arrowleft":
		return VKLeft, true, true
	case "up", "arrowup":
		return VKUp, true, true
	case "right", "arrowright":
		return VKRight, true, true
	case "down", "arrowdown":
		return VKDown, true, true
	case "win", "cmd", "meta", "super":
		return VKLWin, true, true
	case "ctrl", "control":
		return VKControl, false, true
	case "alt", "option":
		return VKMenu, false, true
	case "shift":
		return VKShift, false, true
	}
	if len(k) == 1 {
		c := k[0]
		if c >= 'a' && c <= 'z' {
			return uint16(c - 'a' + 'A'), false, true
		}
		if c >= '0' && c <= '9' {
			return uint16(c), false, true
		}
	}
	if strings.HasPrefix(k, "f") && len(k) >= 2 && len(k) <= 3 {
		var n int
		for i := 1; i < len(k); i++ {
			if k[i] < '0' || k[i] > '9' {
				return 0, false, false
			}
			n = n*10 + int(k[i]-'0')
		}
		if n >= 1 && n <= 12 {
			return VKF1 + uint16(n-1), false, true
		}
	}
	return 0, false, false
}
