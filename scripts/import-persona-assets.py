#!/usr/bin/env python3
"""Export Maxmini persona primary avatar (512x512 + density slices) and opaque AppIcon (1024x1024).

Source specification: archived 213,556 bytes (1166x1167) RGB portrait.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from PIL import Image


def center_crop_square(img: Image.Image) -> Image.Image:
    width, height = img.size
    side = min(width, height)
    left = (width - side) // 2
    top = (height - side) // 2
    return img.crop((left, top, left + side, top + side))


def ensure_rgb_opaque(img: Image.Image) -> Image.Image:
    if img.mode == "RGB":
        return img
    if img.mode in ("RGBA", "LA"):
        bg = Image.new("RGB", img.size, (15, 23, 42))
        alpha = img.split()[-1]
        bg.paste(img.convert("RGB"), mask=alpha)
        return bg
    return img.convert("RGB")


def export_assets(
    source_path: Path,
    repo_root: Path,
    custom_appicon: Path | None = None,
    include_desktop: bool = False,
) -> dict:
    if not source_path.is_file():
        raise FileNotFoundError(f"Source image not found: {source_path}")

    source_bytes = source_path.stat().st_size
    with Image.open(source_path) as raw_img:
        src_w, src_h = raw_img.size
        src_mode = raw_img.mode
        square = center_crop_square(raw_img.convert("RGB"))

    persona_dir = repo_root / "ios" / "Maxmini" / "Resources" / "Persona"
    appicon_set_dir = (
        repo_root / "ios" / "Maxmini" / "Resources" / "Assets.xcassets" / "AppIcon.appiconset"
    )
    avatar_set_dir = (
        repo_root / "ios" / "Maxmini" / "Resources" / "Assets.xcassets" / "PersonaPrimaryAvatar.imageset"
    )
    persona_dir.mkdir(parents=True, exist_ok=True)
    appicon_set_dir.mkdir(parents=True, exist_ok=True)
    avatar_set_dir.mkdir(parents=True, exist_ok=True)

    outputs: dict[str, dict] = {}

    # 1. Primary Avatar 512x512 + slices (@3x 360px, @2x 240px, bubble 108px)
    avatar_targets = [
        ("PersonaPrimaryAvatar", persona_dir / "PersonaPrimaryAvatar.png", 512),
        ("PersonaPrimaryAvatar@3x", persona_dir / "PersonaPrimaryAvatar@3x.png", 360),
        ("PersonaPrimaryAvatar@2x", persona_dir / "PersonaPrimaryAvatar@2x.png", 240),
        ("PersonaPrimaryAvatarBubble", persona_dir / "PersonaPrimaryAvatar-108.png", 108),
        ("AvatarSet3x", avatar_set_dir / "PersonaPrimaryAvatar@3x.png", 360),
        ("AvatarSet2x", avatar_set_dir / "PersonaPrimaryAvatar@2x.png", 240),
        ("AvatarSet1x", avatar_set_dir / "PersonaPrimaryAvatar@1x.png", 120),
    ]
    for label, out_path, dim in avatar_targets:
        resized = square.resize((dim, dim), Image.Resampling.LANCZOS)
        resized.save(out_path, format="PNG", optimize=True)
        with Image.open(out_path) as check:
            assert check.size == (dim, dim), f"{out_path} size mismatch: {check.size}"
            outputs[label] = {
                "path": str(out_path.relative_to(repo_root)).replace("\\", "/"),
                "width": check.size[0],
                "height": check.size[1],
                "mode": check.mode,
                "bytes": out_path.stat().st_size,
            }

    avatar_contents = {
        "images": [
            {"filename": "PersonaPrimaryAvatar@1x.png", "idiom": "universal", "scale": "1x"},
            {"filename": "PersonaPrimaryAvatar@2x.png", "idiom": "universal", "scale": "2x"},
            {"filename": "PersonaPrimaryAvatar@3x.png", "idiom": "universal", "scale": "3x"},
        ],
        "info": {"author": "xcode", "version": 1},
    }
    (avatar_set_dir / "Contents.json").write_text(
        json.dumps(avatar_contents, indent=2) + "\n", encoding="utf-8"
    )

    # 2. AppIcon 1024x1024 (strictly opaque RGB, zero alpha channel)
    if custom_appicon is not None:
        if not custom_appicon.is_file():
            raise FileNotFoundError(f"Custom AppIcon source not found: {custom_appicon}")
        with Image.open(custom_appicon) as icon_raw:
            icon_square = center_crop_square(ensure_rgb_opaque(icon_raw))
    else:
        icon_square = ensure_rgb_opaque(square)

    appicon_1024 = icon_square.resize((1024, 1024), Image.Resampling.LANCZOS)
    assert appicon_1024.mode == "RGB", f"AppIcon must be opaque RGB, got {appicon_1024.mode}"

    appicon_paths = [
        ("AppIconRoot", repo_root / "ios" / "Maxmini" / "Resources" / "AppIcon-1024.png"),
        ("AppIconAssetCatalog", appicon_set_dir / "AppIcon-1024.png"),
    ]
    for label, out_path in appicon_paths:
        appicon_1024.save(out_path, format="PNG", optimize=True)
        with Image.open(out_path) as check:
            assert check.size == (1024, 1024), f"{out_path} size mismatch: {check.size}"
            assert check.mode == "RGB", f"{out_path} must have no alpha channel, got {check.mode}"
            outputs[label] = {
                "path": str(out_path.relative_to(repo_root)).replace("\\", "/"),
                "width": check.size[0],
                "height": check.size[1],
                "mode": check.mode,
                "hasAlpha": "A" in check.getbands(),
                "bytes": out_path.stat().st_size,
            }

    appicon_contents = {
        "images": [
            {
                "filename": "AppIcon-1024.png",
                "idiom": "universal",
                "platform": "ios",
                "size": "1024x1024",
            }
        ],
        "info": {"author": "xcode", "version": 1},
    }
    (appicon_set_dir / "Contents.json").write_text(
        json.dumps(appicon_contents, indent=2) + "\n", encoding="utf-8"
    )

    assets_root_contents = {"info": {"author": "xcode", "version": 1}}
    (repo_root / "ios" / "Maxmini" / "Resources" / "Assets.xcassets" / "Contents.json").write_text(
        json.dumps(assets_root_contents, indent=2) + "\n", encoding="utf-8"
    )

    if include_desktop:
        desktop_res_dir = repo_root / "apps" / "maxmini-desktop" / "resources"
        desktop_res_dir.mkdir(parents=True, exist_ok=True)

        # 1024x1024 desktop main icon (RGBA PNG for mygo winres .ico compilation)
        desktop_icon_path = desktop_res_dir / "icon.png"
        appicon_1024.convert("RGBA").save(desktop_icon_path, format="PNG", optimize=True)
        outputs["DesktopIcon"] = {
            "path": str(desktop_icon_path.relative_to(repo_root)).replace("\\", "/"),
            "width": 1024,
            "height": 1024,
            "bytes": desktop_icon_path.stat().st_size,
        }

        # 128x128 in-app avatar
        avatar_128_path = desktop_res_dir / "avatar-128.png"
        square.resize((128, 128), Image.Resampling.LANCZOS).convert("RGBA").save(
            avatar_128_path, format="PNG", optimize=True
        )
        outputs["DesktopAvatar128"] = {
            "path": str(avatar_128_path.relative_to(repo_root)).replace("\\", "/"),
            "width": 128,
            "height": 128,
            "bytes": avatar_128_path.stat().st_size,
        }

        # 32x32 color tray icon
        tray_color_path = desktop_res_dir / "tray@2x.png"
        square.resize((32, 32), Image.Resampling.LANCZOS).convert("RGBA").save(
            tray_color_path, format="PNG", optimize=True
        )
        outputs["DesktopTrayColor"] = {
            "path": str(tray_color_path.relative_to(repo_root)).replace("\\", "/"),
            "width": 32,
            "height": 32,
            "bytes": tray_color_path.stat().st_size,
        }

        # 32x32 high-contrast monochrome template tray icon
        tray_tpl_path = desktop_res_dir / "trayTemplate@2x.png"
        gray = square.resize((32, 32), Image.Resampling.LANCZOS).convert("L")
        tpl = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
        px_in = gray.load()
        px_out = tpl.load()
        for y in range(32):
            for x in range(32):
                v = px_in[x, y]
                alpha = max(40, min(255, int(255 - abs(v - 180) * 0.6)))
                px_out[x, y] = (235, 244, 255, alpha)
        tpl.save(tray_tpl_path, format="PNG", optimize=True)
        outputs["DesktopTrayTemplate"] = {
            "path": str(tray_tpl_path.relative_to(repo_root)).replace("\\", "/"),
            "width": 32,
            "height": 32,
            "bytes": tray_tpl_path.stat().st_size,
        }

    return {
        "source": {
            "path": str(source_path),
            "bytes": source_bytes,
            "width": src_w,
            "height": src_h,
            "mode": src_mode,
        },
        "outputs": outputs,
    }


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Export Maxmini Persona Avatar and AppIcon assets.")
    parser.add_argument(
        "--source",
        type=Path,
        default=repo_root / "assets" / "persona-source" / "avatar-source.jpg",
        help="Path to primary portrait source image (default: assets/persona-source/avatar-source.jpg)",
    )
    parser.add_argument(
        "--custom-appicon",
        type=Path,
        default=None,
        help="Optional separate source image for 1024x1024 AppIcon",
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=repo_root,
        help="Repository root directory",
    )
    parser.add_argument(
        "--include-desktop",
        action="store_true",
        help="Also export Windows/macOS desktop icons and tray PNGs under apps/maxmini-desktop/resources/",
    )
    args = parser.parse_args()
    report = export_assets(args.source, args.repo_root, args.custom_appicon, include_desktop=args.include_desktop)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
