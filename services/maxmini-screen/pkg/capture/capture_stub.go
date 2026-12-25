//go:build !windows

package capture

import (
	"image"
	"image/color"
	"time"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
)

// StubBackend provides a clean cross-platform capture implementation for macOS/Linux builds and CI.
type StubBackend struct{}

// NewDefaultBackend returns the cross-platform stub backend on non-Windows targets.
func NewDefaultBackend() Backend {
	return &StubBackend{}
}

func (b *StubBackend) Name() string {
	return "cross-platform-stub"
}

func (b *StubBackend) VirtualDesktopBounds() Rect {
	return Rect{X: 0, Y: 0, W: 1280, H: 720}
}

func (b *StubBackend) IsSecureDesktop() bool {
	return false
}

func (b *StubBackend) EnumDisplays() ([]DisplayInfo, error) {
	return []DisplayInfo{
		{
			ID:      0,
			Name:    "Primary Display",
			Primary: true,
			Bounds:  Rect{X: 0, Y: 0, W: 1280, H: 720},
			Scale:   1.0,
		},
	}, nil
}

func (b *StubBackend) EnumWindows() ([]WindowInfo, error) {
	return []WindowInfo{}, nil
}

func (b *StubBackend) Capture(target protocol.TargetDescriptor) (*CapturedFrame, error) {
	w, h := 320, 180
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{R: uint8(24 + x%40), G: uint8(44 + y%50), B: 96, A: 255})
		}
	}
	if target.Kind == "" {
		target = protocol.TargetDescriptor{Kind: "display", ID: 0, AppName: "Desktop", Title: "Primary Display"}
	}
	return &CapturedFrame{
		Target:        target,
		Bounds:        Rect{X: 0, Y: 0, W: w, H: h},
		VirtualBounds: Rect{X: 0, Y: 0, W: w, H: h},
		SourceSize:    protocol.SourceSize{W: w, H: h, Scale: 1.0},
		SecureDesktop: false,
		CapturedAt:    time.Now(),
		BackendName:   b.Name(),
		Image:         img,
	}, nil
}
