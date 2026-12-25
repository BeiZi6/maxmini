package memguard

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"

	"github.com/egoist/mygo/ui"
)

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{R: 120, G: 180, B: 255, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png encode: %v", err)
	}
	return buf.Bytes()
}

func TestGuardDualModeAndBitmapLRU(t *testing.T) {
	g := New()
	defer g.Close()

	if g.Mode() != ModeActive {
		t.Fatalf("expected ModeActive, got %v", g.Mode())
	}
	if g.CurrentLimit() < ActiveLimitBytes {
		t.Fatalf("expected active limit >= %d, got %d", ActiveLimitBytes, g.CurrentLimit())
	}

	g.SetMode(ModeTrayIdle)
	if g.Mode() != ModeTrayIdle {
		t.Fatalf("expected ModeTrayIdle, got %v", g.Mode())
	}
	if g.CurrentLimit() < TrayIdleLimitBytes {
		t.Fatalf("expected tray idle limit >= %d, got %d", TrayIdleLimitBytes, g.CurrentLimit())
	}

	cache := NewBitmapCache(3, 1024*1024)
	pngBytes := makeTestPNG(t, 16, 16)
	for i := 0; i < 5; i++ {
		bm, err := ui.DecodeBitmap(pngBytes)
		if err != nil {
			t.Fatalf("DecodeBitmap: %v", err)
		}
		cache.Put("img-"+string(rune('a'+i)), bm)
	}
	if cache.Len() != 3 {
		t.Fatalf("expected LRU cap 3, got %d", cache.Len())
	}
	cache.Clear()
	if cache.Len() != 0 || cache.UsedBytes() != 0 {
		t.Fatalf("expected empty cache after Clear, got len=%d bytes=%d", cache.Len(), cache.UsedBytes())
	}
}
