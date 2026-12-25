//go:build !windows

package secdesk

import (
	"context"
	"errors"
	"time"
)

// VerifySDDLWithOS validates strict SDDL syntax on non-Windows platforms.
func VerifySDDLWithOS(sddl string) error {
	return ValidateStrictPipeSDDL(sddl)
}

// PipeServer is a cross-platform stub on non-Windows platforms.
type PipeServer struct {
	PipeName string
	SDDL     string
	Handler  func(req Request) Response
}

func (s *PipeServer) ServeSingle(ctx context.Context, readyCh chan<- struct{}) error {
	if readyCh != nil {
		close(readyCh)
	}
	return errors.New("Windows named pipe secdesk bridge is only available on Windows")
}

func CallPipe(pipeName string, req Request, timeout time.Duration) (Response, error) {
	return Response{}, errors.New("Windows named pipe secdesk bridge is only available on Windows")
}

func QueryServiceStatus() ServiceStatus {
	return ServiceStatus{
		Supported:   false,
		ServiceName: DefaultServiceName,
		PipeName:    DefaultPipeName,
		PipeSDDL:    PipeSDDL,
		Detail:      "Windows secdesk service is not applicable on non-Windows platforms",
	}
}

func InstallService(binaryPath string) error {
	return errors.New("Windows SCM service install is only supported on Windows")
}

func UninstallService() error {
	return errors.New("Windows SCM service uninstall is only supported on Windows")
}
