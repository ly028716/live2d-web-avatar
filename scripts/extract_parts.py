"""Extract and align Live2D sprite parts from the uploaded character sheet.

Produces transparent RGBA part PNGs and a `rig.json` manifest with exact
alignment coordinates and pivot points for 2.5D web rendering.
"""

from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PACK_DIR = PROJECT_ROOT / "assets" / "packs" / "maid-gothic"
ASSETS_DIR = DEFAULT_PACK_DIR

# Main character crop box in the 1024x768 sheet (excludes x=511 eye sheet speck)
CHAR_BOX = (28, 32, 510, 768)  # width=482, height=736

# Scale factor between right-side expression sheet and main character face
# Main inter-ocular (63.78px) / Sheet inter-ocular (73.12px) = 0.8723
EXPR_SCALE = 0.8723

_DEFAULT_LAYOUT: dict = {
    "char_box": list(CHAR_BOX),
    "expr_scale": EXPR_SCALE,
    "inpaint_boxes": [
        [184, 112, 233, 156],
        [254, 112, 303, 156],
        [229, 166, 261, 182],
    ],
    "eye_boxes": {
        "eye_open": [508, 104, 652, 169],
        "eye_half": [674, 104, 816, 166],
        "eye_wink": [840, 104, 982, 169],
    },
    "mouth_boxes": {
        "mouth_neutral": [542, 298, 594, 320],
        "mouth_happy": [658, 290, 712, 326],
        "mouth_surprised": [787, 290, 818, 326],
        "mouth_smile": [893, 298, 945, 320],
    },
    "fh_box": [660, 440, 830, 641],
    "left_seam": {
        "y": [35, 170, 200, 230, 260, 280, 300, 320, 340, 355, 375, 405],
        "x": [178, 158, 162, 149, 134, 118, 110, 106, 106, 99, 98, 98],
        "y_min": 32,
        "y_max": 405,
    },
    "right_seam": {
        "y": [35, 170, 200, 230, 245, 260, 275, 290, 305, 320, 335, 350, 365, 405],
        "x": [308, 328, 325, 338, 350, 358, 370, 378, 383, 385, 385, 388, 395, 395],
        "y_min": 32,
        "y_max": 405,
    },
    "twintail_left": {"enabled": True},
    "twintail_right": {"enabled": True},
    "front_hair": {"enabled": True},
    "pivots": {
        "body": {"x": 245, "y": 540},
        "head": {"x": 243, "y": 195},
        "twintail_left": {"x": 168, "y": 72},
        "twintail_right": {"x": 318, "y": 72},
        "eyes": {"cx": 243, "cy": 134},
        "mouth": {"cx": 245, "cy": 173},
        "front_hair": {"cx": 243, "cy": 108},
    },
    "hitboxes": {
        "head": {"x0": 155, "y0": 20, "x1": 330, "y1": 215},
    },
    "blush": {"offsetY": 20, "spreadX": 37},
    "shadow": {"cx": 243, "cy": 725, "rx": 115, "ry": 14},
}


def _deep_merge_dict(base: dict, override: dict) -> dict:
    """Recursively merge override onto base dict, preserving explicit None values."""
    result = copy.deepcopy(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = _deep_merge_dict(result[key], value)
        else:
            result[key] = copy.deepcopy(value)
    return result


def load_layout_config(layout_path: Path | None = None) -> dict:
    """Load extraction layout config, merging optional JSON overrides onto defaults."""
    defaults = copy.deepcopy(_DEFAULT_LAYOUT)
    if layout_path is None:
        return defaults
    raw = json.loads(Path(layout_path).read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError(f"Layout config must be a JSON object: {layout_path}")
    return _deep_merge_dict(defaults, raw)


def _is_part_enabled(cfg: dict, part_name: str) -> bool:
    """Return False when an optional part is disabled via null or enabled=False."""
    part_cfg = cfg.get(part_name)
    if part_cfg is None:
        return False
    if isinstance(part_cfg, dict) and part_cfg.get("enabled") is False:
        return False
    return True


def inpaint_region_with_skin(
    arr: np.ndarray, x0: int, y0: int, x1: int, y1: int, feather: int = 3
) -> np.ndarray:
    """Fill a rectangular face region by interpolating surrounding skin pixels."""
    out = arr.copy()
    h, w = out.shape[:2]
    x0c, y0c = max(0, x0), max(0, y0)
    x1c, y1c = min(w, x1), min(h, y1)

    # Sample skin from a 4px border just outside the box
    border_pixels = []
    for yy in range(max(0, y0c - 4), min(h, y1c + 4)):
        for xx in range(max(0, x0c - 4), min(w, x1c + 4)):
            if x0c <= xx < x1c and y0c <= yy < y1c:
                continue
            px = out[yy, xx]
            # Keep only warm skin-like opaque pixels
            if px[3] > 230 and px[0] > 210 and px[1] > 165 and px[2] > 155:
                border_pixels.append(px[:3])

    if border_pixels:
        median_skin = np.median(np.array(border_pixels, dtype=np.float32), axis=0)
    else:
        median_skin = np.array([250.0, 213.0, 203.0], dtype=np.float32)

    # Smooth row-by-row linear blend from left & right edges, blended with median skin
    patch = np.zeros((y1c - y0c, x1c - x0c, 4), dtype=np.float32)
    for dy, yy in enumerate(range(y0c, y1c)):
        left_px = out[yy, max(0, x0c - 2)][:3].astype(np.float32)
        right_px = out[yy, min(w - 1, x1c + 1)][:3].astype(np.float32)
        # Fallback to median skin if edge pixel is dark hair/outline
        if left_px[0] < 200 or left_px[1] < 150:
            left_px = median_skin
        if right_px[0] < 200 or right_px[1] < 150:
            right_px = median_skin
        for dx in range(x1c - x0c):
            t = dx / max(1, (x1c - x0c - 1))
            col = (1 - t) * left_px + t * right_px
            patch[dy, dx, :3] = 0.45 * col + 0.55 * median_skin
            patch[dy, dx, 3] = 255.0

    # Apply feathered alpha blend into `out`
    mask = Image.new("L", (x1c - x0c, y1c - y0c), 255)
    if feather > 0:
        # Shrink white core slightly so feathering stays inside box
        mask_arr = np.zeros((y1c - y0c, x1c - x0c), dtype=np.uint8)
        f = min(feather, (y1c - y0c) // 3, (x1c - x0c) // 3)
        mask_arr[f : (y1c - y0c - f), f : (x1c - x0c - f)] = 255
        mask = Image.fromarray(mask_arr).filter(ImageFilter.GaussianBlur(radius=max(1, f)))
    m = np.array(mask, dtype=np.float32)[:, :, None] / 255.0

    orig = out[y0c:y1c, x0c:x1c].astype(np.float32)
    # Only overwrite pixels that are already part of the face (opaque)
    opaque = (orig[:, :, 3:4] > 200).astype(np.float32)
    m = m * opaque
    out[y0c:y1c, x0c:x1c] = np.clip(orig * (1.0 - m) + patch * m, 0, 255).astype(np.uint8)
    return out


def crop_tight(arr: np.ndarray, pad: int = 2) -> tuple[Image.Image, tuple[int, int]]:
    """Crop RGBA array to non-transparent bounding box with optional padding."""
    ys, xs = np.where(arr[:, :, 3] > 8)
    if len(xs) == 0:
        return Image.fromarray(arr), (0, 0)
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(arr.shape[1], int(xs.max()) + 1 + pad)
    y1 = min(arr.shape[0], int(ys.max()) + 1 + pad)
    return Image.fromarray(arr[y0:y1, x0:x1]), (x0, y0)


def scale_sprite(img: Image.Image, scale: float) -> Image.Image:
    w, h = img.size
    return img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)


def _extract_twintail(
    char_arr: np.ndarray,
    body_arr: np.ndarray,
    parts_dir: Path,
    part_name: str,
    seam_cfg: dict,
    yy: np.ndarray,
    xx: np.ndarray,
    opaque: np.ndarray,
    side: str,
    base_pivot: dict,
) -> dict:
    """Separate one twintail using its seam curve, save PNG, erase from body_arr, and return pivot dict."""
    seam = np.interp(yy, seam_cfg["y"], seam_cfg["x"])
    y_min = seam_cfg.get("y_min", 32)
    y_max = seam_cfg.get("y_max", 405)
    horiz_mask = (xx < seam) if side == "left" else (xx > seam)
    mask = (yy >= y_min) & (yy <= y_max) & horiz_mask & opaque

    part_arr = np.zeros_like(char_arr)
    part_arr[mask] = char_arr[mask]
    img, (ox, oy) = crop_tight(part_arr, pad=2)
    img.save(parts_dir / f"{part_name}.png")
    body_arr[mask] = 0

    pivot = dict(base_pivot)
    pivot.update({"x0": ox, "y0": oy, "w": img.width, "h": img.height})
    return pivot


def _extract_scaled_sprites(
    sheet_arr: np.ndarray, boxes: dict[str, list[int] | tuple[int, int, int, int]], scale: float, parts_dir: Path
) -> dict[str, dict[str, int]]:
    """Crop, scale, and save a dictionary of expression sprites, returning size metadata."""
    meta: dict[str, dict[str, int]] = {}
    for name, box in boxes.items():
        if box is None:
            continue
        x0, y0, x1, y1 = box
        sub = sheet_arr[y0:y1, x0:x1].copy()
        img, _ = crop_tight(sub, pad=1)
        scaled = scale_sprite(img, scale)
        scaled.save(parts_dir / f"{name}.png")
        meta[name] = {"width": scaled.width, "height": scaled.height}
    return meta


def extract_all(
    source_path: Path,
    out_dir: Path | None = None,
    layout: dict | None = None,
    pack_dir: Path | None = None,
) -> dict:
    cfg = load_layout_config(None) if layout is None else _deep_merge_dict(_DEFAULT_LAYOUT, layout)
    if out_dir is not None:
        parts_dir = Path(out_dir)
        rig_path = parts_dir / "rig.json"
    else:
        target_pack_dir = Path(pack_dir) if pack_dir is not None else DEFAULT_PACK_DIR
        parts_dir = target_pack_dir / "parts"
        rig_path = target_pack_dir / "rig.json"

    parts_dir.mkdir(parents=True, exist_ok=True)
    rig_path.parent.mkdir(parents=True, exist_ok=True)

    sheet = Image.open(source_path).convert("RGBA")
    sheet_arr = np.array(sheet)

    # 1. Extract main character crop
    cx0, cy0, cx1, cy1 = cfg["char_box"]
    char_arr = sheet_arr[cy0:cy1, cx0:cx1].copy()
    char_w, char_h = cx1 - cx0, cy1 - cy0
    expr_scale = float(cfg["expr_scale"])

    rig_pivots: dict = {}
    cfg_pivots = cfg.get("pivots") or {}
    for core_key in ("body", "head", "eyes", "mouth"):
        if core_key in cfg_pivots and cfg_pivots[core_key] is not None:
            rig_pivots[core_key] = copy.deepcopy(cfg_pivots[core_key])

    # 2. Separate optional left & right twin-tails from main character using piecewise seams
    yy, xx = np.mgrid[0:char_h, 0:char_w]
    opaque = char_arr[:, :, 3] > 8
    body_arr = char_arr.copy()

    for part_name, seam_key, side in (
        ("twintail_left", "left_seam", "left"),
        ("twintail_right", "right_seam", "right"),
    ):
        seam_cfg = cfg.get(seam_key)
        if _is_part_enabled(cfg, part_name) and seam_cfg is not None:
            base_pivot = cfg_pivots.get(part_name) or {}
            rig_pivots[part_name] = _extract_twintail(
                char_arr, body_arr, parts_dir, part_name, seam_cfg, yy, xx, opaque, side, base_pivot
            )

    # 3. Inpaint eyes, eyebrows, and mouth on body_base so animated parts swap cleanly
    for x0, y0, x1, y1 in cfg.get("inpaint_boxes") or []:
        body_arr = inpaint_region_with_skin(body_arr, x0, y0, x1, y1, feather=3)

    Image.fromarray(body_arr).save(parts_dir / "body_base.png")

    # 4. Extract & scale Eye States from sheet
    eye_boxes = cfg.get("eye_boxes") or {}
    eye_meta = _extract_scaled_sprites(sheet_arr, eye_boxes, expr_scale, parts_dir)

    # Create eye_closed by mirroring the closed left eye from eye_wink if not explicitly configured
    wink_box = eye_boxes.get("eye_wink")
    if "eye_closed" not in eye_meta and wink_box is not None:
        wx0, wy0, wx1, wy1 = wink_box
        wink_raw = sheet_arr[wy0:wy1, wx0:wx1].copy()
        left_closed = wink_raw[:, : wink_raw.shape[1] // 2]
        right_closed = np.fliplr(left_closed)
        both_closed = np.concatenate([left_closed, right_closed], axis=1)
        closed_img, _ = crop_tight(both_closed, pad=1)
        closed_scaled = scale_sprite(closed_img, expr_scale)
        closed_scaled.save(parts_dir / "eye_closed.png")
        eye_meta["eye_closed"] = {"width": closed_scaled.width, "height": closed_scaled.height}

    # 5. Extract & scale Mouth Shapes from sheet
    mouth_meta = _extract_scaled_sprites(sheet_arr, cfg.get("mouth_boxes") or {}, expr_scale, parts_dir)

    # 6. Extract & scale optional Front Hair + Headdress from sheet
    fh_cfg = cfg.get("front_hair")
    fh_box = fh_cfg.get("box") if isinstance(fh_cfg, dict) and "box" in fh_cfg else cfg.get("fh_box")
    if _is_part_enabled(cfg, "front_hair") and fh_box is not None:
        fx0, fy0, fx1, fy1 = fh_box
        fh_sub = sheet_arr[fy0:fy1, fx0:fx1].copy()
        fh_img, _ = crop_tight(fh_sub, pad=1)
        fh_scaled = scale_sprite(fh_img, expr_scale)
        fh_scaled.save(parts_dir / "front_hair.png")
        fh_pivot = dict(cfg_pivots.get("front_hair") or {})
        fh_pivot.update({"w": fh_scaled.width, "h": fh_scaled.height})
        rig_pivots["front_hair"] = fh_pivot

    rig = {
        "canvas": {"width": char_w, "height": char_h},
        "pivots": rig_pivots,
        "eyes": eye_meta,
        "mouths": mouth_meta,
        "hitboxes": copy.deepcopy(cfg.get("hitboxes") or {}),
        "blush": copy.deepcopy(cfg.get("blush") or {}),
        "shadow": copy.deepcopy(cfg.get("shadow") or {}),
    }
    rig_path.write_text(json.dumps(rig, indent=2), encoding="utf-8")
    return rig


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Extract Live2D parts from a character sheet PNG.")
    parser.add_argument("--input", "-i", type=Path, required=True, help="Path to source RGBA sprite sheet PNG")
    parser.add_argument(
        "--pack-dir",
        "-p",
        type=Path,
        default=DEFAULT_PACK_DIR,
        help="Target character pack directory (writes parts/ and rig.json)",
    )
    parser.add_argument(
        "--output",
        "-o",
        type=Path,
        default=None,
        help="Legacy output directory override (writes PNGs and rig.json directly here)",
    )
    parser.add_argument(
        "--layout",
        "-l",
        type=Path,
        default=None,
        help="Optional layout JSON file overriding crop boxes, seams, and pivots",
    )
    args = parser.parse_args()
    layout_cfg = load_layout_config(args.layout)
    rig_data = extract_all(args.input, out_dir=args.output, layout=layout_cfg, pack_dir=args.pack_dir)
    print("Extracted parts successfully:")
    print(json.dumps(rig_data, indent=2))
