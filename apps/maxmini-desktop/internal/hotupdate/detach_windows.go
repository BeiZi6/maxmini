//go:build windows

package hotupdate

import (
	"os/exec"
	"syscall"
)

func detachProcess(cmd *exec.Cmd) {
	const (
		createNewProcessGroup = 0x00000200
		createNoWindow        = 0x08000000
	)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: createNewProcessGroup | createNoWindow,
		HideWindow:    true,
	}
}
