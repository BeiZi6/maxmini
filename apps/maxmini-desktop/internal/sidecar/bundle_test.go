package sidecar

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Run the compiled test binary beside the staged runtime to exercise factory discovery.
func TestFactoryHostColdAndRestart(t *testing.T) {
	if os.Getenv("SUNNY_FACTORY_TEST") != "1" {
		t.Skip("requires sidecar.test.exe beside staged runtime")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Dir(exe)
	for _, mode := range []string{"offline", "slow"} {
		t.Run(mode, func(t *testing.T) {
			base := t.TempDir()
			for _, key := range []string{"HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "MAGPIE_CONFIG_DIR"} {
				t.Setenv(key, base)
			}
			t.Setenv("SUNNY_DEVELOPMENT_RUNTIME", "")
			var seen atomic.Int64
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				seen.Add(1)
				if mode == "slow" { // connected, sends bytes but does not finish before the ready deadline
					w.WriteHeader(200)
					for i := 0; i < 65; i++ {
						if _, err := w.Write([]byte(" ")); err != nil {
							return
						}
						w.(http.Flusher).Flush()
						select {
						case <-r.Context().Done():
							return
						case <-time.After(100 * time.Millisecond):
						}
					}
				} else {
					w.WriteHeader(503)
				}
			}))
			defer gateway.Close()
			if err := os.WriteFile(filepath.Join(base, "gateway.json"), []byte(fmt.Sprintf(`{"addr":%q}`, strings.TrimPrefix(gateway.URL, "http://"))), 0600); err != nil {
				t.Fatal(err)
			}
			for _, phase := range []string{"first", "restart"} {
				ln, err := net.Listen("tcp", "127.0.0.1:0")
				if err != nil {
					t.Fatal(err)
				}
				port := ln.Addr().(*net.TCPAddr).Port
				ln.Close()
				sup, err := New(Config{BaseDir: base, Host: "127.0.0.1", Port: port})
				if err != nil {
					t.Fatal(err)
				}
				if sup.resolveNodePath() != filepath.Join(dir, "runtime", "node.exe") || !strings.HasPrefix(sup.ResolveEntryScript(), filepath.Join(dir, "runtime", "maxmini-host")+string(os.PathSeparator)) {
					t.Fatal("not factory runtime")
				}
				before := seen.Load()
				start := time.Now()
				ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
				err = sup.Start(ctx)
				cancel()
				elapsed := time.Since(start)
				if err != nil {
					sup.Shutdown()
					t.Fatalf("%s %s after %v probes=%d: %v", mode, phase, elapsed, seen.Load()-before, err)
				}
				for seen.Load() == before && time.Since(start) < 5*time.Second {
					time.Sleep(15 * time.Millisecond)
				}
				t.Logf("%s %s ready=%v version=%s owned=%t probes=%d", mode, phase, elapsed, sup.ActiveVersion(), sup.Owned(), seen.Load()-before)
				if seen.Load() == before || sup.ActiveVersion() == "" || !sup.Owned() || elapsed >= 5*time.Second {
					t.Error("factory startup contract")
				}
				if err := sup.Shutdown(); err != nil {
					t.Fatal(err)
				}
				if _, err := os.Stat(filepath.Join(base, "data", "host-data", "maxmini-host.sqlite")); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}
