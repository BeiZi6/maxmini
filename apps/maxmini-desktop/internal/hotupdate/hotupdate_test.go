package hotupdate

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/sidecar"
)

func buildStubHostTgz(t *testing.T, scriptContent string) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	data := []byte(scriptContent)
	hdr := &tar.Header{Name: "maxmini-host/cli.js", Mode: 0o644, Size: int64(len(data)), Typeflag: tar.TypeReg}
	if err := tw.WriteHeader(hdr); err != nil {
		t.Fatalf("tar header: %v", err)
	}
	if _, err := tw.Write(data); err != nil {
		t.Fatalf("tar write: %v", err)
	}
	_ = tw.Close()
	_ = gz.Close()
	sum := sha256.Sum256(buf.Bytes())
	return buf.Bytes(), hex.EncodeToString(sum[:])
}

func makeStubHostJS(version string, crashImmediately bool) string {
	if crashImmediately {
		return "process.exit(42);"
	}
	return fmt.Sprintf(`const http=require('node:http');const a=process.argv.slice(2);const p=a.indexOf('--port')>=0?Number(a[a.indexOf('--port')+1]):18788;const tok=process.env.MAXMINI_INTERNAL_SHUTDOWN_TOKEN||'';const s=http.createServer((q,r)=>{if(q.method==='POST'&&q.url==='/internal/shutdown'){if(q.headers['x-maxmini-internal-token']!==tok){r.writeHead(403);r.end('{}');return;}r.writeHead(200,{'content-type':'application/json'});r.end('{"ok":true,"shuttingDown":true}');setImmediate(()=>s.close(()=>process.exit(0)));return;}if(q.url==='/healthz'){r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({ok:true,hostVersion:%q}));return;}if(q.url==='/api/v1/host/version'){r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({hostVersion:%q,protocolVersion:2,minClientProtocolVersion:1}));return;}r.writeHead(404);r.end();});s.listen(p,'127.0.0.1');process.stdin.resume();process.stdin.once('end',()=>s.close(()=>process.exit(0)));`, version, version)
}

func freeLoopbackPort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port
}

func signManifest(t *testing.T, priv ed25519.PrivateKey, m HostManifest) HostManifest {
	t.Helper()
	payload, err := m.CanonicalPayload()
	if err != nil {
		t.Fatalf("canonical: %v", err)
	}
	sig := ed25519.Sign(priv, payload)
	m.Ed25519Signature = base64.StdEncoding.EncodeToString(sig)
	return m
}

func TestLayer1HostHotUpdateSuccessTamperRejectAndAutoRollback(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("ed25519 keygen: %v", err)
	}
	base := t.TempDir()
	dataDir := filepath.Join(base, "data")
	_ = os.MkdirAll(dataDir, 0o755)
	sentinelFile := filepath.Join(dataDir, "user-sentinel.txt")
	_ = os.WriteFile(sentinelFile, []byte("preserve-me"), 0o644)

	factoryDir := filepath.Join(base, "factory")
	_ = os.MkdirAll(factoryDir, 0o755)
	factoryEntry := filepath.Join(factoryDir, "cli.js")
	_ = os.WriteFile(factoryEntry, []byte(makeStubHostJS("0.2.5", false)), 0o644)

	goodTgz, goodSha := buildStubHostTgz(t, makeStubHostJS("0.3.0", false))
	badTgz, badSha := buildStubHostTgz(t, makeStubHostJS("0.3.1", true))

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/good.tgz":
			_, _ = w.Write(goodTgz)
		case "/bad.tgz":
			_, _ = w.Write(badTgz)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	port := freeLoopbackPort(t)
	sup, err := sidecar.New(sidecar.Config{
		BaseDir:        base,
		DataDir:        dataDir,
		Host:           "127.0.0.1",
		Port:           port,
		BundledEntryJS: factoryEntry,
	})
	if err != nil {
		t.Fatalf("sidecar.New: %v", err)
	}
	defer func() { _ = sup.Shutdown() }()

	if err := sup.Start(context.Background()); err != nil {
		t.Fatalf("start factory host: %v", err)
	}
	if sup.ActiveVersion() != "0.2.5" {
		t.Fatalf("expected initial version 0.2.5, got %s", sup.ActiveVersion())
	}

	updater := &HostUpdater{Supervisor: sup, PublicKey: pub, HealthTimeout: 3 * time.Second}

	tamperedManifest := signManifest(t, priv, HostManifest{
		Tag: "host-v0.3.0", Version: "0.3.0", MinDesktopVersion: "0.2.5",
		Assets: HostManifestAssets{HostBundle: &AssetRef{Name: "good.tgz", URL: srv.URL + "/good.tgz", SizeBytes: int64(len(goodTgz)), SHA256: "0000000000000000000000000000000000000000000000000000000000000000"}},
	})
	if _, err := updater.ApplyHostBundle(context.Background(), tamperedManifest, nil); err == nil {
		t.Fatalf("expected tampered SHA-256 to be rejected")
	}
	if sup.ActiveVersion() != "0.2.5" {
		t.Fatalf("running host should remain at 0.2.5 after tamper rejection")
	}

	goodManifest := signManifest(t, priv, HostManifest{
		Tag: "host-v0.3.0", Version: "0.3.0", MinDesktopVersion: "0.2.5",
		Assets: HostManifestAssets{HostBundle: &AssetRef{Name: "good.tgz", URL: srv.URL + "/good.tgz", SizeBytes: int64(len(goodTgz)), SHA256: goodSha}},
	})
	res, err := updater.ApplyHostBundle(context.Background(), goodManifest, nil)
	if err != nil || res.RolledBack || sup.ActiveVersion() != "0.3.0" {
		t.Fatalf("expected clean hot-swap to 0.3.0, got res=%+v ver=%s err=%v", res, sup.ActiveVersion(), err)
	}

	badManifest := signManifest(t, priv, HostManifest{
		Tag: "host-v0.3.1", Version: "0.3.1", MinDesktopVersion: "0.2.5",
		Assets: HostManifestAssets{HostBundle: &AssetRef{Name: "bad.tgz", URL: srv.URL + "/bad.tgz", SizeBytes: int64(len(badTgz)), SHA256: badSha}},
	})
	rbRes, rbErr := updater.ApplyHostBundle(context.Background(), badManifest, nil)
	if rbErr == nil || !rbRes.RolledBack {
		t.Fatalf("expected rollback on crashing host bundle, got res=%+v err=%v", rbRes, rbErr)
	}
	if sup.ActiveVersion() != "0.3.0" {
		t.Fatalf("expected rolled back to 0.3.0, got %s", sup.ActiveVersion())
	}
	gotSentinel, err := os.ReadFile(sentinelFile)
	if err != nil || string(gotSentinel) != "preserve-me" {
		t.Fatalf("user data sentinel corrupted: %q err=%v", string(gotSentinel), err)
	}
}

func makePortableZip(t *testing.T, files map[string][]byte) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip create: %v", err)
		}
		_, _ = w.Write(content)
	}
	_ = zw.Close()
	sum := sha256.Sum256(buf.Bytes())
	return buf.Bytes(), hex.EncodeToString(sum[:])
}

func TestLayer2ShellSwapCommitAndCrashWatchdogRollback(t *testing.T) {
	exeDir := t.TempDir()
	baseDir := t.TempDir()
	exePath := filepath.Join(exeDir, "Maxmini.exe")
	_ = os.WriteFile(exePath, []byte("OLD_BINARY_V025"), 0o755)
	_ = os.WriteFile(filepath.Join(exeDir, "marker.txt"), []byte("v0.2.5"), 0o644)

	zipBytes, zipSha := makePortableZip(t, map[string][]byte{
		"Maxmini.exe": []byte("NEW_BINARY_V030"),
		"marker.txt":  []byte("v0.3.0"),
	})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(zipBytes)
	}))
	defer srv.Close()

	updater := &ShellUpdater{
		ExeDir:          exeDir,
		ExeName:         "Maxmini.exe",
		BaseDir:         baseDir,
		CurrentVersion:  "0.2.5",
		WatchdogTimeout: 600 * time.Millisecond,
		DryRunNoExec:    true,
	}
	manifest := HostManifest{
		Tag: "host-v0.3.0", Version: "0.3.0", MinDesktopVersion: "0.3.0",
		Assets: HostManifestAssets{DesktopPortable: &AssetRef{Name: "Maxmini-Desktop-win-x64-portable-v0.3.0.zip", URL: srv.URL + "/portable.zip", SizeBytes: int64(len(zipBytes)), SHA256: zipSha}},
	}

	out, err := updater.ApplyShellUpdate(context.Background(), manifest, nil)
	if err != nil || out.Mode != "in_place_relaunch" {
		t.Fatalf("ApplyShellUpdate: out=%+v err=%v", out, err)
	}
	if b, _ := os.ReadFile(exePath); string(b) != "NEW_BINARY_V030" {
		t.Fatalf("expected swapped binary, got %q", string(b))
	}

	crashCmd := exec.Command("node", "-e", "process.exit(1)")
	if err := crashCmd.Start(); err != nil {
		t.Fatalf("start dummy crashing child: %v", err)
	}
	crashPID := crashCmd.Process.Pid
	_ = crashCmd.Wait()

	wdRes, err := RunUpgradeWatchdog(context.Background(), crashPID, out.PendingPath, 1500*time.Millisecond, false)
	if err != nil || !wdRes.RolledBack {
		t.Fatalf("expected watchdog rollback, got %+v err=%v", wdRes, err)
	}
	if b, _ := os.ReadFile(exePath); string(b) != "OLD_BINARY_V025" {
		t.Fatalf("expected restored OLD_BINARY_V025, got %q", string(b))
	}
	if b, _ := os.ReadFile(filepath.Join(exeDir, "marker.txt")); string(b) != "v0.2.5" {
		t.Fatalf("expected restored marker v0.2.5, got %q", string(b))
	}

	out2, err := updater.ApplyShellUpdate(context.Background(), manifest, nil)
	if err != nil {
		t.Fatalf("ApplyShellUpdate 2: %v", err)
	}
	if committed, err := CommitPendingUpgrade(baseDir); err != nil || !committed {
		t.Fatalf("CommitPendingUpgrade: committed=%v err=%v", committed, err)
	}
	wdRes2, err := RunUpgradeWatchdog(context.Background(), 0, out2.PendingPath, 500*time.Millisecond, false)
	if err != nil || !wdRes2.Committed || wdRes2.RolledBack {
		t.Fatalf("expected watchdog committed, got %+v err=%v", wdRes2, err)
	}
	if removed := CleanupOldLeftovers(exeDir, 0); removed == 0 {
		t.Fatalf("expected CleanupOldLeftovers to remove .old files")
	}
}
