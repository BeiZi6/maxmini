package secdesk

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"testing"
	"time"
)

func TestStrictPipeSDDLValidation(t *testing.T) {
	if err := ValidateStrictPipeSDDL(PipeSDDL); err != nil {
		t.Fatalf("default PipeSDDL must pass strict validation: %v", err)
	}
	if err := VerifySDDLWithOS(PipeSDDL); err != nil {
		t.Fatalf("Windows OS SDDL verification failed: %v", err)
	}

	badSDDLs := []string{
		"D:(A;;GA;;;WD)",
		"D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;WD)",
		"D:P(A;;GA;;;SY)(A;;GA;;;BU)",
		"D:P(A;;GA;;;AU)",
		"D:P(A;;GA;;;SY)",
	}
	for _, s := range badSDDLs {
		if err := ValidateStrictPipeSDDL(s); err == nil {
			t.Fatalf("expected SDDL %q to be rejected", s)
		}
	}
}

func TestPrivacyCurtainDisconnectAutoRestoreUnder200ms(t *testing.T) {
	driver := &NoopCurtainDriver{}
	restoredCh := make(chan time.Duration, 1)
	wd := NewPrivacyCurtainWatchdog(driver, 150*time.Millisecond, func(reason string, elapsed time.Duration) {
		restoredCh <- elapsed
	})

	// Cannot enable without an active session
	if err := wd.SetEnabled("", true); err == nil {
		t.Fatalf("expected error enabling curtain with no active session")
	}

	wd.AttachSession("sess-1")
	if err := wd.SetEnabled("sess-1", true); err != nil {
		t.Fatalf("SetEnabled(true) failed: %v", err)
	}
	if !wd.IsActive() || !driver.Enabled() {
		t.Fatalf("expected curtain active")
	}

	start := time.Now()
	wd.DetachSession("sess-1")

	select {
	case elapsed := <-restoredCh:
		total := time.Since(start)
		if elapsed >= 200*time.Millisecond || total >= 200*time.Millisecond {
			t.Fatalf("curtain restore exceeded 200ms SLA: elapsed=%v total=%v", elapsed, total)
		}
		if wd.IsActive() || driver.Enabled() {
			t.Fatalf("curtain still active after disconnect restore")
		}
		t.Logf("privacy curtain auto-restored in %v (<200ms SLA)", elapsed)
	case <-time.After(300 * time.Millisecond):
		t.Fatalf("privacy curtain failed to auto-restore within 200ms")
	}
}

func TestWindowsNamedPipeLoopbackIPC(t *testing.T) {
	// Read-only SCM query should never require elevation or write anything.
	st := QueryServiceStatus()
	if runtime.GOOS == "windows" && !st.Supported {
		t.Fatalf("expected Supported=true on Windows")
	}

	if runtime.GOOS != "windows" {
		t.Skip("Windows Named Pipe loopback runs on Windows")
	}

	pipeName := fmt.Sprintf(`\\.\pipe\maxmini-secdesk-test-%d-%d`, os.Getpid(), time.Now().UnixNano())
	// Use default user security for non-elevated loopback unit test while strict PipeSDDL is verified above.
	srv := &PipeServer{
		PipeName: pipeName,
		Handler: func(req Request) Response {
			switch req.Op {
			case "ping":
				return Response{OK: true, SecureDesktop: false}
			case "set_curtain":
				return Response{OK: true, CurtainActive: true}
			default:
				return Response{OK: false, Error: "unknown_op"}
			}
		},
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ready := make(chan struct{})
	errCh := make(chan error, 1)
	go func() {
		errCh <- srv.ServeSingle(ctx, ready)
	}()
	<-ready

	resp, err := CallPipe(pipeName, Request{Op: "ping", Token: "test-local-token"}, 2*time.Second)
	if err != nil {
		t.Fatalf("CallPipe failed: %v", err)
	}
	if !resp.OK {
		t.Fatalf("expected OK=true from named pipe, got %+v", resp)
	}
	select {
	case err := <-errCh:
		if err != nil {
			t.Fatalf("PipeServer returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("PipeServer did not exit after client close")
	}
}
