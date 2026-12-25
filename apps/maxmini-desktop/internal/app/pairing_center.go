package app

import (
	"context"
	"image/color"
	"time"

	"github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/qr"
	"github.com/egoist/mygo/ui"
)

func (a *App) refreshPairingBundle() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	b, err := a.client.MintPairingCode(ctx)
	if err != nil {
		a.runOnUI(func() {
			a.setToast("Failed to mint pairing code: " + err.Error())
		})
		return
	}
	a.runOnUI(func() {
		a.pairingBundle = b
		a.ensureQRBitmap(b.PairingURI)
	})
}

func (a *App) ensureQRBitmap(uri string) *ui.Bitmap {
	if uri == "" {
		return nil
	}
	if a.qrBM != nil && a.qrURI == uri {
		return a.qrBM
	}
	m, err := qr.Encode(uri)
	if err != nil {
		return nil
	}
	img := m.RenderImage(5, 4, color.RGBA{26, 26, 30, 255}, color.RGBA{255, 255, 255, 255})
	bm := ui.NewBitmap(img).Pixelated()
	a.bitmaps.Put("pairing-qr", bm)
	a.qrBM = bm
	a.qrURI = uri
	return bm
}

func (a *App) viewPairingCenter(c *ui.Context, p Palette) {
	svc := c.Services()
	ui.Scroll(c).Fill().Children(func() {
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(24, 28, 32, 28).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(740).Gap(18).Children(func() {
				ui.Column(c).Gap(4).Children(func() {
					ui.Text(c, "Pairing Center").FontSize(20).Bold().TextColor(p.Foreground)
					ui.Text(c, "Scan with Maxmini iOS (iOS 26+) or enter the 6-digit magnet short code.").FontSize(13).TextColor(p.MutedFg)
				})

				// Hero QR + 6-Digit Magnet Short Code Card (Alma Card geometry)
				ui.Row(c).FillWidth().Padding(20).Radius(16).Background(p.Card).Border(1, p.CardEdge).Shadow(0, 4, 16, -4, p.CardShadow).Gap(24).AlignItems(ui.Center).Children(func() {
					ui.Box(c).Size(176, 176).Radius(14).Background(ui.Hex("#FFFFFF")).Border(1, p.Border).Center().Children(func() {
						if bm := a.ensureQRBitmap(a.pairingBundle.PairingURI); bm != nil {
							ui.Image(c, bm).Size(160, 160)
						} else {
							ui.Text(c, "Click Refresh").FontSize(12).TextColor(ui.Hex("#45474e"))
						}
					})

					ui.Column(c).Grow(1).Gap(10).Children(func() {
						code := a.pairingBundle.FormattedCode
						if code == "" {
							code = "--- ---"
						}
						ui.Text(c, "6-Digit Magnet Short Code").FontSize(11.5).FontWeight(500).TextColor(p.MutedFg)
						ui.Text(c, code).FontSize(32).Bold().LetterSpacing(2).TextColor(p.Foreground)
						lan := a.pairingBundle.LanAddress
						if lan == "" {
							lan = a.hostHealth.LanAddress
						}
						if lan == "" {
							lan = "127.0.0.1:18788"
						}
						ui.Text(c, "LAN Direct · http://"+lan).FontSize(12).TextColor(p.SecondaryFg)
						ui.Row(c).Gap(8).PaddingY(2).Children(func() {
							if solidPillButton(c, "pair-refresh", "Refresh Code & QR", true, false, p).Clicked() {
								go a.refreshPairingBundle()
							}
							if solidPillButton(c, "pair-copy-uri", "Copy URI", false, a.pairingBundle.PairingURI == "", p).Clicked() {
								svc.WriteClipboard(a.pairingBundle.PairingURI)
								a.setToast("Pairing URI copied to clipboard")
							}
						})
					})
				})

				// 4-Channel Connectivity Matrix (grouped iOS Settings list card)
				ui.Column(c).FillWidth().Radius(16).Background(p.Card).Border(1, p.CardEdge).Children(func() {
					ui.Row(c).FillWidth().Padding(14, 18, 10, 18).AlignItems(ui.Center).Children(func() {
						ui.Text(c, "Connectivity Channels").FontSize(13.5).FontWeight(600).TextColor(p.Foreground)
					})
					hasWeChat := false
					for _, ch := range a.hostHealth.Channels {
						if ch == "wechat" {
							hasWeChat = true
						}
					}
					channels := []struct {
						name   string
						detail string
						ok     bool
					}{
						{"LAN Direct (Bonjour _maxmini._tcp)", "Zero-latency loopback & local Wi-Fi path", a.hostHealth.OK},
						{"Primary Relay (VPS Docker E2E)", fallbackStr(a.pairingBundle.PrimaryRelayOrigin, "Standby — configure via Agent Setup"), a.pairingBundle.PrimaryRelayOrigin != ""},
						{"Backup Relay (Cloudflare Workers)", fallbackStr(a.pairingBundle.BackupRelayOrigin, "Standby — configure via Agent Setup"), a.pairingBundle.BackupRelayOrigin != ""},
						{"WeChat Parallel Fallback", "Independent backup path when relays are offline", hasWeChat},
					}
					for _, ch := range channels {
						ui.Box(c).FillWidth().Height(1).Background(p.Hairline)
						dot := p.Amber
						statusLabel := "Standby"
						statusBg := p.AmberSoft
						if ch.ok {
							dot = p.Green
							statusLabel = "Ready"
							statusBg = p.GreenSoft
						}
						ui.Row(c).FillWidth().Padding(12, 18, 12, 18).AlignItems(ui.Center).Gap(12).Children(func() {
							ui.Box(c).Size(7, 7).Radius(3.5).Background(dot)
							ui.Column(c).Grow(1).Gap(2).Children(func() {
								ui.Text(c, ch.name).FontSize(13).FontWeight(500).TextColor(p.Foreground)
								ui.Text(c, ch.detail).FontSize(11.5).TextColor(p.MutedFg)
							})
							statusTag(c, statusLabel, dot, statusBg)
						})
					}
				})

				// One-Click Agent Setup Prompt Card
				ui.Row(c).FillWidth().Padding(18).Radius(16).Background(p.Card).Border(1, p.CardEdge).AlignItems(ui.Center).Gap(16).Children(func() {
					ui.Column(c).Grow(1).Gap(3).Children(func() {
						ui.Text(c, "One-Click Agent Setup Prompt").FontSize(13.5).FontWeight(600).TextColor(p.Foreground)
						ui.Text(c, "Hand off idempotent CLI setup (maxmini doctor / setup / config / pair) to any coding agent on this PC.").FontSize(12).TextColor(p.MutedFg)
					})
					if solidPillButton(c, "pair-copy-prompt", "Copy Setup Prompt", true, false, p).Clicked() {
						promptText := a.setupPrompt.PromptText
						if promptText == "" {
							promptText = "Run `maxmini setup --non-interactive --json` followed by `maxmini doctor --json` and `maxmini pair --qr --json`."
						}
						svc.WriteClipboard(promptText)
						a.setToast("Agent Setup Prompt copied to clipboard")
					}
				})
			})
		})
	})
}

func fallbackStr(s, def string) string {
	if s != "" {
		return s
	}
	return def
}
