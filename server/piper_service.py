#!/usr/bin/env python3
"""Private HTTP worker for CPU-only Piper speech synthesis."""

from __future__ import annotations

import gc
import json
import os
import re
import select
import socket
import subprocess
import sys
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from typing import Any

MAX_TEXT_LENGTH = 4000
MAX_BODY_SIZE = 24 * 1024
SPEECH_LENGTH_SCALE = 0.9
SENTENCE_SILENCE_SECONDS = 0.08
ROOT_DIR = Path(__file__).resolve().parents[1]
MODEL_DIR = Path(os.environ.get("PIPER_MODEL_DIR", ROOT_DIR / "piper_models"))
PACKAGE_DIR = ROOT_DIR / ".piper-python"
if PACKAGE_DIR.is_dir():
    sys.path.insert(0, str(PACKAGE_DIR))
PORT = int(os.environ.get("PIPER_PORT", "8788"))

VOICE_CONFIGS = {
    "en": {"name": "en_US-joe-medium", "directory": "en", "filename": "en_US-joe-medium.onnx"},
    "hi": {"name": "hi_IN-rohan-medium", "directory": "hi", "filename": "hi_IN-rohan-medium.onnx"},
    "kn": {"name": "kn_IN-google-medium", "directory": "kn", "filename": "kn_IN-google-medium.onnx"},
    "te": {"name": "te_IN-google-medium", "directory": "te", "filename": "te_IN-google-medium.onnx"},
    "ta": {"name": "ta_IN-google-medium", "directory": "ta", "filename": "ta_IN-google-medium.onnx"},
}

MODEL_LOCK = threading.Lock()
LOADED_LANGUAGE: str | None = None
LOADED_VOICE: Any = None


class RequestError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


def normalize_request(payload: Any) -> tuple[str, str]:
    if not isinstance(payload, dict):
        raise RequestError(400, "INVALID_INPUT", "A JSON object is required.")

    raw_text = payload.get("text")
    if not isinstance(raw_text, str):
        raise RequestError(400, "INVALID_INPUT", "Text is required for speech synthesis.")

    text = re.sub(r"\s+", " ", raw_text).strip()
    if not text:
        raise RequestError(400, "INVALID_INPUT", "Text is required for speech synthesis.")
    if len(text) > MAX_TEXT_LENGTH:
        raise RequestError(413, "TEXT_TOO_LONG", f"Text must be {MAX_TEXT_LENGTH} characters or fewer.")

    language = payload.get("lang")
    if not isinstance(language, str) or language not in VOICE_CONFIGS:
        raise RequestError(400, "UNSUPPORTED_LANGUAGE", "The selected language is not supported by Piper.")

    return text, language


def get_health() -> dict[str, Any]:
    models_present = all(
        (MODEL_DIR / config["directory"] / config["filename"]).is_file()
        and (MODEL_DIR / config["directory"] / f'{config["filename"]}.json').is_file()
        for config in VOICE_CONFIGS.values()
    )
    with MODEL_LOCK:
        loaded_voice = LOADED_VOICE is not None
        loaded_language = LOADED_LANGUAGE
    return {
        "provider": "piper",
        "model": "rhasspy/piper-voices",
        "configured": models_present,
        "modelLoaded": loaded_voice,
        "loadedLanguage": loaded_language,
        "availableLanguages": list(VOICE_CONFIGS),
        "device": "CPU",
        "ready": loaded_voice,
    }


def ensure_voice_models() -> None:
    missing = [
        language
        for language, config in VOICE_CONFIGS.items()
        if not (MODEL_DIR / config["directory"] / config["filename"]).is_file()
        or not (MODEL_DIR / config["directory"] / f'{config["filename"]}.json').is_file()
    ]
    if not missing:
        return

    downloader = ROOT_DIR / "scripts" / "download_piper_voices.py"
    if not downloader.is_file():
        raise RuntimeError("Piper voice models are missing and the downloader is unavailable.")

    print(
        f"Piper voice models are missing for {', '.join(missing)}; downloading at worker startup.",
        flush=True,
    )
    result = subprocess.run(
        [sys.executable, str(downloader)],
        cwd=ROOT_DIR,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError("Piper voice model download failed during worker startup.")

    missing = [
        language
        for language, config in VOICE_CONFIGS.items()
        if not (MODEL_DIR / config["directory"] / config["filename"]).is_file()
        or not (MODEL_DIR / config["directory"] / f'{config["filename"]}.json').is_file()
    ]
    if missing:
        raise RuntimeError(f"Piper voice models are still missing for {', '.join(missing)}.")


class ClientDisconnected(Exception):
    pass


def synthesize_wav(text: str, language: str, is_client_disconnected=lambda: False) -> bytes:
    global LOADED_LANGUAGE, LOADED_VOICE

    with MODEL_LOCK:
        if LOADED_LANGUAGE != language or LOADED_VOICE is None:
            config = VOICE_CONFIGS[language]
            model_path = MODEL_DIR / config["directory"] / config["filename"]
            if not model_path.is_file() or not model_path.with_name(model_path.name + ".json").is_file():
                raise RequestError(503, "TTS_MODEL_MISSING", "The Piper voice model is not installed.")

            old_voice = LOADED_VOICE
            LOADED_VOICE = None
            LOADED_LANGUAGE = None
            del old_voice
            gc.collect()

            try:
                from piper_tts import PiperVoice, SynthesisConfig

                LOADED_VOICE = PiperVoice.load(str(model_path), use_cuda=False)
                LOADED_LANGUAGE = language
                synthesis_config = SynthesisConfig(
                    speaker_id=0,
                    length_scale=SPEECH_LENGTH_SCALE,
                )
            except Exception as error:
                LOADED_VOICE = None
                LOADED_LANGUAGE = None
                raise RequestError(503, "TTS_MODEL_LOAD_FAILED", "The Piper voice model could not be loaded.") from error
        else:
            from piper_tts import SynthesisConfig

            synthesis_config = SynthesisConfig(
                speaker_id=0,
                length_scale=SPEECH_LENGTH_SCALE,
            )

        output = BytesIO()
        try:
            with wave.open(output, "wb") as wav_file:
                has_audio = False
                for chunk in LOADED_VOICE.synthesize(text, syn_config=synthesis_config):
                    if is_client_disconnected():
                        raise ClientDisconnected()
                    if not has_audio:
                        wav_file.setframerate(chunk.sample_rate)
                        wav_file.setsampwidth(chunk.sample_width)
                        wav_file.setnchannels(chunk.sample_channels)
                        has_audio = True
                    wav_file.writeframes(chunk.audio_int16_bytes)
                    silence_samples = int(chunk.sample_rate * SENTENCE_SILENCE_SECONDS)
                    wav_file.writeframes(b"\0" * silence_samples * chunk.sample_width * chunk.sample_channels)
                if not has_audio:
                    raise RequestError(502, "TTS_INVALID_AUDIO", "Piper returned empty audio.")
        except ClientDisconnected:
            raise
        except Exception as error:
            raise RequestError(502, "TTS_SYNTHESIS_FAILED", "Piper could not generate speech for this text.") from error

        audio = output.getvalue()
        if not audio.startswith(b"RIFF") or len(audio) <= 44:
            raise RequestError(502, "TTS_INVALID_AUDIO", "Piper returned invalid audio.")
        return audio


class PiperRequestHandler(BaseHTTPRequestHandler):
    server_version = "PiperTTS"
    sys_version = ""

    def log_message(self, _format: str, *_args: Any) -> None:
        return

    def send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def client_disconnected(self) -> bool:
        try:
            readable, _, _ = select.select([self.connection], [], [], 0)
            return bool(readable and self.connection.recv(1, socket.MSG_PEEK) == b"")
        except (OSError, ValueError):
            return True

    def do_GET(self) -> None:
        if self.path != "/health":
            self.send_json(404, {"ok": False, "code": "NOT_FOUND", "error": "Not found."})
            return
        health = get_health()
        self.send_json(200, {"ok": True, **health})

    def do_POST(self) -> None:
        if self.path != "/synthesize":
            self.send_json(404, {"ok": False, "code": "NOT_FOUND", "error": "Not found."})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > MAX_BODY_SIZE:
                raise RequestError(413, "REQUEST_TOO_LARGE", "The TTS request body is too large.")
            if self.headers.get_content_type() != "application/json":
                raise RequestError(415, "INVALID_CONTENT_TYPE", "A JSON request body is required.")

            payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
            text, language = normalize_request(payload)
            audio = synthesize_wav(text, language, self.client_disconnected)
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(audio)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-TTS-Language", language)
            self.send_header("X-TTS-Voice", VOICE_CONFIGS[language]["name"])
            self.end_headers()
            self.wfile.write(audio)
        except RequestError as error:
            self.send_json(error.status, {"ok": False, "code": error.code, "error": str(error)})
        except (UnicodeDecodeError, json.JSONDecodeError):
            self.send_json(400, {"ok": False, "code": "INVALID_JSON", "error": "Malformed JSON request body."})
        except (BrokenPipeError, ConnectionResetError):
            return
        except ClientDisconnected:
            return
        except Exception as error:
            print(f"Piper request failed ({type(error).__name__}).", file=os.sys.stderr, flush=True)
            if not self.wfile.closed:
                self.send_json(500, {"ok": False, "code": "TTS_UNAVAILABLE", "error": "Piper is unavailable."})


def main() -> None:
    if not 1 <= PORT <= 65535:
        raise ValueError("PIPER_PORT must be between 1 and 65535.")
    ensure_voice_models()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), PiperRequestHandler)
    print(f"Piper worker listening on 127.0.0.1:{PORT}.", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
