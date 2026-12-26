package app

import (
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
)

// Palette mirrors Alma's verified design tokens (theme.Dark() & theme.Light())
// harmonized with Maxmini iOS Workbench recessed task wells.
type Palette struct {
	Dark           bool
	Background     ui.Color
	Foreground     ui.Color
	Card           ui.Color
	CardHover      ui.Color
	CardEdge       ui.Color
	CardShadow     ui.Color
	RecessedWell   ui.Color
	FooterPill     ui.Color
	Popover        ui.Color
	Primary        ui.Color
	PrimaryFg      ui.Color
	Secondary      ui.Color
	SecondaryFg    ui.Color
	Muted          ui.Color
	MutedFg        ui.Color
	HoverFill      ui.Color
	PressedFill    ui.Color
	Border         ui.Color
	Hairline       ui.Color
	TreeLine       ui.Color
	ChatUserBg     ui.Color
	ChatUserFg     ui.Color
	ComposerBg     ui.Color
	CodeBlockBg    ui.Color
	CodeBlockEdge  ui.Color
	Scrollbar      ui.Color
	AccentIce      ui.Color
	AccentIceSoft  ui.Color
	Green          ui.Color
	GreenSoft      ui.Color
	Amber          ui.Color
	AmberSoft      ui.Color
	Destructive    ui.Color
	FontSize       float32
}

var darkPalette = Palette{
	Dark:          true,
	Background:    ui.Hex("#1a1a1e"),
	Foreground:    ui.Hex("#ededf1"),
	Card:          ui.Hex("#232327"),
	CardHover:     ui.Hex("#2a2a30"),
	CardEdge:      ui.Hex("#333339"),
	CardShadow:    ui.RGBA(0, 0, 0, 0.45),
	RecessedWell:  ui.Hex("#1c1c20"),
	FooterPill:    ui.Hex("#1f1f24"),
	Popover:       ui.Hex("#26262b"),
	Primary:       ui.Hex("#c6c8ce"),
	PrimaryFg:     ui.Hex("#17181b"),
	Secondary:     ui.Hex("#2d2d33"),
	SecondaryFg:   ui.Hex("#b9b9c1"),
	Muted:         ui.Hex("#2d2d33"),
	MutedFg:       ui.Hex("#8b8b94"),
	HoverFill:     ui.RGBA(255, 255, 255, 0.055),
	PressedFill:   ui.RGBA(255, 255, 255, 0.10),
	Border:        ui.Hex("#333339"),
	Hairline:      ui.RGBA(255, 255, 255, 0.07),
	TreeLine:      ui.RGBA(255, 255, 255, 0.15),
	ChatUserBg:    ui.Hex("#2a2a2f"),
	ChatUserFg:    ui.Hex("#e2e2e7"),
	ComposerBg:    ui.Hex("#232327"),
	CodeBlockBg:   ui.Hex("#26262b"),
	CodeBlockEdge: ui.Hex("#333339"),
	Scrollbar:     ui.Hex("#5c5c66"),
	AccentIce:     ui.Hex("#6ec6ff"),
	AccentIceSoft: ui.RGBA(110, 198, 255, 0.12),
	Green:         ui.Hex("#7ba791"),
	GreenSoft:     ui.RGBA(123, 167, 145, 0.15),
	Amber:         ui.Hex("#cba887"),
	AmberSoft:     ui.RGBA(203, 168, 135, 0.14),
	Destructive:   ui.Hex("#f28b82"),
	FontSize:      13,
}

var lightPalette = Palette{
	Dark:          false,
	Background:    ui.Hex("#f4f4f6"),
	Foreground:    ui.Hex("#1c1c21"),
	Card:          ui.Hex("#ffffff"),
	CardHover:     ui.Hex("#f8f8fa"),
	CardEdge:      ui.Hex("#dfdfe6"),
	CardShadow:    ui.RGBA(20, 22, 30, 0.12),
	RecessedWell:  ui.Hex("#f6f6f9"),
	FooterPill:    ui.Hex("#f1f1f5"),
	Popover:       ui.Hex("#ffffff"),
	Primary:       ui.Hex("#45474e"),
	PrimaryFg:     ui.Hex("#ffffff"),
	Secondary:     ui.Hex("#f1f1f4"),
	SecondaryFg:   ui.Hex("#4b4b53"),
	Muted:         ui.Hex("#f1f1f4"),
	MutedFg:       ui.Hex("#85858d"),
	HoverFill:     ui.RGBA(0, 0, 0, 0.045),
	PressedFill:   ui.RGBA(0, 0, 0, 0.08),
	Border:        ui.Hex("#e3e3e8"),
	Hairline:      ui.Hex("#e8e8ed"),
	TreeLine:      ui.RGBA(0, 0, 0, 0.16),
	ChatUserBg:    ui.Hex("#ffffff"),
	ChatUserFg:    ui.Hex("#1c1c21"),
	ComposerBg:    ui.Hex("#ffffff"),
	CodeBlockBg:   ui.Hex("#f9f9fb"),
	CodeBlockEdge: ui.Hex("#ececf0"),
	Scrollbar:     ui.Hex("#b9b9c2"),
	AccentIce:     ui.Hex("#0284c7"),
	AccentIceSoft: ui.RGBA(2, 132, 199, 0.10),
	Green:         ui.Hex("#5b8a74"),
	GreenSoft:     ui.RGBA(91, 138, 116, 0.13),
	Amber:         ui.Hex("#ae7d53"),
	AmberSoft:     ui.RGBA(174, 125, 83, 0.12),
	Destructive:   ui.Hex("#d64545"),
	FontSize:      13,
}

func (a *App) pal() Palette {
	if a.lightMode {
		return lightPalette
	}
	return darkPalette
}

func buildUITheme(p Palette) *ui.Theme {
	t := ui.DarkTheme()
	if !p.Dark {
		t = ui.LightTheme()
	}
	t.Dark = p.Dark
	t.Background = p.Background
	t.Surface = p.Card
	t.SurfaceHover = p.Muted
	t.SurfacePressed = p.Secondary
	t.Border = p.Border
	t.Text = p.Foreground
	t.TextMuted = p.MutedFg
	t.Accent = p.Primary
	t.AccentHover = p.Primary
	t.AccentPressed = p.Primary
	t.AccentText = p.PrimaryFg
	t.Danger = p.Destructive
	t.Warning = p.Amber
	t.Success = p.Green
	t.Selection = ui.RGBA(p.Primary.R, p.Primary.G, p.Primary.B, 0.24)
	t.Focus = p.Primary
	t.Scrollbar = p.Scrollbar
	t.ScrollbarWidth = 4
	t.Radius = 6
	t.Spacing = 4
	t.FontSize = p.FontSize
	palCopy := p
	t.Tooltip = &ui.TooltipLook{
		Show: func(c *ui.Context, anchor ui.Element, text string) {
			ui.TooltipBase(c, anchor, func(tip ui.Element) {
				tip.Margin(0, 0, 6, 0).MaxWidth(320).Padding(5, 10).Radius(6.5).
					Background(palCopy.Popover).Border(1, palCopy.Border).
					Shadow(0, 4, 10, -1, ui.RGBA(0, 0, 0, 0.18))
				tip.Children(func() {
					ui.Text(c, text).FontSize(11).TextColor(palCopy.Foreground)
				})
			})
		},
	}
	return t
}

func buildMarkdownTheme(p Palette) *markdown.Theme {
	return &markdown.Theme{
		FontSize:            14,
		LineHeight:          1.65,
		CodeLineHeight:      1.46,
		Text:                p.Foreground,
		Muted:               p.SecondaryFg,
		Link:                p.AccentIce,
		Strong:              p.Foreground,
		StrongWeight:        600,
		Code:                p.Foreground,
		CodeBackground:      p.Secondary,
		CodeSize:            0.88,
		CodePadding:         [2]float32{0.42, 0.16},
		CodeRadius:          5.5,
		BlockSpacing:        0.88,
		ItemSpacing:         0.28,
		DiscBullets:         true,
		Rule:                p.Border,
		CodeBlockBackground: p.CodeBlockBg,
		CodeBlockBorder:     p.CodeBlockEdge,
		CodeBlockRadius:     10,
		CodeBlockPadding:    0.9,
		TableBorder:         p.Border,
		TableHeader:         p.Secondary,
		TableFill:           true,
		TableNoColumnLines:  true,
	}
}

func pillActionButton(c *ui.Context, key, label string, active bool, p Palette, drawIcon func(pt *ui.Painter, r ui.Rect, col ui.Color)) ui.Element {
	bg := ui.Transparent
	tc := p.SecondaryFg
	border := ui.Transparent
	if active {
		bg = p.Card
		tc = p.Foreground
		border = p.CardEdge
	}
	el := ui.Row(c.Key(key)).PaddingX(10).PaddingY(5).Radius(8).Gap(6).AlignItems(ui.Center).Background(bg).Border(1, border).Cursor(ui.CursorPointer)
	if el.Hovered() && !active {
		el.Background(p.HoverFill)
		tc = p.Foreground
	}
	if el.Pressed() {
		el.Background(p.PressedFill)
	}
	applyTactileButtonPose(el, false, 0.975)
	el.Children(func() {
		if drawIcon != nil {
			ui.Box(c).Size(14, 14).Draw(func(pt *ui.Painter, r ui.Rect) {
				drawIcon(pt, r, tc)
			})
		}
		if label != "" {
			ui.Text(c, label).FontSize(12.5).FontWeight(500).TextColor(tc).NoWrap()
		}
	})
	return el
}

// solidPillButton renders Alma's achromatic machined graphite primary/secondary CTA button.
func solidPillButton(c *ui.Context, key, label string, primary, disabled bool, p Palette) ui.Element {
	bg := p.Secondary
	tc := p.Foreground
	border := p.Border
	if primary {
		bg = p.Primary
		tc = p.PrimaryFg
		border = ui.Transparent
	}
	if disabled {
		bg = p.Muted
		tc = p.MutedFg
		border = p.Hairline
	}
	el := ui.Row(c.Key(key)).PaddingX(13).PaddingY(6.5).Radius(8.5).AlignItems(ui.Center).Background(bg).Border(1, border).Disabled(disabled)
	if !disabled {
		el.Cursor(ui.CursorPointer)
		if el.Hovered() {
			if primary {
				el.Opacity(0.88)
			} else {
				el.Background(p.CardHover)
			}
		}
		if el.Pressed() {
			el.Opacity(0.84)
		}
	}
	applyTactileButtonPose(el, disabled, 0.975)
	el.Children(func() {
		ui.Text(c, label).FontSize(12.5).FontWeight(600).TextColor(tc).NoWrap()
	})
	return el
}

func statusTag(c *ui.Context, text string, fg, bg ui.Color) {
	ui.Row(c).PaddingX(8).PaddingY(2.5).Radius(999).Background(bg).AlignItems(ui.Center).Children(func() {
		ui.Text(c, text).FontSize(11).FontWeight(500).TextColor(fg)
	})
}

// iosSwitch renders an Alma-iOS 36x20 spring-animated sliding pill switch (0% CPU when settled).
func iosSwitch(c *ui.Context, key string, val *bool, p Palette) bool {
	on := val != nil && *val
	sw := ui.Box(c.Key(key)).Size(36, 20).Radius(10).Shrink(0).Cursor(ui.CursorPointer)
	changed := false
	if sw.Clicked() && val != nil {
		*val = !*val
		on = *val
		changed = true
	}
	targetOffset := float32(10)
	targetTrack := p.Secondary
	if on {
		targetOffset = 26
		targetTrack = p.Green
	}
	knobOffset := sw.AnimateTo("knob-x", targetOffset, MotionSnappySpring)
	trackCol := sw.AnimateColor("track-col", targetTrack, MotionColorFade)
	applyTactileButtonPose(sw, false, 0.95)
	sw.Draw(func(pt *ui.Painter, r ui.Rect) {
		pt.Fill(r, trackCol, 10)
		if !on {
			pt.Stroke(r, p.Border, 10, 1)
		}
		pt.FillCircle(r.X+knobOffset, r.Y+r.H*0.5, 7.2, ui.Hex("#FFFFFF"))
	})
	return changed
}

// iosSwitchRow renders a clean iOS Settings row with left label and right sliding pill switch.
func iosSwitchRow(c *ui.Context, key, label string, val *bool, p Palette) bool {
	changed := false
	row := ui.Row(c.Key(key+"-row")).FillWidth().PaddingX(10).PaddingY(7).Radius(8).AlignItems(ui.Center).Gap(10).Cursor(ui.CursorPointer)
	if row.Hovered() {
		row.Background(p.HoverFill)
	}
	if row.Clicked() && val != nil {
		*val = !*val
		changed = true
	}
	row.Children(func() {
		ui.Text(c, label).FontSize(12.5).TextColor(p.Foreground).Grow(1)
		if iosSwitch(c, key, val, p) {
			changed = true
		}
	})
	return changed
}
