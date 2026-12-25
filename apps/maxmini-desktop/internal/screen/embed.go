package screen

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"sync"
	"sync/atomic"
	"time"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/input"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/screenserver"
	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/secdesk"
)

type EmbeddedConfig struct {
	ListenAddr     string
	AuthToken      string
	CaptureBackend capture.Backend
	InputInjector  input.Injector
	CurtainDriver  secdesk.CurtainDriver
	ParkDelay      time.Duration
}

type Embedded struct {
	srv       *screenserver.Server
	token     string
	parkDelay time.Duration

	mu              sync.Mutex
	started         bool
	curtainEnabled  bool
	activeClients   atomic.Int32
	parked          atomic.Bool
	lastDisconnect  time.Time
	stopParkCh      chan struct{}
	parkStoppedOnce sync.Once
}

func NewEmbedded(cfg EmbeddedConfig) *Embedded {
	if cfg.ListenAddr == "" {
		cfg.ListenAddr = "127.0.0.1:18789"
	}
	if cfg.AuthToken == "" {
		b := make([]byte, 24)
		_, _ = rand.Read(b)
		cfg.AuthToken = hex.EncodeToString(b)
	}
	if cfg.ParkDelay <= 0 {
		cfg.ParkDelay = 3 * time.Second
	}
	srv := screenserver.New(screenserver.Config{
		ListenAddr:     cfg.ListenAddr,
		AuthToken:      cfg.AuthToken,
		CaptureBackend: cfg.CaptureBackend,
		InputInjector:  cfg.InputInjector,
		CurtainDriver:  cfg.CurtainDriver,
	})
	e := &Embedded{
		srv:        srv,
		token:      cfg.AuthToken,
		parkDelay:  cfg.ParkDelay,
		stopParkCh: make(chan struct{}),
	}
	e.parked.Store(true)
	return e
}

func (e *Embedded) Start(ctx context.Context) (string, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.started {
		return e.srv.Addr(), nil
	}
	addr, err := e.srv.Start(ctx)
	if err != nil {
		return "", err
	}
	e.started = true
	go e.parkLoop()
	return addr, nil
}

func (e *Embedded) Addr() string      { return e.srv.Addr() }
func (e *Embedded) AuthToken() string { return e.token }
func (e *Embedded) Parked() bool      { return e.parked.Load() }

func (e *Embedded) NotifyClientConnected() {
	e.activeClients.Add(1)
	e.parked.Store(false)
}

func (e *Embedded) NotifyClientDisconnected() {
	n := e.activeClients.Add(-1)
	if n <= 0 {
		e.activeClients.Store(0)
		e.mu.Lock()
		e.lastDisconnect = time.Now()
		e.mu.Unlock()
	}
}

func (e *Embedded) ActiveClients() int {
	return int(e.activeClients.Load())
}

func (e *Embedded) SetPrivacyCurtain(enabled bool) {
	e.mu.Lock()
	e.curtainEnabled = enabled
	e.mu.Unlock()
}

func (e *Embedded) PrivacyCurtainEnabled() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.curtainEnabled
}

func (e *Embedded) Stop(ctx context.Context) error {
	e.parkStoppedOnce.Do(func() { close(e.stopParkCh) })
	e.parked.Store(true)
	return e.srv.Stop(ctx)
}

func (e *Embedded) parkLoop() {
	tick := e.parkDelay / 4
	if tick < 20*time.Millisecond {
		tick = 20 * time.Millisecond
	}
	if tick > 500*time.Millisecond {
		tick = 500 * time.Millisecond
	}
	ticker := time.NewTicker(tick)
	defer ticker.Stop()
	for {
		select {
		case <-e.stopParkCh:
			return
		case <-ticker.C:
			if e.activeClients.Load() == 0 && !e.parked.Load() {
				e.mu.Lock()
				since := time.Since(e.lastDisconnect)
				e.mu.Unlock()
				if since >= e.parkDelay {
					e.parked.Store(true)
				}
			}
		}
	}
}
