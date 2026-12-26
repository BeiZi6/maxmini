#!/usr/bin/env python3
"""
Generate Sunny V3 grayscale/monochrome avatar icon assets from the primary silver-hair portrait.

Reproducibly converts assets/persona-source/avatar-source.jpg into:
  - assets/sunny-icon-grayscale/template/     (SwiftUI .renderingMode(.template) RGBA PNGs, dark & light polarity)
  - assets/sunny-icon-grayscale/dark/         (Dark-theme high-contrast monochrome grayscale icons, active & inactive)
  - assets/sunny-icon-grayscale/light/        (Light-theme high-contrast monochrome grayscale icons, active & inactive)
  - assets/sunny-icon-grayscale/xcassets/     (Ready-to-use SunnyTabIcon.imageset & SunnyIslandIcon.imageset)
  - apps/maxmini-desktop/resources/           (Desktop navigation & tray monochrome icons)
  - .desktop-ui-shots-v3/sunny-grayscale-avatar-icon-check.png (Multi-size dark/light visual QA sheet)
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Tuple

from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageOps

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = REPO_ROOT / "assets" / "persona-source" / "avatar-source.jpg"
DEFAULT_OUT_DIR = REPO_ROOT / "assets" / "sunny-icon-grayscale"
DEFAULT_DESKTOP_RES = REPO_ROOT / "apps" / "maxmini-desktop" / "resources"
DEFAULT_PREVIEW_PNG = REPO_ROOT / ".desktop-ui-shots-v3" / "sunny-grayscale-avatar-icon-check.png"

# Golden facial crop on 1166x1167 portrait: tightens on piercing eyes, sweeping bangs & jawline so 15pt-18pt stays crisp
CROP_X0 = 0.24
CROP_Y0 = 0.135
CROP_SIZE = 0.65

SIZES_PT = [15, 18, 24, 64]
SCALES = [1, 2, 3]

# Alma Graphite Palette colors
DARK_BG = (26, 26, 30)          # #1A1A1E
DARK_SURFACE = (35, 35, 39)     # #232327
DARK_WELL = (18, 18, 22)        # #121216
DARK_ACTIVE = (228, 228, 234)   # #E4E4EA
DARK_INACTIVE = (140, 140, 150) # #8C8C96
DARK_BORDER = (51, 51, 57)      # #333339

LIGHT_BG = (247, 247, 249)      # #F7F7F9
LIGHT_SURFACE = (255, 255, 255) # #FFFFFF
LIGHT_WELL = (238, 238, 242)    # #EEEEF2
LIGHT_ACTIVE = (26, 26, 30)     # #1A1A1E
LIGHT_INACTIVE = (108, 108, 118)# #6C6C76
LIGHT_BORDER = (227, 227, 232)  # #E3E3E8


def blue_aware_grayscale(rgb: Image.Image) -> Image.Image:
    """Convert RGB portrait to grayscale while darkening sapphire-blue eyes for crisp monochrome contrast."""
    r, g, b = rgb.convert("RGB").split()
    r_px = r.load()
    g_px = g.load()
    b_px = b.load()
    w, h = rgb.size
    out = Image.new("L", (w, h))
    out_px = out.load()
    for y in range(h):
        for x in range(w):
            rv, gv, bv = r_px[x, y], g_px[x, y], b_px[x, y]
            # Base warm-weighted luma so blue irises read distinctly darker than silver hair
            lum = 0.56 * rv + 0.36 * gv + 0.08 * bv
            # Extra blue-saturation boost: where blue strongly dominates red (the irises), deepen tone
            blue_excess = max(0.0, bv - rv)
            lum -= blue_excess * 0.48
            out_px[x, y] = max(0, min(255, int(round(lum))))
    return out


def golden_face_crop(img: Image.Image) -> Image.Image:
    w, h = img.size
    side = int(round(min(w, h) * CROP_SIZE))
    x0 = int(round(w * CROP_X0))
    y0 = int(round(h * CROP_Y0))
    x1 = min(w, x0 + side)
    y1 = min(h, y0 + side)
    x0 = max(0, x1 - side)
    y0 = max(0, y1 - side)
    return img.crop((x0, y0, x1, y1))


def make_circle_mask(size: int, inset_px: float = 0.0, aa: int = 4) -> Image.Image:
    hi = size * aa
    m = Image.new("L", (hi, hi), 0)
    d = ImageDraw.Draw(m)
    pad = inset_px * aa
    d.ellipse((pad, pad, hi - 1 - pad, hi - 1 - pad), fill=255)
    return m.resize((size, size), Image.Resampling.LANCZOS)


def make_ring_alpha(size: int, stroke_px: float, inset_px: float = 0.5, aa: int = 4) -> Image.Image:
    hi = size * aa
    outer = Image.new("L", (hi, hi), 0)
    d = ImageDraw.Draw(outer)
    pad = inset_px * aa
    d.ellipse((pad, pad, hi - 1 - pad, hi - 1 - pad), fill=255)
    inner_pad = (inset_px + stroke_px) * aa
    if inner_pad < hi * 0.48:
        d.ellipse((inner_pad, inner_pad, hi - 1 - inner_pad, hi - 1 - inner_pad), fill=0)
    return outer.resize((size, size), Image.Resampling.LANCZOS)


def enhance_for_size(gray_hi: Image.Image, target_px: int, dark_polarity: bool) -> Image.Image:
    """Downsample and apply size-adaptive sharpening + edge/contrast enhancement so 15pt-24pt stays razor crisp."""
    # Pre-process on working 256px copy before final Lanczos downsample
    work = gray_hi.resize((256, 256), Image.Resampling.LANCZOS)
    # Local contrast enhancement & line thickening for small sizes
    if target_px <= 36:
        # MinFilter slightly thickens fine dark ink lines (eyelashes, jaw, bangs) before downsampling
        thick = work.filter(ImageFilter.MinFilter(3))
        work = Image.blend(work, thick, 0.38 if target_px <= 24 else 0.25)
    elif target_px <= 56:
        thick = work.filter(ImageFilter.MinFilter(3))
        work = Image.blend(work, thick, 0.16)

    # Stretch contrast cleanly with controlled clip
    work = ImageOps.autocontrast(work, cutoff=(1.5, 1.0))
    work = work.filter(ImageFilter.UnsharpMask(radius=1.8, percent=175 if target_px <= 36 else 135, threshold=2))

    # Downsample to target_px
    small = work.resize((target_px, target_px), Image.Resampling.LANCZOS)
    # Final crisp pass at target resolution
    small = small.filter(ImageFilter.UnsharpMask(
        radius=0.8 if target_px <= 24 else 1.1,
        percent=130 if target_px <= 24 else 95,
        threshold=2,
    ))
    return small


def build_template_alpha(gray_hi: Image.Image, target_px: int, polarity: str) -> Image.Image:
    """
    Build a monochrome RGBA template PNG (RGB=0,0,0, Alpha=monochrome intensity).
    polarity:
      - 'dark':  Positive-luminance silhouette inside crisp circular emblem so tinting with
                 light icon color (#E4E4EA / #8C8C96) on dark bg keeps hair/face luminous
                 and eyes/eyelashes/bangs/collar crisp dark cutouts!
      - 'light': Ink-density portrait inside crisp circular rim so tinting with dark icon color
                 (#1A1A1E / #6C6C76) on light bg keeps hair/face light & eyes/lines dark ink!
    """
    small = enhance_for_size(gray_hi, target_px, dark_polarity=(polarity == "dark"))
    px = small.load()
    alpha = Image.new("L", (target_px, target_px), 0)
    a_px = alpha.load()

    if polarity == "dark":
        # Bright hair/face -> luminous monochrome alpha; dark eyes/eyelashes/bangs/chin -> crisp dark cutouts
        # Optical weight capped at 0.90 so visual density balances adjacent thin-stroke SF Symbols
        for y in range(target_px):
            for x in range(target_px):
                v = px[x, y] / 255.0
                t = max(0.0, min(1.0, (v - 0.22) / 0.68))
                t = t * t * (3.0 - 2.0 * t)
                a_px[x, y] = int(round(t * 232.0))
        inset = 0.5 if target_px >= 24 else 0.25
        circle = make_circle_mask(target_px, inset_px=inset)
        alpha = ImageChops.multiply(alpha, circle)
        ring_w = max(0.85, target_px * 0.048)
        ring = make_ring_alpha(target_px, stroke_px=ring_w, inset_px=inset)
        ring_soft = ring.point(lambda v: int(v * 0.78))
        alpha = ImageChops.lighter(alpha, ring_soft)
    else:
        # Light theme: dark ink/eyes/eyelashes/bangs/chin -> crisp dark alpha; white hair/face -> clean light ground
        for y in range(target_px):
            for x in range(target_px):
                v = px[x, y] / 255.0
                t = max(0.0, min(1.0, (0.90 - v) / 0.74))
                gamma = 0.76 if target_px <= 30 else 0.86
                t = math.pow(t, gamma)
                a_px[x, y] = int(round(t * 242.0))
        inset = 0.5 if target_px >= 24 else 0.25
        circle = make_circle_mask(target_px, inset_px=inset)
        alpha = ImageChops.multiply(alpha, circle)
        ring_w = max(0.85, target_px * 0.048)
        ring = make_ring_alpha(target_px, stroke_px=ring_w, inset_px=inset)
        ring_soft = ring.point(lambda v: int(v * 0.78))
        alpha = ImageChops.lighter(alpha, ring_soft)

    # Standard Apple/template PNG: RGB=(0,0,0), Alpha=alpha
    zero = Image.new("L", (target_px, target_px), 0)
    return Image.merge("RGBA", (zero, zero, zero, alpha))


def tint_template(template_rgba: Image.Image, color: Tuple[int, int, int]) -> Image.Image:
    """Tint a template RGBA PNG to exact monochrome foreground color (simulating SwiftUI .renderingMode(.template))."""
    _, _, _, a = template_rgba.split()
    r = Image.new("L", template_rgba.size, color[0])
    g = Image.new("L", template_rgba.size, color[1])
    b = Image.new("L", template_rgba.size, color[2])
    return Image.merge("RGBA", (r, g, b, a))


def build_direct_grayscale_badge(
    gray_hi: Image.Image,
    target_px: int,
    fg_color: Tuple[int, int, int],
    bg_color: Tuple[int, int, int],
    is_dark: bool,
) -> Image.Image:
    """
    Direct positive-tone monochrome grayscale circular portrait mapped strictly into
    [bg_color .. fg_color] grayscale ramp (0 saturation, 100% same tonal ladder as system icons).
    """
    small = enhance_for_size(gray_hi, target_px, dark_polarity=is_dark)
    px = small.load()
    out = Image.new("RGBA", (target_px, target_px), (0, 0, 0, 0))
    o_px = out.load()

    # Low tone & high tone strictly derived from the theme's neutral icon ramp
    if is_dark:
        lo = bg_color
        hi = fg_color
    else:
        lo = fg_color
        hi = bg_color

    for y in range(target_px):
        for x in range(target_px):
            v = px[x, y] / 255.0
            # Contrast stretch preserving eyes & bangs
            t = max(0.0, min(1.0, (v - 0.12) / 0.82))
            t = t * t * (3.0 - 2.0 * t)
            r = int(round(lo[0] + (hi[0] - lo[0]) * t))
            g = int(round(lo[1] + (hi[1] - lo[1]) * t))
            b = int(round(lo[2] + (hi[2] - lo[2]) * t))
            o_px[x, y] = (r, g, b, 255)

    inset = 0.5 if target_px >= 24 else 0.25
    circle = make_circle_mask(target_px, inset_px=inset)
    out.putalpha(circle)

    # Crisp subtle rim matching system icon stroke color
    ring_w = max(1.0, target_px * 0.055)
    ring = make_ring_alpha(target_px, stroke_px=ring_w, inset_px=inset)
    ring_alpha = ring.point(lambda v: int(v * (0.78 if not is_dark else 0.65)))
    rim_layer = Image.merge(
        "RGBA",
        (
            Image.new("L", (target_px, target_px), fg_color[0]),
            Image.new("L", (target_px, target_px), fg_color[1]),
            Image.new("L", (target_px, target_px), fg_color[2]),
            ring_alpha,
        ),
    )
    return Image.alpha_composite(out, rim_layer)


# --- Simple SF-Symbol-like neighbor icons for realistic side-by-side QA sheet ---
def draw_neighbor_icon(draw: ImageDraw.ImageDraw, kind: str, x: int, y: int, s: int, col: Tuple[int, int, int]) -> None:
    w = max(1, int(round(s * 0.085)))
    if kind == "workbench":
        # 4 rounded squares grid
        g = max(2, int(round(s * 0.14)))
        cell = (s - g * 3) // 2
        for r in range(2):
            for c in range(2):
                bx = x + g + c * (cell + g)
                by = y + g + r * (cell + g)
                draw.rounded_rectangle((bx, by, bx + cell, by + cell), radius=max(1, cell // 4), outline=col, width=w)
    elif kind == "desktop":
        pad = max(1, int(round(s * 0.12)))
        draw.rounded_rectangle((x + pad, y + pad, x + s - pad, y + int(s * 0.72)), radius=max(2, s // 8), outline=col, width=w)
        cx = x + s // 2
        draw.line((cx, y + int(s * 0.72), cx, y + int(s * 0.88)), fill=col, width=w)
        draw.line((x + int(s * 0.30), y + int(s * 0.88), x + int(s * 0.70), y + int(s * 0.88)), fill=col, width=w)
    elif kind == "settings":
        # Sliders icon
        for idx, frac in enumerate((0.24, 0.50, 0.76)):
            ly = y + int(round(s * frac))
            draw.line((x + int(s * 0.12), ly, x + int(s * 0.88), ly), fill=col, width=w)
            kx = x + int(round(s * (0.35 if idx == 0 else (0.68 if idx == 1 else 0.44))))
            kr = max(1, int(round(s * 0.10)))
            draw.ellipse((kx - kr, ly - kr, kx + kr, ly + kr), fill=col)
    elif kind == "pairing":
        pad = max(1, int(round(s * 0.12)))
        b = max(3, int(round(s * 0.28)))
        draw.rectangle((x + pad, y + pad, x + pad + b, y + pad + b), outline=col, width=w)
        draw.rectangle((x + s - pad - b, y + pad, x + s - pad, y + pad + b), outline=col, width=w)
        draw.rectangle((x + pad, y + s - pad - b, x + pad + b, y + s - pad), outline=col, width=w)
        draw.rectangle((x + s - pad - b, y + s - pad - b, x + s - pad - b // 2, y + s - pad - b // 2), fill=col)
        draw.rectangle((x + s - pad - b // 2, y + s - pad - b // 2, x + s - pad, y + s - pad), fill=col)


def load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for candidate in [
        "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arial.ttf",
    ]:
        if Path(candidate).exists():
            try:
                return ImageFont.truetype(candidate, size=size)
            except Exception:
                pass
    return ImageFont.load_default()


def render_qa_sheet(src_rgb: Image.Image, gray_crop: Image.Image, out_path: Path) -> None:
    """Render an exhaustive side-by-side QA inspection PNG comparing original vs grayscale outputs on dark & light."""
    W, H = 1480, 1020
    canvas = Image.new("RGB", (W, H), (20, 20, 24))
    draw = ImageDraw.Draw(canvas)
    f_title = load_font(22)
    f_sub = load_font(14)
    f_sm = load_font(12)
    f_xs = load_font(11)

    draw.text((28, 18), "Sunny V3 Grayscale Avatar Icon QA — Source vs Alpha Template vs Direct Grayscale (Dark & Light)", fill=(232, 232, 238), font=f_title)
    draw.text((28, 48), "Zero color retained · Matched to Alma Graphite monochrome icon ramp · Verified at 64pt / 24pt iOS Dock / 18pt Dynamic Island / 15pt Windows TopBar", fill=(148, 148, 160), font=f_sub)

    # Top strip: Source -> Crop -> Blue-Aware Grayscale
    top_y = 84
    draw.rounded_rectangle((28, top_y, W - 28, top_y + 158), radius=14, fill=(28, 28, 33), outline=DARK_BORDER, width=1)
    src_thumb = src_rgb.resize((120, 120), Image.Resampling.LANCZOS)
    crop_thumb = golden_face_crop(src_rgb).resize((120, 120), Image.Resampling.LANCZOS)
    gray_thumb = gray_crop.resize((120, 120), Image.Resampling.LANCZOS).convert("RGB")
    t_dark_120 = tint_template(build_template_alpha(gray_crop, 120, "dark"), DARK_ACTIVE)
    t_light_120 = tint_template(build_template_alpha(gray_crop, 120, "light"), LIGHT_ACTIVE)
    d_dark_120 = build_direct_grayscale_badge(gray_crop, 120, DARK_ACTIVE, DARK_BG, True)
    d_light_120 = build_direct_grayscale_badge(gray_crop, 120, LIGHT_ACTIVE, LIGHT_BG, False)

    cards = [
        ("1. Original Source", src_thumb, (35, 35, 39)),
        ("2. Golden Face Crop", crop_thumb, (35, 35, 39)),
        ("3. Blue-Aware Grayscale", gray_thumb, (35, 35, 39)),
        ("4. Template (Dark Tint)", t_dark_120, DARK_BG),
        ("5. Template (Light Tint)", t_light_120, LIGHT_BG),
        ("6. Direct Gray (Dark)", d_dark_120, DARK_BG),
        ("7. Direct Gray (Light)", d_light_120, LIGHT_BG),
    ]
    for idx, (label, im, bg) in enumerate(cards):
        cx = 52 + idx * 198
        cy = top_y + 12
        draw.rounded_rectangle((cx - 4, cy - 4, cx + 124, cy + 124), radius=12, fill=bg, outline=DARK_BORDER, width=1)
        if im.mode == "RGBA":
            tile = Image.new("RGBA", (120, 120), bg + (255,))
            tile = Image.alpha_composite(tile, im)
            canvas.paste(tile.convert("RGB"), (cx, cy))
        else:
            canvas.paste(im, (cx, cy))
        draw.text((cx, cy + 128), label, fill=(195, 195, 206), font=f_xs)

    # Split panels: Left = DARK THEME, Right = LIGHT THEME
    panels = [
        ("DARK THEME (#1A1A1E · Active #E4E4EA / Inactive #8C8C96)", 28, DARK_BG, DARK_SURFACE, DARK_WELL, DARK_ACTIVE, DARK_INACTIVE, DARK_BORDER, True),
        ("LIGHT THEME (#F7F7F9 · Active #1A1A1E / Inactive #6C6C76)", 752, LIGHT_BG, LIGHT_SURFACE, LIGHT_WELL, LIGHT_ACTIVE, LIGHT_INACTIVE, LIGHT_BORDER, False),
    ]

    for title, px0, bg, surf, well, fg_act, fg_inact, border, is_dark in panels:
        py0, pw, ph = 262, 700, 730
        draw.rounded_rectangle((px0, py0, px0 + pw, py0 + ph), radius=16, fill=bg, outline=border, width=1)
        draw.text((px0 + 22, py0 + 18), title, fill=fg_act, font=f_sub)

        polarity = "dark" if is_dark else "light"

        # Section A: Size Ladder (64pt, 24pt, 18pt, 15pt) — Template Active, Template Inactive, Direct Grayscale Active
        sec_y = py0 + 54
        draw.text((px0 + 22, sec_y), "A. Multi-Resolution Clarity Check (Rendered @2x crispness + 1:1 native pixel preview)", fill=fg_inact, font=f_sm)

        row_defs = [
            ("Template · Active", lambda sz: tint_template(build_template_alpha(gray_crop, sz, polarity), fg_act)),
            ("Template · Inactive", lambda sz: tint_template(build_template_alpha(gray_crop, sz, polarity), fg_inact)),
            ("Direct Gray · Active", lambda sz: build_direct_grayscale_badge(gray_crop, sz, fg_act, bg, is_dark)),
        ]
        for r_idx, (r_label, maker) in enumerate(row_defs):
            ry = sec_y + 28 + r_idx * 94
            draw.rounded_rectangle((px0 + 20, ry, px0 + pw - 20, ry + 84), radius=12, fill=surf, outline=border, width=1)
            draw.text((px0 + 34, ry + 34), r_label, fill=fg_inact, font=f_sm)
            col_x = px0 + 185
            for pt in (64, 24, 18, 15):
                # Render 1:1 native pixel size AND 2x zoomed preview for small sizes
                im_1x = maker(pt)
                tile = Image.new("RGBA", (pt, pt), surf + (255,))
                tile = Image.alpha_composite(tile, im_1x).convert("RGB")
                iy = ry + (84 - pt) // 2 - 4
                canvas.paste(tile, (col_x, iy))
                if pt <= 24:
                    im_2x = maker(pt * 2)
                    tile2 = Image.new("RGBA", (pt * 2, pt * 2), surf + (255,))
                    tile2 = Image.alpha_composite(tile2, im_2x).convert("RGB")
                    iy2 = ry + (84 - pt * 2) // 2 - 4
                    canvas.paste(tile2, (col_x + pt + 10, iy2))
                    draw.text((col_x, ry + 66), f"{pt}px / @2x", fill=fg_inact, font=f_xs)
                    col_x += pt * 3 + 38
                else:
                    draw.text((col_x + 12, ry + 68), "64px", fill=fg_inact, font=f_xs)
                    col_x += pt + 36

        # Section B: Real Context — iOS 26 TabBar (24pt @2x = 48px shown at crisp Retina scale)
        b_y = sec_y + 324
        draw.text((px0 + 22, b_y), "B. iOS TabBar Context (24pt @2x Retina — Active & Inactive beside system icons)", fill=fg_inact, font=f_sm)
        for state_idx, (st_label, is_act) in enumerate([("Sunny Selected", True), ("Sunny Unselected", False)]):
            bar_y = b_y + 26 + state_idx * 74
            draw.rounded_rectangle((px0 + 20, bar_y, px0 + pw - 20, bar_y + 62), radius=31, fill=surf, outline=border, width=1)
            draw.text((px0 + 40, bar_y + 23), st_label, fill=fg_inact, font=f_xs)
            s_col = fg_act if is_act else fg_inact
            n_col = fg_inact if is_act else fg_act
            # 4 tabs
            ic_sz = 36  # 24pt at 1.5x visual zoom for crisp inspection
            base_tx = px0 + 200
            # Tab 1: Sunny (Template)
            sunny_im = tint_template(build_template_alpha(gray_crop, ic_sz, polarity), s_col)
            tile = Image.new("RGBA", (ic_sz, ic_sz), surf + (255,))
            canvas.paste(Image.alpha_composite(tile, sunny_im).convert("RGB"), (base_tx, bar_y + 13))
            # Tab 2: Workbench
            draw_neighbor_icon(draw, "workbench", base_tx + 115, bar_y + 13, ic_sz, n_col)
            # Tab 3: Remote Desktop
            draw_neighbor_icon(draw, "desktop", base_tx + 230, bar_y + 13, ic_sz, fg_inact)
            # Tab 4: Settings
            draw_neighbor_icon(draw, "settings", base_tx + 345, bar_y + 13, ic_sz, fg_inact)

        # Section C: iOS 26 Dynamic Island Compact (18pt @2x = 36px on pure black island pill)
        c_y = b_y + 186
        draw.text((px0 + 22, c_y), "C. Dynamic Island Compact (18pt @2x — Always Pure Black Pill) & Control Center", fill=fg_inact, font=f_sm)
        # Dynamic Island pill
        di_x, di_y, di_w, di_h = px0 + 24, c_y + 28, 280, 56
        draw.rounded_rectangle((di_x, di_y, di_x + di_w, di_y + di_h), radius=28, fill=(0, 0, 0), outline=(42, 42, 48), width=1)
        di_icon = tint_template(build_template_alpha(gray_crop, 36, "dark"), DARK_ACTIVE)
        di_tile = Image.new("RGBA", (36, 36), (0, 0, 0, 255))
        canvas.paste(Image.alpha_composite(di_tile, di_icon).convert("RGB"), (di_x + 14, di_y + 10))
        # ThinkingOrbs right side (3 soft champagne-silver orbs)
        for o_i, (ox, oy, orad, ocol) in enumerate([(224, 24, 5, (216, 185, 142)), (238, 30, 4, (220, 230, 247)), (250, 24, 3, (159, 176, 204))]):
            draw.ellipse((di_x + ox - orad, di_y + oy - orad, di_x + ox + orad, di_y + oy + orad), fill=ocol)
        draw.text((di_x + 62, di_y + 20), "Sunny · 思考中", fill=(185, 185, 195), font=f_xs)

        # Control Center 24pt pill
        cc_x, cc_y = px0 + 340, c_y + 28
        draw.rounded_rectangle((cc_x, cc_y, cc_x + 150, cc_y + 56), radius=28, fill=surf, outline=border, width=1)
        cc_ic = tint_template(build_template_alpha(gray_crop, 32, polarity), fg_act)
        cc_tile = Image.new("RGBA", (32, 32), surf + (255,))
        canvas.paste(Image.alpha_composite(cc_tile, cc_ic).convert("RGB"), (cc_x + 14, cc_y + 12))
        draw.text((cc_x + 56, cc_y + 20), "唤醒 Sunny", fill=fg_act, font=f_xs)

        # Section D: Windows Desktop TopBar (15pt @1x & @2x segmented pill)
        d_y = c_y + 102
        draw.text((px0 + 22, d_y), "D. Windows Desktop TopBar (15px native + @2x HiDPI Segmented Pill)", fill=fg_inact, font=f_sm)
        pill_x, pill_y, pill_w, pill_h = px0 + 24, d_y + 28, 430, 42
        draw.rounded_rectangle((pill_x, pill_y, pill_x + pill_w, pill_y + pill_h), radius=10, fill=well, outline=border, width=1)
        # Active Sunny pill
        draw.rounded_rectangle((pill_x + 4, pill_y + 4, pill_x + 106, pill_y + pill_h - 4), radius=8, fill=surf, outline=border, width=1)
        nav_ic = tint_template(build_template_alpha(gray_crop, 16, polarity), fg_act)
        nav_tile = Image.new("RGBA", (16, 16), surf + (255,))
        canvas.paste(Image.alpha_composite(nav_tile, nav_ic).convert("RGB"), (pill_x + 14, pill_y + 13))
        draw.text((pill_x + 36, pill_y + 13), "Sunny", fill=fg_act, font=f_sm)
        # Neighbor tabs
        draw_neighbor_icon(draw, "pairing", pill_x + 124, pill_y + 13, 15, fg_inact)
        draw.text((pill_x + 146, pill_y + 13), "配对", fill=fg_inact, font=f_sm)
        draw_neighbor_icon(draw, "settings", pill_x + 216, pill_y + 13, 15, fg_inact)
        draw.text((pill_x + 238, pill_y + 13), "设置", fill=fg_inact, font=f_sm)
        draw_neighbor_icon(draw, "workbench", pill_x + 308, pill_y + 13, 15, fg_inact)
        draw.text((pill_x + 330, pill_y + 13), "更新", fill=fg_inact, font=f_sm)

        # HiDPI @2x comparison next to it
        hi_x = pill_x + pill_w + 20
        draw.rounded_rectangle((hi_x, pill_y, hi_x + 190, pill_y + pill_h), radius=10, fill=surf, outline=border, width=1)
        hi_ic = tint_template(build_template_alpha(gray_crop, 30, polarity), fg_act)
        hi_tile = Image.new("RGBA", (30, 30), surf + (255,))
        canvas.paste(Image.alpha_composite(hi_tile, hi_ic).convert("RGB"), (hi_x + 12, pill_y + 6))
        draw.text((hi_x + 50, pill_y + 13), "15pt @2x (30px)", fill=fg_inact, font=f_xs)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, format="PNG", optimize=True)


def export_all_assets(src_path: Path, out_dir: Path, desktop_res: Path, preview_png: Path) -> dict:
    with Image.open(src_path) as raw:
        src_rgb = raw.convert("RGB")

    cropped_rgb = golden_face_crop(src_rgb)
    gray_crop = blue_aware_grayscale(cropped_rgb)

    (out_dir / "template").mkdir(parents=True, exist_ok=True)
    (out_dir / "dark").mkdir(parents=True, exist_ok=True)
    (out_dir / "light").mkdir(parents=True, exist_ok=True)
    (out_dir / "desktop").mkdir(parents=True, exist_ok=True)

    exported = []

    for pt in SIZES_PT:
        for sc in SCALES:
            px = pt * sc
            # 1. Template assets (dark-polarity + light-polarity for dual-appearance template imagesets)
            t_dark = build_template_alpha(gray_crop, px, "dark")
            t_light = build_template_alpha(gray_crop, px, "light")
            p_td = out_dir / "template" / f"sunny-icon-template-dark-{pt}@{sc}x.png"
            p_tl = out_dir / "template" / f"sunny-icon-template-light-{pt}@{sc}x.png"
            t_dark.save(p_td, format="PNG", optimize=True)
            t_light.save(p_tl, format="PNG", optimize=True)
            exported.extend([str(p_td.relative_to(REPO_ROOT)), str(p_tl.relative_to(REPO_ROOT))])

            # 2. Pre-tinted Dark theme icons (active #E4E4EA, inactive #8C8C96) + Direct grayscale badge
            d_act = tint_template(t_dark, DARK_ACTIVE)
            d_inact = tint_template(t_dark, DARK_INACTIVE)
            d_badge = build_direct_grayscale_badge(gray_crop, px, DARK_ACTIVE, DARK_BG, True)
            p_da = out_dir / "dark" / f"sunny-icon-dark-active-{pt}@{sc}x.png"
            p_di = out_dir / "dark" / f"sunny-icon-dark-inactive-{pt}@{sc}x.png"
            p_db = out_dir / "dark" / f"sunny-icon-dark-badge-{pt}@{sc}x.png"
            d_act.save(p_da, format="PNG", optimize=True)
            d_inact.save(p_di, format="PNG", optimize=True)
            d_badge.save(p_db, format="PNG", optimize=True)

            # 3. Pre-tinted Light theme icons (active #1A1A1E, inactive #6C6C76) + Direct grayscale badge
            l_act = tint_template(t_light, LIGHT_ACTIVE)
            l_inact = tint_template(t_light, LIGHT_INACTIVE)
            l_badge = build_direct_grayscale_badge(gray_crop, px, LIGHT_ACTIVE, LIGHT_BG, False)
            p_la = out_dir / "light" / f"sunny-icon-light-active-{pt}@{sc}x.png"
            p_li = out_dir / "light" / f"sunny-icon-light-inactive-{pt}@{sc}x.png"
            p_lb = out_dir / "light" / f"sunny-icon-light-badge-{pt}@{sc}x.png"
            l_act.save(p_la, format="PNG", optimize=True)
            l_inact.save(p_li, format="PNG", optimize=True)
            l_badge.save(p_lb, format="PNG", optimize=True)

    # 4. Xcode-ready template imagesets (for Phase 2 iOS direct copy/reference)
    for set_name, pt in [("SunnyTabIcon.imageset", 24), ("SunnyIslandIcon.imageset", 18), ("SunnyControlIcon.imageset", 24)]:
        set_dir = out_dir / "xcassets" / set_name
        set_dir.mkdir(parents=True, exist_ok=True)
        images_meta = []
        for sc in SCALES:
            px = pt * sc
            light_fn = f"{set_name.split('.')[0]}-light@{sc}x.png"
            dark_fn = f"{set_name.split('.')[0]}-dark@{sc}x.png"
            build_template_alpha(gray_crop, px, "light").save(set_dir / light_fn, format="PNG", optimize=True)
            build_template_alpha(gray_crop, px, "dark").save(set_dir / dark_fn, format="PNG", optimize=True)
            images_meta.append({"filename": light_fn, "idiom": "universal", "scale": f"{sc}x"})
            images_meta.append({
                "appearances": [{"appearance": "luminosity", "value": "dark"}],
                "filename": dark_fn,
                "idiom": "universal",
                "scale": f"{sc}x",
            })
        contents = {
            "images": images_meta,
            "info": {"author": "xcode", "version": 1},
            "properties": {"template-rendering-intent": "template"},
        }
        (set_dir / "Contents.json").write_text(json.dumps(contents, indent=2) + "\n", encoding="utf-8")

    # 5. Windows Desktop resources (nav icons at crisp 64px/32px + tray@2x.png + trayTemplate@2x.png)
    desktop_nav_files = {
        "sunny-nav-dark-active.png": tint_template(build_template_alpha(gray_crop, 48, "dark"), DARK_ACTIVE),
        "sunny-nav-dark-inactive.png": tint_template(build_template_alpha(gray_crop, 48, "dark"), DARK_INACTIVE),
        "sunny-nav-light-active.png": tint_template(build_template_alpha(gray_crop, 48, "light"), LIGHT_ACTIVE),
        "sunny-nav-light-inactive.png": tint_template(build_template_alpha(gray_crop, 48, "light"), LIGHT_INACTIVE),
        "tray@2x.png": tint_template(build_template_alpha(gray_crop, 32, "dark"), DARK_ACTIVE),
        "trayTemplate@2x.png": build_template_alpha(gray_crop, 32, "light"),
    }
    desktop_res.mkdir(parents=True, exist_ok=True)
    for fn, im in desktop_nav_files.items():
        im.save(out_dir / "desktop" / fn, format="PNG", optimize=True)
        im.save(desktop_res / fn, format="PNG", optimize=True)

    # 6. Render QA inspection sheet
    render_qa_sheet(src_rgb, gray_crop, preview_png)

    manifest = {
        "source": str(src_path.relative_to(REPO_ROOT)).replace("\\", "/"),
        "crop": {"x0": CROP_X0, "y0": CROP_Y0, "size": CROP_SIZE},
        "luminance": "blue_aware_grayscale(0.56*R + 0.36*G + 0.08*B - 0.48*max(0, B-R))",
        "sizesPt": SIZES_PT,
        "scales": SCALES,
        "desktopResourcesUpdated": sorted(desktop_nav_files.keys()),
        "previewPng": str(preview_png.relative_to(REPO_ROOT)).replace("\\", "/"),
        "templateCount": len(exported),
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate Sunny V3 grayscale/monochrome avatar icons.")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--desktop-res", type=Path, default=DEFAULT_DESKTOP_RES)
    parser.add_argument("--preview", type=Path, default=DEFAULT_PREVIEW_PNG)
    args = parser.parse_args()
    manifest = export_all_assets(args.source, args.out, args.desktop_res, args.preview)
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
