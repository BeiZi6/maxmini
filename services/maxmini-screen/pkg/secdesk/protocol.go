package secdesk

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultPipeName is the LocalSystem privileged bridge named pipe.
	DefaultPipeName = `\\.\pipe\maxmini-secdesk-v1`

	// DefaultServiceName is the Windows SCM service name for the LocalSystem secdesk helper.
	DefaultServiceName        = "MaxminiSecdesk"
	DefaultServiceDisplayName = "Maxmini Secure Desktop Bridge"

	// PipeSDDL grants Generic All (GA) strictly to LocalSystem (SY) and Built-in Administrators (BA),
	// with protected DACL (P) so non-elevated users cannot hijack or spoof the privileged pipe.
	PipeSDDL = "D:P(A;;GA;;;SY)(A;;GA;;;BA)"

	// DefaultCurtainRestoreTimeout guarantees display recovery well under 200ms after disconnect.
	DefaultCurtainRestoreTimeout = 150 * time.Millisecond

	maxPipeFrameBytes = 8 * 1024 * 1024
)

// ValidateStrictPipeSDDL verifies that an SDDL string protects the DACL and grants access
// exclusively to LocalSystem (SY) and Administrators (BA), rejecting Everyone (WD), Users (BU),
// Authenticated Users (AU), and Interactive (IU).
func ValidateStrictPipeSDDL(sddl string) error {
	s := strings.TrimSpace(sddl)
	if !strings.HasPrefix(s, "D:P(") {
		return errors.New("SDDL must start with protected DACL prefix D:P(")
	}
	forbidden := []string{";;;WD)", ";;;BU)", ";;;AU)", ";;;IU)", ";;;AN)"}
	for _, bad := range forbidden {
		if strings.Contains(s, bad) {
			return fmt.Errorf("SDDL contains forbidden broad principal %s", bad)
		}
	}
	if !strings.Contains(s, "(A;;GA;;;SY)") || !strings.Contains(s, "(A;;GA;;;BA)") {
		return errors.New("SDDL must explicitly restrict access to SY and BA")
	}
	return nil
}

// Request is a length-prefixed JSON command sent over the secdesk named pipe.
type Request struct {
	Op      string          `json:"op"` // ping | status | set_curtain | capture | inject
	Token   string          `json:"token,omitempty"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

// Response is the length-prefixed JSON reply from the secdesk named pipe.
type Response struct {
	OK            bool            `json:"ok"`
	SecureDesktop bool            `json:"secureDesktop"`
	CurtainActive bool            `json:"curtainActive"`
	Error         string          `json:"error,omitempty"`
	Payload       json.RawMessage `json:"payload,omitempty"`
}

// ServiceStatus describes the Windows SCM service state without requiring elevation to read.
type ServiceStatus struct {
	Supported     bool   `json:"supported"`
	Installed     bool   `json:"installed"`
	Running       bool   `json:"running"`
	PipeReachable bool   `json:"pipeReachable"`
	ServiceName   string `json:"serviceName"`
	PipeName      string `json:"pipeName"`
	PipeSDDL      string `json:"pipeSDDL"`
	Detail        string `json:"detail"`
}

// WriteFramedJSON writes a 4-byte big-endian length header followed by JSON bytes.
func WriteFramedJSON(w io.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if len(b) > maxPipeFrameBytes {
		return errors.New("pipe message exceeds maximum size")
	}
	var hdr [4]byte
	binary.BigEndian.PutUint32(hdr[:], uint32(len(b)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	_, err = w.Write(b)
	return err
}

// ReadFramedJSON reads a 4-byte length-prefixed JSON payload.
func ReadFramedJSON(r io.Reader, out any) error {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return err
	}
	n := binary.BigEndian.Uint32(hdr[:])
	if n == 0 || n > maxPipeFrameBytes {
		return fmt.Errorf("invalid pipe frame length: %d", n)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return err
	}
	return json.Unmarshal(buf, out)
}

// CurtainDriver applies or restores the physical display privacy curtain.
type CurtainDriver interface {
	SetCurtain(enabled bool) error
}

// PrivacyCurtainWatchdog enforces the <200ms automatic display restore invariant whenever
// a remote session disconnects or misses lease renewals.
type PrivacyCurtainWatchdog struct {
	mu             sync.Mutex
	driver         CurtainDriver
	restoreTimeout time.Duration
	active         bool
	activeSessions map[string]struct{}
	restoreTimer   *time.Timer
	onRestore      func(reason string, elapsed time.Duration)
	restoredCount  int
}

// NewPrivacyCurtainWatchdog creates a watchdog with a restore timeout capped below 200ms.
func NewPrivacyCurtainWatchdog(driver CurtainDriver, restoreTimeout time.Duration, onRestore func(reason string, elapsed time.Duration)) *PrivacyCurtainWatchdog {
	if restoreTimeout <= 0 || restoreTimeout >= 200*time.Millisecond {
		restoreTimeout = DefaultCurtainRestoreTimeout
	}
	return &PrivacyCurtainWatchdog{
		driver:         driver,
		restoreTimeout: restoreTimeout,
		activeSessions: make(map[string]struct{}),
		onRestore:      onRestore,
	}
}

// IsActive reports whether the privacy curtain is currently engaged.
func (w *PrivacyCurtainWatchdog) IsActive() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.active
}

// RestoredCount returns how many automatic safety restores have fired.
func (w *PrivacyCurtainWatchdog) RestoredCount() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.restoredCount
}

// AttachSession registers an active authenticated remote session.
func (w *PrivacyCurtainWatchdog) AttachSession(sessionID string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.activeSessions[sessionID] = struct{}{}
	if w.restoreTimer != nil {
		w.restoreTimer.Stop()
		w.restoreTimer = nil
	}
}

// SetEnabled turns the privacy curtain on (only if at least one session is attached) or off.
func (w *PrivacyCurtainWatchdog) SetEnabled(sessionID string, enabled bool) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if enabled {
		if sessionID != "" {
			w.activeSessions[sessionID] = struct{}{}
		}
		if len(w.activeSessions) == 0 {
			return errors.New("cannot enable privacy curtain without an active session")
		}
		if w.driver != nil {
			if err := w.driver.SetCurtain(true); err != nil {
				return err
			}
		}
		w.active = true
		return nil
	}
	w.active = false
	if w.restoreTimer != nil {
		w.restoreTimer.Stop()
		w.restoreTimer = nil
	}
	if w.driver != nil {
		return w.driver.SetCurtain(false)
	}
	return nil
}

// DetachSession removes a disconnected session and guarantees curtain auto-restore within <200ms
// if no active sessions remain.
func (w *PrivacyCurtainWatchdog) DetachSession(sessionID string) {
	startedAt := time.Now()
	w.mu.Lock()
	delete(w.activeSessions, sessionID)
	remaining := len(w.activeSessions)
	wasActive := w.active
	if remaining == 0 && wasActive {
		// Schedule failsafe bounded timer (<200ms) and trigger immediate restore.
		if w.restoreTimer != nil {
			w.restoreTimer.Stop()
		}
		w.restoreTimer = time.AfterFunc(w.restoreTimeout, func() {
			w.forceRestore("disconnect_watchdog_timer", startedAt)
		})
		w.mu.Unlock()
		w.forceRestore("session_disconnected", startedAt)
		return
	}
	w.mu.Unlock()
}

func (w *PrivacyCurtainWatchdog) forceRestore(reason string, startedAt time.Time) {
	w.mu.Lock()
	if !w.active {
		if w.restoreTimer != nil {
			w.restoreTimer.Stop()
			w.restoreTimer = nil
		}
		w.mu.Unlock()
		return
	}
	w.active = false
	w.restoredCount++
	if w.restoreTimer != nil {
		w.restoreTimer.Stop()
		w.restoreTimer = nil
	}
	driver := w.driver
	cb := w.onRestore
	w.mu.Unlock()

	if driver != nil {
		_ = driver.SetCurtain(false)
	}
	if cb != nil {
		cb(reason, time.Since(startedAt))
	}
}

// NoopCurtainDriver records curtain state transitions safely for non-elevated/test operation.
type NoopCurtainDriver struct {
	mu      sync.Mutex
	enabled bool
	history []bool
}

func (d *NoopCurtainDriver) SetCurtain(enabled bool) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.enabled = enabled
	d.history = append(d.history, enabled)
	return nil
}

func (d *NoopCurtainDriver) Enabled() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.enabled
}

func (d *NoopCurtainDriver) History() []bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := make([]bool, len(d.history))
	copy(out, d.history)
	return out
}
