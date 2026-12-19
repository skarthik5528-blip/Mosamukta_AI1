#!/usr/bin/env python3
"""Download pinned Piper voice files and their model cards for deployment."""

from __future__ import annotations

import hashlib
import os
import sys
import urllib.request
from pathlib import Path

VOICE_REVISION = "c6f97394e50f7b497d4c739188a49a0f1b532767"
OUTPUT_DIR = Path(os.environ.get("PIPER_MODEL_DIR", Path(__file__).resolve().parents[1] / "piper_models"))

VOICES = {
    "en": {
        "directory": "en/en_US/joe/medium",
        "model": "en_US-joe-medium.onnx",
        "model_size": 63221984,
        "model_sha256": "abf4b998e34045cbd00eaf050de2de620f81ded6eb8b85a24b022a1c2b3f08d2",
        "config": "en_US-joe-medium.onnx.json",
        "config_size": 6284,
        "card_size": 423,
    },
    "hi": {
        "directory": "hi/hi_IN/rohan/medium",
        "model": "hi_IN-rohan-medium.onnx",
        "model_size": 63221984,
        "model_sha256": "e82106e40596a508ee0fabea75cdcd0386cb2a7df87a26e81aef9b08d79eb592",
        "config": "hi_IN-rohan-medium.onnx.json",
        "config_size": 6357,
        "card_size": 501,
    },
    "kn": {
        "directory": "kn/kn_IN/google/medium",
        "model": "kn_IN-google-medium.onnx",
        "model_size": 76841907,
        "model_sha256": "f64afb21c0545537f03606f86ea9870235184da53947b4f7c3d4286fb5a9a7b3",
        "config": "kn_IN-google-medium.onnx.json",
        "config_size": 7148,
        "card_size": 471,
    },
    "te": {
        "directory": "te/te_IN/google/medium",
        "model": "te_IN-google-medium.onnx",
        "model_size": 76829619,
        "model_sha256": "fee5f3cb88cb8658172b27e06e931da20fe4edb6b82138dbb9f3c3ccba7316d0",
        "config": "te_IN-google-medium.onnx.json",
        "config_size": 6981,
        "card_size": 470,
    },
    "ta": {
        "directory": "ta/ta_IN/google/medium",
        "model": "ta_IN-google-medium.onnx",
        "model_size": 76831667,
        "model_sha256": "1a2c7e0e2aa79dc5992dd4c09a49e780d6604faa71b9e2219d0ea863c760f523",
        "config": "ta_IN-google-medium.onnx.json",
        "config_size": 7036,
        "card_size": 469,
    },
}


def download_file(repo_path: str, destination: Path, expected_size: int, expected_sha256: str | None = None) -> None:
    if destination.exists():
        existing_size = destination.stat().st_size
        if existing_size == expected_size:
            if expected_sha256 is None or hashlib.sha256(destination.read_bytes()).hexdigest() == expected_sha256:
                return

    url = f"https://huggingface.co/rhasspy/piper-voices/resolve/{VOICE_REVISION}/{repo_path}?download=true"
    temporary_path = destination.with_suffix(destination.suffix + ".part")
    digest = hashlib.sha256()
    size = 0

    try:
        with urllib.request.urlopen(url, timeout=180) as response, temporary_path.open("wb") as output:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                digest.update(chunk)
                output.write(chunk)

        if size != expected_size:
            raise RuntimeError(f"Unexpected size for {destination.name}: {size} bytes.")
        if expected_sha256 and digest.hexdigest() != expected_sha256:
            raise RuntimeError(f"Checksum verification failed for {destination.name}.")
        os.replace(temporary_path, destination)
    except Exception:
        temporary_path.unlink(missing_ok=True)
        raise


def main() -> int:
    for language, voice in VOICES.items():
        voice_dir = OUTPUT_DIR / language
        voice_dir.mkdir(parents=True, exist_ok=True)

        files = (
            (voice["model"], voice["model_size"], voice["model_sha256"]),
            (voice["config"], voice["config_size"], None),
            ("MODEL_CARD", voice["card_size"], None),
        )
        for filename, size, checksum in files:
            destination = voice_dir / filename
            repo_path = f'{voice["directory"]}/{filename}'
            print(f"Downloading {language}: {filename}", flush=True)
            download_file(repo_path, destination, size, checksum)

    print(f"Verified Piper voices are available in {OUTPUT_DIR}", flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"Piper voice download failed: {error}", file=sys.stderr)
        raise SystemExit(1)
