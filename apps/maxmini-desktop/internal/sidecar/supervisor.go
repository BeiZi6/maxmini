package sidecar

import (
	"context"
	"crypto/rand"
	"encoding/hex"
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
	"sync"
	"sync/atomic"
	"time"
)

type CurrentPointer struct {
	ActiveVersion   string `json:"activeVersion"`
	PreviousVersion string `json:"previousVersion,omitempty"`
	EntryScript     string `json:"entryScript"`
	UpdatedAt       string `json:"updatedAt,omitempty"`
}

type Config struct {
	BaseDir          string
	DataDir          string
	Host             string
	Port             int
	NodePath         string
	BundledEntryJS   string
	ScreenListenAddr string
	ScreenAuthToken  string
	MaxOldSpaceMB    int
	AttachExisting   bool
	OnEvent          func(msg string)
}

type HostVersionInfo struct {
	HostVersion              string   `json:"hostVersion"`
	ProtocolVersion          int      `json:"protocolVersion"`
	MinClientProtocolVersion int      `json:"minClientProtocolVersion"`
	Capabilities             []string `json:"capabilities"`
}

type Supervisor struct {
	cfg        Config
	httpClient *http.Client

	mu            sync.Mutex
	cmd           *exec.Cmd
	stdinPipe     io.WriteCloser
	jobHandle     uintptr
	shutdownToken string
	activeEntry   string
	activeVersion string
	owned         bool
	running       bool
	quitting      atomic.Bool
	hotSwapping   atomic.Bool
	exitCh        chan error
}

func New(cfg Config) (*Supervisor, error) {
	if cfg.BaseDir == "" {
		cfg.BaseDir = DefaultBaseDir()
	}
	if cfg.DataDir == "" {
		cfg.DataDir = filepath.Join(cfg.BaseDir, "data")
	}
	cleanData, err := ValidateIsolatedDataDir(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	cfg.DataDir = cleanData
	if cfg.Host == "" {
		cfg.Host = "0.0.0.0"
	}
	if cfg.Port <= 0 {
		cfg.Port = 18788
	}
	if cfg.MaxOldSpaceMB <= 0 {
		if raw := strings.TrimSpace(os.Getenv("MAXMINI_HOST_MAX_OLD_SPACE_MB")); raw != "" {
			if n, err := strconv.Atoi(raw); err == nil && n >= 64 {
				cfg.MaxOldSpaceMB = n
			}
		}
		if cfg.MaxOldSpaceMB <= 0 {
			cfg.MaxOldSpaceMB = 256
		}
	}
	return &Supervisor{
		cfg: cfg,
		httpClient: &http.Client{
			Timeout: 2 * time.Second,
		},
	}, nil
}

func localClientHost(bindHost string) string {
	h := strings.TrimSpace(bindHost)
	switch h {
	case "", "0.0.0.0", "::", "[::]":
		return "127.0.0.1"
	}
	if strings.Contains(h, ":") && !strings.HasPrefix(h, "[") {
		return "[" + h + "]"
	}
	return h
}

func (s *Supervisor) BindHost() string {
	return s.cfg.Host
}

func (s *Supervisor) Origin() string {
	return fmt.Sprintf("http://%s:%d", localClientHost(s.cfg.Host), s.cfg.Port)
}

func (s *Supervisor) DataDir() string {
	return s.cfg.DataDir
}

func (s *Supervisor) BaseDir() string {
	return s.cfg.BaseDir
}

func (s *Supervisor) CurrentPointerPath() string {
	return filepath.Join(s.cfg.BaseDir, "host-releases", "current.json")
}

func (s *Supervisor) BundledEntryScript() string {
	if s.cfg.BundledEntryJS != "" {
		return s.cfg.BundledEntryJS
	}
	return discoverFactoryHostEntry()
}

func (s *Supervisor) Owned() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.owned
}

func (s *Supervisor) PID() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cmd != nil && s.cmd.Process != nil {
		return s.cmd.Process.Pid
	}
	return 0
}

func (s *Supervisor) ActiveVersion() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.activeVersion
}

func (s *Supervisor) SetHotSwapping(active bool) {
	s.hotSwapping.Store(active)
}

func (s *Supervisor) Start(ctx context.Context) error {
	if s.cfg.AttachExisting {
		if info, err := s.ProbeVersion(ctx); err == nil && info.HostVersion != "" {
			s.mu.Lock()
			s.owned = false
			s.running = true
			s.activeVersion = info.HostVersion
			s.mu.Unlock()
			s.emit("attached to existing maxmini-host v" + info.HostVersion)
			return nil
		}
	}
	entry := s.ResolveEntryScript()
	if entry == "" {
		return errors.New("找不到 Sunny 宿主机入口，请修复安装包")
	}
	return s.StartWithEntry(ctx, entry, 5*time.Second)
}

func (s *Supervisor) ResolveEntryScript() string {
	if ptr, err := ReadCurrentPointer(s.CurrentPointerPath()); err == nil && ptr.EntryScript != "" {
		if st, err := os.Stat(ptr.EntryScript); err == nil && !st.IsDir() {
			return ptr.EntryScript
		}
	}
	if s.cfg.BundledEntryJS != "" {
		if st, err := os.Stat(s.cfg.BundledEntryJS); err == nil && !st.IsDir() {
			return s.cfg.BundledEntryJS
		}
	}
	return discoverFactoryHostEntry()
}

func (s *Supervisor) StartWithEntry(ctx context.Context, entryScript string, readyTimeout time.Duration) error {
	if readyTimeout <= 0 {
		readyTimeout = 5 * time.Second
	}
	nodePath := s.resolveNodePath()
	if nodePath == "" {
		return errors.New("找不到内置 Node.js，请修复 Sunny 安装包")
	}
	if err := os.MkdirAll(s.cfg.DataDir, 0o755); err != nil {
		return fmt.Errorf("create dataDir: %w", err)
	}

	token := randomHex(32)
	args := []string{
		fmt.Sprintf("--max-old-space-size=%d", s.cfg.MaxOldSpaceMB),
		entryScript,
		"start",
		"--data-dir", s.cfg.DataDir,
		"--host", s.cfg.Host,
		"--port", strconv.Itoa(s.cfg.Port),
		"--shutdown-on-stdin-eof",
	}

	cmd := exec.Command(nodePath, args...)
	cmd.Dir = filepath.Dir(entryScript)
	env := append(os.Environ(),
		"MAXMINI_INTERNAL_SHUTDOWN_TOKEN="+token,
	)
	if s.cfg.ScreenListenAddr != "" && s.cfg.ScreenAuthToken != "" {
		env = append(env,
			"MAXMINI_SCREEN_LISTEN="+s.cfg.ScreenListenAddr,
			"MAXMINI_SCREEN_TOKEN="+s.cfg.ScreenAuthToken,
		)
	}
	cmd.Env = env
	hideConsole(cmd)

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return fmt.Errorf("stdin pipe: %w", err)
	}
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard

	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return fmt.Errorf("start maxmini-host: %w", err)
	}

	job := containInJob(cmd.Process.Pid)
	exitCh := make(chan error, 1)

	s.mu.Lock()
	s.cmd = cmd
	s.stdinPipe = stdin
	s.jobHandle = job
	s.shutdownToken = token
	s.activeEntry = entryScript
	s.owned = true
	s.running = true
	s.exitCh = exitCh
	s.mu.Unlock()

	go func() {
		waitErr := cmd.Wait()
		exitCh <- waitErr
		close(exitCh)
		s.onChildExited(cmd, waitErr)
	}()

	info, err := s.WaitReady(ctx, readyTimeout, exitCh)
	if err != nil {
		_ = s.ForceKillOwned()
		return err
	}

	s.mu.Lock()
	s.activeVersion = info.HostVersion
	s.mu.Unlock()
	s.emit("maxmini-host ready v" + info.HostVersion)
	return nil
}

func (s *Supervisor) WaitReady(ctx context.Context, timeout time.Duration, exitCh <-chan error) (HostVersionInfo, error) {
	deadline := time.Now().Add(timeout)
	var lastErr error
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return HostVersionInfo{}, ctx.Err()
		case err, ok := <-exitCh:
			if ok && err != nil {
				return HostVersionInfo{}, fmt.Errorf("maxmini-host exited early: %w", err)
			}
			return HostVersionInfo{}, errors.New("maxmini-host exited before becoming ready")
		default:
		}
		if err := s.ProbeHealth(ctx); err == nil {
			if info, verr := s.ProbeVersion(ctx); verr == nil && info.HostVersion != "" {
				return info, nil
			} else {
				lastErr = verr
			}
		} else {
			lastErr = err
		}
		time.Sleep(80 * time.Millisecond)
	}
	if lastErr != nil {
		return HostVersionInfo{}, fmt.Errorf("maxmini-host ready timeout: %w", lastErr)
	}
	return HostVersionInfo{}, errors.New("maxmini-host ready timeout")
}

func (s *Supervisor) ProbeHealth(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.Origin()+"/healthz", nil)
	if err != nil {
		return err
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthz status %d", resp.StatusCode)
	}
	return nil
}

func (s *Supervisor) ProbeVersion(ctx context.Context) (HostVersionInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.Origin()+"/api/v1/host/version", nil)
	if err != nil {
		return HostVersionInfo{}, err
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return HostVersionInfo{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return HostVersionInfo{}, fmt.Errorf("version status %d", resp.StatusCode)
	}
	var info HostVersionInfo
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		return HostVersionInfo{}, err
	}
	return info, nil
}

func (s *Supervisor) GracefulStop(timeout time.Duration) error {
	if timeout <= 0 {
		timeout = 2 * time.Second
	}
	s.mu.Lock()
	owned := s.owned
	cmd := s.cmd
	stdin := s.stdinPipe
	token := s.shutdownToken
	job := s.jobHandle
	exitCh := s.exitCh
	s.mu.Unlock()

	if !owned || cmd == nil || cmd.Process == nil {
		return nil
	}

	if token != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.Origin()+"/internal/shutdown", strings.NewReader("{}"))
		if err == nil {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Maxmini-Internal-Token", token)
			if resp, rerr := s.httpClient.Do(req); rerr == nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
			}
		}
		cancel()
	}

	if stdin != nil {
		_ = stdin.Close()
	}

	if exitCh != nil {
		select {
		case <-exitCh:
		case <-time.After(timeout):
			terminateJob(job)
			_ = cmd.Process.Kill()
			select {
			case <-exitCh:
			case <-time.After(500 * time.Millisecond):
			}
		}
	}

	s.mu.Lock()
	if s.cmd == cmd {
		closeJob(s.jobHandle)
		s.jobHandle = 0
		s.cmd = nil
		s.stdinPipe = nil
		s.running = false
	}
	s.mu.Unlock()
	return nil
}

func (s *Supervisor) Shutdown() error {
	s.quitting.Store(true)
	return s.GracefulStop(2 * time.Second)
}

func (s *Supervisor) ForceKillOwned() error {
	s.mu.Lock()
	cmd := s.cmd
	job := s.jobHandle
	stdin := s.stdinPipe
	s.cmd = nil
	s.jobHandle = 0
	s.stdinPipe = nil
	s.running = false
	s.mu.Unlock()

	if stdin != nil {
		_ = stdin.Close()
	}
	if job != 0 {
		terminateJob(job)
		closeJob(job)
	}
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	return nil
}

func (s *Supervisor) onChildExited(cmd *exec.Cmd, waitErr error) {
	s.mu.Lock()
	isCurrent := s.cmd == cmd
	entry := s.activeEntry
	if isCurrent {
		closeJob(s.jobHandle)
		s.jobHandle = 0
		s.cmd = nil
		s.stdinPipe = nil
		s.running = false
	}
	s.mu.Unlock()

	if !isCurrent || s.quitting.Load() || s.hotSwapping.Load() {
		return
	}
	s.emit(fmt.Sprintf("maxmini-host exited unexpectedly (%v); scheduling restart", waitErr))
	go s.backoffRestart(entry)
}

func (s *Supervisor) backoffRestart(entry string) {
	delays := []time.Duration{
		500 * time.Millisecond,
		1 * time.Second,
		2 * time.Second,
		5 * time.Second,
		15 * time.Second,
	}
	for attempt := 0; ; attempt++ {
		if s.quitting.Load() || s.hotSwapping.Load() {
			return
		}
		d := delays[len(delays)-1]
		if attempt < len(delays) {
			d = delays[attempt]
		}
		time.Sleep(d)
		if s.quitting.Load() || s.hotSwapping.Load() {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		err := s.StartWithEntry(ctx, entry, 5*time.Second)
		cancel()
		if err == nil {
			s.emit("maxmini-host self-healed")
			return
		}
		s.emit(fmt.Sprintf("maxmini-host restart attempt %d failed: %v", attempt+1, err))
	}
}

func (s *Supervisor) resolveNodePath() string {
	if s.cfg.NodePath != "" {
		if st, err := os.Stat(s.cfg.NodePath); err == nil && !st.IsDir() {
			return s.cfg.NodePath
		}
		return ""
	}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		bundled := filepath.Join(exeDir, "runtime", "node.exe")
		if st, err := os.Stat(bundled); err == nil && !st.IsDir() {
			return bundled
		}
		bundledUnix := filepath.Join(exeDir, "runtime", "node")
		if st, err := os.Stat(bundledUnix); err == nil && !st.IsDir() {
			return bundledUnix
		}
	}
	if s.cfg.BundledEntryJS != "" || os.Getenv("SUNNY_DEVELOPMENT_RUNTIME") == "1" {
		if p, err := exec.LookPath("node"); err == nil {
			return p
		}
	}
	return ""
}

func discoverFactoryHostEntry() string {
	var candidates []string
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		candidates = append(candidates,
			filepath.Join(exeDir, "runtime", "maxmini-host", "dist", "packages", "maxmini-host", "src", "cli.js"),
			filepath.Join(exeDir, "runtime", "maxmini-host", "cli.js"),
		)
	}
	if wd, err := os.Getwd(); err == nil && os.Getenv("SUNNY_DEVELOPMENT_RUNTIME") == "1" {
		candidates = append(candidates,
			filepath.Join(wd, "resources", "windows", "runtime", "maxmini-host", "dist", "packages", "maxmini-host", "src", "cli.js"),
			filepath.Join(wd, "..", "..", "packages", "maxmini-host", "dist", "packages", "maxmini-host", "src", "cli.js"),
			filepath.Join(wd, "packages", "maxmini-host", "dist", "packages", "maxmini-host", "src", "cli.js"),
		)
	}
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c
		}
	}
	return ""
}

func (s *Supervisor) emit(msg string) {
	if s.cfg.OnEvent != nil {
		s.cfg.OnEvent(msg)
	}
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func ReadCurrentPointer(path string) (CurrentPointer, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return CurrentPointer{}, err
	}
	var ptr CurrentPointer
	if err := json.Unmarshal(data, &ptr); err != nil {
		return CurrentPointer{}, err
	}
	return ptr, nil
}
