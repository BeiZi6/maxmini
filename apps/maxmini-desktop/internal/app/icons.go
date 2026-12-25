package app

import "github.com/egoist/mygo/ui"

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
