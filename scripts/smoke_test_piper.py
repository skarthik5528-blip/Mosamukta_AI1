#!/usr/bin/env python3
"""Generate and validate one WAV sample per supported application language."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
import wave
from io import BytesIO

SAMPLES = {
    "en": "Be careful: never pay an upfront fee to receive a loan.",
    "hi": "सावधान रहें: ऋण पाने के लिए पहले से शुल्क कभी न दें।",
    "kn": "ಎಚ್ಚರಿಕೆಯಿಂದಿರಿ: ಸಾಲ ಪಡೆಯಲು ಮುಂಗಡ ಶುಲ್ಕವನ್ನು ಎಂದಿಗೂ ಪಾವತಿಸಬೇಡಿ.",
    "te": "జాగ్రత్తగా ఉండండి: రుణం పొందడానికి ముందస్తు రుసుము చెల్లించవద్దు.",
    "ta": "கவனமாக இருங்கள்: கடன் பெற முன்பணம் செலுத்த வேண்டாம்.",
}

BASE_URL = os.environ.get("PIPER_TEST_BASE_URL", "http://127.0.0.1:8787").rstrip("/")


def main() -> int:
    for language, text in SAMPLES.items():
        request = urllib.request.Request(
            f"{BASE_URL}/api/tts",
            data=json.dumps({"text": text, "lang": language}, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        started = time.perf_counter()
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                audio_data = response.read()
                content_type = response.headers.get_content_type()
        except urllib.error.HTTPError as error:
            details = error.read(2048).decode("utf-8", errors="replace")
            raise RuntimeError(f"{language} synthesis failed (HTTP {error.code}): {details}") from error

        if content_type != "audio/wav" or not audio_data.startswith(b"RIFF"):
            raise RuntimeError(f"{language} did not return a WAV file.")

        with wave.open(BytesIO(audio_data), "rb") as wav:
            frame_count = wav.getnframes()
            duration_seconds = frame_count / wav.getframerate()
            if frame_count == 0 or not any(wav.readframes(frame_count)):
                raise RuntimeError(f"{language} returned empty or silent audio.")

        elapsed = time.perf_counter() - started
        print(
            f"{language}: WAV verified, {duration_seconds:.1f}s audio, "
            f"{elapsed:.1f}s synthesis, {len(audio_data)} bytes"
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
