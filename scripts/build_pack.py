#!/usr/bin/env python3
"""Validate CharacterPack directories and rebuild assets/packs/index.json.

Zero third-party dependencies (standard library only).
Usage:
    python scripts/build_pack.py --packs-dir assets/packs
    python scripts/build_pack.py --pack-dir assets/packs/maid-gothic --no-index
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

CORE_REQUIRED_PARTS = (
    "body_base",
    "eye_open",
    "mouth_smile",
)

OPTIONAL_PARTS = (
    "twintail_left",
    "twintail_right",
    "front_hair",
    "eye_half",
    "eye_wink",
    "eye_closed",
    "mouth_neutral",
    "mouth_happy",
    "mouth_surprised",
    "pupil_left",
    "pupil_right",
    "brow_left",
    "brow_right",
)


def validate_pack_dir(pack_dir: Path) -> tuple[dict, list[str], list[str]]:
    """Validate a single character pack folder.

    Returns:
        (manifest_dict, errors, warnings)
    """
    errors: list[str] = []
    warnings: list[str] = []
    manifest: dict = {}

    if not pack_dir.is_dir():
        return manifest, [f"Pack directory does not exist: {pack_dir}"], warnings

    pack_json = pack_dir / "pack.json"
    if not pack_json.is_file():
        errors.append(f"Missing required pack.json in {pack_dir}")
    else:
        try:
            manifest = json.loads(pack_json.read_text(encoding="utf-8"))
            if not isinstance(manifest, dict):
                errors.append("pack.json root must be a JSON object")
                manifest = {}
        except json.JSONDecodeError as exc:
            errors.append(f"Invalid JSON in pack.json: {exc}")

    rig_rel = manifest.get("rig", "rig.json") if isinstance(manifest, dict) else "rig.json"
    rig_json = pack_dir / rig_rel
    if not rig_json.is_file():
        errors.append(f"Missing required rig file: {rig_rel}")
    else:
        try:
            rig_data = json.loads(rig_json.read_text(encoding="utf-8"))
            if not isinstance(rig_data, dict):
                errors.append(f"{rig_rel} root must be a JSON object")
        except json.JSONDecodeError as exc:
            errors.append(f"Invalid JSON in {rig_rel}: {exc}")

    parts_base = manifest.get("partsBasePath", "parts")
    parts_dir = pack_dir / parts_base if parts_base else pack_dir

    for part in CORE_REQUIRED_PARTS:
        if not (parts_dir / f"{part}.png").is_file():
            errors.append(f"Missing core part image: {parts_base}/{part}.png")

    for part in OPTIONAL_PARTS:
        if not (parts_dir / f"{part}.png").is_file():
            warnings.append(f"Optional part omitted: {parts_base}/{part}.png")

    for voice in manifest.get("voices", []) if isinstance(manifest.get("voices"), list) else []:
        if isinstance(voice, dict) and voice.get("file"):
            if not (pack_dir / voice["file"]).is_file():
                warnings.append(f"Voice audio file missing (will fall back to TTS): {voice['file']}")

    world360 = manifest.get("world360")
    if isinstance(world360, dict) and world360.get("panorama"):
        pano_rel = str(world360["panorama"])
        if not pano_rel.startswith(("http://", "https://", "data:", "blob:")):
            if not (pack_dir / pano_rel).is_file():
                warnings.append(f"world360 panorama missing (will fall back to preset): {pano_rel}")

    return manifest, errors, warnings


def rebuild_packs_index(packs_dir: Path, default_pack_id: str | None = None) -> tuple[dict, list[str]]:
    """Scan all subdirectories under packs_dir, validate each, and write index.json."""
    entries: list[dict] = []
    all_errors: list[str] = []

    for child in sorted(packs_dir.iterdir()):
        if not child.is_dir() or child.name.startswith("."):
            continue
        manifest, errors, _warnings = validate_pack_dir(child)
        if errors:
            all_errors.extend(f"[{child.name}] {err}" for err in errors)
            continue
        pack_id = str(manifest.get("id") or child.name)
        pack_name = str(manifest.get("name") or pack_id)
        entries.append(
            {
                "id": pack_id,
                "name": pack_name,
                "path": f"./assets/packs/{child.name}/pack.json",
            }
        )

    if not entries:
        all_errors.append(f"No valid character packs found under {packs_dir}")
        return {}, all_errors

    chosen_default = default_pack_id
    if not chosen_default or not any(e["id"] == chosen_default for e in entries):
        chosen_default = "maid-gothic" if any(e["id"] == "maid-gothic" for e in entries) else entries[0]["id"]

    index_payload = {
        "defaultPackId": chosen_default,
        "packs": entries,
    }
    index_path = packs_dir / "index.json"
    index_path.write_text(json.dumps(index_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return index_payload, all_errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate Live2D character packs and rebuild index.json.")
    parser.add_argument("--packs-dir", type=Path, default=Path("assets/packs"), help="Root directory containing packs")
    parser.add_argument("--pack-dir", type=Path, default=None, help="Validate a single pack directory")
    parser.add_argument("--default-pack", type=str, default=None, help="Override defaultPackId in index.json")
    parser.add_argument("--no-index", action="store_true", help="Validate only without writing index.json")
    args = parser.parse_args(argv)

    if args.pack_dir is not None:
        manifest, errors, warnings = validate_pack_dir(args.pack_dir)
        for w in warnings:
            print(f"[WARN] {w}")
        if errors:
            for e in errors:
                print(f"[ERROR] {e}", file=sys.stderr)
            return 1
        print(f"[OK] Validated pack '{manifest.get('id', args.pack_dir.name)}' ({args.pack_dir})")
        return 0

    if args.no_index:
        had_err = False
        for child in sorted(args.packs_dir.iterdir()):
            if not child.is_dir() or child.name.startswith("."):
                continue
            manifest, errors, warnings = validate_pack_dir(child)
            for w in warnings:
                print(f"[WARN] [{child.name}] {w}")
            if errors:
                had_err = True
                for e in errors:
                    print(f"[ERROR] [{child.name}] {e}", file=sys.stderr)
            else:
                print(f"[OK] [{child.name}] {manifest.get('name', child.name)}")
        return 1 if had_err else 0

    payload, errors = rebuild_packs_index(args.packs_dir, default_pack_id=args.default_pack)
    if errors:
        for e in errors:
            print(f"[ERROR] {e}", file=sys.stderr)
        return 1

    print(f"[OK] Rebuilt {args.packs_dir / 'index.json'} with {len(payload['packs'])} pack(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())