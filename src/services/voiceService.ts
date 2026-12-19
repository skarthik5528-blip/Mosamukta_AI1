import type { UILanguage } from '../types/analysis';
import { getApiBaseUrl } from './groqClient';

export const LANGUAGE_DISPLAY_NAMES: Record<UILanguage, string> = {
  en: 'English',
  kn: 'Kannada',
  hi: 'Hindi',
  te: 'Telugu',
  ta: 'Tamil',
};

const MAX_TEXT_LENGTH = 4000;
const PIPER_VOICE_NAMES: Record<UILanguage, string> = {
  en: 'en_US-joe-medium',
  hi: 'hi_IN-rohan-medium',
  kn: 'kn_IN-google-medium',
  te: 'te_IN-google-medium',
  ta: 'ta_IN-google-medium',
};

export function detectSpeechLanguage(text: string, preferredLang: UILanguage): UILanguage {
  if (!text) return preferredLang;

  const counts: Array<{ lang: UILanguage; count: number }> = [
    { lang: 'hi', count: (text.match(/[\u0900-\u097F]/g) || []).length },
    { lang: 'te', count: (text.match(/[\u0C00-\u0C7F]/g) || []).length },
    { lang: 'kn', count: (text.match(/[\u0C80-\u0CFF]/g) || []).length },
    { lang: 'ta', count: (text.match(/[\u0B80-\u0BFF]/g) || []).length },
  ];

  counts.sort((a, b) => b.count - a.count);
  return counts[0].count >= 2 ? counts[0].lang : preferredLang;
}

function cleanTextForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>~]/g, ' ')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface SpeakResult {
  voiceName: string | null;
  spokenLang: UILanguage;
  voiceUnavailable: boolean;
  fallbackMessage?: string;
}

let activeAudio: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;
let activeTtsAbort: AbortController | null = null;

function cleanupActiveAudio(): void {
  if (activeTtsAbort) {
    activeTtsAbort.abort();
    activeTtsAbort = null;
  }
  if (activeAudio) {
    const audio = activeAudio;
    activeAudio = null;
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio.src = '';
  }
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
}

async function readError(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as { error?: unknown };
    if (typeof payload.error === 'string' && payload.error.trim()) return payload.error;
  } catch {
    // The backend may return a non-JSON error response.
  }
  return 'Piper could not generate speech. Please try again.';
}

export async function speakWithPiperTts(
  text: string,
  uiLang: UILanguage,
  onEnd?: () => void
): Promise<SpeakResult> {
  cleanupActiveAudio();
  const spokenLang = detectSpeechLanguage(text, uiLang);
  const spokenText = cleanTextForSpeech(text);

  if (!spokenText) {
    onEnd?.();
    return {
      voiceName: null,
      spokenLang,
      voiceUnavailable: true,
      fallbackMessage: 'Nothing to speak.',
    };
  }
  if (spokenText.length > MAX_TEXT_LENGTH) {
    onEnd?.();
    return {
      voiceName: null,
      spokenLang,
      voiceUnavailable: true,
      fallbackMessage: `Text is too long to speak. Limit it to ${MAX_TEXT_LENGTH.toLocaleString()} characters.`,
    };
  }
  if (typeof window === 'undefined' || typeof Audio === 'undefined') {
    onEnd?.();
    return {
      voiceName: null,
      spokenLang,
      voiceUnavailable: true,
      fallbackMessage: 'Audio playback is not supported in this browser.',
    };
  }

  const controller = new AbortController();
  activeTtsAbort = controller;

  try {
    const response = await fetch(`${getApiBaseUrl()}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: spokenText, lang: spokenLang }),
      signal: controller.signal,
    });

    if (controller.signal.aborted) {
      return { voiceName: null, spokenLang, voiceUnavailable: false };
    }
    if (!response.ok) {
      const fallbackMessage = await readError(response);
      onEnd?.();
      return { voiceName: null, spokenLang, voiceUnavailable: true, fallbackMessage };
    }
    if (response.headers.get('content-type')?.split(';')[0].trim() !== 'audio/wav') {
      onEnd?.();
      return {
        voiceName: null,
        spokenLang,
        voiceUnavailable: true,
        fallbackMessage: 'Piper returned an unsupported audio format.',
      };
    }

    const audioBlob = await response.blob();
    if (controller.signal.aborted) {
      return { voiceName: null, spokenLang, voiceUnavailable: false };
    }
    activeTtsAbort = null;

    const objectUrl = URL.createObjectURL(audioBlob);
    activeObjectUrl = objectUrl;
    const audio = new Audio(objectUrl);
    activeAudio = audio;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (activeAudio === audio) activeAudio = null;
      if (activeObjectUrl === objectUrl) {
        URL.revokeObjectURL(objectUrl);
        activeObjectUrl = null;
      }
      onEnd?.();
    };

    audio.onended = finish;
    audio.onerror = finish;
    try {
      await audio.play();
    } catch {
      cleanupActiveAudio();
      onEnd?.();
      return {
        voiceName: null,
        spokenLang,
        voiceUnavailable: true,
        fallbackMessage: 'The browser could not play the generated WAV audio.',
      };
    }
    return {
      voiceName: `Piper (${PIPER_VOICE_NAMES[spokenLang]})`,
      spokenLang,
      voiceUnavailable: false,
    };
  } catch (error) {
    if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      return { voiceName: null, spokenLang, voiceUnavailable: false };
    }
    onEnd?.();
    return {
      voiceName: null,
      spokenLang,
      voiceUnavailable: true,
      fallbackMessage: 'Piper speech is unavailable. Check the server connection and try again.',
    };
  } finally {
    if (activeTtsAbort === controller) activeTtsAbort = null;
  }
}

export function stopSpeaking(): void {
  cleanupActiveAudio();
}
