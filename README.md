# Mosamukta AI

**Beyond Fraud Detection: Verify, Prevent, Protect and Recover.**

Mosamukta AI is a multilingual financial fraud protection platform designed to help users detect fake loan offers, suspicious links, scam screenshots, and fraudulent financial requests across **English, Kannada, Hindi, Tamil, and Telugu**.

## Technology Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, Lucide Icons
- **Backend:** Node.js, Express 5, TypeScript
- **AI Engine:** Groq API (`openai/gpt-oss-120b` for text/link/chat analysis, `qwen/qwen3.8-27b` for vision/screenshot analysis)
- **Multilingual Voice:** Browser Speech Recognition + Cloud TTS (Sarvam AI / Google Cloud TTS) for `en-IN`, `hi-IN`, `te-IN`, `kn-IN`, and `ta-IN`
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
   SARVAM_API_KEY=your_actual_sarvam_api_key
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
| `SARVAM_API_KEY` | Recommended | Sarvam AI key for multilingual Cloud TTS (`en-IN`, `hi-IN`, `te-IN`, `kn-IN`, `ta-IN`) | — |
| `SARVAM_TTS_MODEL` | No | Sarvam AI TTS model | `bulbul:v3` |
| `SARVAM_TTS_SPEAKER` | No | Sarvam AI TTS speaker voice | `priya` |
| `GOOGLE_TTS_API_KEY` | Optional | Google Cloud Text-to-Speech API key (alternative Cloud TTS provider) | — |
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
3. Optionally add `SARVAM_API_KEY` (recommended for Indian languages) or `GOOGLE_TTS_API_KEY` to enable cloud voice playback. Browser speech recognition and browser speech synthesis remain available without these keys.
4. Deploy. The service builds with `npm ci && npm run build`, starts with `npm start`, and exposes `/api/health` as its health check.

Optional environment variables such as `GROQ_TEXT_MODEL`, `GROQ_VISION_MODEL`, `SARVAM_TTS_MODEL`, and `SARVAM_TTS_SPEAKER` can be set in the Render service settings. `ALLOWED_ORIGINS` is only needed when allowing a separate frontend origin.

The community Feed uses a JSON file. Render's local filesystem is ephemeral, so its data can be lost when the service restarts or redeploys. For persistent Feed data, attach a Render persistent disk and set `FEED_DB_PATH` to a file on its mount path (for example, `/var/data/feed-db.json`).

## Troubleshooting

- **Groq AI Unavailable:** Verify `GROQ_API_KEY` is set in `.env` (local) or the Render service's **Environment** settings (without quotes) and run **Settings → Test Groq Connection**.
- **Regional Voice Unavailable:** Set `SARVAM_API_KEY` or `GOOGLE_TTS_API_KEY` on the server for `kn-IN`, `te-IN`, `hi-IN`, `ta-IN`, and `en-IN` playback without requiring OS voices.
- **Unknown `/api/*` routes:** All `/api/*` routes return JSON `404` errors if unmatched.
