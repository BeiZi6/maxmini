//go:build windows

package app

import (
	"syscall"
	"unsafe"
)

var (
	shell32DLL                           = syscall.NewLazyDLL("shell32.dll")
	procSetCurrentProcessExplicitAUMID   = shell32DLL.NewProc("SetCurrentProcessExplicitAppUserModelID")
)

// SetWindowsIdentity stamps the Windows 11 AppUserModelID ("app.maxmini.desktop")
// on the running process before the first window frame is created.
func SetWindowsIdentity(aumid string) error {
	if aumid == "" {
		aumid = "app.maxmini.desktop"
	}
	p, err := syscall.UTF16PtrFromString(aumid)
	if err != nil {
		return err
	}
	hr, _, _ := procSetCurrentProcessExplicitAUMID.Call(uintptr(unsafe.Pointer(p)))
	if hr != 0 {
		return syscall.Errno(hr)
	}
	return nil
}
