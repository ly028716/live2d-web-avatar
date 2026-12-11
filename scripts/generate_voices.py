"""Generate cute character voice lines using Microsoft Edge Neural TTS.

Produces static MP3 files under `<pack-dir>/voices/` from `pack.json`
(or fallback preset lines when `pack.json` is absent).
"""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path
import edge_tts

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PACK_DIR = PROJECT_ROOT / "assets" / "packs" / "maid-gothic"
VOICES_DIR = DEFAULT_PACK_DIR / "voices"

DEFAULT_VOICE = "zh-CN-XiaoyiNeural"
DEFAULT_PITCH = "+10Hz"
DEFAULT_RATE = "+4%"

VOICE_LINES: dict[str, str] = {
    "welcome": "欢迎回来，主人！今天过得怎么样？",
    "shy": "那个…请不要一直盯着我看啦，会害羞的。",
    "tea": "要来一杯红茶吗？随时为你准备好了哦！",
}


def _resolve_pack_rel_file(pack_dir: Path, raw_file: str) -> str:
    """Validate and normalize a relative file path inside pack_dir."""
    rel_candidate = Path(raw_file)
    if rel_candidate.is_absolute():
        raise ValueError(f"Voice file path must be relative to pack_dir: {raw_file}")
    pack_root = Path(pack_dir).resolve()
    resolved = (pack_root / rel_candidate).resolve()
    if pack_root not in resolved.parents:
        raise ValueError(f"Voice file path escapes pack_dir: {raw_file}")
    return resolved.relative_to(pack_root).as_posix()


def load_voice_entries(pack_dir: Path) -> list[tuple[str, str, str]]:
    """Load `(id, text, rel_file)` voice entries from `pack.json` or fallback `VOICE_LINES`."""
    pack_path = Path(pack_dir)
    manifest_path = pack_path / "pack.json"
    if manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        voices = manifest.get("voices") if isinstance(manifest, dict) else None
        if isinstance(voices, list):
            entries: list[tuple[str, str, str]] = []
            for item in voices:
                if not isinstance(item, dict):
                    continue
                raw_text = item.get("text")
                if not isinstance(raw_text, str) or not raw_text.strip():
                    continue
                voice_id = str(item.get("id") or "").strip()
                raw_file = item.get("file")
                if isinstance(raw_file, str) and raw_file.strip():
                    rel_file = _resolve_pack_rel_file(pack_path, raw_file.strip())
                elif voice_id:
                    rel_file = _resolve_pack_rel_file(pack_path, f"voices/{voice_id}.mp3")
                else:
                    continue
                entries.append((voice_id or Path(rel_file).stem, raw_text.strip(), rel_file))
            return entries

    return [(key, text, f"voices/{key}.mp3") for key, text in VOICE_LINES.items()]


async def generate_all(
    out_dir: Path | None = None,
    voice: str = DEFAULT_VOICE,
    pitch: str = DEFAULT_PITCH,
    rate: str = DEFAULT_RATE,
    pack_dir: Path = DEFAULT_PACK_DIR,
) -> list[Path]:
    """Generate voice MP3 files into `out_dir` (legacy) or `pack_dir` via `pack.json`."""
    if out_dir is not None:
        target_base = Path(out_dir)
        entries = [(key, text, f"{key}.mp3") for key, text in VOICE_LINES.items()]
    else:
        target_base = Path(pack_dir)
        entries = load_voice_entries(target_base)

    generated: list[Path] = []
    for _, text, rel_file in entries:
        target = target_base / rel_file
        target.parent.mkdir(parents=True, exist_ok=True)
        communicate = edge_tts.Communicate(text, voice=voice, pitch=pitch, rate=rate)
        await communicate.save(str(target))
        generated.append(target)
        try:
            display_path: Path | str = target.relative_to(PROJECT_ROOT)
        except ValueError:
            display_path = target
        print(f"Generated {display_path} ({target.stat().st_size} bytes)")
    return generated


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Generate character voice MP3 files via edge-tts.")
    parser.add_argument(
        "--pack-dir",
        "-p",
        type=Path,
        default=DEFAULT_PACK_DIR,
        help="Target character pack directory (reads pack.json if present)",
    )
    parser.add_argument("--voice", default=DEFAULT_VOICE, help="Edge Neural TTS voice name")
    parser.add_argument("--pitch", default=DEFAULT_PITCH, help="Edge TTS pitch adjustment")
    parser.add_argument("--rate", default=DEFAULT_RATE, help="Edge TTS rate adjustment")
    args = parser.parse_args()
    asyncio.run(generate_all(voice=args.voice, pitch=args.pitch, rate=args.rate, pack_dir=args.pack_dir))
