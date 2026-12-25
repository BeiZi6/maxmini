package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/screenserver"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/secdesk"
)

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "service":
			runServiceCmd(os.Args[2:])
			return
		case "probe":
			runProbeCmd()
			return
		case "serve":
			runServeCmd(os.Args[2:])
			return
		}
	}
	runServeCmd(os.Args[1:])
}

func runServeCmd(args []string) {
	fs := flag.NewFlagSet("maxmini-screen", flag.ExitOnError)
	listenAddr := fs.String("listen", "127.0.0.1:18789", "Local loopback HTTP/WS listen address")
	tokenEnv := fs.String("token-env", "MAXMINI_SCREEN_TOKEN", "Environment variable holding local auth token")
	_ = fs.Parse(args)

	token := os.Getenv(*tokenEnv)
	srv := screenserver.New(screenserver.Config{
		ListenAddr: *listenAddr,
		AuthToken:  token,
	})

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	bound, err := srv.Start(ctx)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[maxmini-screen] failed to start: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("[maxmini-screen] listening on %s (auth=%v)\n", bound, token != "")
	<-ctx.Done()
	shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = srv.Stop(shutCtx)
}

func runServiceCmd(args []string) {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "Usage: maxmini-screen service <install|uninstall|status>")
		os.Exit(2)
	}
	switch args[0] {
	case "status":
		st := secdesk.QueryServiceStatus()
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(st)
	case "install":
		exe, err := os.Executable()
		if err != nil {
			fmt.Fprintf(os.Stderr, "failed to resolve executable path: %v\n", err)
			os.Exit(1)
		}
		if err := secdesk.InstallService(exe); err != nil {
			fmt.Fprintf(os.Stderr, "service install failed: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("MaxminiSecdesk service installed successfully.")
	case "uninstall":
		if err := secdesk.UninstallService(); err != nil {
			fmt.Fprintf(os.Stderr, "service uninstall failed: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("MaxminiSecdesk service uninstalled successfully.")
	default:
		fmt.Fprintf(os.Stderr, "Unknown service subcommand: %s\n", args[0])
		os.Exit(2)
	}
}

func runProbeCmd() {
	backend := capture.NewDefaultBackend()
	displays, _ := backend.EnumDisplays()
	windows, _ := backend.EnumWindows()
	sec := secdesk.QueryServiceStatus()
	out := map[string]any{
		"ok":            true,
		"backend":       backend.Name(),
		"secureDesktop": backend.IsSecureDesktop(),
		"displays":      len(displays),
		"windows":       len(windows),
		"secdesk":       sec,
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(out)
}
