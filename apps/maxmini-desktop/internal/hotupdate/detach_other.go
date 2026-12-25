//go:build !windows

package hotupdate

import "os/exec"

func detachProcess(*exec.Cmd) {}
