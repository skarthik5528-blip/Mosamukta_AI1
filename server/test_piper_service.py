import tempfile
import unittest
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

from piper_tts import PiperVoice

from server.piper_service import (
    MAX_TEXT_LENGTH,
    ROOT_DIR,
    VOICE_CONFIGS,
    RequestError,
    ensure_voice_models,
    normalize_request,
    synthesize_wav,
)


class PiperRequestValidationTests(unittest.TestCase):
    def test_normalizes_text_and_keeps_the_requested_language(self):
        text, language = normalize_request({"text": "  ಸಾಲ  ಪಡೆಯಲು  ಶುಲ್ಕ ಕೊಡಬೇಡಿ  ", "lang": "kn"})

        self.assertEqual(text, "ಸಾಲ ಪಡೆಯಲು ಶುಲ್ಕ ಕೊಡಬೇಡಿ")
        self.assertEqual(language, "kn")

    def test_rejects_empty_or_non_string_text(self):
        for payload in (
            {"text": " \n ", "lang": "en"},
            {"text": 12, "lang": "en"},
            None,
        ):
            with self.subTest(payload=payload):
                with self.assertRaises(RequestError) as raised:
                    normalize_request(payload)
                self.assertEqual(raised.exception.code, "INVALID_INPUT")

    def test_rejects_unsupported_language_without_falling_back(self):
        with self.assertRaises(RequestError) as raised:
            normalize_request({"text": "hello", "lang": "xx"})

        self.assertEqual(raised.exception.code, "UNSUPPORTED_LANGUAGE")

    def test_rejects_text_over_the_configured_limit(self):
        with self.assertRaises(RequestError) as raised:
            normalize_request({"text": "x" * (MAX_TEXT_LENGTH + 1), "lang": "en"})

        self.assertEqual(raised.exception.status, 413)
        self.assertEqual(raised.exception.code, "TEXT_TOO_LONG")

    def test_reports_a_missing_voice_model(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            with (
                patch("server.piper_service.MODEL_DIR", Path(temp_dir)),
                patch("server.piper_service.LOADED_VOICE", None),
                patch("server.piper_service.LOADED_LANGUAGE", None),
            ):
                with self.assertRaises(RequestError) as raised:
                    synthesize_wav("A short sentence.", "en")

        self.assertEqual(raised.exception.status, 503)
        self.assertEqual(raised.exception.code, "TTS_MODEL_MISSING")

    def test_reports_model_load_failure_without_exposing_runtime_details(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            voice_dir = Path(temp_dir) / "en"
            voice_dir.mkdir()
            model_path = voice_dir / "en_US-joe-medium.onnx"
            model_path.write_bytes(b"test")
            model_path.with_name(model_path.name + ".json").write_text("{}", encoding="utf-8")

            with (
                patch("server.piper_service.MODEL_DIR", Path(temp_dir)),
                patch("server.piper_service.LOADED_VOICE", None),
                patch("server.piper_service.LOADED_LANGUAGE", None),
                patch.object(PiperVoice, "load", side_effect=RuntimeError("private runtime detail")),
            ):
                with self.assertRaises(RequestError) as raised:
                    synthesize_wav("A short sentence.", "en")

        self.assertEqual(raised.exception.status, 503)
        self.assertEqual(raised.exception.code, "TTS_MODEL_LOAD_FAILED")
        self.assertEqual(str(raised.exception), "The Piper voice model could not be loaded.")

    def test_downloads_missing_models_once_at_startup(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_dir = Path(temp_dir)

            def download_models(*_args, **_kwargs):
                for config in VOICE_CONFIGS.values():
                    voice_dir = model_dir / config["directory"]
                    voice_dir.mkdir(parents=True, exist_ok=True)
                    (voice_dir / config["filename"]).write_bytes(b"model")
                    (voice_dir / f'{config["filename"]}.json').write_text("{}", encoding="utf-8")
                return subprocess.CompletedProcess([], 0)

            with (
                patch("server.piper_service.MODEL_DIR", model_dir),
                patch("server.piper_service.subprocess.run", side_effect=download_models) as download,
            ):
                ensure_voice_models()
                ensure_voice_models()

        download.assert_called_once_with(
            [sys.executable, str(ROOT_DIR / "scripts" / "download_piper_voices.py")],
            cwd=ROOT_DIR,
            check=False,
        )

    def test_reports_failed_startup_model_download(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            with (
                patch("server.piper_service.MODEL_DIR", Path(temp_dir)),
                patch(
                    "server.piper_service.subprocess.run",
                    return_value=subprocess.CompletedProcess([], 1),
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, "download failed"):
                    ensure_voice_models()


if __name__ == "__main__":
    unittest.main()
