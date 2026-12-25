package hotupdate

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/sidecar"
)

type HostSwapResult struct {
	FromVersion string
	ToVersion   string
	RolledBack  bool
	Elapsed     time.Duration
	Detail      string
}

type HostUpdater struct {
	Supervisor    *sidecar.Supervisor
	HTTPClient    *http.Client
	PublicKey     ed25519.PublicKey
	HealthTimeout time.Duration
	KeepHistory   int
}

func (u *HostUpdater) ApplyHostBundle(ctx context.Context, manifest HostManifest, onProgress ProgressFunc) (HostSwapResult, error) {
	started := time.Now()
	if u.Supervisor == nil {
		return HostSwapResult{}, errors.New("host updater requires non-nil supervisor")
	}
	if manifest.Assets.HostBundle == nil {
		return HostSwapResult{}, errors.New("manifest missing hostBundle asset")
	}
	if err := manifest.VerifySignature(u.PublicKey); err != nil {
		return HostSwapResult{}, err
	}
	healthTimeout := u.HealthTimeout
	if healthTimeout <= 0 {
		healthTimeout = 5 * time.Second
	}
	keepHistory := u.KeepHistory
	if keepHistory <= 0 {
		keepHistory = 2
	}
	releasesDir := filepath.Join(u.Supervisor.BaseDir(), "host-releases")
	if err := os.MkdirAll(releasesDir, 0o755); err != nil {
		return HostSwapResult{}, err
	}
	tmpArchive := filepath.Join(releasesDir, fmt.Sprintf(".download-%s-%d.tgz", sanitizeTag(manifest.Version), time.Now().UnixNano()))
	if err := DownloadAndVerifyAsset(ctx, u.HTTPClient, *manifest.Assets.HostBundle, tmpArchive, onProgress); err != nil {
		return HostSwapResult{}, err
	}
	defer os.Remove(tmpArchive)

	targetDir := filepath.Join(releasesDir, "host-v"+sanitizeTag(manifest.Version))
	stagingDir := filepath.Join(releasesDir, fmt.Sprintf(".stage-v%s-%d", sanitizeTag(manifest.Version), time.Now().UnixNano()))
	if err := extractTarGzSecure(tmpArchive, stagingDir); err != nil {
		_ = os.RemoveAll(stagingDir)
		return HostSwapResult{}, fmt.Errorf("extract hostBundle: %w", err)
	}
	newEntry := locateHostEntryScript(stagingDir)
	if newEntry == "" {
		_ = os.RemoveAll(stagingDir)
		return HostSwapResult{}, errors.New("extracted hostBundle missing cli.js entry script")
	}
	relEntry, _ := filepath.Rel(stagingDir, newEntry)
	_ = os.RemoveAll(targetDir)
	if err := os.Rename(stagingDir, targetDir); err != nil {
		_ = os.RemoveAll(stagingDir)
		return HostSwapResult{}, fmt.Errorf("promote host release dir: %w", err)
	}
	finalEntry := filepath.Join(targetDir, relEntry)

	ptrPath := u.Supervisor.CurrentPointerPath()
	prevPtr, prevErr := sidecar.ReadCurrentPointer(ptrPath)
	oldVersion := u.Supervisor.ActiveVersion()
	if oldVersion == "" && prevErr == nil {
		oldVersion = prevPtr.ActiveVersion
	}
	fallbackEntry := u.Supervisor.BundledEntryScript()
	if prevErr == nil && prevPtr.EntryScript != "" {
		if _, err := os.Stat(prevPtr.EntryScript); err == nil {
			fallbackEntry = prevPtr.EntryScript
		}
	}

	u.Supervisor.SetHotSwapping(true)
	defer u.Supervisor.SetHotSwapping(false)

	_ = u.Supervisor.GracefulStop(2 * time.Second)

	newPtr := sidecar.CurrentPointer{
		ActiveVersion:   manifest.Version,
		PreviousVersion: oldVersion,
		EntryScript:     finalEntry,
		UpdatedAt:       time.Now().UTC().Format(time.RFC3339),
	}
	if err := writeCurrentPointerAtomic(ptrPath, newPtr); err != nil {
		_ = u.restartFallback(fallbackEntry)
		return HostSwapResult{FromVersion: oldVersion, ToVersion: manifest.Version, RolledBack: true, Elapsed: time.Since(started)}, err
	}

	startCtx, cancel := context.WithTimeout(ctx, healthTimeout+500*time.Millisecond)
	startErr := u.Supervisor.StartWithEntry(startCtx, finalEntry, healthTimeout)
	cancel()

	var versionMismatch error
	if startErr == nil {
		vCtx, vCancel := context.WithTimeout(ctx, 2*time.Second)
		info, verr := u.Supervisor.ProbeVersion(vCtx)
		vCancel()
		if verr != nil {
			versionMismatch = verr
		} else if strings.TrimSpace(info.HostVersion) != strings.TrimSpace(manifest.Version) {
			versionMismatch = fmt.Errorf("version mismatch after swap: got %q, want %q", info.HostVersion, manifest.Version)
		}
	}

	if startErr != nil || versionMismatch != nil {
		cause := startErr
		if cause == nil {
			cause = versionMismatch
		}
		_ = u.Supervisor.ForceKillOwned()
		if prevErr == nil && prevPtr.EntryScript != "" {
			_ = writeCurrentPointerAtomic(ptrPath, prevPtr)
		} else {
			_ = os.Remove(ptrPath)
		}
		rbErr := u.restartFallback(fallbackEntry)
		detail := fmt.Sprintf("v%s self-check failed (%v); rolled back to v%s", manifest.Version, cause, oldVersion)
		if rbErr != nil {
			detail += fmt.Sprintf(" (rollback warning: %v)", rbErr)
		}
		return HostSwapResult{
			FromVersion: oldVersion,
			ToVersion:   manifest.Version,
			RolledBack:  true,
			Elapsed:     time.Since(started),
			Detail:      detail,
		}, fmt.Errorf("%s", detail)
	}

	pruneOldHostReleases(releasesDir, filepath.Base(targetDir), prevPtr.ActiveVersion, keepHistory)
	return HostSwapResult{
		FromVersion: oldVersion,
		ToVersion:   manifest.Version,
		RolledBack:  false,
		Elapsed:     time.Since(started),
		Detail:      fmt.Sprintf("Sunny core hot-updated to v%s (zero window restart)", manifest.Version),
	}, nil
}

func (u *HostUpdater) restartFallback(entry string) error {
	if entry == "" {
		return errors.New("no fallback host entry script available")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	return u.Supervisor.StartWithEntry(ctx, entry, 3*time.Second)
}

func writeCurrentPointerAtomic(ptrPath string, ptr sidecar.CurrentPointer) error {
	b, err := json.MarshalIndent(ptr, "", "  ")
	if err != nil {
		return err
	}
	tmp := ptrPath + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	if err := AtomicReplaceFile(ptrPath, tmp); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func sanitizeTag(v string) string {
	v = strings.TrimSpace(strings.TrimPrefix(v, "v"))
	var b strings.Builder
	for _, r := range v {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "unknown"
	}
	return b.String()
}

func locateHostEntryScript(root string) string {
	candidates := []string{
		filepath.Join(root, "maxmini-host", "dist", "packages", "maxmini-host", "src", "cli.js"),
		filepath.Join(root, "dist", "packages", "maxmini-host", "src", "cli.js"),
		filepath.Join(root, "maxmini-host", "cli.js"),
		filepath.Join(root, "cli.js"),
	}
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c
		}
	}
	return ""
}

func extractTarGzSecure(tgzPath, destDir string) error {
	f, err := os.Open(tgzPath)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return err
	}
	cleanDest := filepath.Clean(destDir) + string(os.PathSeparator)
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if hdr.Typeflag == tar.TypeSymlink || hdr.Typeflag == tar.TypeLink {
			return fmt.Errorf("tarball contains forbidden link entry: %s", hdr.Name)
		}
		target := filepath.Join(destDir, filepath.FromSlash(hdr.Name))
		if !strings.HasPrefix(filepath.Clean(target)+string(os.PathSeparator), cleanDest) && filepath.Clean(target) != filepath.Clean(destDir) {
			return fmt.Errorf("tarball zip-slip path rejected: %s", hdr.Name)
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, os.FileMode(hdr.Mode)&0o755|0o600)
			if err != nil {
				return err
			}
			if _, err := io.Copy(out, io.LimitReader(tr, 256<<20)); err != nil {
				_ = out.Close()
				return err
			}
			if err := out.Close(); err != nil {
				return err
			}
		}
	}
	return nil
}

func pruneOldHostReleases(releasesDir, activeBase, prevVer string, keep int) {
	entries, err := os.ReadDir(releasesDir)
	if err != nil {
		return
	}
	prevBase := ""
	if prevVer != "" {
		prevBase = "host-v" + sanitizeTag(prevVer)
	}
	type dirInfo struct {
		name string
		mod  time.Time
	}
	var dirs []dirInfo
	for _, e := range entries {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), "host-v") {
			continue
		}
		if e.Name() == activeBase || (prevBase != "" && e.Name() == prevBase) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		dirs = append(dirs, dirInfo{name: e.Name(), mod: info.ModTime()})
	}
	sort.Slice(dirs, func(i, j int) bool { return dirs[i].mod.After(dirs[j].mod) })
	allowedOthers := keep - 2
	if allowedOthers < 0 {
		allowedOthers = 0
	}
	for i := allowedOthers; i < len(dirs); i++ {
		_ = os.RemoveAll(filepath.Join(releasesDir, dirs[i].name))
	}
}
