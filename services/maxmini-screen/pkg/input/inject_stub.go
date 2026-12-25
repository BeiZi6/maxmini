//go:build !windows

package input

import (
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
)

// StubInjector is a safe cross-platform no-op injector for non-Windows builds.
type StubInjector struct{}

// NewDefaultInjector returns the cross-platform stub injector on non-Windows targets.
func NewDefaultInjector() Injector {
	return &StubInjector{}
}

func (s *StubInjector) InjectPointer(ev protocol.PointerInput, targetBounds capture.Rect, virtualBounds capture.Rect) error {
	_, _ = NormalizedToSendInputAbsolute(ev.X, ev.Y, targetBounds, virtualBounds)
	return nil
}

func (s *StubInjector) InjectTextCommit(text string) error {
	_ = EncodeUnicodeTextEvents(text)
	return nil
}

func (s *StubInjector) InjectKeyChord(key string, mods []string) error {
	_, err := EncodeKeyChordEvents(key, mods)
	return err
}
