package app

import (
	"fmt"

	"github.com/egoist/mygo"
)

// SetupTray initializes the Windows 11 system tray icon, menu, and OnClick hot-rebuild handler.
func (a *App) SetupTray() error {
	if len(a.cfg.TrayPNG) == 0 {
		return nil
	}
	tray, err := mygo.NewTray(mygo.TrayOptions{
		Icon:    a.cfg.TrayPNG,
		ToolTip: "Maxmini · Sunny (Standby)",
	})
	if err != nil {
		return err
	}
	a.tray = tray
	tray.OnClick(func() {
		_, _ = a.EnsureWindow()
	})
	a.rebuildTrayMenu()
	return nil
}

func (a *App) rebuildTrayMenu() {
	if a.tray == nil {
		return
	}
	curtainLabel := "Enable Privacy Curtain"
	if a.screenSrv != nil && a.screenSrv.PrivacyCurtainEnabled() {
		curtainLabel = "Disable Privacy Curtain"
	}
	autoStartChecked := a.autoStartOn
	if a.cfg.AllowAutoStart {
		autoStartChecked = mygo.App.OpenAtLogin()
		a.autoStartOn = autoStartChecked
	}

	m := mygo.NewMenu([]*mygo.MenuItem{
		{
			Label: "Open Maxmini Workbench",
			Click: func(*mygo.MenuItem, *mygo.Window) { _, _ = a.EnsureWindow() },
		},
		{
			Label: "Pairing Center (QR / 6-Digit Code)",
			Click: func(*mygo.MenuItem, *mygo.Window) {
				a.activeTab = TabPairing
				_, _ = a.EnsureWindow()
				go a.refreshPairingBundle()
			},
		},
		{Type: mygo.MenuItemSeparator},
		{
			Label: curtainLabel,
			Click: func(*mygo.MenuItem, *mygo.Window) {
				if a.screenSrv != nil {
					a.screenSrv.SetPrivacyCurtain(!a.screenSrv.PrivacyCurtainEnabled())
					a.rebuildTrayMenu()
				}
			},
		},
		{
			Label:   "Launch at Login",
			Type:    mygo.MenuItemCheckbox,
			Checked: autoStartChecked,
			Click: func(*mygo.MenuItem, *mygo.Window) {
				next := !a.autoStartOn
				if a.cfg.AllowAutoStart {
					if err := mygo.App.SetOpenAtLogin(next); err == nil {
						a.autoStartOn = next
					}
				} else {
					a.autoStartOn = next
				}
				a.rebuildTrayMenu()
			},
		},
		{
			Label: "Check for Updates",
			Click: func(*mygo.MenuItem, *mygo.Window) {
				a.activeTab = TabUpdate
				_, _ = a.EnsureWindow()
				a.checkUpdatesAsync()
			},
		},
		{Type: mygo.MenuItemSeparator},
		{
			Label: "Quit Maxmini",
			Click: func(*mygo.MenuItem, *mygo.Window) {
				a.quitting.Store(true)
				if a.cfg.OnQuitRequested != nil {
					a.cfg.OnQuitRequested()
				} else {
					mygo.App.Quit()
				}
			},
		},
	})
	a.tray.SetMenu(m)
}

func (a *App) updateTrayTooltip() {
	if a.tray == nil {
		return
	}
	running := 0
	for _, sp := range a.workbench.InProgress {
		running += sp.RunningCount
	}
	tip := fmt.Sprintf("Maxmini · Sunny (%d running, %d pending approvals)", running, len(a.approvals))
	a.tray.SetToolTip(tip)
}

func (a *App) notifyUser(title, body string) {
	if !mygo.App.IsReady() {
		return
	}
	n := mygo.NewNotification(mygo.NotificationOptions{
		Title: title,
		Body:  body,
	})
	n.OnClick(func() {
		_, _ = a.EnsureWindow()
	})
	n.Show()
}

// DestroyTray releases the system tray icon during final quit.
func (a *App) DestroyTray() {
	if a.tray != nil {
		a.tray.Destroy()
		a.tray = nil
	}
}
