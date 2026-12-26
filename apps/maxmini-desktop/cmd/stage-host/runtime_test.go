package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRuntimeInputsAndWhitelist(t *testing.T) {
	root := t.TempDir()
	host := filepath.Join(root, "host")
	dst := filepath.Join(root, "staged")
	write := func(rel, body string) {
		t.Helper()
		path := filepath.Join(host, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0644); err != nil {
			t.Fatal(err)
		}
	}
	const hostJSON = `{"files":["dist/packages/maxmini-host/src","dist/protocol","dist/docs","dist/licenses"],"dependencies":{"ws":"8.23.4"}}`
	const wsJSON = `{"name":"ws","version":"8.23.4"}`
	write("package.json", hostJSON)
	for _, path := range []string{"dist/packages/maxmini-host/src/cli.js", "dist/packages/maxmini-host/src/index.js", "dist/protocol/types.js", "dist/packages/maxmini-host/test/leak.js", "dist/protocol/tests/leak.js", "dist/packages/maxmini-host/src/leak.test.js", "dist/other/leak.js", "dist/licenses/LICENSE", "dist/licenses/NOTICE", "dist/licenses/PI-LICENSE", "dist/licenses/MINIMAX_CHANGES.md", "dist/licenses/UPSTREAM_MANIFEST.json", "dist/licenses/THIRD_PARTY_NOTICES.md"} {
		write(path, "fixture")
	}
	for _, path := range []string{"dist/docs/AGENT_SETUP_PROMPT.md", "dist/licenses/SUNNY-LICENSE", "node_modules/ws/package.json", "node_modules/ws/index.js", "node_modules/ws/wrapper.mjs", "node_modules/ws/lib/websocket.js", "node_modules/ws/lib/websocket-server.js", "node_modules/ws/LICENSE"} {
		if _, err := runtimeInputs(root, host); err == nil {
			t.Fatalf("accepted missing %s", path)
		}
		if path == "node_modules/ws/package.json" {
			write(path, wsJSON)
		} else {
			write(path, "fixture")
		}
	}
	ws, err := runtimeInputs(root, host)
	if err != nil {
		t.Fatal(err)
	}
	if err := copyRuntime(host, ws, dst); err != nil {
		t.Fatal(err)
	}
	if err := requireFiles(dst, "dist/packages/maxmini-host/src/cli.js", "dist/protocol/types.js", "dist/docs/AGENT_SETUP_PROMPT.md", "dist/licenses/NOTICE", "node_modules/ws/index.js"); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"dist/packages/maxmini-host/test", "dist/protocol/tests", "dist/packages/maxmini-host/src/leak.test.js", "dist/other"} {
		if _, err := os.Stat(filepath.Join(dst, path)); !os.IsNotExist(err) {
			t.Errorf("unexpected output: %s", path)
		}
	}

	if err := verifyStagedWS(filepath.Join(dst, "node_modules", "ws")); err == nil {
		t.Fatal("accepted counterfeit ws with matching name and version")
	}
	for _, tc := range []struct{ name, manifest string }{
		{"malformed", `fixture`},
		{"impostor", `{"name":"other","version":"8.23.4"}`},
		{"wrong version", `{"name":"ws","version":"8.23.3"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			write("node_modules/ws/package.json", tc.manifest)
			if _, err := runtimeInputs(root, host); err == nil {
				t.Errorf("accepted %s", tc.manifest)
			}
		})
	}
	write("node_modules/ws/package.json", wsJSON)
	write("package.json", strings.Replace(hostJSON, "8.23.4", "^8.18.1", 1))
	if _, err := runtimeInputs(root, host); err == nil {
		t.Error("accepted unpinned host dependency")
	}
	write("package.json", hostJSON)
	for _, rel := range []string{"node_modules/ws", "node_modules/.pnpm/ws@8.23.4/node_modules/ws"} {
		other := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(other), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(ws, other); err != nil {
			t.Fatal(err)
		}
		if _, err := runtimeInputs(root, host); err == nil {
			t.Errorf("accepted %s without the host dependency", rel)
		}
		ws = other
	}
}

func TestNodeLicenseRejectsLookalike(t *testing.T) {
	root := t.TempDir()
	text := []byte("Node.js contributors\n" + strings.Repeat("x", 10000))
	if err := os.WriteFile(filepath.Join(root, "LICENSE"), text, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := readNodeLicense(filepath.Join(root, "node.exe"), root); err == nil {
		t.Fatal("accepted a long but incorrect Node.js license")
	}
}
