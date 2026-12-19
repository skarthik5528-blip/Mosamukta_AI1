# Mosamukta AI

**Beyond Fraud Detection: Verify, Prevent, Protect and Recover.**

Mosamukta AI is a multilingual financial fraud protection platform designed to help users detect fake loan offers, suspicious links, scam screenshots, and fraudulent financial requests across **English, Kannada, Hindi, Tamil, and Telugu**.

## Technology Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, Lucide Icons
- **Backend:** Node.js, Express 5, TypeScript
- **AI Engine:** Groq API (`openai/gpt-oss-120b` for text/link/chat analysis, `qwen/qwen3.8-27b` for vision/screenshot analysis)
- **Speech:** Piper TTS 1.9.2 with ONNX Runtime 1.23.2 on the backend
- **Storage:** JSON file-based persistence for community Feed (`data/feed-db.json` by default)

## Local Development

1. **Install Node dependencies:**
   ```bash
   npm ci
   ```

2. **Install Piper and its pinned voice models:**

   Windows PowerShell:
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   .\.venv\Scripts\python.exe scripts\download_piper_voices.py
   ```

   macOS/Linux:
   ```bash
   python3 -m venv .venv
   .venv/bin/python -m pip install -r requirements.txt
   .venv/bin/python scripts/download_piper_voices.py
   ```

   Voice models are downloaded once into the ignored `piper_models/` directory. They are not downloaded during speech requests.

3. **Configure environment variables:**
   Copy `.env.example` to `.env` and add your Groq API key:
   ```env
   GROQ_API_KEY=your_actual_groq_api_key
   PORT=8787
   NODE_ENV=development
   ```

4. **Run the application:**
   - Terminal 1 (backend API and Piper worker):
     ```bash
     npm run server
     ```
   - Terminal 2 (Vite frontend):
     ```bash
     npm run dev
     ```

   The first speech request loads only its selected voice model. That model stays loaded and is reused until a request switches languages.

## Piper Voices and Licensing

| App language | Piper model | Speaker |
|---|---|---|
| English | `en_US-joe-medium` | Joe, single speaker |
| Hindi | `hi_IN-rohan-medium` | Rohan, single speaker |
| Kannada | `kn_IN-google-medium` | Speaker ID 0 |
| Telugu | `te_IN-google-medium` | Speaker ID 0 |
| Tamil | `ta_IN-google-medium` | Speaker ID 0 |

Model files are pinned to a Piper voice-catalog revision and checked against their SHA-256 hashes during download. The matching `MODEL_CARD` files are included beside each model in `piper_models/`.

The Piper engine is GPL-3.0-or-later. Voice model licenses are separate: Joe is CC0; the Kannada, Telugu, and Tamil Google voices are CC BY-SA 4.0 and are fine-tuned from the CC BY 4.0 Hi-Fi TTS base; the Hindi Rohan voice has the IIT Madras Indic TTS license. Review the bundled model cards and the upstream [Piper licensing notes](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/LICENSING.md) before commercial use or redistribution. Do not redistribute voice weights without their model cards.

## TTS API

- `POST /api/tts` accepts `{ "text": "...", "lang": "en|hi|kn|te|ta" }` and returns WAV audio.
- `GET /api/tts/health` reports the Piper provider, model availability, loaded language, and CPU device.
- Text is limited to 4,000 characters, requests are rate-limited to 10 per minute per client IP, and user text is not logged.
- Unsupported languages return an explicit error. Browser SpeechSynthesis and paid TTS APIs are not used as fallbacks.
- `GET /api/health` continues to report backend and Groq status, and now includes Piper readiness.

Run the API and worker in one terminal, then validate real WAV generation for all five languages:

```powershell
.\.venv\Scripts\python.exe -m unittest server.test_piper_service
.\.venv\Scripts\python.exe scripts\smoke_test_piper.py
```

The smoke test checks WAV format, non-empty audio, synthesis duration, and sample duration. Listen to the samples yourself to assess pronunciation; successful file generation alone does not establish pronunciation quality.

## Environment Variables

| Variable | Required | Description | Default |
|---|---|---|---|
| `GROQ_API_KEY` | Yes | Groq API key, backend only | — |
| `GROQ_TEXT_MODEL` | No | Groq text model ID | `openai/gpt-oss-120b` |
| `GROQ_VISION_MODEL` | No | Groq vision model ID | `qwen/qwen3.8-27b` |
| `PORT` | No | Node/Express port | `8787` |
| `PIPER_PORT` | No | Private loopback port for the Python worker | `8788` |
| `PIPER_PYTHON` | No | Python executable override | `.venv` Python, then system Python |
| `NODE_ENV` | No | `development` or `production` | `development` |
| `ALLOWED_ORIGINS` | No | Comma-separated extra CORS origins if needed | — |
| `GOOGLE_SEARCH_API_KEY` | No | Optional Google Custom Search API key for live Feed news | — |
| `GOOGLE_SEARCH_CX` | No | Optional Google Custom Search Engine ID | — |
| `INSTAGRAM_ACCESS_TOKEN` | No | Optional Instagram Graph API token for Feed | — |
| `VITE_PUBLIC_APP_URL` | No | Optional public HTTPS URL for sharing in Settings | — |

## Deploy to Render

The included `render.yaml` keeps one Node web service. Its build installs Piper into a project-local Python package directory, downloads and verifies all five voice assets, then builds the existing Node application. The Node process starts the private Python worker; no separate Render service, TTS API key, or persistent disk is required for model files.

1. Push the project to the Git provider connected to Render and create/update the Blueprint.
2. Set `GROQ_API_KEY` in Render. No speech-service credentials are needed.
3. Deploy. The health check remains `/api/health`; Piper-specific details are available at `/api/tts/health`.
4. Confirm TTS health reports `configured: true`. `ready` becomes true after the first voice model has loaded.

**Render resources:** the existing Free web service has 0.1 CPU and 512 MB RAM. On this Windows development machine, the loaded Piper worker used about 234 MB working set and Node used about 69 MB; this is not a Render measurement. Piper uses CPU-only ONNX Runtime and keeps only one language model loaded at a time, but the ONNX session plus Node, Python, and runtime overhead may exceed 512 MB, and 0.1 CPU can make synthesis slow. The free instance is not a reliable production target for server-side TTS. Use at least Render's 1 CPU / 2 GB `1c-2g` web-service plan for practical testing; benchmark actual latency and memory after deployment. Local Windows synthesis took 5.9–9.7 seconds for the sample sentences; Render was not benchmarked. The build downloads about 358 MB of voice weights and includes them in the deploy artifact; runtime does not re-download them.

Groq remains exclusively responsible for analysis and chat. Piper only converts text already produced by the application into speech.

The community Feed uses a JSON file. Render's local filesystem is ephemeral, so its data can be lost when the service restarts or redeploys. For persistent Feed data, attach a Render persistent disk and set `FEED_DB_PATH` to a file on its mount path (for example, `/var/data/feed-db.json`).

## Troubleshooting

- **Groq AI unavailable:** Verify `GROQ_API_KEY` is set in `.env` (local) or Render's Environment settings.
- **Piper unavailable:** Check `/api/tts/health`, confirm all model files exist in `piper_models/`, and check the Node/Python worker logs.
- **Slow or failed synthesis:** The Free Render plan has very limited CPU and memory. Upgrade the service resources if model loading or generation fails.
- **Unknown `/api/*` routes:** All `/api/*` routes return JSON `404` errors if unmatched.
