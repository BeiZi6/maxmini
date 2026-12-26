package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
)

const (
	wsVersion = "8.23.4"
	// SHA-256 of sorted "<file SHA-256>  <slash path>\n" records from the frozen ws install.
	wsTreeSHA256 = "23d5a820f74d5e90cadaae72fb2c2d976a17647078c3e663acd262e9cbcff3bd"
	nodeVersion  = "v24.13.0"
	nodeTarget   = nodeVersion + " win32 x64"
	// LICENSE from the corresponding nodejs/node tag, with LF line endings.
	nodeLicenseSHA256 = "537308465103a306d0e3eecf42632b4ff1b48aaaec044e9fc10a78c81fd00b34"
)

var runtimeDirs = []string{"dist/packages/maxmini-host/src", "dist/protocol", "dist/docs", "dist/licenses"}

func requireFiles(root string, paths ...string) error {
	for _, rel := range paths {
		path := filepath.Join(root, rel)
		st, err := os.Lstat(path)
		if err != nil {
			return err
		}
		if !st.Mode().IsRegular() || st.Size() == 0 {
			return fmt.Errorf("missing or empty runtime file: %s", path)
		}
	}
	return nil
}

// Validate the built host before replacing an existing runtime.
func runtimeInputs(root, host string) (string, error) {
	raw, err := os.ReadFile(filepath.Join(host, "package.json"))
	if err != nil {
		return "", err
	}
	var manifest struct {
		Files        []string
		Dependencies map[string]string
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return "", err
	}
	if len(manifest.Dependencies) != 1 || manifest.Dependencies["ws"] != wsVersion {
		return "", fmt.Errorf("expected ws@%s as the only host runtime dependency; check package.json", wsVersion)
	}
	for _, dir := range runtimeDirs {
		if !slices.Contains(manifest.Files, dir) {
			return "", fmt.Errorf("host package.json files missing %s", dir)
		}
	}
	if err := requireFiles(host, "dist/packages/maxmini-host/src/cli.js", "dist/packages/maxmini-host/src/index.js", "dist/protocol/types.js", "dist/docs/AGENT_SETUP_PROMPT.md"); err != nil {
		return "", err
	}
	for _, name := range []string{"LICENSE", "NOTICE", "PI-LICENSE", "MINIMAX_CHANGES.md", "UPSTREAM_MANIFEST.json", "THIRD_PARTY_NOTICES.md", "SUNNY-LICENSE"} {
		if err := requireFiles(host, "dist/licenses/"+name); err != nil {
			return "", err
		}
	}
	// Follow the host's own pnpm link. A sibling importer or stale store entry is not a substitute.
	ws, err := filepath.EvalSymlinks(filepath.Join(host, "node_modules", "ws"))
	if err != nil {
		return "", fmt.Errorf("resolve host dependency ws: %w", err)
	}
	repo, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", err
	}
	if rel, err := filepath.Rel(repo, ws); err != nil || !filepath.IsLocal(rel) {
		return "", fmt.Errorf("host dependency ws resolves outside repository: %s", ws)
	}
	if err := requireFiles(ws, "package.json", "index.js", "wrapper.mjs", "lib/websocket.js", "lib/websocket-server.js", "LICENSE"); err != nil {
		return "", err
	}
	raw, err = os.ReadFile(filepath.Join(ws, "package.json"))
	if err != nil {
		return "", err
	}
	var pkg struct{ Name, Version string }
	if err := json.Unmarshal(raw, &pkg); err != nil || pkg.Name != "ws" || pkg.Version != wsVersion {
		return "", fmt.Errorf("expected installed ws@%s in %s", wsVersion, ws)
	}
	return ws, nil
}

// Check the bytes that will actually ship, before executing any staged JS.
func verifyStagedWS(dir string) error {
	tree := os.DirFS(dir)
	h := sha256.New()
	err := fs.WalkDir(tree, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := fs.ReadFile(tree, name)
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "%x  %s\n", sha256.Sum256(data), name)
		return nil
	})
	if err != nil {
		return err
	}
	if fmt.Sprintf("%x", h.Sum(nil)) != wsTreeSHA256 {
		return fmt.Errorf("staged ws@%s content does not match the frozen package", wsVersion)
	}
	return nil
}

func readNodeLicense(node, root string) ([]byte, error) {
	license, err := os.ReadFile(filepath.Join(filepath.Dir(node), "LICENSE"))
	if os.IsNotExist(err) {
		license, err = os.ReadFile(filepath.Join(root, "apps", "maxmini-desktop", "cmd", "stage-host", "licenses", "node-"+nodeVersion+"-LICENSE"))
	}
	if err != nil {
		return nil, fmt.Errorf("read Node.js %s LICENSE: %w", nodeVersion, err)
	}
	license = bytes.ReplaceAll(license, []byte("\r\n"), []byte("\n"))
	if fmt.Sprintf("%x", sha256.Sum256(license)) != nodeLicenseSHA256 {
		return nil, fmt.Errorf("Node.js %s LICENSE checksum mismatch", nodeVersion)
	}
	return license, nil
}

func copyRuntime(host, ws, dst string) error {
	if err := copyFile(filepath.Join(host, "package.json"), filepath.Join(dst, "package.json")); err != nil {
		return err
	}
	for _, dir := range runtimeDirs {
		if err := copyDir(filepath.Join(host, dir), filepath.Join(dst, dir)); err != nil {
			return err
		}
	}
	return copyDir(ws, filepath.Join(dst, "node_modules", "ws"))
}
