"""Extract and align Live2D sprite parts from the uploaded character sheet.

Produces transparent RGBA part PNGs and a `rig.json` manifest with exact
alignment coordinates and pivot points for 2.5D web rendering.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = PROJECT_ROOT / "assets"

# Main character crop box in the 1024x768 sheet (excludes x=511 eye sheet speck)
CHAR_BOX = (28, 32, 510, 768)  # width=482, height=736

# Scale factor between right-side expression sheet and main character face
# Main inter-ocular (63.78px) / Sheet inter-ocular (73.12px) = 0.8723
EXPR_SCALE = 0.8723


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


def extract_all(source_path: Path, out_dir: Path = ASSETS_DIR) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    sheet = Image.open(source_path).convert("RGBA")
    sheet_arr = np.array(sheet)

    # 1. Extract main character crop
    cx0, cy0, cx1, cy1 = CHAR_BOX
    char_arr = sheet_arr[cy0:cy1, cx0:cx1].copy()
    char_w, char_h = cx1 - cx0, cy1 - cy0  # 491 x 736

    # Face center in char coordinates: (271.2 - 28, 168.9 - 32) = (243.2, 136.9)
    face_cx = 243.2
    eye_cy = 136.9

    # 2. Separate left & right twin-tails from main character using a piecewise seam
    # that follows the exact transparent gap between the twin-tails and puff sleeves.
    yy, xx = np.mgrid[0:char_h, 0:char_w]
    opaque = char_arr[:, :, 3] > 8

    left_seam = np.interp(
        yy,
        [35, 170, 200, 230, 260, 280, 300, 320, 340, 355, 375, 405],
        [178, 158, 162, 149, 134, 118, 110, 106, 106, 99, 98, 98],
    )
    right_seam = np.interp(
        yy,
        [35, 170, 200, 230, 245, 260, 275, 290, 305, 320, 335, 350, 365, 405],
        [308, 328, 325, 338, 350, 358, 370, 378, 383, 385, 385, 388, 395, 395],
    )
    twintail_left_mask = (yy >= 32) & (yy <= 405) & (xx < left_seam) & opaque
    twintail_right_mask = (yy >= 32) & (yy <= 405) & (xx > right_seam) & opaque

    # Save left & right twintails as cropped PNGs with their top-left offset
    lt_arr = np.zeros_like(char_arr)
    lt_arr[twintail_left_mask] = char_arr[twintail_left_mask]
    lt_img, (lt_x, lt_y) = crop_tight(lt_arr, pad=2)
    lt_img.save(out_dir / "twintail_left.png")

    rt_arr = np.zeros_like(char_arr)
    rt_arr[twintail_right_mask] = char_arr[twintail_right_mask]
    rt_img, (rt_x, rt_y) = crop_tight(rt_arr, pad=2)
    rt_img.save(out_dir / "twintail_right.png")

    # Erase twintails from body_base
    body_arr = char_arr.copy()
    body_arr[twintail_left_mask] = 0
    body_arr[twintail_right_mask] = 0

    # 3. Inpaint eyes, eyebrows, and mouth on body_base so animated parts swap cleanly
    body_arr = inpaint_region_with_skin(body_arr, 184, 112, 233, 156, feather=3)
    body_arr = inpaint_region_with_skin(body_arr, 254, 112, 303, 156, feather=3)
    # Mouth in char coords: x ~ 233..257, y ~ 172..175
    body_arr = inpaint_region_with_skin(body_arr, 229, 166, 261, 182, feather=3)

    body_img = Image.fromarray(body_arr)
    body_img.save(out_dir / "body_base.png")

    # 4. Extract & scale Eye States from sheet
    # Sheet eye boxes (exclude text labels below y=170):
    # Open: x:508..652, y:104..169
    # Half: x:674..816, y:104..166
    # Wink: x:840..982, y:104..169
    eye_boxes = {
        "eye_open": (508, 104, 652, 169),
        "eye_half": (674, 104, 816, 166),
        "eye_wink": (840, 104, 982, 169),
    }
    eye_meta = {}
    for name, (x0, y0, x1, y1) in eye_boxes.items():
        sub = sheet_arr[y0:y1, x0:x1].copy()
        img, (ox, oy) = crop_tight(sub, pad=1)
        scaled = scale_sprite(img, EXPR_SCALE)
        scaled.save(out_dir / f"{name}.png")
        eye_meta[name] = {
            "width": scaled.width,
            "height": scaled.height,
        }

    # Create eye_closed by mirroring the closed left eye from eye_wink!
    # In sheet coords, closed left eye in eye_wink is x:840..905, y:104..169
    wink_raw = sheet_arr[104:169, 840:982].copy()
    left_closed = wink_raw[:, :71]  # left half (closed eye)
    right_closed = np.fliplr(left_closed)
    both_closed = np.concatenate([left_closed, right_closed], axis=1)
    closed_img, _ = crop_tight(both_closed, pad=1)
    closed_scaled = scale_sprite(closed_img, EXPR_SCALE)
    closed_scaled.save(out_dir / "eye_closed.png")
    eye_meta["eye_closed"] = {"width": closed_scaled.width, "height": closed_scaled.height}

    # 5. Extract & scale Mouth Shapes from sheet (exclude labels below y=328)
    mouth_boxes = {
        "mouth_neutral": (542, 298, 594, 320),
        "mouth_happy": (658, 290, 712, 326),
        "mouth_surprised": (787, 290, 818, 326),
        "mouth_smile": (893, 298, 945, 320),
    }
    mouth_meta = {}
    for name, (x0, y0, x1, y1) in mouth_boxes.items():
        sub = sheet_arr[y0:y1, x0:x1].copy()
        img, _ = crop_tight(sub, pad=1)
        scaled = scale_sprite(img, EXPR_SCALE)
        scaled.save(out_dir / f"{name}.png")
        mouth_meta[name] = {"width": scaled.width, "height": scaled.height}

    # 6. Extract & scale Front Hair + Headdress from sheet (x:660..830, y:440..641)
    fh_sub = sheet_arr[440:641, 660:830].copy()
    fh_img, _ = crop_tight(fh_sub, pad=1)
    # Match front hair width to main character head/headdress width
    fh_scaled = scale_sprite(fh_img, 0.8723)
    fh_scaled.save(out_dir / "front_hair.png")

    rig = {
        "canvas": {"width": char_w, "height": char_h},
        "pivots": {
            "body": {"x": 245, "y": 540},
            "head": {"x": 243, "y": 195},
            "twintail_left": {"x": 168, "y": 72, "x0": lt_x, "y0": lt_y, "w": lt_img.width, "h": lt_img.height},
            "twintail_right": {"x": 318, "y": 72, "x0": rt_x, "y0": rt_y, "w": rt_img.width, "h": rt_img.height},
            "eyes": {"cx": 243, "cy": 134},
            "mouth": {"cx": 245, "cy": 173},
            "front_hair": {"cx": 243, "cy": 108, "w": fh_scaled.width, "h": fh_scaled.height},
        },
        "eyes": eye_meta,
        "mouths": mouth_meta,
    }
    (out_dir / "rig.json").write_text(json.dumps(rig, indent=2), encoding="utf-8")
    return rig


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Extract Live2D parts from a character sheet PNG.")
    parser.add_argument("--input", "-i", type=Path, required=True, help="Path to source RGBA sprite sheet PNG")
    parser.add_argument("--output", "-o", type=Path, default=ASSETS_DIR, help="Output assets directory")
    args = parser.parse_args()
    rig_data = extract_all(args.input, args.output)
    print("Extracted parts successfully:")
    print(json.dumps(rig_data, indent=2))
