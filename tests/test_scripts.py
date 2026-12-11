"""Unit tests for offline asset/voice scripts (`extract_parts.py` and `generate_voices.py`)."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = PROJECT_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import extract_parts  # noqa: E402
import generate_voices  # noqa: E402


def _make_synthetic_sheet(path: Path) -> Path:
    """Create a synthetic 1024x768 RGBA sprite sheet with non-empty regions."""
    arr = np.zeros((768, 1024, 4), dtype=np.uint8)

    # Main character region inside CHAR_BOX (28, 32, 510, 768)
    # Include warm skin tone around face and opaque areas on left/right twintails
    arr[60:720, 60:460] = [250, 213, 203, 255]
    # Dark hair/feature blocks so eyes/mouth/twintails have distinct pixels
    arr[140:190, 210:260] = [60, 40, 50, 255]
    arr[140:190, 280:330] = [60, 40, 50, 255]
    arr[195:215, 255:290] = [180, 70, 90, 255]

    # Eye boxes
    arr[110:160, 520:640] = [40, 30, 60, 255]  # eye_open
    arr[110:160, 680:805] = [40, 30, 60, 255]  # eye_half
    arr[110:160, 845:975] = [40, 30, 60, 255]  # eye_wink

    # Mouth boxes
    arr[300:318, 545:590] = [200, 80, 100, 255]  # mouth_neutral
    arr[294:322, 662:708] = [200, 80, 100, 255]  # mouth_happy
    arr[294:322, 790:815] = [200, 80, 100, 255]  # mouth_surprised
    arr[300:318, 896:942] = [200, 80, 100, 255]  # mouth_smile

    # Front hair box (660, 440, 830, 641)
    arr[450:630, 670:820] = [30, 25, 45, 255]

    Image.fromarray(arr, mode="RGBA").save(path)
    return path


class ExtractPartsTests(unittest.TestCase):
    def test_default_pack_dir_points_to_maid_gothic(self) -> None:
        self.assertEqual(
            extract_parts.DEFAULT_PACK_DIR,
            PROJECT_ROOT / "assets" / "packs" / "maid-gothic",
        )

    def test_load_layout_config_defaults_and_partial_override(self) -> None:
        defaults = extract_parts.load_layout_config(None)
        self.assertEqual(tuple(defaults["char_box"]), (28, 32, 510, 768))
        self.assertAlmostEqual(defaults["expr_scale"], 0.8723)
        self.assertEqual(tuple(defaults["fh_box"]), (660, 440, 830, 641))
        for key in (
            "eye_boxes",
            "mouth_boxes",
            "left_seam",
            "right_seam",
            "pivots",
            "hitboxes",
            "blush",
            "shadow",
        ):
            self.assertIn(key, defaults)

        with tempfile.TemporaryDirectory() as tmp:
            layout_file = Path(tmp) / "custom_layout.json"
            layout_file.write_text(
                json.dumps(
                    {
                        "expr_scale": 0.5,
                        "front_hair": None,
                        "pivots": {"head": {"x": 240, "y": 190}},
                        "blush": {"offsetY": 24},
                    }
                ),
                encoding="utf-8",
            )
            merged = extract_parts.load_layout_config(layout_file)
            self.assertAlmostEqual(merged["expr_scale"], 0.5)
            self.assertIsNone(merged["front_hair"])
            self.assertEqual(merged["pivots"]["head"], {"x": 240, "y": 190})
            self.assertEqual(merged["pivots"]["body"], defaults["pivots"]["body"])
            self.assertEqual(merged["blush"], {"offsetY": 24, "spreadX": 37})
            self.assertEqual(merged["hitboxes"], defaults["hitboxes"])

    def test_extract_all_writes_pack_dir_structure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            sheet_path = _make_synthetic_sheet(tmp_root / "sheet.png")
            pack_dir = tmp_root / "my-pack"

            rig = extract_parts.extract_all(sheet_path, pack_dir=pack_dir)

            parts_dir = pack_dir / "parts"
            rig_path = pack_dir / "rig.json"
            self.assertTrue(rig_path.is_file())
            self.assertTrue((parts_dir / "body_base.png").is_file())
            self.assertTrue((parts_dir / "twintail_left.png").is_file())
            self.assertTrue((parts_dir / "twintail_right.png").is_file())
            self.assertTrue((parts_dir / "front_hair.png").is_file())
            self.assertTrue((parts_dir / "eye_open.png").is_file())
            self.assertTrue((parts_dir / "eye_closed.png").is_file())
            self.assertTrue((parts_dir / "mouth_neutral.png").is_file())

            saved_rig = json.loads(rig_path.read_text(encoding="utf-8"))
            self.assertEqual(saved_rig, rig)
            self.assertIn("hitboxes", saved_rig)
            self.assertIn("blush", saved_rig)
            self.assertIn("shadow", saved_rig)
            self.assertIn("front_hair", saved_rig["pivots"])
            self.assertIn("twintail_left", saved_rig["pivots"])
            self.assertIn("twintail_right", saved_rig["pivots"])

    def test_extract_all_legacy_out_dir_and_optional_parts_omitted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            sheet_path = _make_synthetic_sheet(tmp_root / "sheet.png")

            # Legacy out_dir compatibility
            legacy_out = tmp_root / "legacy_out"
            extract_parts.extract_all(sheet_path, out_dir=legacy_out)
            self.assertTrue((legacy_out / "rig.json").is_file())
            self.assertTrue((legacy_out / "body_base.png").is_file())

            # Optional parts omitted via null / enabled=False
            pack_dir = tmp_root / "minimal-pack"
            layout = {
                "front_hair": None,
                "twintail_left": {"enabled": False},
                "twintail_right": None,
            }
            rig = extract_parts.extract_all(sheet_path, pack_dir=pack_dir, layout=layout)
            parts_dir = pack_dir / "parts"
            self.assertTrue((parts_dir / "body_base.png").is_file())
            self.assertFalse((parts_dir / "front_hair.png").exists())
            self.assertFalse((parts_dir / "twintail_left.png").exists())
            self.assertFalse((parts_dir / "twintail_right.png").exists())
            self.assertNotIn("front_hair", rig["pivots"])
            self.assertNotIn("twintail_left", rig["pivots"])
            self.assertNotIn("twintail_right", rig["pivots"])

    def test_extract_all_preserves_custom_eye_closed_from_layout(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            sheet_path = _make_synthetic_sheet(tmp_root / "sheet.png")

            # Add a distinct custom eye_closed region (40x20 green block) outside existing boxes
            sheet = Image.open(sheet_path).convert("RGBA")
            arr = np.array(sheet)
            arr[200:220, 520:560] = [10, 210, 40, 255]
            Image.fromarray(arr, mode="RGBA").save(sheet_path)

            pack_dir = tmp_root / "custom-eye-closed"
            layout = {
                "eye_boxes": {
                    "eye_closed": [518, 198, 562, 222],
                }
            }
            rig = extract_parts.extract_all(sheet_path, pack_dir=pack_dir, layout=layout)

            closed_path = pack_dir / "parts" / "eye_closed.png"
            self.assertTrue(closed_path.is_file())
            closed_img = Image.open(closed_path).convert("RGBA")
            # Custom box is 42x22 after crop_tight(pad=1), scaled by 0.8723 -> ~37x19,
            # whereas mirrored eye_wink is > 100px wide.
            self.assertLess(closed_img.width, 60)
            self.assertEqual(
                rig["eyes"]["eye_closed"],
                {"width": closed_img.width, "height": closed_img.height},
            )
            center_px = np.array(closed_img)[closed_img.height // 2, closed_img.width // 2]
            self.assertGreater(int(center_px[1]), 180)


def _run_coro_sync(coro):
    """Drive a non-blocking coroutine to completion without creating an event-loop socketpair."""
    try:
        coro.send(None)
    except StopIteration as exc:
        return exc.value
    finally:
        coro.close()
    raise AssertionError("Coroutine yielded unexpectedly in synchronous test")


class GenerateVoicesTests(unittest.TestCase):
    def test_default_pack_dir_points_to_maid_gothic(self) -> None:
        self.assertEqual(
            generate_voices.DEFAULT_PACK_DIR,
            PROJECT_ROOT / "assets" / "packs" / "maid-gothic",
        )

    def test_load_voice_entries_from_pack_json_and_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)

            # Fallback when pack.json is absent
            fallback_pack = tmp_root / "no-manifest"
            fallback_pack.mkdir()
            fallback_entries = generate_voices.load_voice_entries(fallback_pack)
            self.assertEqual(len(fallback_entries), len(generate_voices.VOICE_LINES))
            self.assertIn(("welcome", generate_voices.VOICE_LINES["welcome"], "voices/welcome.mp3"), fallback_entries)

            # Custom pack.json with explicit & default file paths and empty text skipped
            custom_pack = tmp_root / "custom"
            custom_pack.mkdir()
            (custom_pack / "pack.json").write_text(
                json.dumps(
                    {
                        "id": "custom",
                        "voices": [
                            {"id": "hello", "text": "你好！", "file": "voices/custom_hello.mp3"},
                            {"id": "bye", "text": "再见啦~"},
                            {"id": "empty", "text": "   "},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            entries = generate_voices.load_voice_entries(custom_pack)
            self.assertEqual(
                entries,
                [
                    ("hello", "你好！", "voices/custom_hello.mp3"),
                    ("bye", "再见啦~", "voices/bye.mp3"),
                ],
            )

    def test_load_voice_entries_rejects_path_traversal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pack_dir = Path(tmp) / "bad-pack"
            pack_dir.mkdir()
            (pack_dir / "pack.json").write_text(
                json.dumps(
                    {
                        "id": "bad",
                        "voices": [
                            {"id": "escape", "text": "bad", "file": "../outside.mp3"},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaises(ValueError):
                generate_voices.load_voice_entries(pack_dir)

    def test_generate_all_uses_pack_dir_and_mocked_tts(self) -> None:
        calls: list[tuple[str, str, str, str, str]] = []

        class FakeCommunicate:
            def __init__(self, text: str, voice: str, pitch: str, rate: str) -> None:
                self.text = text
                self.voice = voice
                self.pitch = pitch
                self.rate = rate

            async def save(self, target_path: str) -> None:
                Path(target_path).write_bytes(b"FAKE_MP3")
                calls.append((self.text, self.voice, self.pitch, self.rate, target_path))

        with tempfile.TemporaryDirectory() as tmp:
            pack_dir = Path(tmp) / "voice-pack"
            pack_dir.mkdir()
            (pack_dir / "pack.json").write_text(
                json.dumps(
                    {
                        "id": "voice-pack",
                        "voices": [
                            {"id": "greet", "text": "早安！"},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            with patch.object(generate_voices.edge_tts, "Communicate", FakeCommunicate):
                generated = _run_coro_sync(generate_voices.generate_all(pack_dir=pack_dir))

            expected_path = pack_dir / "voices" / "greet.mp3"
            self.assertEqual(generated, [expected_path])
            self.assertTrue(expected_path.is_file())
            self.assertEqual(calls[0][0], "早安！")

            # Legacy out_dir compatibility
            legacy_dir = Path(tmp) / "legacy-voices"
            with patch.object(generate_voices.edge_tts, "Communicate", FakeCommunicate):
                legacy_generated = _run_coro_sync(generate_voices.generate_all(out_dir=legacy_dir))
            self.assertEqual(len(legacy_generated), len(generate_voices.VOICE_LINES))
            self.assertTrue((legacy_dir / "welcome.mp3").is_file())


class ScriptCliHelpTests(unittest.TestCase):
    def test_extract_parts_cli_help(self) -> None:
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / "extract_parts.py"), "--help"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("--pack-dir", proc.stdout)
        self.assertIn("--layout", proc.stdout)

    def test_generate_voices_cli_help(self) -> None:
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / "generate_voices.py"), "--help"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("--pack-dir", proc.stdout)


if __name__ == "__main__":
    unittest.main()
