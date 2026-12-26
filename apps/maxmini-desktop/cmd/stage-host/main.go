package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func main() {
	nodePath := flag.String("node-path", "", "Path to the Windows x64 Node.js "+nodeVersion+" binary to embed")
	repoRoot := flag.String("repo-root", "../..", "Path to Maxmini monorepo root")
	outDir := flag.String("out", "resources/windows/runtime", "Output directory for staged runtime")
	flag.Parse()

	absRoot, err := filepath.Abs(*repoRoot)
	if err != nil {
		fatalf("resolve repo root: %v", err)
	}
	absOut, err := filepath.Abs(*outDir)
	if err != nil {
		fatalf("resolve out dir: %v", err)
	}
	hostSrc := filepath.Join(absRoot, "packages", "maxmini-host")
	ws, err := runtimeInputs(absRoot, hostSrc)
	if err != nil {
		fatalf("check host runtime: %v", err)
	}
	if *nodePath == "" {
		fatalf("--node-path is required for an independent build")
	}
	node, err := filepath.Abs(*nodePath)
	if err != nil {
		fatalf("resolve node: %v", err)
	}
	// The Node binary and its complete license must come from the same release.
	target, err := exec.Command(node, "-p", "[process.version, process.platform, process.arch].join(' ')").Output()
	if err != nil {
		fatalf("read node target: %v", err)
	}
	if got := strings.TrimSpace(string(target)); got != nodeTarget {
		fatalf("expected Node.js %s, got %s", nodeTarget, got)
	}
	license, err := readNodeLicense(node, absRoot)
	if err != nil {
		fatalf("verify Node license: %v", err)
	}
	if filepath.Base(absOut) != "runtime" || filepath.Clean(absOut) == filepath.Clean(absRoot) {
		fatalf("output must be a dedicated runtime directory")
	}
	// Never clean a caller-selected tree. Stage into a fresh sibling and swap only owned output.
	if entries, err := os.ReadDir(absOut); err == nil && len(entries) != 0 {
		if _, err := os.Stat(filepath.Join(absOut, "sunny-runtime.json")); err != nil {
			fatalf("refusing to replace existing unmarked runtime directory")
		}
	}
	if err := os.MkdirAll(filepath.Dir(absOut), 0o755); err != nil {
		fatalf("create output parent: %v", err)
	}
	stage, err := os.MkdirTemp(filepath.Dir(absOut), ".stage-runtime-")
	if err != nil {
		fatalf("create staging dir: %v", err)
	}
	const nodeName = "node.exe"
	hostDst := filepath.Join(stage, "maxmini-host")
	if err := copyFile(node, filepath.Join(stage, nodeName)); err != nil {
		fatalf("stage Node: %v", err)
	}
	if err := os.WriteFile(filepath.Join(stage, "NODE-LICENSE"), license, 0o644); err != nil {
		fatalf("stage Node license: %v", err)
	}
	if err := copyRuntime(hostSrc, ws, hostDst); err != nil {
		fatalf("stage runtime: %v", err)
	}
	if err := requireFiles(hostDst, "dist/licenses/MAGPIE-LICENSE", "node_modules/ws/LICENSE"); err != nil {
		fatalf("verify notices: %v", err)
	}
	if err := verifyStagedWS(filepath.Join(hostDst, "node_modules", "ws")); err != nil {
		fatalf("verify runtime dependency: %v", err)
	}
	check := exec.Command(filepath.Join(stage, nodeName), "--input-type=module", "-e", `
		import {readFileSync} from 'node:fs'; import {resolve} from 'node:path'; import {fileURLToPath} from 'node:url';
		import {createRequire} from 'node:module';
		const pkg = JSON.parse(readFileSync('package.json','utf8'));
		const cli = './dist/packages/maxmini-host/src/cli.js';
		if (Object.keys(pkg.dependencies).join(',') !== 'ws' || pkg.dependencies.ws !== process.argv[1] ||
			fileURLToPath(import.meta.resolve('ws')) !== resolve('node_modules/ws/wrapper.mjs') ||
			createRequire(resolve(cli)).resolve('ws') !== resolve('node_modules/ws/index.js')) throw Error('unbundled runtime dependency');
		await import('node:sqlite'); await import(cli);`, wsVersion)
	check.Dir = hostDst
	if err := check.Run(); err != nil {
		fatalf("verify embedded runtime: %v", err)
	}
	manifest, err := json.Marshal(map[string]any{"node": nodeVersion, "entry": "maxmini-host/dist/packages/maxmini-host/src/cli.js", "dependencies": []string{"ws"}})
	if err != nil || os.WriteFile(filepath.Join(stage, "sunny-runtime.json"), manifest, 0o644) != nil {
		fatalf("write runtime metadata")
	}
	backup := stage + ".old"
	if err := os.Rename(absOut, backup); err != nil && !os.IsNotExist(err) {
		fatalf("move previous runtime: %v", err)
	}
	if err := os.Rename(stage, absOut); err != nil {
		_ = os.Rename(backup, absOut)
		fatalf("activate runtime: %v", err)
	}
	if err := os.RemoveAll(backup); err != nil {
		fatalf("clean previous staged runtime: %v", err)
	}
	fmt.Printf("staged maxmini-host with Node %s into %s\n", nodeVersion, absOut)
}

func copyFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode())
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	closeErr := out.Close()
	if err != nil {
		return err
	}
	return closeErr
}

func copyDir(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		name := strings.ToLower(info.Name())
		if info.IsDir() && (name == "test" || name == "tests" || name == "__tests__") {
			return filepath.SkipDir
		}
		if strings.Contains(name, ".test.") || strings.Contains(name, ".spec.") {
			return nil
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("unexpected runtime symlink: %s", path)
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		return copyFile(path, target)
	})
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "stage-host error: "+format+"\n", args...)
	os.Exit(1)
}
