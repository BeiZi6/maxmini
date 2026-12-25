//go:build windows

package hotupdate

import (
	"os"
	"syscall"
	"time"
	"unsafe"
)

var (
	kernel32DLL      = syscall.NewLazyDLL("kernel32.dll")
	procReplaceFileW = kernel32DLL.NewProc("ReplaceFileW")
)

const (
	replacefileIgnoreMergeErrors = 0x2
	replacefileIgnoreACLErrors   = 0x4
)

func AtomicReplaceFile(target, replacement string) error {
	if _, err := os.Lstat(target); os.IsNotExist(err) {
		return os.Rename(replacement, target)
	}
	t, err := syscall.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	r, err := syscall.UTF16PtrFromString(replacement)
	if err != nil {
		return err
	}
	var lastErr error
	for attempt := 0; attempt < 10; attempt++ {
		ok, _, callErr := procReplaceFileW.Call(
			uintptr(unsafe.Pointer(t)),
			uintptr(unsafe.Pointer(r)),
			0,
			replacefileIgnoreMergeErrors|replacefileIgnoreACLErrors,
			0,
			0,
		)
		if ok != 0 {
			return nil
		}
		lastErr = callErr
		time.Sleep(50 * time.Millisecond)
	}
	if err := os.Rename(replacement, target); err == nil {
		return nil
	}
	return lastErr
}
