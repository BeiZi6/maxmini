package main

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/app"
	"github.com/egoist/mygo"
)

// runUIAudit has no supervisor, tray, updater, network client or production window state.
func runUIAudit(out, control string) error {
	if out != "" && control != "" {
		return errors.New("choose either --ui-audit-out or --smoke-control-dir")
	}
	base := out
	if base == "" {
		base = control
	}
	if base == "" {
		base = filepath.Join(".ui-audit-v3", "windows")
	}
	base, err := filepath.Abs(base)
	if err != nil {
		return err
	}
	data := filepath.Join(base, "run", "audit-data")
	if err := os.MkdirAll(data, 0700); err != nil {
		return err
	}
	mygo.App.SetName("Sunny UI Audit")
	for _, path := range []mygo.PathName{mygo.PathAppData, mygo.PathUserData, mygo.PathCache, mygo.PathLogs, mygo.PathTemp} {
		mygo.App.SetPath(path, data)
	}
	a := app.New(app.Config{
		HostOrigin: "audit://offline", DesktopVersion: app.DesktopVersion,
		AvatarPNG: embeddedAvatarPNG,
		SunnyNavDarkActivePNG: embeddedSunnyNavDarkActivePNG,
		SunnyNavDarkInactivePNG: embeddedSunnyNavDarkInactivePNG,
		SunnyNavLightActivePNG: embeddedSunnyNavLightActivePNG,
		SunnyNavLightInactivePNG: embeddedSunnyNavLightInactivePNG,
	})
	done := make(chan error, 1)
	mygo.App.OnReady(func() {
		a.SeedShowcaseData()
		if _, err := a.EnsureWindow(); err != nil {
			done <- err
			mygo.App.Quit()
			return
		}
		if out != "" {
			go func() {
				done <- a.CaptureAuditPages(base)
				mygo.App.Quit()
			}()
		} else if control != "" {
			go runSmokeController(a, nil, base, mygo.App.Quit)
		}
	})
	if err := mygo.App.Run(); err != nil {
		return err
	}
	select {
	case err := <-done:
		return err
	default:
		if out != "" {
			return errors.New("audit window closed before capture completed")
		}
		return nil
	}
}
