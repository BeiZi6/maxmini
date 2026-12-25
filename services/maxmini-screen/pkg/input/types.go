package input

import (
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
)

// Injector executes normalized pointer, Unicode text commit, and key chord inputs.
type Injector interface {
	InjectPointer(ev protocol.PointerInput, targetBounds capture.Rect, virtualBounds capture.Rect) error
	InjectTextCommit(text string) error
	InjectKeyChord(key string, mods []string) error
}

// EncodedKeyEvent represents a single keydown/keyup operation produced by pure encoding helpers.
type EncodedKeyEvent struct {
	VK        uint16
	Scan      uint16
	IsUnicode bool
	KeyUp     bool
	Extended  bool
}
