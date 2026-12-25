package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hotupdate"
)

func main() {
	version := flag.String("version", "0.2.5", "Host release semver")
	minDesktop := flag.String("min-desktop-version", "", "Minimum compatible Maxmini.exe version")
	tag := flag.String("tag", "", "GitHub release tag (default host-v<version>)")
	baseURL := flag.String("base-url", "https://github.com/BeiZi6/maxmini/releases/download", "Base download URL")
	notes := flag.String("notes", "Maxmini host & desktop release", "Release notes summary")
	hostBundle := flag.String("host-bundle", "", "Path to maxmini-host-bundle-v<ver>.tgz")
	desktopPortable := flag.String("desktop-portable", "", "Path to Maxmini-Desktop-win-x64-portable-v<ver>.zip")
	nsisSetup := flag.String("nsis-setup", "", "Path to Maxmini-Desktop-win-x64-setup-v<ver>.exe")
	outPath := flag.String("out", "host-manifest.json", "Output path for host-manifest.json")
	flag.Parse()

	relTag := strings.TrimSpace(*tag)
	if relTag == "" {
		relTag = "host-v" + strings.TrimPrefix(*version, "v")
	}
	minDesk := strings.TrimSpace(*minDesktop)
	if minDesk == "" {
		minDesk = *version
	}
	urlPrefix := strings.TrimRight(*baseURL, "/") + "/" + relTag

	m := hotupdate.HostManifest{
		Tag:                      relTag,
		Version:                  *version,
		ProtocolVersion:          2,
		MinClientProtocolVersion: 1,
		MinDesktopVersion:        minDesk,
		PublishedAt:              time.Now().UTC().Format(time.RFC3339),
		Notes:                    *notes,
	}
	if *hostBundle != "" {
		ref, err := hashAsset(*hostBundle, urlPrefix)
		if err != nil {
			fatalf("host-bundle: %v", err)
		}
		m.Assets.HostBundle = ref
	}
	if *desktopPortable != "" {
		ref, err := hashAsset(*desktopPortable, urlPrefix)
		if err != nil {
			fatalf("desktop-portable: %v", err)
		}
		m.Assets.DesktopPortable = ref
	}
	if *nsisSetup != "" {
		ref, err := hashAsset(*nsisSetup, urlPrefix)
		if err != nil {
			fatalf("nsis-setup: %v", err)
		}
		m.Assets.NSISSetup = ref
	}
	if privB64 := strings.TrimSpace(os.Getenv("MAXMINI_UPDATE_ED25519_PRIVKEY")); privB64 != "" {
		rawKey, err := base64.StdEncoding.DecodeString(privB64)
		if err != nil {
			fatalf("decode MAXMINI_UPDATE_ED25519_PRIVKEY: %v", err)
		}
		var priv ed25519.PrivateKey
		switch len(rawKey) {
		case ed25519.SeedSize:
			priv = ed25519.NewKeyFromSeed(rawKey)
		case ed25519.PrivateKeySize:
			priv = ed25519.PrivateKey(rawKey)
		default:
			fatalf("invalid Ed25519 key length %d", len(rawKey))
		}
		payload, err := m.CanonicalPayload()
		if err != nil {
			fatalf("canonical payload: %v", err)
		}
		sig := ed25519.Sign(priv, payload)
		m.Ed25519Signature = base64.StdEncoding.EncodeToString(sig)
	}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		fatalf("marshal manifest: %v", err)
	}
	if err := os.MkdirAll(filepath.Dir(*outPath), 0o755); err != nil {
		fatalf("mkdir out: %v", err)
	}
	if err := os.WriteFile(*outPath, append(data, '\n'), 0o644); err != nil {
		fatalf("write manifest: %v", err)
	}
	fmt.Printf("generated %s (tag=%s version=%s)\n", *outPath, m.Tag, m.Version)
}

func hashAsset(path, urlPrefix string) (*hotupdate.AssetRef, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return nil, err
	}
	name := filepath.Base(path)
	return &hotupdate.AssetRef{
		Name:      name,
		URL:       urlPrefix + "/" + name,
		SizeBytes: n,
		SHA256:    hex.EncodeToString(h.Sum(nil)),
	}, nil
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "gen-update-manifest error: "+format+"\n", args...)
	os.Exit(1)
}
