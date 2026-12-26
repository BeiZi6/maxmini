package app

import (
	"context"
	"fmt"
	"image/color"
	"strings"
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
	ui.Scroll(c.Key("pair-scroll")).Fill().Children(func() {
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(24).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(740).Gap(16).Children(func() {
				ui.Column(c).Gap(3).Children(func() {
					ui.Text(c, "Pairing Center").FontSize(18).FontWeight(600).TextColor(p.Foreground)
					ui.Text(c, "Pair your iPhone via QR, 6-digit magnet short code, or manage authorized devices.").FontSize(12.5).TextColor(p.MutedFg)
				})

				// Hero QR + 6-digit code card
				ui.Row(c).FillWidth().Padding(20).Radius(16).Background(p.Card).Border(1, p.CardEdge).Gap(22).AlignItems(ui.Center).Children(func() {
					ui.Box(c.Key(fmt.Sprintf("qr-tray-%d", a.pairRefreshCount))).Size(156, 156).Radius(12).Background(ui.Hex("#ffffff")).Center().Padding(8).
						Transition(ui.ElementTransition{Enter: &ui.Motion{Scale: 0.94, Opacity: 0.65}, Animation: &MotionTactileSpring}).
						Children(func() {
						if bm := a.ensureQRBitmap(a.pairingBundle.PairingURI); bm != nil {
							ui.Image(c, bm).Size(140, 140)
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
						ui.Box(c.Key(fmt.Sprintf("code-pop-%d", a.pairRefreshCount))).
							Transition(ui.ElementTransition{Enter: &ui.Motion{Y: 4, Scale: 0.96, Opacity: 0.6}, Animation: &MotionTactileSpring}).
							Children(func() {
								ui.Text(c, code).FontSize(32).Bold().LetterSpacing(2).TextColor(p.Foreground)
							})
						ui.Text(c, resolveDisplayLanLabel(a.pairingBundle.LanAddress, a.hostHealth.LanAddress)).FontSize(12).TextColor(p.SecondaryFg)
						ui.Row(c).Gap(8).PaddingY(2).Children(func() {
							if solidPillButton(c, "pair-refresh", "Refresh Code & QR", true, false, p).Clicked() {
								a.pairRefreshCount++
								go a.refreshPairingBundle()
							}
							if solidPillButton(c, "pair-copy-uri", "Copy URI", false, a.pairingBundle.PairingURI == "", p).Clicked() {
								svc.WriteClipboard(a.pairingBundle.PairingURI)
								a.setToast("Pairing URI copied to clipboard")
							}
						})
					})
				})

				// Paired Devices Whitelist & One-Click Revocation Card
				ui.Column(c).FillWidth().Radius(16).Background(p.Card).Border(1, p.CardEdge).Children(func() {
					ui.Row(c).FillWidth().Padding(14, 18, 10, 18).AlignItems(ui.Center).Gap(8).Children(func() {
						ui.Box(c).Size(20, 20).Radius(5).Background(p.AccentIceSoft).Center().Draw(func(pt *ui.Painter, r ui.Rect) {
							drawIconShield(pt, ui.Rect{X: r.X + 3, Y: r.Y + 3, W: 14, H: 14}, p.AccentIce)
						})
						ui.Text(c, "Paired Devices (Whitelist)").FontSize(13.5).FontWeight(600).TextColor(p.Foreground)
						ui.Spacer(c)
						if pillActionButton(c, "dev-refresh", "Refresh", false, p, nil).Clicked() {
							go a.refreshPairedDevices()
						}
					})
					if len(a.pairedDevices) == 0 {
						ui.Box(c).FillWidth().Height(1).Background(p.Hairline)
						ui.Row(c).FillWidth().Padding(14, 18).Children(func() {
							ui.Text(c, "No paired iOS devices yet. Scan the QR code above to authorize a device.").FontSize(12).TextColor(p.MutedFg)
						})
					} else {
						for _, dev := range a.pairedDevices {
							ui.Box(c).FillWidth().Height(1).Background(p.Hairline)
							isRevoked := dev.Status == "revoked" || dev.RevokedAtMs != nil
							dot := p.Green
							badgeLabel := "Authorized"
							badgeBg := p.GreenSoft
							if isRevoked {
								dot = p.Destructive
								badgeLabel = "Revoked"
								badgeBg = p.Secondary
							}
							name := dev.ClientName
							if name == "" {
								name = "Sunny iOS"
							}
							sub := fmt.Sprintf("%s · Last seen %s", dev.ClientDeviceID, formatDeviceTime(dev.LastSeenAtMs))
							ui.Row(c.Key("dev-"+dev.ClientDeviceID)).FillWidth().Padding(12, 18).AlignItems(ui.Center).Gap(10).Children(func() {
								ui.Box(c).Size(7, 7).Radius(3.5).Background(dot)
								ui.Column(c).Grow(1).Gap(2).Children(func() {
									ui.Text(c, name).FontSize(13).FontWeight(500).TextColor(p.Foreground)
									ui.Text(c, sub).FontSize(11.5).TextColor(p.MutedFg)
								})
								statusTag(c, badgeLabel, dot, badgeBg)
								if !isRevoked {
									busy := a.revokingDeviceID == dev.ClientDeviceID
									revBtn := pillActionButton(c, "dev-revoke-"+dev.ClientDeviceID, "Revoke", false, p, nil).Disabled(busy)
									if revBtn.Clicked() && !busy {
										a.revokePairedDevice(dev.ClientDeviceID)
									}
								}
							})
						}
					}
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
						{"LAN Direct (Bonjour)", "Zero-latency loopback & local Wi-Fi path", a.hostHealth.OK},
						{"Primary Relay (VPS Plain-Direct · 2-Layer Auth)", fallbackStr(a.pairingBundle.PrimaryRelayOrigin, "Standby — configure via maxmini pair --relay"), a.pairingBundle.PrimaryRelayOrigin != ""},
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

func formatDeviceTime(ms int64) string {
	if ms <= 0 {
		return "just now"
	}
	return time.UnixMilli(ms).Format("2006-01-02 15:04")
}

func isLoopbackOrWildcardLan(addr string) bool {
	a := strings.TrimSpace(strings.ToLower(addr))
	a = strings.TrimPrefix(a, "http://")
	a = strings.TrimPrefix(a, "https://")
	return a == "" ||
		strings.HasPrefix(a, "127.") ||
		strings.HasPrefix(a, "0.0.0.0") ||
		strings.HasPrefix(a, "localhost") ||
		strings.HasPrefix(a, "[::]") ||
		strings.HasPrefix(a, "[::1]")
}

func resolveDisplayLanAddress(bundleLan, healthLan string) string {
	b := strings.TrimSpace(bundleLan)
	h := strings.TrimSpace(healthLan)
	if b != "" && !isLoopbackOrWildcardLan(b) {
		return b
	}
	if h != "" && !isLoopbackOrWildcardLan(h) {
		return h
	}
	if b != "" && !strings.HasPrefix(b, "0.0.0.0") {
		return b
	}
	if h != "" && !strings.HasPrefix(h, "0.0.0.0") {
		return h
	}
	return ""
}

func resolveDisplayLanLabel(bundleLan, healthLan string) string {
	lan := resolveDisplayLanAddress(bundleLan, healthLan)
	if lan == "" {
		return "LAN Direct · Detecting local network address…"
	}
	if strings.HasPrefix(lan, "http://") || strings.HasPrefix(lan, "https://") {
		return "LAN Direct · " + lan
	}
	return "LAN Direct · http://" + lan
}

func fallbackStr(s, def string) string {
	if s != "" {
		return s
	}
	return def
}
