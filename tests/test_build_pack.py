import json
import tempfile
import unittest
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "scripts"))

import build_pack


class TestBuildPack(unittest.TestCase):
    def test_validate_builtin_maid_gothic_pack(self):
        pack_dir = ROOT / "assets" / "packs" / "maid-gothic"
        manifest, errors, _warnings = build_pack.validate_pack_dir(pack_dir)
        self.assertEqual(errors, [])
        self.assertEqual(manifest.get("id"), "maid-gothic")

    def test_validate_pack_reports_missing_core_parts_and_rebuilds_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            packs_dir = Path(tmp) / "packs"
            good_pack = packs_dir / "hero-a"
            parts_dir = good_pack / "parts"
            parts_dir.mkdir(parents=True)

            (good_pack / "pack.json").write_text(
                json.dumps({"id": "hero-a", "name": "示例角色A", "rig": "rig.json", "partsBasePath": "parts"}),
                encoding="utf-8",
            )
            (good_pack / "rig.json").write_text(json.dumps({"canvas": {"width": 900, "height": 1200}}), encoding="utf-8")
            for part in build_pack.CORE_REQUIRED_PARTS:
                (parts_dir / f"{part}.png").write_bytes(b"PNG")

            manifest, errors, warnings = build_pack.validate_pack_dir(good_pack)
            self.assertEqual(errors, [])
            self.assertEqual(manifest["id"], "hero-a")
            self.assertGreater(len(warnings), 0)

            payload, idx_errors = build_pack.rebuild_packs_index(packs_dir)
            self.assertEqual(idx_errors, [])
            self.assertEqual(payload["defaultPackId"], "hero-a")
            self.assertEqual(len(payload["packs"]), 1)
            self.assertTrue((packs_dir / "index.json").is_file())


if __name__ == "__main__":
    unittest.main()