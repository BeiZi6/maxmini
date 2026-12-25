#!/usr/bin/env python3
"""Update sidestore/sidestore-source.json release metadata while preserving appPermissions."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tag", required=True, help="Release tag such as v0.1.0")
    parser.add_argument("--ipa-size", required=True, type=int, help="IPA size in bytes")
    parser.add_argument("--repo", required=True, help="GitHub owner/repo")
    parser.add_argument(
        "--source-json",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "sidestore" / "sidestore-source.json",
    )
    args = parser.parse_args()

    data = json.loads(args.source_json.read_text(encoding="utf-8"))
    version = args.tag.lstrip("v")
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    data["sourceURL"] = (
        f"https://github.com/{args.repo}/releases/latest/download/sidestore-source.json"
    )
    app = data["apps"][0]
    app["iconURL"] = (
        f"https://raw.githubusercontent.com/{args.repo}/main/ios/Maxmini/Resources/AppIcon-1024.png"
    )
    new_entry = {
        "version": version,
        "date": now_iso,
        "localizedDescription": f"Maxmini {args.tag} SideStore release (1-App-ID free personal Apple ID edition).",
        "downloadURL": f"https://github.com/{args.repo}/releases/download/{args.tag}/Maxmini-SideStore.ipa",
        "size": args.ipa_size,
        "minOSVersion": "26.0",
    }
    existing = [v for v in app.get("versions", []) if v.get("version") != version]
    app["versions"] = [new_entry, *existing]

    # Preserve appPermissions ({ entitlements, privacy }) verified on real SideStore devices
    assert "appPermissions" in app and "privacy" in app["appPermissions"], (
        "appPermissions.privacy must be preserved in sidestore-source.json"
    )

    args.source_json.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"Updated {args.source_json} for {args.tag} ({args.ipa_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
