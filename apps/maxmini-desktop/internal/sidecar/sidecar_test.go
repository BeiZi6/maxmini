package sidecar

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestValidateIsolatedDataDirRejectsDotMinimax(t *testing.T) {
	badPaths := []string{
		`C:\Users\hitxy\.minimax`,
		`C:\Users\hitxy\.minimax\v2`,
		`/home/user/.minimax/data`,
		`/tmp/.MiniMax/test`,
	}
	for _, p := range badPaths {
		if _, err := ValidateIsolatedDataDir(p); !errors.Is(err, ErrProtectedDataDirForbidden) {
			t.Fatalf("expected ErrProtectedDataDirForbidden for %q, got %v", p, err)
		}
	}

	good := filepath.Join(t.TempDir(), "maxmini-isolated-data")
	out, err := ValidateIsolatedDataDir(good)
	if err != nil || out == "" {
		t.Fatalf("expected valid isolated dir, got out=%q err=%v", out, err)
	}
}

func TestSupervisorStartGracefulStopAndJobContainment(t *testing.T) {
	cliJS, err := filepath.Abs(filepath.Join("..", "..", "..", "..", "packages", "maxmini-host", "dist", "packages", "maxmini-host", "src", "cli.js"))
	if err != nil {
		t.Fatalf("abs: %v", err)
	}
	if _, err := os.Stat(cliJS); err != nil {
		t.Skipf("built maxmini-host cli.js not present (%v); run pnpm build first", err)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	base := t.TempDir()
	for _, key := range []string{"HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "MAGPIE_CONFIG_DIR"} {
		t.Setenv(key, base)
	}
	gateway := httptest.NewServer(http.NotFoundHandler())
	defer gateway.Close()
	if err := os.WriteFile(filepath.Join(base, "gateway.json"), []byte(fmt.Sprintf(`{"addr":%q}`, strings.TrimPrefix(gateway.URL, "http://"))), 0600); err != nil {
		t.Fatal(err)
	}
	sup, err := New(Config{
		BaseDir:        base,
		DataDir:        filepath.Join(base, "data"),
		Host:           "127.0.0.1",
		Port:           port,
		BundledEntryJS: cliJS,
	})
	if err != nil {
		t.Fatalf("New supervisor: %v", err)
	}
	defer func() { _ = sup.Shutdown() }()

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := sup.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if !sup.Owned() || sup.PID() == 0 {
		t.Fatalf("expected owned child PID, got owned=%v pid=%d", sup.Owned(), sup.PID())
	}
	if runtime.GOOS == "windows" && !IsProcessInJob(sup.PID()) {
		t.Fatalf("expected Windows child PID %d to be assigned to Job Object", sup.PID())
	}

	startStop := time.Now()
	if err := sup.Shutdown(); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}
	if elapsed := time.Since(startStop); elapsed > 2500*time.Millisecond {
		t.Fatalf("expected graceful shutdown < 2.5s, took %v", elapsed)
	}
	ln2, err := net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(port))
	if err != nil {
		t.Fatalf("port %d still occupied after shutdown: %v", port, err)
	}
	_ = ln2.Close()
}

func TestSupervisorDefaultLanBindMapsControlOriginToLoopback(t *testing.T) {
	base := t.TempDir()
	sup, err := New(Config{
		BaseDir: base,
		DataDir: filepath.Join(base, "data"),
		Port:    19788,
	})
	if err != nil {
		t.Fatalf("New supervisor: %v", err)
	}
	if sup.BindHost() != "0.0.0.0" {
		t.Fatalf("expected default BindHost '0.0.0.0', got %q", sup.BindHost())
	}
	if sup.Origin() != "http://127.0.0.1:19788" {
		t.Fatalf("expected local control Origin 'http://127.0.0.1:19788', got %q", sup.Origin())
	}
	if got := localClientHost("::"); got != "127.0.0.1" {
		t.Fatalf("expected wildcard IPv6 to map to 127.0.0.1, got %q", got)
	}
	if got := localClientHost("192.168.0.115"); got != "192.168.0.115" {
		t.Fatalf("expected explicit IPv4 to stay unchanged, got %q", got)
	}
}
