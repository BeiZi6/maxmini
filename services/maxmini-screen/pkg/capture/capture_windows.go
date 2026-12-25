//go:build windows

package capture

import (
	"errors"
	"fmt"
	"image"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/protocol"
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	shcore   = syscall.NewLazyDLL("shcore.dll")
	dwmapi   = syscall.NewLazyDLL("dwmapi.dll")

	procSetProcessDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")
	procEnumDisplayMonitors           = user32.NewProc("EnumDisplayMonitors")
	procGetMonitorInfoW               = user32.NewProc("GetMonitorInfoW")
	procEnumWindows                   = user32.NewProc("EnumWindows")
	procIsWindowVisible               = user32.NewProc("IsWindowVisible")
	procIsIconic                      = user32.NewProc("IsIconic")
	procGetWindowTextLengthW          = user32.NewProc("GetWindowTextLengthW")
	procGetWindowTextW                = user32.NewProc("GetWindowTextW")
	procGetWindowRect                 = user32.NewProc("GetWindowRect")
	procGetWindowThreadProcessId      = user32.NewProc("GetWindowThreadProcessId")
	procGetDC                         = user32.NewProc("GetDC")
	procReleaseDC                     = user32.NewProc("ReleaseDC")
	procPrintWindow                   = user32.NewProc("PrintWindow")
	procGetSystemMetrics              = user32.NewProc("GetSystemMetrics")
	procOpenInputDesktop              = user32.NewProc("OpenInputDesktop")
	procCloseDesktop                  = user32.NewProc("CloseDesktop")
	procGetUserObjectInformationW     = user32.NewProc("GetUserObjectInformationW")

	procCreateCompatibleDC     = gdi32.NewProc("CreateCompatibleDC")
	procCreateCompatibleBitmap = gdi32.NewProc("CreateCompatibleBitmap")
	procSelectObject           = gdi32.NewProc("SelectObject")
	procBitBlt                 = gdi32.NewProc("BitBlt")
	procGetDIBits              = gdi32.NewProc("GetDIBits")
	procDeleteObject           = gdi32.NewProc("DeleteObject")
	procDeleteDC               = gdi32.NewProc("DeleteDC")

	procOpenProcess               = kernel32.NewProc("OpenProcess")
	procQueryFullProcessImageName = kernel32.NewProc("QueryFullProcessImageNameW")
	procCloseHandle               = kernel32.NewProc("CloseHandle")

	procGetDpiForMonitor     = shcore.NewProc("GetDpiForMonitor")
	procDwmGetWindowAttribute = dwmapi.NewProc("DwmGetWindowAttribute")
)

const (
	smXVirtualScreen  = 76
	smYVirtualScreen  = 77
	smCXVirtualScreen = 78
	smCYVirtualScreen = 79
	smCXScreen        = 0
	smCYScreen        = 1

	srcCopy               = 0x00CC0020
	captureBlt            = 0x40000000
	dibRGBColors          = 0
	pwRenderFullContent   = 0x00000002
	dwmwaExtendedBounds   = 9
	dwmwaCloaked          = 14
	monitorinfoPrimary    = 1
	processQueryLimited   = 0x1000
	uoiName               = 2
	desktopReadObjects    = 0x0001
	mdtEffectiveDPI       = 0
)

type winRect struct {
	Left   int32
	Top    int32
	Right  int32
	Bottom int32
}

type monitorInfoExW struct {
	CbSize    uint32
	RcMonitor winRect
	RcWork    winRect
	DwFlags   uint32
	SzDevice  [32]uint16
}

type bitmapInfoHeader struct {
	BiSize          uint32
	BiWidth         int32
	BiHeight        int32
	BiPlanes        uint16
	BiBitCount      uint16
	BiCompression   uint32
	BiSizeImage     uint32
	BiXPelsPerMeter int32
	BiYPelsPerMeter int32
	BiClrUsed       uint32
	BiClrImportant  uint32
}

type bitmapInfo struct {
	BmiHeader bitmapInfoHeader
	BmiColors [1]uint32
}

var dpiOnce sync.Once

func ensureDPIAwareness() {
	dpiOnce.Do(func() {
		// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (HANDLE)-4
		if procSetProcessDpiAwarenessContext.Find() == nil {
			const perMonitorV2 = ^uintptr(3)
			_, _, _ = procSetProcessDpiAwarenessContext.Call(perMonitorV2)
		}
	})
}

// WindowsBackend implements real Windows 11 display/window enumeration and read-only frame capture.
type WindowsBackend struct{}

// NewDefaultBackend returns the native Windows 11 capture backend.
func NewDefaultBackend() Backend {
	ensureDPIAwareness()
	return &WindowsBackend{}
}

func (b *WindowsBackend) Name() string {
	return "win32-gdi-printwindow"
}

func (b *WindowsBackend) VirtualDesktopBounds() Rect {
	ensureDPIAwareness()
	x, _, _ := procGetSystemMetrics.Call(smXVirtualScreen)
	y, _, _ := procGetSystemMetrics.Call(smYVirtualScreen)
	w, _, _ := procGetSystemMetrics.Call(smCXVirtualScreen)
	h, _, _ := procGetSystemMetrics.Call(smCYVirtualScreen)
	if int(w) <= 0 || int(h) <= 0 {
		w, _, _ = procGetSystemMetrics.Call(smCXScreen)
		h, _, _ = procGetSystemMetrics.Call(smCYScreen)
		x, y = 0, 0
	}
	return Rect{X: int(int32(x)), Y: int(int32(y)), W: int(int32(w)), H: int(int32(h))}
}

// IsSecureDesktop probes the active input desktop without altering desktop state.
// When Winlogon (lock screen) or UAC Consent desktop is active, OpenInputDesktop fails
// with ACCESS_DENIED from a standard user token or returns a desktop name other than "Default".
func (b *WindowsBackend) IsSecureDesktop() bool {
	hDesk, _, err := procOpenInputDesktop.Call(0, 0, desktopReadObjects)
	if hDesk == 0 {
		if errno, ok := err.(syscall.Errno); ok && errno == syscall.ERROR_ACCESS_DENIED {
			return true
		}
		return false
	}
	defer procCloseDesktop.Call(hDesk)

	var buf [128]uint16
	var needed uint32
	ok, _, _ := procGetUserObjectInformationW.Call(
		hDesk,
		uoiName,
		uintptr(unsafe.Pointer(&buf[0])),
		uintptr(len(buf)*2),
		uintptr(unsafe.Pointer(&needed)),
	)
	if ok == 0 {
		return false
	}
	name := syscall.UTF16ToString(buf[:])
	return !strings.EqualFold(name, "Default") && name != ""
}

func (b *WindowsBackend) EnumDisplays() ([]DisplayInfo, error) {
	ensureDPIAwareness()
	var displays []DisplayInfo
	cb := syscall.NewCallback(func(hMon uintptr, hdc uintptr, lprc uintptr, lparam uintptr) uintptr {
		var mi monitorInfoExW
		mi.CbSize = uint32(unsafe.Sizeof(mi))
		ok, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi)))
		if ok == 0 {
			return 1
		}
		scale := 1.0
		if procGetDpiForMonitor.Find() == nil {
			var dpiX, dpiY uint32
			hr, _, _ := procGetDpiForMonitor.Call(hMon, mdtEffectiveDPI, uintptr(unsafe.Pointer(&dpiX)), uintptr(unsafe.Pointer(&dpiY)))
			if hr == 0 && dpiX >= 96 {
				scale = float64(dpiX) / 96.0
			}
		}
		name := syscall.UTF16ToString(mi.SzDevice[:])
		if name == "" {
			name = fmt.Sprintf("Display %d", len(displays)+1)
		}
		displays = append(displays, DisplayInfo{
			ID:      int64(len(displays)),
			Name:    name,
			Primary: (mi.DwFlags & monitorinfoPrimary) != 0,
			Bounds: Rect{
				X: int(mi.RcMonitor.Left),
				Y: int(mi.RcMonitor.Top),
				W: int(mi.RcMonitor.Right - mi.RcMonitor.Left),
				H: int(mi.RcMonitor.Bottom - mi.RcMonitor.Top),
			},
			Scale: scale,
		})
		return 1
	})
	_, _, _ = procEnumDisplayMonitors.Call(0, 0, cb, 0)
	if len(displays) == 0 {
		vb := b.VirtualDesktopBounds()
		displays = append(displays, DisplayInfo{
			ID:      0,
			Name:    "Primary Display",
			Primary: true,
			Bounds:  vb,
			Scale:   1.0,
		})
	}
	return displays, nil
}

func (b *WindowsBackend) EnumWindows() ([]WindowInfo, error) {
	ensureDPIAwareness()
	var wins []WindowInfo
	cb := syscall.NewCallback(func(hwnd uintptr, lparam uintptr) uintptr {
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis == 0 {
			return 1
		}
		iconic, _, _ := procIsIconic.Call(hwnd)
		if iconic != 0 {
			return 1
		}
		// Skip cloaked UWP/shell windows.
		if procDwmGetWindowAttribute.Find() == nil {
			var cloaked uint32
			hr, _, _ := procDwmGetWindowAttribute.Call(hwnd, dwmwaCloaked, uintptr(unsafe.Pointer(&cloaked)), unsafe.Sizeof(cloaked))
			if hr == 0 && cloaked != 0 {
				return 1
			}
		}
		length, _, _ := procGetWindowTextLengthW.Call(hwnd)
		if length == 0 {
			return 1
		}
		buf := make([]uint16, length+1)
		_, _, _ = procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), length+1)
		title := strings.TrimSpace(syscall.UTF16ToString(buf))
		if title == "" {
			return 1
		}
		rect, ok := getWindowBounds(hwnd)
		if !ok || rect.W < 64 || rect.H < 48 {
			return 1
		}
		var pid uint32
		_, _, _ = procGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
		appName := queryProcessBaseName(pid)
		wins = append(wins, WindowInfo{
			ID:      int64(hwnd),
			PID:     pid,
			AppName: appName,
			Title:   title,
			Bounds:  rect,
		})
		return 1
	})
	_, _, _ = procEnumWindows.Call(cb, 0)
	return wins, nil
}

func getWindowBounds(hwnd uintptr) (Rect, bool) {
	var rc winRect
	if procDwmGetWindowAttribute.Find() == nil {
		hr, _, _ := procDwmGetWindowAttribute.Call(hwnd, dwmwaExtendedBounds, uintptr(unsafe.Pointer(&rc)), unsafe.Sizeof(rc))
		if hr == 0 && rc.Right > rc.Left && rc.Bottom > rc.Top {
			return Rect{X: int(rc.Left), Y: int(rc.Top), W: int(rc.Right - rc.Left), H: int(rc.Bottom - rc.Top)}, true
		}
	}
	ok, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&rc)))
	if ok == 0 || rc.Right <= rc.Left || rc.Bottom <= rc.Top {
		return Rect{}, false
	}
	return Rect{X: int(rc.Left), Y: int(rc.Top), W: int(rc.Right - rc.Left), H: int(rc.Bottom - rc.Top)}, true
}

func queryProcessBaseName(pid uint32) string {
	if pid == 0 {
		return "Window"
	}
	hProc, _, _ := procOpenProcess.Call(processQueryLimited, 0, uintptr(pid))
	if hProc == 0 {
		return fmt.Sprintf("PID %d", pid)
	}
	defer procCloseHandle.Call(hProc)
	var buf [512]uint16
	size := uint32(len(buf))
	ok, _, _ := procQueryFullProcessImageName.Call(hProc, 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if ok == 0 || size == 0 {
		return fmt.Sprintf("PID %d", pid)
	}
	base := filepath.Base(syscall.UTF16ToString(buf[:size]))
	return strings.TrimSuffix(base, filepath.Ext(base))
}

func (b *WindowsBackend) Capture(target protocol.TargetDescriptor) (*CapturedFrame, error) {
	ensureDPIAwareness()
	vb := b.VirtualDesktopBounds()
	sec := b.IsSecureDesktop()

	if target.Kind == "window" && target.ID != 0 {
		hwnd := uintptr(target.ID)
		rect, ok := getWindowBounds(hwnd)
		if !ok {
			return nil, errors.New("target window no longer available")
		}
		img, err := captureWindowRGBA(hwnd, rect)
		if err != nil {
			// Fallback to region BitBlt from desktop DC
			img, err = captureDesktopRegionRGBA(rect)
			if err != nil {
				return nil, err
			}
		}
		t := target
		if t.Title == "" {
			t.Title = fmt.Sprintf("Window %d", target.ID)
		}
		return &CapturedFrame{
			Target:        t,
			Bounds:        rect,
			VirtualBounds: vb,
			SourceSize:    protocol.SourceSize{W: rect.W, H: rect.H, Scale: 1.0},
			SecureDesktop: sec,
			CapturedAt:    time.Now(),
			BackendName:   b.Name(),
			Image:         img,
		}, nil
	}

	displays, err := b.EnumDisplays()
	if err != nil || len(displays) == 0 {
		return nil, errors.New("no displays detected")
	}
	chosen := displays[0]
	for _, d := range displays {
		if d.ID == target.ID {
			chosen = d
			break
		}
	}
	img, err := captureDesktopRegionRGBA(chosen.Bounds)
	if err != nil {
		return nil, err
	}
	return &CapturedFrame{
		Target: protocol.TargetDescriptor{
			Kind:    "display",
			ID:      chosen.ID,
			AppName: "Windows 11 Desktop",
			Title:   chosen.Name,
		},
		Bounds:        chosen.Bounds,
		VirtualBounds: vb,
		SourceSize:    protocol.SourceSize{W: chosen.Bounds.W, H: chosen.Bounds.H, Scale: chosen.Scale},
		SecureDesktop: sec,
		CapturedAt:    time.Now(),
		BackendName:   b.Name(),
		Image:         img,
	}, nil
}

func captureDesktopRegionRGBA(r Rect) (*image.RGBA, error) {
	if r.W <= 0 || r.H <= 0 {
		return nil, errors.New("invalid capture bounds")
	}
	hdcScreen, _, _ := procGetDC.Call(0)
	if hdcScreen == 0 {
		return nil, errors.New("GetDC(0) failed")
	}
	defer procReleaseDC.Call(0, hdcScreen)

	hdcMem, _, _ := procCreateCompatibleDC.Call(hdcScreen)
	if hdcMem == 0 {
		return nil, errors.New("CreateCompatibleDC failed")
	}
	defer procDeleteDC.Call(hdcMem)

	hBmp, _, _ := procCreateCompatibleBitmap.Call(hdcScreen, uintptr(r.W), uintptr(r.H))
	if hBmp == 0 {
		return nil, errors.New("CreateCompatibleBitmap failed")
	}
	defer procDeleteObject.Call(hBmp)

	oldObj, _, _ := procSelectObject.Call(hdcMem, hBmp)
	defer procSelectObject.Call(hdcMem, oldObj)

	ok, _, _ := procBitBlt.Call(
		hdcMem,
		0, 0,
		uintptr(r.W), uintptr(r.H),
		hdcScreen,
		uintptr(int32(r.X)), uintptr(int32(r.Y)),
		srcCopy|captureBlt,
	)
	if ok == 0 {
		return nil, errors.New("BitBlt failed")
	}
	return extractDIBToRGBA(hdcMem, hBmp, r.W, r.H)
}

func captureWindowRGBA(hwnd uintptr, r Rect) (*image.RGBA, error) {
	if r.W <= 0 || r.H <= 0 {
		return nil, errors.New("invalid window bounds")
	}
	hdcScreen, _, _ := procGetDC.Call(0)
	if hdcScreen == 0 {
		return nil, errors.New("GetDC(0) failed")
	}
	defer procReleaseDC.Call(0, hdcScreen)

	hdcMem, _, _ := procCreateCompatibleDC.Call(hdcScreen)
	if hdcMem == 0 {
		return nil, errors.New("CreateCompatibleDC failed")
	}
	defer procDeleteDC.Call(hdcMem)

	hBmp, _, _ := procCreateCompatibleBitmap.Call(hdcScreen, uintptr(r.W), uintptr(r.H))
	if hBmp == 0 {
		return nil, errors.New("CreateCompatibleBitmap failed")
	}
	defer procDeleteObject.Call(hBmp)

	oldObj, _, _ := procSelectObject.Call(hdcMem, hBmp)
	defer procSelectObject.Call(hdcMem, oldObj)

	ok, _, _ := procPrintWindow.Call(hwnd, hdcMem, pwRenderFullContent)
	if ok == 0 {
		return nil, errors.New("PrintWindow failed")
	}
	img, err := extractDIBToRGBA(hdcMem, hBmp, r.W, r.H)
	if err != nil {
		return nil, err
	}
	return img, nil
}

func extractDIBToRGBA(hdcMem, hBmp uintptr, w, h int) (*image.RGBA, error) {
	var bi bitmapInfo
	bi.BmiHeader.BiSize = uint32(unsafe.Sizeof(bi.BmiHeader))
	bi.BmiHeader.BiWidth = int32(w)
	bi.BmiHeader.BiHeight = -int32(h) // top-down DIB
	bi.BmiHeader.BiPlanes = 1
	bi.BmiHeader.BiBitCount = 32
	bi.BmiHeader.BiCompression = 0 // BI_RGB

	bgra := make([]byte, w*h*4)
	lines, _, _ := procGetDIBits.Call(
		hdcMem,
		hBmp,
		0,
		uintptr(h),
		uintptr(unsafe.Pointer(&bgra[0])),
		uintptr(unsafe.Pointer(&bi)),
		dibRGBColors,
	)
	if lines == 0 {
		return nil, errors.New("GetDIBits returned 0 scanlines")
	}

	img := image.NewRGBA(image.Rect(0, 0, w, h))
	pix := img.Pix
	for i := 0; i < len(bgra); i += 4 {
		pix[i] = bgra[i+2]   // R
		pix[i+1] = bgra[i+1] // G
		pix[i+2] = bgra[i]   // B
		pix[i+3] = 255       // A
	}
	return img, nil
}
