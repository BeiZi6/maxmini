package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// Pure-GPU 1.35px anti-aliased vector icons (zero Unicode/emoji clutter, zero external font dependency).

func drawIconSearch(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx, cy := r.X+r.W*0.44, r.Y+r.H*0.44
	rad := r.W * 0.28
	p.Stroke(ui.Rect{X: cx - rad, Y: cy - rad, W: rad * 2, H: rad * 2}, col, rad, 1.35)
	p.StrokePolyline([][2]float32{
		{cx + rad*0.72, cy + rad*0.72},
		{r.X + r.W*0.86, r.Y + r.H*0.86},
	}, 1.45, col)
}

func drawIconPlus(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx, cy := r.X+r.W*0.5, r.Y+r.H*0.5
	arm := r.W * 0.30
	p.Line(cx-arm, cy, cx+arm, cy, 1.4, col)
	p.Line(cx, cy-arm, cx, cy+arm, 1.4, col)
}

func drawIconChat(p *ui.Painter, r ui.Rect, col ui.Color) {
	box := ui.Rect{X: r.X + 1.5, Y: r.Y + 2, W: r.W - 3, H: r.H - 5.5}
	p.Stroke(box, col, 3.5, 1.3)
	p.Line(r.X+4.5, r.Y+r.H-3.8, r.X+3.2, r.Y+r.H-1.2, 1.3, col)
	p.Line(r.X+3.2, r.Y+r.H-1.2, r.X+7.5, r.Y+r.H-3.6, 1.3, col)
}

func drawIconPairing(p *ui.Painter, r ui.Rect, col ui.Color) {
	// Minimal 4-corner QR finder silhouette
	p.Stroke(ui.Rect{X: r.X + 1.5, Y: r.Y + 1.5, W: 4.5, H: 4.5}, col, 1, 1.25)
	p.Stroke(ui.Rect{X: r.X + r.W - 6, Y: r.Y + 1.5, W: 4.5, H: 4.5}, col, 1, 1.25)
	p.Stroke(ui.Rect{X: r.X + 1.5, Y: r.Y + r.H - 6, W: 4.5, H: 4.5}, col, 1, 1.25)
	p.Fill(ui.Rect{X: r.X + r.W - 5.5, Y: r.Y + r.H - 5.5, W: 2, H: 2}, col, 0.5)
	p.Fill(ui.Rect{X: r.X + r.W - 3, Y: r.Y + r.H - 3, W: 2, H: 2}, col, 0.5)
}

func drawIconSliders(p *ui.Painter, r ui.Rect, col ui.Color) {
	y1, y2, y3 := r.Y+3.5, r.Y+r.H*0.5, r.Y+r.H-3.5
	p.Line(r.X+1.5, y1, r.X+r.W-1.5, y1, 1.25, col)
	p.Line(r.X+1.5, y2, r.X+r.W-1.5, y2, 1.25, col)
	p.Line(r.X+1.5, y3, r.X+r.W-1.5, y3, 1.25, col)
	p.FillCircle(r.X+5, y1, 1.8, col)
	p.FillCircle(r.X+r.W-5, y2, 1.8, col)
	p.FillCircle(r.X+6.5, y3, 1.8, col)
}

func drawIconUpdate(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx := r.X + r.W*0.5
	p.Line(cx, r.Y+2, cx, r.Y+r.H-4.5, 1.35, col)
	p.StrokePolyline([][2]float32{
		{cx - 3.2, r.Y + r.H - 7.5},
		{cx, r.Y + r.H - 4.2},
		{cx + 3.2, r.Y + r.H - 7.5},
	}, 1.35, col)
	p.Line(r.X+2.5, r.Y+r.H-2, r.X+r.W-2.5, r.Y+r.H-2, 1.35, col)
}

func drawIconThemeToggle(p *ui.Painter, r ui.Rect, col ui.Color, isLight bool) {
	cx, cy := r.X+r.W*0.5, r.Y+r.H*0.5
	if isLight {
		// Clean geometric crescent polyline for switching to dark
		p.StrokePolyline([][2]float32{
			{cx + 1.5, cy - 5.2},
			{cx - 2.6, cy - 3.6},
			{cx - 4.4, cy},
			{cx - 2.6, cy + 3.8},
			{cx + 1.5, cy + 5.2},
			{cx + 4.8, cy + 3.2},
			{cx + 1.4, cy + 2.2},
			{cx - 0.3, cy},
			{cx + 1.4, cy - 2.2},
			{cx + 4.8, cy - 3.2},
			{cx + 1.5, cy - 5.2},
		}, 1.25, col)
		return
	}
	// Minimal sun for switching to light
	p.Stroke(ui.Rect{X: cx - 3, Y: cy - 3, W: 6, H: 6}, col, 3, 1.3)
	p.Line(cx, cy-6, cx, cy-4.6, 1.2, col)
	p.Line(cx, cy+4.6, cx, cy+6, 1.2, col)
	p.Line(cx-6, cy, cx-4.6, cy, 1.2, col)
	p.Line(cx+4.6, cy, cx+6, cy, 1.2, col)
}

func drawIconArrowUp(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx := r.X + r.W*0.5
	p.Line(cx, r.Y+3.2, cx, r.Y+r.H-3.2, 1.5, col)
	p.StrokePolyline([][2]float32{
		{cx - 3.6, r.Y + 6.6},
		{cx, r.Y + 3.0},
		{cx + 3.6, r.Y + 6.6},
	}, 1.5, col)
}

func drawIconArrowDown(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx := r.X + r.W*0.5
	p.Line(cx, r.Y+3.2, cx, r.Y+r.H-3.2, 1.5, col)
	p.StrokePolyline([][2]float32{
		{cx - 3.6, r.Y + r.H - 6.6},
		{cx, r.Y + r.H - 3.0},
		{cx + 3.6, r.Y + r.H - 6.6},
	}, 1.5, col)
}

func drawIconSparkle(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx, cy := r.X+r.W*0.5, r.Y+r.H*0.5
	p.Line(cx, cy-5.2, cx, cy+5.2, 1.25, col)
	p.Line(cx-5.2, cy, cx+5.2, cy, 1.25, col)
	p.StrokePolyline([][2]float32{{cx - 2.6, cy - 2.6}, {cx + 2.6, cy + 2.6}}, 1.05, col)
	p.StrokePolyline([][2]float32{{cx - 2.6, cy + 2.6}, {cx + 2.6, cy - 2.6}}, 1.05, col)
}

func drawIconDoc(p *ui.Painter, r ui.Rect, col ui.Color) {
	p.Stroke(ui.Rect{X: r.X + 2.5, Y: r.Y + 1.5, W: r.W - 5, H: r.H - 3}, col, 1.5, 1.15)
	p.Line(r.X+4.5, r.Y+5, r.X+r.W-4.5, r.Y+5, 1.0, col)
	p.Line(r.X+4.5, r.Y+7.8, r.X+r.W-5.5, r.Y+7.8, 1.0, col)
}

func drawIconChevronRight(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx, cy := r.X+r.W*0.5, r.Y+r.H*0.5
	p.StrokePolyline([][2]float32{
		{cx - 2, cy - 3.4},
		{cx + 2, cy},
		{cx - 2, cy + 3.4},
	}, 1.35, col)
}

func drawIconChevronDown(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx, cy := r.X+r.W*0.5, r.Y+r.H*0.5
	p.StrokePolyline([][2]float32{
		{cx - 3.4, cy - 1.8},
		{cx, cy + 2.0},
		{cx + 3.4, cy - 1.8},
	}, 1.35, col)
}

func drawIconShield(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx := r.X + r.W*0.5
	p.StrokePolyline([][2]float32{
		{cx, r.Y + 1.5},
		{r.X + r.W - 2.5, r.Y + 3.5},
		{r.X + r.W - 3.0, r.Y + r.H*0.62},
		{cx, r.Y + r.H - 1.5},
		{r.X + 3.0, r.Y + r.H*0.62},
		{r.X + 2.5, r.Y + 3.5},
		{cx, r.Y + 1.5},
	}, 1.3, col)
}

func drawIconWinMin(p *ui.Painter, r ui.Rect, col ui.Color) {
	cy := r.Y + r.H*0.5
	p.Line(r.X+r.W*0.5-5, cy, r.X+r.W*0.5+5, cy, 1.15, col)
}

func drawIconWinMax(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx, cy := r.X+r.W*0.5, r.Y+r.H*0.5
	p.Stroke(ui.Rect{X: cx - 4.5, Y: cy - 4.5, W: 9, H: 9}, col, 1, 1.15)
}

func drawIconWinClose(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx, cy := r.X+r.W*0.5, r.Y+r.H*0.5
	p.StrokePolyline([][2]float32{{cx - 4.5, cy - 4.5}, {cx + 4.5, cy + 4.5}}, 1.25, col)
	p.StrokePolyline([][2]float32{{cx + 4.5, cy - 4.5}, {cx - 4.5, cy + 4.5}}, 1.25, col)
}

// drawIconSunny renders the original Sunny emblem at rest (0 rad ray rotation).
func drawIconSunny(p *ui.Painter, r ui.Rect, col ui.Color) {
	drawIconSunnyRotated(p, r, col, 0)
}

// drawIconSunnyRotated renders the upgraded 12-vertex astroid star core,
// solar orbit halo ring (>= 1.5px negative-space channel), and 8 rotated corona rays.
func drawIconSunnyRotated(p *ui.Painter, r ui.Rect, col ui.Color, rayAngleRad float64) {
	cx, cy := r.X+r.W*0.5, r.Y+r.H*0.5
	// 1. 4-point astroid star core (crisp pinched waist instead of '+' crosshair)
	tip := r.W * 0.165
	waist := r.W * 0.048
	starPts := [][2]float32{
		{cx, cy - tip}, {cx + waist, cy - waist},
		{cx + tip, cy}, {cx + waist, cy + waist},
		{cx, cy + tip}, {cx - waist, cy + waist},
		{cx - tip, cy}, {cx - waist, cy - waist},
		{cx, cy - tip},
	}
	p.StrokePolyline(starPts, 1.15, col)
	p.FillCircle(cx, cy, waist*1.15, col)

	// 2. Solar orbit halo ring (clear >= 1.5px negative-space channel)
	halo := r.W * 0.285
	p.Stroke(ui.Rect{X: cx - halo, Y: cy - halo, W: halo * 2, H: halo * 2}, col, halo, 1.25)

	// 3. 8 rotated sunray ticks
	for i := 0; i < 8; i++ {
		ang := float64(i)*(math.Pi/4.0) + rayAngleRad
		cs, sn := float32(math.Cos(ang)), float32(math.Sin(ang))
		inner, outer := r.W*0.385, r.W*0.485
		if i%2 == 1 {
			inner, outer = r.W*0.400, r.W*0.465
		}
		p.Line(cx+cs*inner, cy+sn*inner, cx+cs*outer, cy+sn*outer, 1.2, col)
	}
}

// drawIconChevronRotated draws a chevron smoothly rotated by deg degrees (0 = right, 90 = down).
func drawIconChevronRotated(p *ui.Painter, r ui.Rect, col ui.Color, deg float64) {
	cx, cy := r.X+r.W*0.5, r.Y+r.H*0.5
	rad := deg * math.Pi / 180.0
	cs, sn := float32(math.Cos(rad)), float32(math.Sin(rad))
	rot := func(dx, dy float32) [2]float32 {
		return [2]float32{cx + dx*cs - dy*sn, cy + dx*sn + dy*cs}
	}
	p.StrokePolyline([][2]float32{
		rot(-2.0, -3.4),
		rot(2.0, 0),
		rot(-2.0, 3.4),
	}, 1.35, col)
}

// drawIconWand renders a clean diagonal magic wand with a 4-point star glint at the tip.
func drawIconWand(p *ui.Painter, r ui.Rect, col ui.Color) {
	// Diagonal wand shaft from bottom-left toward top-right
	p.Line(r.X+r.W*0.18, r.Y+r.H*0.82, r.X+r.W*0.64, r.Y+r.H*0.36, 1.45, col)
	// Subtle collar accent near wand tip
	p.Line(r.X+r.W*0.49, r.Y+r.H*0.41, r.X+r.W*0.59, r.Y+r.H*0.51, 1.15, col)
	// Crisp 4-point star glint at upper-right tip
	sx, sy := r.X+r.W*0.76, r.Y+r.H*0.24
	arm := r.W * 0.16
	p.Line(sx, sy-arm, sx, sy+arm, 1.2, col)
	p.Line(sx-arm, sy, sx+arm, sy, 1.2, col)
	// Secondary micro-sparkle
	p.FillCircle(r.X+r.W*0.34, r.Y+r.H*0.26, 0.95, col)
	p.FillCircle(r.X+r.W*0.78, r.Y+r.H*0.62, 0.95, col)
}

func drawIconCopy(p *ui.Painter, r ui.Rect, col ui.Color) {
	p.Stroke(ui.Rect{X: r.X + r.W*0.32, Y: r.Y + r.H*0.32, W: r.W * 0.54, H: r.H * 0.54}, col, 1.6, 1.2)
	p.StrokePolyline([][2]float32{
		{r.X + r.W*0.22, r.Y + r.H*0.66},
		{r.X + r.W*0.16, r.Y + r.H*0.66},
		{r.X + r.W*0.16, r.Y + r.H*0.16},
		{r.X + r.W*0.66, r.Y + r.H*0.16},
		{r.X + r.W*0.66, r.Y + r.H*0.22},
	}, 1.2, col)
}

func drawIconCheck(p *ui.Painter, r ui.Rect, col ui.Color) {
	p.StrokePolyline([][2]float32{
		{r.X + r.W*0.20, r.Y + r.H*0.54},
		{r.X + r.W*0.42, r.Y + r.H*0.76},
		{r.X + r.W*0.82, r.Y + r.H*0.28},
	}, 1.45, col)
}

func drawIconGear(p *ui.Painter, r ui.Rect, col ui.Color) {
	cx, cy := r.X+r.W/2, r.Y+r.H/2
	rad := r.W * 0.25
	ring := make([][2]float32, 0, 17)
	for i := 0; i <= 16; i++ {
		ang := float64(i) * 2.0 * math.Pi / 16.0
		ring = append(ring, [2]float32{cx + float32(math.Cos(ang))*rad, cy + float32(math.Sin(ang))*rad})
	}
	p.StrokePolyline(ring, 1.35, col)
	for i := 0; i < 6; i++ {
		ang := float64(i) * math.Pi / 3.0
		x1 := cx + float32(math.Cos(ang))*r.W*0.32
		y1 := cy + float32(math.Sin(ang))*r.H*0.32
		x2 := cx + float32(math.Cos(ang))*r.W*0.46
		y2 := cy + float32(math.Sin(ang))*r.H*0.46
		p.StrokePolyline([][2]float32{{x1, y1}, {x2, y2}}, 1.45, col)
	}
}

func drawIconPaperclip(p *ui.Painter, r ui.Rect, col ui.Color) {
	p.StrokePolyline([][2]float32{
		{r.X + r.W*0.72, r.Y + r.H*0.34},
		{r.X + r.W*0.38, r.Y + r.H*0.68},
		{r.X + r.W*0.24, r.Y + r.H*0.54},
		{r.X + r.W*0.60, r.Y + r.H*0.18},
		{r.X + r.W*0.78, r.Y + r.H*0.36},
		{r.X + r.W*0.36, r.Y + r.H*0.78},
		{r.X + r.W*0.22, r.Y + r.H*0.64},
	}, 1.35, col)
}

func drawIconCloseSmall(p *ui.Painter, r ui.Rect, col ui.Color) {
	pad := r.W * 0.24
	p.StrokePolyline([][2]float32{{r.X + pad, r.Y + pad}, {r.X + r.W - pad, r.Y + r.H - pad}}, 1.3, col)
	p.StrokePolyline([][2]float32{{r.X + r.W - pad, r.Y + pad}, {r.X + pad, r.Y + r.H - pad}}, 1.3, col)
}

func drawIconArrowLeft(p *ui.Painter, r ui.Rect, col ui.Color) {
	cy := r.Y + r.H*0.50
	p.StrokePolyline([][2]float32{{r.X + r.W*0.22, cy}, {r.X + r.W*0.80, cy}}, 1.4, col)
	p.StrokePolyline([][2]float32{
		{r.X + r.W*0.46, r.Y + r.H*0.24},
		{r.X + r.W*0.20, cy},
		{r.X + r.W*0.46, r.Y + r.H*0.76},
	}, 1.4, col)
}

func drawIconFile(p *ui.Painter, r ui.Rect, col ui.Color) {
	p.StrokePolyline([][2]float32{
		{r.X + r.W*0.24, r.Y + r.H*0.16},
		{r.X + r.W*0.58, r.Y + r.H*0.16},
		{r.X + r.W*0.78, r.Y + r.H*0.36},
		{r.X + r.W*0.78, r.Y + r.H*0.84},
		{r.X + r.W*0.24, r.Y + r.H*0.84},
		{r.X + r.W*0.24, r.Y + r.H*0.16},
	}, 1.25, col)
}
