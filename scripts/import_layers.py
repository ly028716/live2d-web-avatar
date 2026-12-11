"""Import a folder of canvas-aligned transparent layers into a character pack.

Designed for layer-decomposition outputs (e.g. Nano Banana 3 RGBA layers): every
layer PNG shares the same canvas size and keeps its original position, with
transparency elsewhere. The script tight-crops each layer, derives pivots from
the layer bounding boxes, and writes a pack compatible with `src/core/pack-loader.js`:

    <pack-dir>/pack.json
    <pack-dir>/rig.json
    <pack-dir>/parts/*.png

Usage:
    python scripts/import_layers.py --input path/to/layers --pack-id my-char --name "My Char"
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import numpy as np
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
PACKS_DIR = PROJECT_ROOT / "assets" / "packs"

CORE_PARTS = ("body_base", "eye_open", "mouth_smile")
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
POSITIONED_PARTS = ("pupil_left", "pupil_right", "brow_left", "brow_right")
ALL_PARTS = CORE_PARTS + OPTIONAL_PARTS

# Alternative file stems (normalized: lowercase, non-alnum -> "_") mapped to canonical names.
ALIASES = {
    "body": "body_base",
    "base": "body_base",
    "eyes_open": "eye_open",
    "eye": "eye_open",
    "eyes_half": "eye_half",
    "eyes_wink": "eye_wink",
    "eyes_closed": "eye_closed",
    "eye_close": "eye_closed",
    "mouth": "mouth_smile",
    "mouth_open": "mouth_surprised",
    "mouth_o": "mouth_surprised",
    "hair_front": "front_hair",
    "bangs": "front_hair",
    "fringe": "front_hair",
    "hair_twintail_left": "twintail_left",
    "hair_twintail_right": "twintail_right",
    "twin_tail_left": "twintail_left",
    "twin_tail_right": "twintail_right",
    "ponytail_left": "twintail_left",
    "ponytail_right": "twintail_right",
    "tail_left": "twintail_left",
    "tail_right": "twintail_right",
    "iris_left": "pupil_left",
    "iris_right": "pupil_right",
    "pupil_l": "pupil_left",
    "pupil_r": "pupil_right",
    "eyebrow_left": "brow_left",
    "eyebrow_right": "brow_right",
    "brow_l": "brow_left",
    "brow_r": "brow_right",
}

ALPHA_THRESHOLD = 8


def normalize_stem(name: str) -> str:
    stem = Path(name).stem.lower()
    stem = re.sub(r"[^a-z0-9]+", "_", stem).strip("_")
    return stem


def resolve_part_name(filename: str) -> str | None:
    """Map a layer filename to a canonical part name, or None if unknown."""
    stem = normalize_stem(filename)
    if stem in ALL_PARTS:
        return stem
    return ALIASES.get(stem)


def bbox_of(arr: np.ndarray) -> tuple[int, int, int, int] | None:
    """Return (x0, y0, x1, y1) of non-transparent pixels, x1/y1 exclusive."""
    ys, xs = np.where(arr[:, :, 3] > ALPHA_THRESHOLD)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def collect_layers(input_dir: Path) -> dict[str, Path]:
    """Scan a directory for PNG layers and return {canonical_part: path}."""
    found: dict[str, Path] = {}
    for path in sorted(Path(input_dir).glob("*.png")):
        part = resolve_part_name(path.name)
        if part is None:
            print(f"[skip] unrecognized layer: {path.name}")
            continue
        if part in found:
            print(f"[skip] duplicate layer for {part}: {path.name}")
            continue
        found[part] = path
    missing = [p for p in CORE_PARTS if p not in found]
    if missing:
        raise ValueError(f"缺少必需图层: {', '.join(missing)}")
    return found


def build_pack(
    input_dir: Path,
    pack_dir: Path,
    pack_id: str,
    name: str,
    accent: str = "#ff6b8b",
) -> dict:
    layers = collect_layers(input_dir)
    parts_dir = Path(pack_dir) / "parts"
    parts_dir.mkdir(parents=True, exist_ok=True)

    body = Image.open(layers["body_base"]).convert("RGBA")
    canvas_w, canvas_h = body.size
    body.save(parts_dir / "body_base.png")

    pivots: dict = {
        "body": {"x": canvas_w // 2, "y": round(canvas_h * 0.73)},
    }
    eyes_meta: dict = {}
    mouths_meta: dict = {}
    boxes: dict[str, tuple[int, int, int, int]] = {}

    for part, path in layers.items():
        if part == "body_base":
            continue
        img = Image.open(path).convert("RGBA")
        if img.size != (canvas_w, canvas_h):
            raise ValueError(
                f"图层 {path.name} 尺寸 {img.size} 与 body_base {(canvas_w, canvas_h)} 不一致，"
                "请提供画布对齐的透明图层。"
            )
        arr = np.array(img)
        box = bbox_of(arr)
        if box is None:
            print(f"[skip] empty layer: {path.name}")
            continue
        x0, y0, x1, y1 = box
        cropped = img.crop(box)
        cropped.save(parts_dir / f"{part}.png")
        boxes[part] = box
        w, h = x1 - x0, y1 - y0
        if part.startswith("eye_"):
            eyes_meta[part] = {"width": w, "height": h}
        elif part.startswith("mouth_"):
            mouths_meta[part] = {"width": w, "height": h}

    # Eyes / mouth: centered on the bbox center of the base state.
    eye_box = boxes["eye_open"]
    mouth_box = boxes["mouth_smile"]
    eyes_cx, eyes_cy = (eye_box[0] + eye_box[2]) // 2, (eye_box[1] + eye_box[3]) // 2
    pivots["eyes"] = {"cx": eyes_cx, "cy": eyes_cy}
    pivots["mouth"] = {
        "cx": (mouth_box[0] + mouth_box[2]) // 2,
        "cy": (mouth_box[1] + mouth_box[3]) // 2,
    }

    # Head pivot: below the eyes, at the neck line.
    head_y = eyes_cy + round(canvas_h * 0.083)
    pivots["head"] = {"x": eyes_cx, "y": head_y}

    # Pupils / brows: centered on their own bounding box.
    for part in POSITIONED_PARTS:
        if part in boxes:
            bx0, by0, bx1, by1 = boxes[part]
            pivots[part] = {"cx": (bx0 + bx1) // 2, "cy": (by0 + by1) // 2}

    if "front_hair" in boxes:
        fx0, fy0, fx1, fy1 = boxes["front_hair"]
        pivots["front_hair"] = {
            "cx": (fx0 + fx1) // 2,
            "cy": (fy0 + fy1) // 2,
            "w": fx1 - fx0,
            "h": fy1 - fy0,
        }

    for part, side in (("twintail_left", "left"), ("twintail_right", "right")):
        if part not in boxes:
            continue
        tx0, ty0, tx1, ty1 = boxes[part]
        w, h = tx1 - tx0, ty1 - ty0
        # Sway pivot near the inner-top attachment point of the tail.
        px = tx1 - 12 if side == "left" else tx0 + 11
        pivots[part] = {
            "x": px,
            "y": ty0 + round(h * 0.12),
            "x0": tx0,
            "y0": ty0,
            "w": w,
            "h": h,
        }

    head_box = (
        max(0, eyes_cx - round(canvas_w * 0.36)),
        max(0, boxes.get("front_hair", eye_box)[1] - round(canvas_h * 0.12)),
        min(canvas_w, eyes_cx + round(canvas_w * 0.36)),
        min(canvas_h, head_y + round(canvas_h * 0.03)),
    )

    rig = {
        "canvas": {"width": canvas_w, "height": canvas_h},
        "pivots": pivots,
        "eyes": eyes_meta,
        "mouths": mouths_meta,
        "hitboxes": {
            "head": {
                "x0": head_box[0],
                "y0": head_box[1],
                "x1": head_box[2],
                "y1": head_box[3],
            }
        },
        "blush": {"offsetY": round(canvas_h * 0.027), "spreadX": round(canvas_w * 0.077)},
        "shadow": {
            "cx": canvas_w // 2,
            "cy": canvas_h - 11,
            "rx": round(canvas_w * 0.24),
            "ry": 14,
        },
    }

    pack = {
        "id": pack_id,
        "name": name,
        "version": "1.0.0",
        "theme": {"accent": accent, "bgGradient": ["#131622", "#1e1b2e"]},
        "rig": "rig.json",
        "partsBasePath": "parts",
        "voices": [],
    }

    (Path(pack_dir) / "rig.json").write_text(json.dumps(rig, indent=2), encoding="utf-8")
    (Path(pack_dir) / "pack.json").write_text(
        json.dumps(pack, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    return rig


def register_pack(packs_dir: Path, pack_id: str, name: str) -> None:
    """Add the pack to assets/packs/index.json (idempotent)."""
    index_path = Path(packs_dir) / "index.json"
    if index_path.exists():
        index = json.loads(index_path.read_text(encoding="utf-8"))
    else:
        index = {"defaultPackId": pack_id, "packs": []}
    entry = {"id": pack_id, "name": name, "path": f"./assets/packs/{pack_id}/pack.json"}
    packs = [p for p in index.get("packs", []) if p.get("id") != pack_id]
    packs.append(entry)
    index["packs"] = packs
    index.setdefault("defaultPackId", pack_id)
    index_path.write_text(json.dumps(index, indent=2, ensure_ascii=False), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Import canvas-aligned transparent layers into a character pack."
    )
    parser.add_argument("--input", "-i", type=Path, required=True, help="Folder of aligned RGBA PNG layers")
    parser.add_argument("--pack-id", required=True, help="Pack id (also the folder name)")
    parser.add_argument("--name", default=None, help="Display name (defaults to pack id)")
    parser.add_argument("--accent", default="#ff6b8b", help="Theme accent hex color")
    parser.add_argument("--packs-dir", type=Path, default=PACKS_DIR, help="Packs root directory")
    parser.add_argument("--register", action="store_true", help="Also register in packs/index.json")
    args = parser.parse_args()

    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", args.pack_id):
        parser.error("--pack-id 只能包含小写字母、数字、-、_")

    name = args.name or args.pack_id
    pack_dir = args.packs_dir / args.pack_id
    rig = build_pack(args.input, pack_dir, args.pack_id, name, args.accent)
    if args.register:
        register_pack(args.packs_dir, args.pack_id, name)
    print(f"Pack written to {pack_dir}")
    print(json.dumps(rig["pivots"], indent=2))


if __name__ == "__main__":
    main()
