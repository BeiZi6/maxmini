//go:build windows

package app

import (
	"bytes"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

var (
	user32DLL                 = syscall.NewLazyDLL("user32.dll")
	kernel32DLL               = syscall.NewLazyDLL("kernel32.dll")
	procOpenClipboard         = user32DLL.NewProc("OpenClipboard")
	procCloseClipboard        = user32DLL.NewProc("CloseClipboard")
	procGetClipboardData      = user32DLL.NewProc("GetClipboardData")
	procIsClipboardFormatAv   = user32DLL.NewProc("IsClipboardFormatAvailable")
	procRegisterClipboardFmtW = user32DLL.NewProc("RegisterClipboardFormatW")
	procGlobalLock            = kernel32DLL.NewProc("GlobalLock")
	procGlobalUnlock          = kernel32DLL.NewProc("GlobalUnlock")
	procGlobalSize            = kernel32DLL.NewProc("GlobalSize")
	procRtlMoveMemory         = kernel32DLL.NewProc("RtlMoveMemory")
)

const cfUnicodeText = 13

// readNativeClipboardMarkdown reads Windows native CF_HTML ("HTML Format") and CF_UNICODETEXT
// from the Win32 clipboard, converting rich HTML to clean GFM Markdown while preserving raw
// plain Markdown losslessly.
func readNativeClipboardMarkdown(fallbackPlain func() string) (string, bool) {
	htmlRaw, plainRaw, ok := readWin32ClipboardFormats()
	if !ok {
		if fallbackPlain != nil {
			return normalizeNewlines(fallbackPlain()), false
		}
		return "", false
	}
	if plainRaw == "" && fallbackPlain != nil {
		plainRaw = fallbackPlain()
	}
	return ResolveClipboardMarkdown(htmlRaw, plainRaw)
}

func readWin32ClipboardFormats() (htmlRaw string, plainRaw string, ok bool) {
	r, _, _ := procOpenClipboard.Call(0)
	if r == 0 {
		return "", "", false
	}
	defer procCloseClipboard.Call()

	// 1. Read CF_HTML ("HTML Format") if present
	if fmtName, err := syscall.UTF16PtrFromString("HTML Format"); err == nil {
		cfHTML, _, _ := procRegisterClipboardFmtW.Call(uintptr(unsafe.Pointer(fmtName)))
		if cfHTML != 0 {
			if avail, _, _ := procIsClipboardFormatAv.Call(cfHTML); avail != 0 {
				if b := readClipboardBytes(cfHTML); len(b) > 0 {
					if nul := bytes.IndexByte(b, 0); nul >= 0 {
						b = b[:nul]
					}
					htmlRaw = string(b)
				}
			}
		}
	}

	// 2. Read CF_UNICODETEXT if present
	if avail, _, _ := procIsClipboardFormatAv.Call(cfUnicodeText); avail != 0 {
		if b := readClipboardBytes(cfUnicodeText); len(b) >= 2 {
			u16 := make([]uint16, 0, len(b)/2)
			for i := 0; i+1 < len(b); i += 2 {
				v := uint16(b[i]) | (uint16(b[i+1]) << 8)
				if v == 0 {
					break
				}
				u16 = append(u16, v)
			}
			plainRaw = string(utf16.Decode(u16))
		}
	}

	return htmlRaw, plainRaw, true
}

func readClipboardBytes(format uintptr) []byte {
	hMem, _, _ := procGetClipboardData.Call(format)
	if hMem == 0 {
		return nil
	}
	size, _, _ := procGlobalSize.Call(hMem)
	if size == 0 || size > 16*1024*1024 {
		return nil
	}
	ptr, _, _ := procGlobalLock.Call(hMem)
	if ptr == 0 {
		return nil
	}
	defer procGlobalUnlock.Call(hMem)
	// Copy out of locked global memory handle via RtlMoveMemory (go vet safe)
	out := make([]byte, int(size))
	procRtlMoveMemory.Call(uintptr(unsafe.Pointer(&out[0])), ptr, size)
	return out
}
