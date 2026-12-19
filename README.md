# Mosamukta AI

**Beyond Fraud Detection: Verify, Prevent, Protect and Recover.**

Mosamukta AI is a multilingual financial fraud protection platform designed to help users detect fake loan offers, suspicious links, scam screenshots, and fraudulent financial requests across **English, Kannada, Hindi, Tamil, and Telugu**.

## Technology Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, Lucide Icons
- **Backend:** Node.js, Express 5, TypeScript
- **AI Engine:** Groq API (`openai/gpt-oss-120b` for text/link/chat analysis, `qwen/qwen3.8-27b` for vision/screenshot analysis)
- **Multilingual Voice:** Mithi Tiny runs locally in the browser for English, Hindi, Kannada, Telugu, Tamil, Bengali, Gujarati, Malayalam, Marathi, Odia, and Punjabi. Browser speech recognition remains available in the existing five-language selector.
- **Storage:** JSON file-based persistence for community Feed (`data/feed-db.json` by default)

## Local Development

1. **Install dependencies:**
   ```bash
   npm ci
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env` and add your keys:
   ```env
   GROQ_API_KEY=your_actual_groq_api_key
   GROQ_TEXT_MODEL=openai/gpt-oss-120b
   GROQ_VISION_MODEL=qwen/qwen3.8-27b
   PORT=8787
   NODE_ENV=development
   ```

3. **Run in development mode:**
   - Terminal 1 (Backend API server):
     ```bash
     npm run server
     ```
   - Terminal 2 (Vite frontend dev server):
     ```bash
     npm run dev
     ```

## Environment Variables

| Variable | Required | Description | Default |
|---|---|---|---|
| `GROQ_API_KEY` | Yes | Groq API key (backend only, never exposed to frontend) | — |
| `GROQ_TEXT_MODEL` | No | Groq text model ID | `openai/gpt-oss-120b` |
| `GROQ_VISION_MODEL` | No | Groq vision model ID | `qwen/qwen3.8-27b` |
| `SARVAM_API_KEY` | No | Optional legacy server-side TTS fallback; not used by the app's voice controls | — |
| `SARVAM_TTS_MODEL` | No | Optional legacy server-side TTS fallback model | `bulbul:v3` |
| `SARVAM_TTS_SPEAKER` | No | Optional legacy server-side TTS fallback speaker | `priya` |
| `GOOGLE_TTS_API_KEY` | No | Optional legacy server-side TTS fallback; not used by the app's voice controls | — |
| `PORT` | No | Local backend server port | `8787` |
| `NODE_ENV` | No | `development` or `production` | `development` |
| `ALLOWED_ORIGINS` | No | Comma-separated extra CORS origins if needed | — |
| `GOOGLE_SEARCH_API_KEY` | No | Optional Google Custom Search API key for live Feed news | — |
| `GOOGLE_SEARCH_CX` | No | Optional Google Custom Search Engine ID | — |
| `INSTAGRAM_ACCESS_TOKEN` | No | Optional Instagram Graph API token for Feed | — |
| `VITE_PUBLIC_APP_URL` | No | Optional public HTTPS URL for sharing in Settings | — |

## Deploy to Render

The included `render.yaml` configures one Node.js web service that builds the React app and serves it from the Express backend.

1. Push this project to a Git provider and create a Render **Blueprint** from the repository. Render will read `render.yaml`.
2. Set `GROQ_API_KEY` when prompted by the Blueprint. It is required for AI analysis and chat.
3. No TTS API key is needed. On first use, the browser downloads the pinned Mithi Tiny assets and caches them locally. Text is synthesized in a browser worker and is not sent to a TTS API. Browser speech recognition remains available in the existing language selector.
4. Deploy. The service builds with `npm ci && npm run build`, starts with `npm start`, and exposes `/api/health` as its health check.

The first voice request also downloads browser runtime assets from jsDelivr. Model and runtime downloads are cached by the browser where supported; CPU speed and memory availability vary by device.

Speak reads the full response at the model's normal speed, so long analysis or assistant replies can take a minute or more. Use Stop to interrupt playback; Render CPU resources do not affect browser-side speech generation.

Optional environment variables such as `GROQ_TEXT_MODEL` and `GROQ_VISION_MODEL` can be set in the Render service settings. `ALLOWED_ORIGINS` is only needed when allowing a separate frontend origin. The legacy `/api/tts` route remains available during development, but the app's Speak controls do not call it.

The community Feed uses a JSON file. Render's local filesystem is ephemeral, so its data can be lost when the service restarts or redeploys. For persistent Feed data, attach a Render persistent disk and set `FEED_DB_PATH` to a file on its mount path (for example, `/var/data/feed-db.json`).

## Troubleshooting

- **Groq AI Unavailable:** Verify `GROQ_API_KEY` is set in `.env` (local) or the Render service's **Environment** settings (without quotes) and run **Settings → Test Groq Connection**.
- **Local Voice Unavailable:** Use a current browser with WebAssembly, module Workers, and `DecompressionStream`, and allow the first model download from Hugging Face and jsDelivr. No TTS API key is required.
- **Unknown `/api/*` routes:** All `/api/*` routes return JSON `404` errors if unmatched.
