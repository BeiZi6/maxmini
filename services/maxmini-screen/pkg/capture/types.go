package capture

import (
	"bytes"
	"image"
	"image/jpeg"
	"time"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
)

// Rect represents desktop screen bounds in physical pixels.
type Rect struct {
	X int `json:"x"`
	Y int `json:"y"`
	W int `json:"w"`
	H int `json:"h"`
}

// DisplayInfo describes a physical display monitor.
type DisplayInfo struct {
	ID      int64   `json:"id"`
	Name    string  `json:"name"`
	Primary bool    `json:"primary"`
	Bounds  Rect    `json:"bounds"`
	Scale   float64 `json:"scale"`
}

// WindowInfo describes a capturable top-level window.
type WindowInfo struct {
	ID      int64  `json:"id"`
	PID     uint32 `json:"pid"`
	AppName string `json:"appName"`
	Title   string `json:"title"`
	Bounds  Rect   `json:"bounds"`
}

// CapturedFrame holds a captured RGBA frame plus its target metadata and geometry.
type CapturedFrame struct {
	Target        protocol.TargetDescriptor
	Bounds        Rect
	VirtualBounds Rect
	SourceSize    protocol.SourceSize
	SecureDesktop bool
	CapturedAt    time.Time
	BackendName   string
	Image         *image.RGBA
}

// EncodeJPEG encodes the captured RGBA image into JPEG bytes with quality in [20, 95].
func (f *CapturedFrame) EncodeJPEG(quality int) ([]byte, error) {
	if quality < 20 {
		quality = 20
	}
	if quality > 95 {
		quality = 95
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, f.Image, &jpeg.Options{Quality: quality}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// IsNonBlack samples pixels across the image and returns true if at least one non-zero luminance pixel exists.
func (f *CapturedFrame) IsNonBlack() bool {
	if f == nil || f.Image == nil {
		return false
	}
	b := f.Image.Bounds()
	stepX := (b.Dx() / 32)
	if stepX < 1 {
		stepX = 1
	}
	stepY := (b.Dy() / 32)
	if stepY < 1 {
		stepY = 1
	}
	for y := b.Min.Y; y < b.Max.Y; y += stepY {
		for x := b.Min.X; x < b.Max.X; x += stepX {
			off := f.Image.PixOffset(x, y)
			if f.Image.Pix[off] > 2 || f.Image.Pix[off+1] > 2 || f.Image.Pix[off+2] > 2 {
				return true
			}
		}
	}
	return false
}

// Backend abstracts OS-specific display/window enumeration and read-only frame capture.
type Backend interface {
	Name() string
	EnumDisplays() ([]DisplayInfo, error)
	EnumWindows() ([]WindowInfo, error)
	VirtualDesktopBounds() Rect
	IsSecureDesktop() bool
	Capture(target protocol.TargetDescriptor) (*CapturedFrame, error)
}
