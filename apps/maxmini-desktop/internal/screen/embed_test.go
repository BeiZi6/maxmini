package screen

import (
	"context"
	"net/http"
	"testing"
	"time"
)

func TestEmbeddedScreenServerAndBackgroundPark(t *testing.T) {
	emb := NewEmbedded(EmbeddedConfig{
		ListenAddr: "127.0.0.1:0",
		ParkDelay:  120 * time.Millisecond,
	})
	addr, err := emb.Start(context.Background())
	if err != nil {
		t.Fatalf("Start embedded screenserver: %v", err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = emb.Stop(ctx)
	}()

	if !emb.Parked() {
		t.Fatalf("expected embedded screen server to start parked (0 FPS)")
	}

	req, _ := http.NewRequest(http.MethodGet, "http://"+addr+"/healthz", nil)
	req.Header.Set("Authorization", "Bearer "+emb.AuthToken())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}

	emb.NotifyClientConnected()
	if emb.Parked() {
		t.Fatalf("expected unparked while client connected")
	}
	emb.NotifyClientDisconnected()
	time.Sleep(220 * time.Millisecond)
	if !emb.Parked() {
		t.Fatalf("expected BackgroundPark to engage after ParkDelay")
	}
}
