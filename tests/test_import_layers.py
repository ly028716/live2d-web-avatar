from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import import_layers  # noqa: E402

W, H = 200, 300


def _layer(path: Path, box=None, size=(W, H)) -> None:
    arr = np.zeros((size[1], size[0], 4), dtype=np.uint8)
    if box:
        x0, y0, x1, y1 = box
        arr[y0:y1, x0:x1] = (200, 100, 100, 255)
    Image.fromarray(arr).save(path)


def _make_layers(d: Path, extra: bool = True) -> None:
    _layer(d / "body_base.png", (20, 20, 180, 290))
    _layer(d / "Eye-Open.png", (70, 90, 130, 110))
    _layer(d / "mouth_smile.png", (90, 140, 110, 150))
    if extra:
        _layer(d / "bangs.png", (60, 40, 140, 80))
        _layer(d / "twintail_left.png", (5, 50, 40, 200))
        _layer(d / "twintail_right.png", (160, 50, 195, 200))
        _layer(d / "unknown_thing.png", (0, 0, 5, 5))


class ResolveNameTests(unittest.TestCase):
    def test_canonical_alias_and_unknown(self) -> None:
        self.assertEqual(import_layers.resolve_part_name("eye_open.png"), "eye_open")
        self.assertEqual(import_layers.resolve_part_name("Eye-Open.PNG"), "eye_open")
        self.assertEqual(import_layers.resolve_part_name("bangs.png"), "front_hair")
        self.assertIsNone(import_layers.resolve_part_name("foo.png"))


class BuildPackTests(unittest.TestCase):
    def test_build_pack_writes_compatible_rig_and_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            src, out = Path(tmp) / "src", Path(tmp) / "pack"
            src.mkdir()
            _make_layers(src)
            rig = import_layers.build_pack(src, out, "demo", "Demo")

            self.assertEqual(rig["canvas"], {"width": W, "height": H})
            self.assertEqual(rig["pivots"]["eyes"], {"cx": 100, "cy": 100})
            self.assertEqual(rig["eyes"]["eye_open"], {"width": 60, "height": 20})
            tl = rig["pivots"]["twintail_left"]
            self.assertEqual((tl["x0"], tl["y0"], tl["w"], tl["h"]), (5, 50, 35, 150))
            self.assertEqual(rig["pivots"]["front_hair"]["cx"], 100)

            for name in ("body_base", "eye_open", "mouth_smile", "front_hair", "twintail_left"):
                self.assertTrue((out / "parts" / f"{name}.png").exists(), name)
            self.assertFalse((out / "parts" / "unknown_thing.png").exists())
            # tight-cropped eye sprite
            with Image.open(out / "parts" / "eye_open.png") as eye_img:
                self.assertEqual(eye_img.size, (60, 20))

            pack = json.loads((out / "pack.json").read_text(encoding="utf-8"))
            self.assertEqual(pack["id"], "demo")
            self.assertEqual(pack["rig"], "rig.json")
            self.assertEqual(pack["partsBasePath"], "parts")

    def test_optional_parts_omitted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            src, out = Path(tmp) / "src", Path(tmp) / "pack"
            src.mkdir()
            _make_layers(src, extra=False)
            rig = import_layers.build_pack(src, out, "min", "Min")
            self.assertNotIn("twintail_left", rig["pivots"])
            self.assertNotIn("front_hair", rig["pivots"])

    def test_missing_core_layer_raises(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            src.mkdir()
            _layer(src / "body_base.png", (0, 0, 10, 10))
            with self.assertRaisesRegex(ValueError, "eye_open"):
                import_layers.build_pack(src, Path(tmp) / "o", "x", "x")

    def test_size_mismatch_raises(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            src.mkdir()
            _make_layers(src, extra=False)
            _layer(src / "eye_half.png", (1, 1, 5, 5), size=(50, 50))
            with self.assertRaisesRegex(ValueError, "不一致"):
                import_layers.build_pack(src, Path(tmp) / "o", "x", "x")

    def test_register_pack_is_idempotent(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            packs = Path(tmp)
            import_layers.register_pack(packs, "a", "A")
            import_layers.register_pack(packs, "a", "A2")
            import_layers.register_pack(packs, "b", "B")
            idx = json.loads((packs / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(idx["defaultPackId"], "a")
            self.assertEqual([p["id"] for p in idx["packs"]], ["a", "b"])
            self.assertEqual(idx["packs"][0]["name"], "A2")


class FineFacePartsTests(unittest.TestCase):
    def test_pupils_and_brows_get_center_pivots(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            src, out = Path(tmp) / "src", Path(tmp) / "pack"
            src.mkdir()
            _make_layers(src, extra=False)
            _layer(src / "pupil_left.png", (75, 95, 85, 105))
            _layer(src / "Iris-Right.png", (115, 95, 125, 105))
            _layer(src / "eyebrow_left.png", (70, 70, 90, 76))
            _layer(src / "brow_r.png", (110, 70, 130, 76))
            rig = import_layers.build_pack(src, out, "fine", "Fine")
            p = rig["pivots"]
            self.assertEqual(p["pupil_left"], {"cx": 80, "cy": 100})
            self.assertEqual(p["pupil_right"], {"cx": 120, "cy": 100})
            self.assertEqual(p["brow_left"], {"cx": 80, "cy": 73})
            self.assertEqual(p["brow_right"], {"cx": 120, "cy": 73})
            for name in ("pupil_left", "pupil_right", "brow_left", "brow_right"):
                self.assertTrue((out / "parts" / f"{name}.png").exists(), name)


class CliTests(unittest.TestCase):
    def test_cli_help(self) -> None:
        r = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / "import_layers.py"), "--help"],
            capture_output=True,
            text=True,
        )
        self.assertEqual(r.returncode, 0)
        self.assertIn("--pack-id", r.stdout)


if __name__ == "__main__":
    unittest.main()
