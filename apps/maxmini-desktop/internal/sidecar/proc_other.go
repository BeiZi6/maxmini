//go:build !windows

package sidecar

import "os/exec"

func hideConsole(*exec.Cmd)    {}
func containInJob(int) uintptr { return 0 }
func terminateJob(uintptr)     {}
func closeJob(uintptr)         {}
func IsProcessInJob(int) bool  { return false }
