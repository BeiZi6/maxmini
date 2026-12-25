package hotupdate

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type AssetRef struct {
	Name      string `json:"name"`
	URL       string `json:"url"`
	SizeBytes int64  `json:"sizeBytes"`
	SHA256    string `json:"sha256"`
}

type HostManifestAssets struct {
	HostBundle      *AssetRef `json:"hostBundle,omitempty"`
	DesktopPortable *AssetRef `json:"desktopPortable,omitempty"`
	NSISSetup       *AssetRef `json:"nsisSetup,omitempty"`
}

type HostManifest struct {
	Tag                      string             `json:"tag"`
	Version                  string             `json:"version"`
	ProtocolVersion          int                `json:"protocolVersion"`
	MinClientProtocolVersion int                `json:"minClientProtocolVersion"`
	MinDesktopVersion        string             `json:"minDesktopVersion"`
	PublishedAt              string             `json:"publishedAt"`
	Notes                    string             `json:"notes,omitempty"`
	Assets                   HostManifestAssets `json:"assets"`
	Ed25519Signature         string             `json:"ed25519Signature,omitempty"`
}

func (m HostManifest) CanonicalPayload() ([]byte, error) {
	copyM := m
	copyM.Ed25519Signature = ""
	return json.Marshal(copyM)
}

func (m HostManifest) VerifySignature(pubKey ed25519.PublicKey) error {
	if len(pubKey) == 0 {
		return nil
	}
	if len(pubKey) != ed25519.PublicKeySize {
		return errors.New("invalid ed25519 public key length")
	}
	if strings.TrimSpace(m.Ed25519Signature) == "" {
		return errors.New("manifest missing required ed25519Signature")
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(m.Ed25519Signature))
	if err != nil {
		return fmt.Errorf("decode ed25519 signature: %w", err)
	}
	payload, err := m.CanonicalPayload()
	if err != nil {
		return err
	}
	if !ed25519.Verify(pubKey, payload, sig) {
		return errors.New("manifest ed25519 signature verification failed")
	}
	return nil
}

func ValidateUpdateURL(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return fmt.Errorf("invalid update URL: %w", err)
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		if u.Host == "" {
			return errors.New("https update URL missing host")
		}
		return nil
	case "http":
		host := strings.ToLower(u.Hostname())
		if host == "127.0.0.1" || host == "::1" || host == "localhost" {
			return nil
		}
		return fmt.Errorf("insecure http update URL forbidden for non-loopback host %q", host)
	default:
		return fmt.Errorf("unsupported update URL scheme %q", u.Scheme)
	}
}

func FetchManifest(ctx context.Context, client *http.Client, manifestURL string, pubKey ed25519.PublicKey) (HostManifest, error) {
	if err := ValidateUpdateURL(manifestURL); err != nil {
		return HostManifest{}, err
	}
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return HostManifest{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return HostManifest{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return HostManifest{}, fmt.Errorf("fetch manifest status %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return HostManifest{}, err
	}
	var m HostManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return HostManifest{}, fmt.Errorf("parse host-manifest.json: %w", err)
	}
	if strings.TrimSpace(m.Version) == "" {
		return HostManifest{}, errors.New("manifest missing version")
	}
	if err := m.VerifySignature(pubKey); err != nil {
		return HostManifest{}, err
	}
	return m, nil
}

type ProgressFunc func(received, total int64)

func DownloadAndVerifyAsset(ctx context.Context, client *http.Client, asset AssetRef, destPath string, onProgress ProgressFunc) error {
	if err := ValidateUpdateURL(asset.URL); err != nil {
		return err
	}
	if asset.SizeBytes <= 0 {
		return errors.New("asset sizeBytes must be positive")
	}
	expectedHex := strings.ToLower(strings.TrimSpace(asset.SHA256))
	if len(expectedHex) != 64 {
		return errors.New("asset sha256 must be 64 hex characters")
	}
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Minute}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, asset.URL, nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download %s: status %d", asset.Name, resp.StatusCode)
	}
	f, err := os.Create(destPath)
	if err != nil {
		return err
	}
	cleanup := true
	defer func() {
		_ = f.Close()
		if cleanup {
			_ = os.Remove(destPath)
		}
	}()
	hasher := sha256.New()
	limited := io.LimitReader(resp.Body, asset.SizeBytes+1)
	buf := make([]byte, 32*1024)
	var written int64
	lastTick := time.Now()
	for {
		n, rerr := limited.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				return werr
			}
			_, _ = hasher.Write(buf[:n])
			written += int64(n)
			if written > asset.SizeBytes {
				return fmt.Errorf("asset %s exceeds declared sizeBytes %d", asset.Name, asset.SizeBytes)
			}
			if onProgress != nil && time.Since(lastTick) >= 100*time.Millisecond {
				onProgress(written, asset.SizeBytes)
				lastTick = time.Now()
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return rerr
		}
	}
	if written != asset.SizeBytes {
		return fmt.Errorf("asset %s size mismatch: got %d bytes, want %d", asset.Name, written, asset.SizeBytes)
	}
	actualHex := hex.EncodeToString(hasher.Sum(nil))
	if actualHex != expectedHex {
		return fmt.Errorf("asset %s sha256 mismatch: got %s, want %s", asset.Name, actualHex, expectedHex)
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if onProgress != nil {
		onProgress(written, asset.SizeBytes)
	}
	cleanup = false
	return nil
}

func CompareSemver(a, b string) int {
	pa := parseSemver(a)
	pb := parseSemver(b)
	for i := 0; i < 3; i++ {
		if pa[i] < pb[i] {
			return -1
		}
		if pa[i] > pb[i] {
			return 1
		}
	}
	return 0
}

func parseSemver(s string) [3]int {
	s = strings.TrimPrefix(strings.TrimSpace(s), "v")
	s = strings.TrimPrefix(s, "host-v")
	if idx := strings.IndexAny(s, "-+"); idx >= 0 {
		s = s[:idx]
	}
	parts := strings.Split(s, ".")
	var out [3]int
	for i := 0; i < 3 && i < len(parts); i++ {
		n, _ := strconv.Atoi(parts[i])
		out[i] = n
	}
	return out
}

type UpdateLayer string

const (
	LayerNone  UpdateLayer = "none"
	LayerHost  UpdateLayer = "host_hot_swap"
	LayerShell UpdateLayer = "desktop_self_update"
)

func PlanUpdate(currentDesktopVer, currentHostVer string, m HostManifest) UpdateLayer {
	if m.MinDesktopVersion != "" && CompareSemver(currentDesktopVer, m.MinDesktopVersion) < 0 {
		if m.Assets.DesktopPortable != nil || m.Assets.NSISSetup != nil {
			return LayerShell
		}
	}
	if CompareSemver(currentHostVer, m.Version) < 0 {
		if m.Assets.HostBundle != nil {
			return LayerHost
		}
		if m.Assets.DesktopPortable != nil || m.Assets.NSISSetup != nil {
			return LayerShell
		}
	}
	if CompareSemver(currentDesktopVer, m.Version) < 0 {
		if m.Assets.DesktopPortable != nil || m.Assets.NSISSetup != nil {
			return LayerShell
		}
	}
	return LayerNone
}
