//go:build windows

package app

import (
	"syscall"
	"unsafe"
)

const (
	hkeyCurrentUser = 0x80000001
	keyQueryValue   = 0x0001
)

var (
	modAdvapi32   = syscall.NewLazyDLL("advapi32.dll")
	procRegOpen   = modAdvapi32.NewProc("RegOpenKeyExW")
	procRegQuery  = modAdvapi32.NewProc("RegQueryValueExW")
	procRegClose  = modAdvapi32.NewProc("RegCloseKey")
)

// detectSystemPrefersLight reads HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize\AppsUseLightTheme.
// Returns true when Windows light mode is active (1), false for dark mode (0) or fallback.
func detectSystemPrefersLight() bool {
	subKey, err := syscall.UTF16PtrFromString(`Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`)
	if err != nil {
		return false
	}
	var hKey uintptr
	r1, _, _ := procRegOpen.Call(
		uintptr(hkeyCurrentUser),
		uintptr(unsafe.Pointer(subKey)),
		0,
		uintptr(keyQueryValue),
		uintptr(unsafe.Pointer(&hKey)),
	)
	if r1 != 0 {
		return false
	}
	defer procRegClose.Call(hKey)

	valName, err := syscall.UTF16PtrFromString("AppsUseLightTheme")
	if err != nil {
		return false
	}
	var data uint32
	dataLen := uint32(unsafe.Sizeof(data))
	var valType uint32
	r2, _, _ := procRegQuery.Call(
		hKey,
		uintptr(unsafe.Pointer(valName)),
		0,
		uintptr(unsafe.Pointer(&valType)),
		uintptr(unsafe.Pointer(&data)),
		uintptr(unsafe.Pointer(&dataLen)),
	)
	if r2 != 0 {
		return false
	}
	return data == 1
}
