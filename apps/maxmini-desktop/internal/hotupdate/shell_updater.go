package hotupdate

import (
	"archive/zip"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	// DefaultExeName is the canonical Sunny desktop shell binary name.
	DefaultExeName = "Sunny.exe"
	// LegacyExeName is supported for seamless cross-name in-place upgrades (Maxmini.exe -> Sunny.exe)
	// and backward-compatible rollback or legacy package fallback.
	LegacyExeName = "Maxmini.exe"
)

type PendingUpgrade struct {
	FromVersion string   `json:"fromVersion"`
	ToVersion   string   `json:"toVersion"`
	ExeDir      string   `json:"exeDir"`
	ExeName     string   `json:"exeName"`
	TargetExe   string   `json:"targetExe,omitempty"`
	Swapped     []string `json:"swapped"`
	Added       []string `json:"added,omitempty"`
	DeadlineMs  int64    `json:"deadlineMs"`
}

type ShellUpdateOutcome struct {
	Mode              string
	InstallerPath     string
	PendingPath       string
	TargetExeName     string
	SwappedEntries    []string
	AddedEntries      []string
	WatchdogLaunched  bool
	NewProcessStarted bool
}

type ShellUpdater struct {
	ExeDir          string
	ExeName         string
	TargetExeName   string
	BaseDir         string
	CurrentVersion  string
	HTTPClient      *http.Client
	PublicKey       ed25519.PublicKey
	WatchdogTimeout time.Duration
	BeforeSwap      func() error
	DryRunNoExec    bool
}

func ProbeWritableDir(exeDir string) bool {
	probe, err := os.MkdirTemp(exeDir, ".maxmini-probe-")
	if err != nil {
		return false
	}
	_ = os.RemoveAll(probe)
	return true
}

// resolveStagedExeName locates the target desktop binary inside stagedDir.
// Priority: explicitTarget (if set) -> DefaultExeName (Sunny.exe) -> currentExeName -> LegacyExeName (Maxmini.exe).
func resolveStagedExeName(stagedDir, explicitTarget, currentExeName string) (string, error) {
	entries, err := os.ReadDir(stagedDir)
	if err != nil {
		return "", fmt.Errorf("read staged directory: %w", err)
	}
	var candidates []string
	addCandidate := func(name string) {
		trimmed := strings.TrimSpace(name)
		if trimmed == "" {
			return
		}
		for _, existing := range candidates {
			if strings.EqualFold(existing, trimmed) {
				return
			}
		}
		candidates = append(candidates, trimmed)
	}
	if strings.TrimSpace(explicitTarget) != "" {
		addCandidate(explicitTarget)
	} else {
		addCandidate(DefaultExeName)
		addCandidate(currentExeName)
		addCandidate(LegacyExeName)
	}
	for _, cand := range candidates {
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			if strings.EqualFold(entry.Name(), cand) {
				return entry.Name(), nil
			}
		}
	}
	return "", fmt.Errorf("staged portable zip missing executable (tried %s)", strings.Join(candidates, ", "))
}

func SwapFiles(stagedDir, targetDir string) ([]string, error) {
	swapped, added, err := swapFilesWithLegacyBackup(stagedDir, targetDir, "", "")
	if err != nil {
		return nil, err
	}
	all := make([]string, 0, len(swapped)+len(added))
	all = append(all, swapped...)
	all = append(all, added...)
	return all, nil
}

// swapFilesWithLegacyBackup atomically swaps all entries from stagedDir into targetDir.
// When upgrading across executable names (e.g. Maxmini.exe -> Sunny.exe), currentExeName
// is backed up in-place as .<currentExeName>.old so the watchdog can monitor and restore it.
// Returns:
//   - swapped: entries that had an existing file/dir backed up to .<name>.old
//   - added:   newly introduced entries that did not previously exist (removed on rollback)
func swapFilesWithLegacyBackup(stagedDir, targetDir, currentExeName, targetExeName string) ([]string, []string, error) {
	entries, err := os.ReadDir(stagedDir)
	if err != nil {
		return nil, nil, err
	}
	type movedRecord struct {
		name    string
		hadOld  bool
		oldPath string
		dstPath string
		srcPath string
		placed  bool
	}
	var records []movedRecord
	undo := func() {
		for i := len(records) - 1; i >= 0; i-- {
			rec := records[i]
			if rec.placed {
				_ = os.Rename(rec.dstPath, rec.srcPath)
			}
			if rec.hadOld {
				_ = os.Rename(rec.oldPath, rec.dstPath)
			}
		}
	}

	var swapped []string
	var added []string

	// Cross-name upgrade (e.g. Maxmini.exe -> Sunny.exe): back up the running legacy executable
	// into .<currentExeName>.old when the staged package does not ship a file with that old name.
	if currentExeName != "" && targetExeName != "" && !strings.EqualFold(currentExeName, targetExeName) {
		stagedHasCurrent := false
		for _, entry := range entries {
			if strings.EqualFold(entry.Name(), currentExeName) {
				stagedHasCurrent = true
				break
			}
		}
		if !stagedHasCurrent {
			curDst := filepath.Join(targetDir, currentExeName)
			curOld := filepath.Join(targetDir, "."+currentExeName+".old")
			if _, statErr := os.Lstat(curDst); statErr == nil {
				_ = os.RemoveAll(curOld)
				if err := os.Rename(curDst, curOld); err != nil {
					return nil, nil, fmt.Errorf("rename running %s to .old: %w", currentExeName, err)
				}
				records = append(records, movedRecord{
					name:    currentExeName,
					hadOld:  true,
					oldPath: curOld,
					dstPath: curDst,
					placed:  false,
				})
				swapped = append(swapped, currentExeName)
			}
		}
	}

	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		src := filepath.Join(stagedDir, name)
		dst := filepath.Join(targetDir, name)
		old := filepath.Join(targetDir, "."+name+".old")
		rec := movedRecord{name: name, oldPath: old, dstPath: dst, srcPath: src}
		_ = os.RemoveAll(old)
		if _, err := os.Lstat(dst); err == nil {
			if err := os.Rename(dst, old); err != nil {
				undo()
				return nil, nil, fmt.Errorf("rename running %s to .old: %w", name, err)
			}
			rec.hadOld = true
		}
		records = append(records, rec)
		if err := os.Rename(src, dst); err != nil {
			undo()
			return nil, nil, fmt.Errorf("install staged %s: %w", name, err)
		}
		records[len(records)-1].placed = true
		if rec.hadOld {
			swapped = append(swapped, name)
		} else {
			added = append(added, name)
		}
	}
	return swapped, added, nil
}

func RestoreOldFiles(targetDir string, names []string) error {
	return RestoreUpgradeFiles(targetDir, names, nil)
}

// RestoreUpgradeFiles removes newly added upgrade entries and restores all .old backups.
func RestoreUpgradeFiles(targetDir string, swapped, added []string) error {
	var firstErr error
	for _, name := range added {
		dst := filepath.Join(targetDir, name)
		if _, err := os.Lstat(dst); err != nil {
			continue
		}
		if err := os.RemoveAll(dst); err != nil {
			bad := filepath.Join(targetDir, fmt.Sprintf(".%s.bad-%d", name, time.Now().UnixNano()))
			if renErr := os.Rename(dst, bad); renErr != nil {
				if firstErr == nil {
					firstErr = err
				}
			} else {
				_ = os.RemoveAll(bad)
			}
		}
	}
	for _, name := range swapped {
		dst := filepath.Join(targetDir, name)
		old := filepath.Join(targetDir, "."+name+".old")
		if _, err := os.Lstat(old); err != nil {
			continue
		}
		bad := filepath.Join(targetDir, fmt.Sprintf(".%s.bad-%d", name, time.Now().UnixNano()))
		if _, err := os.Lstat(dst); err == nil {
			_ = os.Rename(dst, bad)
		}
		if err := os.Rename(old, dst); err != nil && firstErr == nil {
			firstErr = err
		}
		_ = os.RemoveAll(bad)
	}
	return firstErr
}

func (u *ShellUpdater) ApplyShellUpdate(ctx context.Context, manifest HostManifest, onProgress ProgressFunc) (ShellUpdateOutcome, error) {
	if err := manifest.VerifySignature(u.PublicKey); err != nil {
		return ShellUpdateOutcome{}, err
	}
	currentExeName := strings.TrimSpace(u.ExeName)
	if currentExeName == "" {
		currentExeName = DefaultExeName
		u.ExeName = currentExeName
	}
	if u.WatchdogTimeout <= 0 {
		u.WatchdogTimeout = 8 * time.Second
	}
	if !ProbeWritableDir(u.ExeDir) {
		if manifest.Assets.NSISSetup == nil {
			return ShellUpdateOutcome{}, errors.New("install directory is read-only and manifest has no nsisSetup fallback")
		}
		dlDir := filepath.Join(u.BaseDir, "updates")
		if err := os.MkdirAll(dlDir, 0o755); err != nil {
			return ShellUpdateOutcome{}, err
		}
		installerPath := filepath.Join(dlDir, filepath.Base(manifest.Assets.NSISSetup.Name))
		if err := DownloadAndVerifyAsset(ctx, u.HTTPClient, *manifest.Assets.NSISSetup, installerPath, onProgress); err != nil {
			return ShellUpdateOutcome{}, err
		}
		return ShellUpdateOutcome{
			Mode:          "fallback_nsis_installer",
			InstallerPath: installerPath,
		}, nil
	}
	if manifest.Assets.DesktopPortable == nil {
		return ShellUpdateOutcome{}, errors.New("manifest missing desktopPortable asset")
	}
	workDir := filepath.Join(u.ExeDir, fmt.Sprintf(".maxmini-update-%d", os.Getpid()))
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		return ShellUpdateOutcome{}, err
	}
	defer os.RemoveAll(workDir)

	zipPath := filepath.Join(workDir, "portable.zip")
	if err := DownloadAndVerifyAsset(ctx, u.HTTPClient, *manifest.Assets.DesktopPortable, zipPath, onProgress); err != nil {
		return ShellUpdateOutcome{}, err
	}
	stagedDir := filepath.Join(workDir, "staged")
	if err := extractZipSecure(zipPath, stagedDir); err != nil {
		return ShellUpdateOutcome{}, fmt.Errorf("extract desktopPortable: %w", err)
	}
	targetExeName, err := resolveStagedExeName(stagedDir, u.TargetExeName, currentExeName)
	if err != nil {
		return ShellUpdateOutcome{}, err
	}
	if u.BeforeSwap != nil {
		if err := u.BeforeSwap(); err != nil {
			return ShellUpdateOutcome{}, fmt.Errorf("before swap cleanup: %w", err)
		}
	}
	swapped, added, err := swapFilesWithLegacyBackup(stagedDir, u.ExeDir, currentExeName, targetExeName)
	if err != nil {
		return ShellUpdateOutcome{}, err
	}
	if err := os.MkdirAll(u.BaseDir, 0o755); err != nil {
		_ = RestoreUpgradeFiles(u.ExeDir, swapped, added)
		return ShellUpdateOutcome{}, err
	}
	pendingPath := filepath.Join(u.BaseDir, "update-pending.json")
	pending := PendingUpgrade{
		FromVersion: u.CurrentVersion,
		ToVersion:   manifest.Version,
		ExeDir:      u.ExeDir,
		ExeName:     currentExeName,
		TargetExe:   targetExeName,
		Swapped:     swapped,
		Added:       added,
		DeadlineMs:  time.Now().Add(u.WatchdogTimeout).UnixMilli(),
	}
	pb, _ := json.MarshalIndent(pending, "", "  ")
	if err := os.WriteFile(pendingPath, pb, 0o644); err != nil {
		_ = RestoreUpgradeFiles(u.ExeDir, swapped, added)
		return ShellUpdateOutcome{}, err
	}
	out := ShellUpdateOutcome{
		Mode:           "in_place_relaunch",
		PendingPath:    pendingPath,
		TargetExeName:  targetExeName,
		SwappedEntries: swapped,
		AddedEntries:   added,
	}
	if u.DryRunNoExec {
		return out, nil
	}
	newExe := filepath.Join(u.ExeDir, targetExeName)
	newCmd := exec.Command(newExe, "--updated-from", u.CurrentVersion)
	newCmd.Dir = u.ExeDir
	detachProcess(newCmd)
	if err := newCmd.Start(); err != nil {
		_ = os.Remove(pendingPath)
		_ = RestoreUpgradeFiles(u.ExeDir, swapped, added)
		return out, fmt.Errorf("start updated %s: %w", targetExeName, err)
	}
	out.NewProcessStarted = true
	oldExe := filepath.Join(u.ExeDir, "."+currentExeName+".old")
	if _, err := os.Stat(oldExe); err == nil {
		wdCmd := exec.Command(
			oldExe,
			"--watch-upgrade", strconv.Itoa(newCmd.Process.Pid),
			"--pending", pendingPath,
			"--timeout-ms", strconv.FormatInt(u.WatchdogTimeout.Milliseconds(), 10),
		)
		wdCmd.Dir = u.ExeDir
		detachProcess(wdCmd)
		if err := wdCmd.Start(); err == nil {
			out.WatchdogLaunched = true
		}
	}
	return out, nil
}

func CommitPendingUpgrade(baseDir string) (bool, error) {
	p := filepath.Join(baseDir, "update-pending.json")
	if _, err := os.Stat(p); os.IsNotExist(err) {
		return false, nil
	}
	if err := os.Remove(p); err != nil {
		return false, err
	}
	return true, nil
}

func CleanupOldLeftovers(exeDir string, minAge time.Duration) int {
	entries, err := os.ReadDir(exeDir)
	if err != nil {
		return 0
	}
	removed := 0
	now := time.Now()
	for _, e := range entries {
		name := e.Name()
		if !strings.HasPrefix(name, ".") {
			continue
		}
		if !strings.HasSuffix(name, ".old") && !strings.Contains(name, ".bad-") && !strings.HasPrefix(name, ".maxmini-update-") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		if minAge > 0 && now.Sub(info.ModTime()) < minAge {
			continue
		}
		if err := os.RemoveAll(filepath.Join(exeDir, name)); err == nil {
			removed++
		}
	}
	return removed
}

type WatchdogResult struct {
	Committed  bool
	RolledBack bool
	Relaunched bool
	Reason     string
}

func RunUpgradeWatchdog(ctx context.Context, newPID int, pendingPath string, timeout time.Duration, relaunchOnRollback bool) (WatchdogResult, error) {
	if timeout <= 0 {
		timeout = 8 * time.Second
	}
	raw, err := os.ReadFile(pendingPath)
	if err != nil {
		if os.IsNotExist(err) {
			return WatchdogResult{Committed: true, Reason: "already committed"}, nil
		}
		return WatchdogResult{}, err
	}
	var pending PendingUpgrade
	if err := json.Unmarshal(raw, &pending); err != nil {
		return WatchdogResult{}, err
	}
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return WatchdogResult{}, ctx.Err()
		default:
		}
		if _, err := os.Stat(pendingPath); os.IsNotExist(err) {
			return WatchdogResult{Committed: true, Reason: "pending marker cleared by healthy new process"}, nil
		}
		if newPID > 0 && !isProcessAlive(newPID) {
			return executeWatchdogRollback(newPID, pendingPath, pending, relaunchOnRollback, "new process exited before committing health")
		}
		time.Sleep(100 * time.Millisecond)
	}
	return executeWatchdogRollback(newPID, pendingPath, pending, relaunchOnRollback, "health commit timeout")
}

func executeWatchdogRollback(newPID int, pendingPath string, pending PendingUpgrade, relaunch bool, reason string) (WatchdogResult, error) {
	if newPID > 0 {
		if p, err := os.FindProcess(newPID); err == nil {
			_ = p.Kill()
			time.Sleep(150 * time.Millisecond)
		}
	}
	if err := RestoreUpgradeFiles(pending.ExeDir, pending.Swapped, pending.Added); err != nil {
		return WatchdogResult{RolledBack: false, Reason: reason}, fmt.Errorf("restore .old files: %w", err)
	}
	_ = os.Remove(pendingPath)
	res := WatchdogResult{
		RolledBack: true,
		Reason:     reason,
	}
	if relaunch && pending.ExeDir != "" && pending.ExeName != "" {
		oldRestored := filepath.Join(pending.ExeDir, pending.ExeName)
		cmd := exec.Command(oldRestored, "--rollback-from", pending.ToVersion)
		cmd.Dir = pending.ExeDir
		detachProcess(cmd)
		if err := cmd.Start(); err == nil {
			res.Relaunched = true
		}
	}
	return res, nil
}

func extractZipSecure(zipPath, destDir string) error {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer zr.Close()
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return err
	}
	cleanDest := filepath.Clean(destDir) + string(os.PathSeparator)
	for _, f := range zr.File {
		target := filepath.Join(destDir, filepath.FromSlash(f.Name))
		if !strings.HasPrefix(filepath.Clean(target)+string(os.PathSeparator), cleanDest) && filepath.Clean(target) != filepath.Clean(destDir) {
			return fmt.Errorf("zip-slip entry rejected: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
		if err != nil {
			_ = rc.Close()
			return err
		}
		_, copyErr := io.Copy(out, io.LimitReader(rc, 512<<20))
		_ = rc.Close()
		closeErr := out.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}
