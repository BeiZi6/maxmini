//go:build windows

package secdesk

import (
	"context"
	"errors"
	"fmt"
	"io"
	"syscall"
	"time"
	"unsafe"
)

var (
	modKernel32 = syscall.NewLazyDLL("kernel32.dll")
	modAdvapi32 = syscall.NewLazyDLL("advapi32.dll")

	procCreateNamedPipeW     = modKernel32.NewProc("CreateNamedPipeW")
	procConnectNamedPipe     = modKernel32.NewProc("ConnectNamedPipe")
	procDisconnectNamedPipe  = modKernel32.NewProc("DisconnectNamedPipe")
	procFlushFileBuffers     = modKernel32.NewProc("FlushFileBuffers")
	procWaitNamedPipeW       = modKernel32.NewProc("WaitNamedPipeW")
	procLocalFree            = modKernel32.NewProc("LocalFree")

	procConvertStringSDToSDW = modAdvapi32.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW")
	procOpenSCManagerW       = modAdvapi32.NewProc("OpenSCManagerW")
	procCreateServiceW       = modAdvapi32.NewProc("CreateServiceW")
	procOpenServiceW         = modAdvapi32.NewProc("OpenServiceW")
	procDeleteService        = modAdvapi32.NewProc("DeleteService")
	procQueryServiceStatusEx = modAdvapi32.NewProc("QueryServiceStatusEx")
	procCloseServiceHandle   = modAdvapi32.NewProc("CloseServiceHandle")
)

const (
	pipeAccessDuplex          = 0x00000003
	pipeTypeByte              = 0x00000000
	pipeReadmodeByte          = 0x00000000
	pipeWait                  = 0x00000000
	pipeRejectRemoteClients   = 0x00000008
	pipeUnlimitedInstances    = 255
	sddlRevision1             = 1
	errorPipeConnected        = syscall.Errno(535)

	scManagerConnect          = 0x0001
	scManagerCreateService    = 0x0002
	serviceQueryStatus        = 0x0004
	serviceDelete             = 0x00010000
	serviceWin32OwnProcess    = 0x00000010
	serviceDemandStart        = 0x00000003
	serviceErrorNormal        = 0x00000001
	serviceRunning            = 0x00000004
	scStatusProcessInfo       = 0
)

type securityAttributes struct {
	Length             uint32
	SecurityDescriptor uintptr
	InheritHandle      uint32
}

type serviceStatusProcess struct {
	ServiceType             uint32
	CurrentState            uint32
	ControlsAccepted        uint32
	Win32ExitCode           uint32
	ServiceSpecificExitCode uint32
	CheckPoint              uint32
	WaitHint                uint32
	ProcessID               uint32
	ServiceFlags            uint32
}

// VerifySDDLWithOS validates that Windows advapi32 parses the SDDL into a valid SECURITY_DESCRIPTOR.
func VerifySDDLWithOS(sddl string) error {
	ptr, err := syscall.UTF16PtrFromString(sddl)
	if err != nil {
		return err
	}
	var sd uintptr
	var sdSize uint32
	ok, _, callErr := procConvertStringSDToSDW.Call(
		uintptr(unsafe.Pointer(ptr)),
		sddlRevision1,
		uintptr(unsafe.Pointer(&sd)),
		uintptr(unsafe.Pointer(&sdSize)),
	)
	if ok == 0 {
		return fmt.Errorf("ConvertStringSecurityDescriptorToSecurityDescriptorW failed: %w", callErr)
	}
	_, _, _ = procLocalFree.Call(sd)
	return nil
}

type handleRW struct {
	h syscall.Handle
}

func (rw *handleRW) Read(p []byte) (int, error) {
	var done uint32
	err := syscall.ReadFile(rw.h, p, &done, nil)
	if err != nil {
		if errors.Is(err, syscall.ERROR_BROKEN_PIPE) {
			return int(done), io.EOF
		}
		return int(done), err
	}
	return int(done), nil
}

func (rw *handleRW) Write(p []byte) (int, error) {
	var done uint32
	err := syscall.WriteFile(rw.h, p, &done, nil)
	return int(done), err
}

// PipeServer serves one or more framed JSON IPC requests over a Windows Named Pipe
// protected by an explicit SDDL security descriptor.
type PipeServer struct {
	PipeName string
	SDDL     string
	Handler  func(req Request) Response
}

// ServeSingle listens for one client connection on the named pipe, serves requests until EOF or ctx cancel,
// and cleans up the pipe handle cleanly.
func (s *PipeServer) ServeSingle(ctx context.Context, readyCh chan<- struct{}) error {
	pipePtr, err := syscall.UTF16PtrFromString(s.PipeName)
	if err != nil {
		return err
	}
	var sa *securityAttributes
	var sd uintptr
	if s.SDDL != "" {
		sddlPtr, err := syscall.UTF16PtrFromString(s.SDDL)
		if err != nil {
			return err
		}
		var sdSize uint32
		ok, _, callErr := procConvertStringSDToSDW.Call(
			uintptr(unsafe.Pointer(sddlPtr)),
			sddlRevision1,
			uintptr(unsafe.Pointer(&sd)),
			uintptr(unsafe.Pointer(&sdSize)),
		)
		if ok == 0 {
			return fmt.Errorf("invalid pipe SDDL: %w", callErr)
		}
		defer procLocalFree.Call(sd)
		sa = &securityAttributes{
			Length:             uint32(unsafe.Sizeof(securityAttributes{})),
			SecurityDescriptor: sd,
		}
	}

	hPipe, _, callErr := procCreateNamedPipeW.Call(
		uintptr(unsafe.Pointer(pipePtr)),
		pipeAccessDuplex,
		pipeTypeByte|pipeReadmodeByte|pipeWait|pipeRejectRemoteClients,
		pipeUnlimitedInstances,
		65536,
		65536,
		0,
		uintptr(unsafe.Pointer(sa)),
	)
	if syscall.Handle(hPipe) == syscall.InvalidHandle {
		return fmt.Errorf("CreateNamedPipeW failed: %w", callErr)
	}
	defer syscall.CloseHandle(syscall.Handle(hPipe))

	if readyCh != nil {
		close(readyCh)
	}

	// Allow cancellation while waiting for client.
	doneWait := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			// Nudge blocking ConnectNamedPipe by briefly closing/disconnecting.
			_ = syscall.CloseHandle(syscall.Handle(hPipe))
		case <-doneWait:
		}
	}()

	ok, _, connErr := procConnectNamedPipe.Call(hPipe, 0)
	close(doneWait)
	if ok == 0 {
		if errno, isErrno := connErr.(syscall.Errno); !isErrno || errno != errorPipeConnected {
			return fmt.Errorf("ConnectNamedPipe failed: %w", connErr)
		}
	}
	defer procDisconnectNamedPipe.Call(hPipe)

	rw := &handleRW{h: syscall.Handle(hPipe)}
	for {
		var req Request
		if err := ReadFramedJSON(rw, &req); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		var resp Response
		if s.Handler != nil {
			resp = s.Handler(req)
		} else {
			resp = Response{OK: true}
		}
		if err := WriteFramedJSON(rw, resp); err != nil {
			return err
		}
		_, _, _ = procFlushFileBuffers.Call(hPipe)
	}
}

// CallPipe connects to a Windows Named Pipe, sends one framed JSON Request, and reads one Response.
func CallPipe(pipeName string, req Request, timeout time.Duration) (Response, error) {
	if timeout <= 0 {
		timeout = 2 * time.Second
	}
	pipePtr, err := syscall.UTF16PtrFromString(pipeName)
	if err != nil {
		return Response{}, err
	}
	_, _, _ = procWaitNamedPipeW.Call(uintptr(unsafe.Pointer(pipePtr)), uintptr(timeout.Milliseconds()))
	h, err := syscall.CreateFile(
		pipePtr,
		syscall.GENERIC_READ|syscall.GENERIC_WRITE,
		0,
		nil,
		syscall.OPEN_EXISTING,
		0,
		0,
	)
	if err != nil {
		return Response{}, err
	}
	defer syscall.CloseHandle(h)

	rw := &handleRW{h: h}
	if err := WriteFramedJSON(rw, req); err != nil {
		return Response{}, err
	}
	var resp Response
	if err := ReadFramedJSON(rw, &resp); err != nil {
		return Response{}, err
	}
	return resp, nil
}

// QueryServiceStatus performs a strictly read-only SCM check (no UAC, no writes).
func QueryServiceStatus() ServiceStatus {
	st := ServiceStatus{
		Supported:   true,
		ServiceName: DefaultServiceName,
		PipeName:    DefaultPipeName,
		PipeSDDL:    PipeSDDL,
		Detail:      "Windows SCM checked (read-only)",
	}
	hSCM, _, err := procOpenSCManagerW.Call(0, 0, scManagerConnect)
	if hSCM == 0 {
		st.Detail = fmt.Sprintf("SCM connect unavailable: %v", err)
		return st
	}
	defer procCloseServiceHandle.Call(hSCM)

	namePtr, _ := syscall.UTF16PtrFromString(DefaultServiceName)
	hSvc, _, _ := procOpenServiceW.Call(hSCM, uintptr(unsafe.Pointer(namePtr)), serviceQueryStatus)
	if hSvc == 0 {
		st.Installed = false
		st.Detail = "Service not installed (run elevated: maxmini-screen service install)"
		return st
	}
	defer procCloseServiceHandle.Call(hSvc)
	st.Installed = true

	var ssp serviceStatusProcess
	var needed uint32
	ok, _, _ := procQueryServiceStatusEx.Call(
		hSvc,
		scStatusProcessInfo,
		uintptr(unsafe.Pointer(&ssp)),
		unsafe.Sizeof(ssp),
		uintptr(unsafe.Pointer(&needed)),
	)
	if ok != 0 && ssp.CurrentState == serviceRunning {
		st.Running = true
		st.Detail = fmt.Sprintf("MaxminiSecdesk service running (PID %d)", ssp.ProcessID)
	} else {
		st.Detail = "MaxminiSecdesk service installed (stopped)"
	}
	if _, err := CallPipe(DefaultPipeName, Request{Op: "ping"}, 150*time.Millisecond); err == nil {
		st.PipeReachable = true
	}
	return st
}

// InstallService registers the LocalSystem Windows service (requires elevated Administrator token).
func InstallService(binaryPath string) error {
	if err := ValidateStrictPipeSDDL(PipeSDDL); err != nil {
		return err
	}
	hSCM, _, err := procOpenSCManagerW.Call(0, 0, scManagerCreateService)
	if hSCM == 0 {
		return fmt.Errorf("OpenSCManagerW failed (run as Administrator): %w", err)
	}
	defer procCloseServiceHandle.Call(hSCM)

	namePtr, _ := syscall.UTF16PtrFromString(DefaultServiceName)
	dispPtr, _ := syscall.UTF16PtrFromString(DefaultServiceDisplayName)
	cmdPtr, _ := syscall.UTF16PtrFromString(fmt.Sprintf("\"%s\" service run-secdesk", binaryPath))

	hSvc, _, createErr := procCreateServiceW.Call(
		hSCM,
		uintptr(unsafe.Pointer(namePtr)),
		uintptr(unsafe.Pointer(dispPtr)),
		serviceQueryStatus|serviceDelete,
		serviceWin32OwnProcess,
		serviceDemandStart,
		serviceErrorNormal,
		uintptr(unsafe.Pointer(cmdPtr)),
		0, 0, 0, 0, 0,
	)
	if hSvc == 0 {
		return fmt.Errorf("CreateServiceW failed: %w", createErr)
	}
	_, _, _ = procCloseServiceHandle.Call(hSvc)
	return nil
}

// UninstallService removes the LocalSystem Windows service (requires elevated Administrator token).
func UninstallService() error {
	hSCM, _, err := procOpenSCManagerW.Call(0, 0, scManagerConnect)
	if hSCM == 0 {
		return fmt.Errorf("OpenSCManagerW failed (run as Administrator): %w", err)
	}
	defer procCloseServiceHandle.Call(hSCM)

	namePtr, _ := syscall.UTF16PtrFromString(DefaultServiceName)
	hSvc, _, openErr := procOpenServiceW.Call(hSCM, uintptr(unsafe.Pointer(namePtr)), serviceDelete)
	if hSvc == 0 {
		return fmt.Errorf("OpenServiceW failed: %w", openErr)
	}
	defer procCloseServiceHandle.Call(hSvc)
	ok, _, delErr := procDeleteService.Call(hSvc)
	if ok == 0 {
		return fmt.Errorf("DeleteService failed: %w", delErr)
	}
	return nil
}
