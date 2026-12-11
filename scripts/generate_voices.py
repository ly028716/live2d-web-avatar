"""Generate cute character voice lines using Microsoft Edge Neural TTS.

Produces static MP3 files under `assets/voices/` for the preset lines
in `index.html`.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
import edge_tts

PROJECT_ROOT = Path(__file__).resolve().parent.parent
VOICES_DIR = PROJECT_ROOT / "assets" / "voices"

DEFAULT_VOICE = "zh-CN-XiaoyiNeural"
DEFAULT_PITCH = "+10Hz"
DEFAULT_RATE = "+4%"

VOICE_LINES: dict[str, str] = {
    "welcome": "欢迎回来，主人！今天过得怎么样？",
    "shy": "那个…请不要一直盯着我看啦，会害羞的。",
    "tea": "要来一杯红茶吗？随时为你准备好了哦！",
}


async def generate_all(
    out_dir: Path = VOICES_DIR,
    voice: str = DEFAULT_VOICE,
    pitch: str = DEFAULT_PITCH,
    rate: str = DEFAULT_RATE,
) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    generated: list[Path] = []
    for key, text in VOICE_LINES.items():
        target = out_dir / f"{key}.mp3"
        communicate = edge_tts.Communicate(text, voice=voice, pitch=pitch, rate=rate)
        await communicate.save(str(target))
        generated.append(target)
        print(f"Generated {target.relative_to(PROJECT_ROOT)} ({target.stat().st_size} bytes)")
    return generated


if __name__ == "__main__":
    asyncio.run(generate_all())
