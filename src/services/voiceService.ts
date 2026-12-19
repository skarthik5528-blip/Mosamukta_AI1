import type { UILanguage } from '../types/analysis';
import {
  speakWithMithi,
  stopMithiSpeech,
  type MithiLanguage,
  type MithiVoice,
} from './mithiTtsService';
import { getApiBaseUrl } from './groqClient';

const LANG_CODES: Record<UILanguage, string[]> = {
  en: ['en-IN', 'en-GB', 'en-US', 'en'],
  kn: ['kn-IN', 'kn'],
  hi: ['hi-IN', 'hi'],
  te: ['te-IN', 'te'],
  ta: ['ta-IN', 'ta'],
};

export const LANGUAGE_DISPLAY_NAMES: Record<UILanguage, string> = {
  en: 'English',
  kn: 'Kannada',
  hi: 'Hindi',
  te: 'Telugu',
  ta: 'Tamil',
};

const FEMALE_VOICE_HINTS = [
  'female',
  'woman',
  'lady',
  'neerja',
  'swara',
  'sapna',
  'kalpana',
  'heera',
  'priya',
  'shruti',
  'pallavi',
  'kalai',
  'kavya',
  'kanya',
  'lekha',
  'veena',
  'meera',
  'ananya',
  'aria',
  'jenny',
  'zira',
  'samantha',
  'karen',
  'victoria',
  'serena',
  'tessa',
  'moira',
];

const MALE_VOICE_HINTS = [
  'male',
  'ravi',
  'hemant',
  'prabhat',
  'madhur',
  'mohan',
  'gagan',
  'valluvar',
  'david',
  'mark',
  'george',
  'daniel',
  'alex',
  'rishi',
];

/**
 * Detects the dominant regional script in text (Hindi, Telugu, Kannada, Tamil)
 * so TTS and chat stay synchronized with the actual response/input language.
 */
export function detectSpeechLanguage(text: string, preferredLang: UILanguage): UILanguage {
  if (!text) return preferredLang;

  const counts: Array<{ lang: UILanguage; count: number }> = [
    { lang: 'hi', count: (text.match(/[\u0900-\u097F]/g) || []).length },
    { lang: 'te', count: (text.match(/[\u0C00-\u0C7F]/g) || []).length },
    { lang: 'kn', count: (text.match(/[\u0C80-\u0CFF]/g) || []).length },
    { lang: 'ta', count: (text.match(/[\u0B80-\u0BFF]/g) || []).length },
  ];

  counts.sort((a, b) => b.count - a.count);
  if (counts[0].count >= 2) {
    return counts[0].lang;
  }
  return preferredLang;
}

function cleanTextForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>~]/g, ' ')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreVoice(voice: SpeechSynthesisVoice, targetLangs: string[]): number {
  const vLang = voice.lang.toLowerCase();
  const vName = voice.name.toLowerCase();

  let score = 0;

  // Language match priority
  const exactIdx = targetLangs.findIndex((code) => vLang === code.toLowerCase());
  if (exactIdx !== -1) {
    score += 100 - exactIdx * 10;
  } else if (targetLangs.some((code) => vLang.startsWith(code.split('-')[0].toLowerCase()))) {
    score += 60;
  } else {
    return -1; // Language mismatch
  }

  // Prefer instant local voices first to avoid 3-5s cloud TTS startup latency,
  // while still preferring female voices above all.
  if (voice.localService) {
    score += 25;
  } else if (vName.includes('natural') || vName.includes('google')) {
    score += 10;
  }

  // Strongly prefer female voices
  if (FEMALE_VOICE_HINTS.some((hint) => vName.includes(hint))) {
    score += 50;
  }

  // Penalize known male voices
  if (MALE_VOICE_HINTS.some((hint) => vName.includes(hint))) {
    score -= 45;
  }

  return score;
}

export function selectFemaleVoice(
  voices: SpeechSynthesisVoice[],
  uiLang: UILanguage
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;

  const targetLangs = LANG_CODES[uiLang] || LANG_CODES.en;
  let bestVoice: SpeechSynthesisVoice | null = null;
  let bestScore = -1;

  for (const voice of voices) {
    const s = scoreVoice(voice, targetLangs);
    if (s > bestScore) {
      bestScore = s;
      bestVoice = voice;
    }
  }

  // Do NOT silently fall back to English when a regional language voice is missing;
  // callers handle missing voices with an explicit fallback message.
  return bestVoice;
}

let cachedVoices: SpeechSynthesisVoice[] = [];
let activeAudio: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;
let activeTtsAbort: AbortController | null = null;

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  cachedVoices = window.speechSynthesis.getVoices();
  window.speechSynthesis.addEventListener?.('voiceschanged', () => {
    cachedVoices = window.speechSynthesis.getVoices();
  });
}

function getVoicesSync(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return [];
  }
  const immediate = window.speechSynthesis.getVoices();
  if (immediate.length > 0) {
    cachedVoices = immediate;
    return immediate;
  }
  return cachedVoices;
}

function cleanupActiveAudio(): void {
  if (activeTtsAbort) {
    activeTtsAbort.abort();
    activeTtsAbort = null;
  }
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.src = '';
    } catch {
      // Ignore cleanup errors
    }
    activeAudio = null;
  }
  if (activeObjectUrl) {
    try {
      URL.revokeObjectURL(activeObjectUrl);
    } catch {
      // Ignore revoke errors
    }
    activeObjectUrl = null;
  }
}

export interface SpeakResult {
  voiceName: string | null;
  spokenLang: MithiLanguage;
  voiceUnavailable: boolean;
  fallbackMessage?: string;
}

export function speakInFemaleVoice(
  text: string,
  uiLang: UILanguage,
  onEnd?: () => void
): SpeakResult {
  const targetLang = detectSpeechLanguage(text, uiLang);

  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    onEnd?.();
    return {
      voiceName: null,
      spokenLang: targetLang,
      voiceUnavailable: true,
      fallbackMessage: 'Text-to-speech is not supported in this browser.',
    };
  }

  if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
    window.speechSynthesis.cancel();
  }

  const voices = getVoicesSync();
  const chosen = selectFemaleVoice(voices, targetLang);

  // If browser reports available voices and none match the target language,
  // inform the user clearly instead of silently speaking English.
  if (voices.length > 0 && !chosen) {
    onEnd?.();
    const langLabel = LANGUAGE_DISPLAY_NAMES[targetLang] || targetLang;
    return {
      voiceName: null,
      spokenLang: targetLang,
      voiceUnavailable: true,
      fallbackMessage: `No ${langLabel} voice is available in your browser/OS. Please configure Cloud TTS (SARVAM_API_KEY or GOOGLE_TTS_API_KEY) on the server or read the ${langLabel} text on screen.`,
    };
  }

  const spokenText = cleanTextForSpeech(text);
  const utterance = new SpeechSynthesisUtterance(spokenText);
  utterance.lang = chosen?.lang || LANG_CODES[targetLang][0];
  if (chosen) {
    utterance.voice = chosen;
  }
  // Warm female tone at crisp natural speed for instant response
  utterance.pitch = 1.15;
  utterance.rate = 1.02;
  utterance.onend = () => onEnd?.();
  utterance.onerror = () => onEnd?.();

  window.speechSynthesis.speak(utterance);
  return {
    voiceName: chosen?.name ?? null,
    spokenLang: targetLang,
    voiceUnavailable: false,
  };
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export function speakWithMithiTts(
  text: string,
  uiLang: UILanguage,
  onEnd?: () => void,
  voice: MithiVoice = 'charvi'
): Promise<SpeakResult> {
  cleanupActiveAudio();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  stopMithiSpeech();
  return speakWithMithi(text, uiLang, voice, onEnd);
}

export function speakWithCloudTts(
  text: string,
  uiLang: UILanguage,
  onEnd?: () => void,
  voice: MithiVoice = 'charvi'
): Promise<SpeakResult> {
  return speakWithMithiTts(text, uiLang, onEnd, voice);
}

export async function speakWithLegacyCloudTts(
  text: string,
  uiLang: UILanguage,
  onEnd?: () => void
): Promise<SpeakResult> {
  stopSpeaking();
  const targetLang = detectSpeechLanguage(text, uiLang);
  const spokenText = cleanTextForSpeech(text);

  if (!spokenText) {
    onEnd?.();
    return {
      voiceName: null,
      spokenLang: targetLang,
      voiceUnavailable: true,
      fallbackMessage: 'Nothing to speak.',
    };
  }

  const controller = new AbortController();
  activeTtsAbort = controller;

  try {
    const res = await fetch(`${getApiBaseUrl()}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: spokenText, lang: targetLang }),
      signal: controller.signal,
    });

    if (controller.signal.aborted) {
      return { voiceName: null, spokenLang: targetLang, voiceUnavailable: false };
    }

    const json = (await res.json()) as {
      ok?: boolean;
      code?: string;
      error?: string;
      audioBase64?: string;
      mimeType?: string;
      provider?: string;
    };

    if (res.ok && json.ok && json.audioBase64) {
      const blob = base64ToBlob(json.audioBase64, json.mimeType || 'audio/mpeg');
      const objectUrl = URL.createObjectURL(blob);
      activeObjectUrl = objectUrl;
      const audio = new Audio(objectUrl);
      activeAudio = audio;

      const handleFinish = () => {
        if (activeObjectUrl === objectUrl) {
          URL.revokeObjectURL(objectUrl);
          activeObjectUrl = null;
        }
        if (activeAudio === audio) {
          activeAudio = null;
        }
        onEnd?.();
      };

      audio.onended = handleFinish;
      audio.onerror = handleFinish;

      await audio.play();
      return {
        voiceName: `Cloud TTS (${json.provider || 'cloud'})`,
        spokenLang: targetLang,
        voiceUnavailable: false,
      };
    }

    // If Cloud TTS is not configured on the server, try controlled browser fallback
    // ONLY when an exact-language browser voice is installed.
    if (res.status === 503 || json.code === 'TTS_NOT_CONFIGURED') {
      return speakInFemaleVoice(text, targetLang, onEnd);
    }

    onEnd?.();
    return {
      voiceName: null,
      spokenLang: targetLang,
      voiceUnavailable: true,
      fallbackMessage: json.error || 'Cloud TTS failed to generate speech.',
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      onEnd?.();
      return { voiceName: null, spokenLang: targetLang, voiceUnavailable: false };
    }
    // Network error reaching /api/tts: allow controlled browser fallback ONLY if exact language voice exists
    return speakInFemaleVoice(text, targetLang, onEnd);
  } finally {
    if (activeTtsAbort === controller) {
      activeTtsAbort = null;
    }
  }
}

export function stopSpeaking(): void {
  cleanupActiveAudio();
  stopMithiSpeech();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}
