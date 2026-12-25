package main

import (
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

func main() {
	nodePath := flag.String("node-path", "", "Path to node.exe (or node) binary to embed")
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
	if err := os.RemoveAll(absOut); err != nil {
		fatalf("clean out dir: %v", err)
	}
	if err := os.MkdirAll(absOut, 0o755); err != nil {
		fatalf("mkdir out dir: %v", err)
	}
	if *nodePath != "" {
		nodeName := "node"
		if runtime.GOOS == "windows" || filepath.Ext(*nodePath) == ".exe" {
			nodeName = "node.exe"
		}
		if err := copyFile(*nodePath, filepath.Join(absOut, nodeName)); err != nil {
			fatalf("copy node runtime: %v", err)
		}
	}
	hostSrc := filepath.Join(absRoot, "packages", "maxmini-host")
	hostDst := filepath.Join(absOut, "maxmini-host")
	if err := os.MkdirAll(hostDst, 0o755); err != nil {
		fatalf("mkdir host dst: %v", err)
	}
	if err := copyFile(filepath.Join(hostSrc, "package.json"), filepath.Join(hostDst, "package.json")); err != nil {
		fatalf("copy host package.json: %v", err)
	}
	if err := copyDir(filepath.Join(hostSrc, "dist"), filepath.Join(hostDst, "dist")); err != nil {
		fatalf("copy host dist: %v", err)
	}
	wsCandidates := []string{
		filepath.Join(hostSrc, "node_modules", "ws"),
		filepath.Join(absRoot, "node_modules", "ws"),
	}
	copiedWS := false
	for _, cand := range wsCandidates {
		if real, err := filepath.EvalSymlinks(cand); err == nil {
			if st, serr := os.Stat(real); serr == nil && st.IsDir() {
				if err := copyDir(real, filepath.Join(hostDst, "node_modules", "ws")); err != nil {
					fatalf("copy ws dependency: %v", err)
				}
				copiedWS = true
				break
			}
		}
	}
	if !copiedWS {
		pnpmStore := filepath.Join(absRoot, "node_modules", ".pnpm")
		entries, _ := os.ReadDir(pnpmStore)
		for _, e := range entries {
			cand := filepath.Join(pnpmStore, e.Name(), "node_modules", "ws")
			if st, err := os.Stat(cand); err == nil && st.IsDir() {
				if err := copyDir(cand, filepath.Join(hostDst, "node_modules", "ws")); err != nil {
					fatalf("copy ws from pnpm store: %v", err)
				}
				copiedWS = true
				break
			}
		}
	}
	if !copiedWS {
		fatalf("runtime dependency 'ws' not found in node_modules; run pnpm install first")
	}
	fmt.Printf("staged maxmini-host runtime into %s\n", absOut)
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
