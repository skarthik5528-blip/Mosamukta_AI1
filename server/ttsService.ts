import type { UILanguage } from '../src/types/analysis.js';
import { PIPER_SERVICE_URL } from './piperBridge.js';

export const MAX_TTS_TEXT_LENGTH = 4000;
export const TTS_LANGUAGE_CODES: readonly UILanguage[] = ['en', 'hi', 'kn', 'te', 'ta'];

const VOICE_NAMES: Record<UILanguage, string> = {
  en: 'en_US-joe-medium',
  hi: 'hi_IN-rohan-medium',
  kn: 'kn_IN-google-medium',
  te: 'te_IN-google-medium',
  ta: 'ta_IN-google-medium',
};

export interface TtsSynthesisResult {
  ok: boolean;
  status: number;
  code?: string;
  errorMessage?: string;
  audio?: Buffer;
  mimeType?: 'audio/wav';
  voiceName?: string;
  languageCode?: string;
}

export interface PiperHealth {
  provider: 'piper';
  model: 'rhasspy/piper-voices';
  configured: boolean;
  modelLoaded: boolean;
  loadedLanguage: UILanguage | null;
  availableLanguages: UILanguage[];
  device: 'CPU';
  ready: boolean;
  status: 'available' | 'unavailable';
}

function isLanguage(raw: unknown): raw is UILanguage {
  return typeof raw === 'string' && TTS_LANGUAGE_CODES.includes(raw as UILanguage);
}

function cleanText(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
}

function errorResult(status: number, code: string, errorMessage: string, language?: UILanguage): TtsSynthesisResult {
  return { ok: false, status, code, errorMessage, languageCode: language };
}

export async function synthesizePiperSpeech(
  params: { text: unknown; lang?: unknown },
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<TtsSynthesisResult> {
  const text = cleanText(params.text);
  if (!text) {
    return errorResult(400, 'INVALID_INPUT', 'Text is required for speech synthesis.');
  }
  if (text.length > MAX_TTS_TEXT_LENGTH) {
    return errorResult(
      413,
      'TEXT_TOO_LONG',
      `Text must be ${MAX_TTS_TEXT_LENGTH.toLocaleString()} characters or fewer.`
    );
  }
  if (!isLanguage(params.lang)) {
    return errorResult(400, 'UNSUPPORTED_LANGUAGE', 'The selected language is not supported by Piper.');
  }

  const language = params.lang;
  try {
    const response = await fetchImpl(`${PIPER_SERVICE_URL}/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, lang: language }),
      signal,
    });

    if (!response.ok) {
      let payload: { code?: string; error?: string } = {};
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        payload = {};
      }
      return errorResult(
        response.status >= 400 && response.status < 500 ? response.status : 503,
        payload.code || 'TTS_UNAVAILABLE',
        payload.error || 'Piper could not generate speech. Please try again.',
        language
      );
    }

    const audio = Buffer.from(await response.arrayBuffer());
    if (
      response.headers.get('content-type')?.split(';')[0].trim() !== 'audio/wav' ||
      audio.length <= 44 ||
      audio.subarray(0, 4).toString('ascii') !== 'RIFF'
    ) {
      return errorResult(502, 'TTS_INVALID_AUDIO', 'Piper returned invalid audio.', language);
    }

    return {
      ok: true,
      status: 200,
      audio,
      mimeType: 'audio/wav',
      voiceName: VOICE_NAMES[language],
      languageCode: language,
    };
  } catch {
    return errorResult(503, 'TTS_UNAVAILABLE', 'The Piper speech service is unavailable.', language);
  }
}

export async function getPiperHealth(fetchImpl: typeof fetch = fetch): Promise<PiperHealth> {
  try {
    const response = await fetchImpl(`${PIPER_SERVICE_URL}/health`);
    if (!response.ok) throw new Error('Piper health request failed.');
    const health = (await response.json()) as Omit<PiperHealth, 'status'>;
    return { ...health, status: 'available' };
  } catch {
    return {
      provider: 'piper',
      model: 'rhasspy/piper-voices',
      configured: false,
      modelLoaded: false,
      loadedLanguage: null,
      availableLanguages: [...TTS_LANGUAGE_CODES],
      device: 'CPU',
      ready: false,
      status: 'unavailable',
    };
  }
}
