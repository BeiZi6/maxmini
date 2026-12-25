//go:build !windows

package app

func SetWindowsIdentity(string) error { return nil }
