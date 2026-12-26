package app

import (
	"errors"
	"runtime"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/memguard"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// Tab selects the active right-hand view.
type Tab int

const (
	TabChat Tab = iota
	TabPairing
	TabUtility
	TabUpdate
	TabUsage
	TabAssist
	TabMemory
	TabGoal
	TabControls
)

// ViewCursor is a <256-byte snapshot preserved across window destroy/rebuild cycles.
type ViewCursor struct {
	ActiveSpaceID   string
	ActiveSessionID string
	ActiveTab       Tab
	ScrollMsgIndex  int
	ScrollAtBottom  bool
}

// SaveCursor captures the lightweight UI cursor before destroying the D3D11 window.
func (a *App) SaveCursor() {
	first, _ := a.chatList.Visible()
	a.cursor = ViewCursor{
		ActiveSpaceID:   a.activeSpaceID,
		ActiveSessionID: a.activeSessionID,
		ActiveTab:       a.activeTab,
		ScrollMsgIndex:  first,
		ScrollAtBottom:  a.chatList.AtEnd(),
	}
}

// RestoreCursor restores the saved ViewCursor upon hot window rebuild.
func (a *App) RestoreCursor() {
	if a.cursor.ActiveSpaceID != "" {
		a.activeSpaceID = a.cursor.ActiveSpaceID
	}
	if a.cursor.ActiveSessionID != "" {
		a.activeSessionID = a.cursor.ActiveSessionID
	}
	a.activeTab = a.cursor.ActiveTab
	if a.cursor.ScrollAtBottom || len(a.messages) == 0 {
		a.chatList.FollowEnd = true
		a.chatList.ScrollToEnd()
	} else if a.cursor.ScrollMsgIndex >= 0 && a.cursor.ScrollMsgIndex < len(a.messages) {
		a.chatList.FollowEnd = false
		a.chatList.ScrollTo(a.cursor.ScrollMsgIndex, ui.Start)
	}
}

func (a *App) mainWindowOptions() mygo.WindowOptions {
	return mygo.WindowOptions{
		Title:             "Sunny",
		Width:             1200,
		Height:            800,
		MinWidth:          520,
		MinHeight:         600,
		StateKey:          "main",
		TitleBarStyle:     mygo.TitleBarHidden,
		HideWindowButtons: runtime.GOOS != "darwin",
		Vibrancy:          mygo.VibrancyMica,
		Content:           ui.View(a.View),
	}
}

// EnsureWindow opens the existing main window or hot-rebuilds a fresh D3D11 window (<60ms)
// after a previous tray-collapse destroy.
func (a *App) EnsureWindow() (time.Duration, error) {
	started := time.Now()
	a.cancelPendingReclaim()
	if a.guard != nil {
		a.guard.SetMode(memguard.ModeActive)
	}

	a.winMu.Lock()
	existing := a.win
	a.winMu.Unlock()
	if existing != nil && !existing.IsDestroyed() {
		existing.Show()
		existing.Focus()
		return time.Since(started), nil
	}

	// Fresh ListState per window engine (mygo requires widget state separate per window)
	a.chatList = ui.ListState{FollowEnd: true}
	a.RestoreCursor()
	opts := a.mainWindowOptions()
	if a.audit {
		opts.StateKey = ""
		opts.Title = "Sunny · 界面审计"
		opts.Hidden = true
	}
	w := mygo.NewWindow(opts)
	a.winMu.Lock()
	a.win = w
	a.winMu.Unlock()

	// Save cursor on close and allow native w.destroy() to release D3D11 SwapChain & GPU textures.
	w.OnClose(func(e *mygo.CloseEvent) {
		a.SaveCursor()
		// Never call e.PreventDefault() when collapsing to tray: letting w.destroy() run triggers
		// windowHost.detach() -> h.gpu.Release(), freeing ~25-45 MB of D3D11/DComp memory.
	})

	w.OnClosed(func() {
		a.winMu.Lock()
		if a.win == w {
			a.win = nil
		}
		a.winMu.Unlock()

		a.onWindowDestroyedToTray()
	})

	if a.audit {
		w.ShowInactive()
	} else {
		w.Show()
		w.Focus()
	}
	return time.Since(started), nil
}

// CloseToTray closes the active window via w.Close() so OnClose saves ViewCursor and native
// w.destroy() releases all Direct3D 11 resources while the tray loop stays alive.
func (a *App) CloseToTray() {
	a.winMu.Lock()
	w := a.win
	a.winMu.Unlock()
	if w != nil && !w.IsDestroyed() {
		w.Close()
	}
}

func (a *App) onWindowDestroyedToTray() {
	if a.bitmaps != nil {
		a.bitmaps.Clear()
	}
	// Release decoded avatar/QR pointers and old window ListState references so GC reclaims them
	a.avatarBM = nil
	a.sunnyNavDarkActiveBM = nil
	a.sunnyNavDarkInactBM = nil
	a.sunnyNavLightActiveBM = nil
	a.sunnyNavLightInactBM = nil
	a.qrBM = nil
	a.qrURI = ""
	a.chatList = ui.ListState{FollowEnd: true}

	if a.quitting.Load() {
		return
	}
	if a.guard != nil {
		a.guard.SetMode(memguard.ModeTrayIdle)
	}
	a.reclaimMu.Lock()
	if a.reclaimTimer != nil {
		a.reclaimTimer.Stop()
	}
	a.reclaimTimer = time.AfterFunc(1500*time.Millisecond, func() {
		if a.HasVisibleWindow() || a.quitting.Load() {
			return
		}
		if a.guard != nil {
			a.guard.ReclaimNow()
		}
	})
	a.reclaimMu.Unlock()
}

func (a *App) cancelPendingReclaim() {
	a.reclaimMu.Lock()
	if a.reclaimTimer != nil {
		a.reclaimTimer.Stop()
		a.reclaimTimer = nil
	}
	a.reclaimMu.Unlock()
}

// HasVisibleWindow reports whether the D3D11 main window currently exists.
func (a *App) HasVisibleWindow() bool {
	a.winMu.Lock()
	w := a.win
	a.winMu.Unlock()
	return w != nil && !w.IsDestroyed()
}

// CaptureWindowPNG captures a lossless PNG directly from the live mygo/ui D3D11 window framebuffer.
func (a *App) CaptureWindowPNG() ([]byte, error) {
	a.winMu.Lock()
	w := a.win
	a.winMu.Unlock()
	if w == nil || w.IsDestroyed() {
		return nil, errors.New("window not open")
	}
	return w.CapturePage()
}
