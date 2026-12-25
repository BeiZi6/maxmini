package qr

import (
	"image/color"
	"testing"
)

func TestEncodePairingURIAndRenderImage(t *testing.T) {
	uri := "maxmini://pair?code=842-915&host=MaxminiHost&lan=192.168.1.20:18788&relay=wss://relay.example.com"
	m, err := Encode(uri)
	if err != nil {
		t.Fatalf("Encode: %v", err)
	}
	if m.Size < 29 || m.Size > 57 {
		t.Fatalf("unexpected QR size %d", m.Size)
	}
	if !m.At(0, 0) || !m.At(m.Size-1, 0) || !m.At(0, m.Size-1) {
		t.Fatalf("finder pattern corners must be dark")
	}
	img := m.RenderImage(4, 4, color.RGBA{18, 22, 30, 255}, color.RGBA{245, 248, 255, 255})
	if img.Bounds().Dx() != (m.Size+8)*4 {
		t.Fatalf("unexpected rendered image width %d", img.Bounds().Dx())
	}
}
