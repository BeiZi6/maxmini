package sidecar

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

var ErrProtectedDataDirForbidden = errors.New("PROTECTED_DATA_DIR_FORBIDDEN: Maxmini must never touch .minimax protected state")

func DefaultBaseDir() string {
	if local := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); local != "" {
		return filepath.Join(local, "Maxmini")
	}
	if cfg, err := os.UserConfigDir(); err == nil && cfg != "" {
		return filepath.Join(cfg, "Maxmini")
	}
	return filepath.Join(os.TempDir(), "Maxmini")
}

func ValidateIsolatedDataDir(dir string) (string, error) {
	trimmed := strings.TrimSpace(dir)
	if trimmed == "" {
		return "", errors.New("dataDir must not be empty")
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("resolve dataDir: %w", err)
	}
	if hasProtectedSegment(abs) {
		return "", fmt.Errorf("%w (%s)", ErrProtectedDataDirForbidden, abs)
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		if hasProtectedSegment(resolved) {
			return "", fmt.Errorf("%w (%s -> %s)", ErrProtectedDataDirForbidden, abs, resolved)
		}
	}
	return abs, nil
}

func hasProtectedSegment(p string) bool {
	cleaned := filepath.Clean(p)
	norm := strings.ReplaceAll(strings.ToLower(cleaned), "\\", "/")
	for _, seg := range strings.Split(norm, "/") {
		if seg == ".minimax" {
			return true
		}
	}
	return false
}
