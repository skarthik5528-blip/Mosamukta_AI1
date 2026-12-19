import type { UILanguage } from '../types/analysis';

export const MITHI_LANGUAGES = [
  'en',
  'hi',
  'kn',
  'te',
  'ta',
  'bn',
  'gu',
  'ml',
  'mr',
  'or',
  'pa',
] as const;

export type MithiLanguage = (typeof MITHI_LANGUAGES)[number];
export type MithiVoice = 'satvik' | 'charvi';

export interface MithiSpeakResult {
  voiceName: string | null;
  spokenLang: MithiLanguage;
  voiceUnavailable: boolean;
  fallbackMessage?: string;
}

interface MithiWorkerMessage {
  type?: string;
  id?: number;
  audio?: unknown;
  message?: unknown;
}

interface PendingSynthesis {
  chunks: Float32Array[];
  sampleCount: number;
  resolve: (result: { chunks: Float32Array[]; sampleCount: number }) => void;
  reject: (error: Error) => void;
}

const MODEL_REVISION = 'b56ed156bbcbd059bc70985542c01c16ed1d06ef';
const MODEL_URL = `https://huggingface.co/Oomni/mithi-tiny/resolve/${MODEL_REVISION}/`;
const MODEL_SAMPLE_RATE = 24_000;
const MAX_TEXT_LENGTH = 2_000;
const MAX_AUDIO_SAMPLES = MODEL_SAMPLE_RATE * 180;
const MODEL_LOAD_TIMEOUT_MS = 120_000;
const SUPPORTED_LANGUAGES = new Set<string>(MITHI_LANGUAGES);
const SCRIPT_LANGUAGES: Array<{ language: MithiLanguage; pattern: RegExp }> = [
  { language: 'hi', pattern: /[\u0900-\u097f]/g },
  { language: 'bn', pattern: /[\u0980-\u09ff]/g },
  { language: 'pa', pattern: /[\u0a00-\u0a7f]/g },
  { language: 'gu', pattern: /[\u0a80-\u0aff]/g },
  { language: 'or', pattern: /[\u0b00-\u0b7f]/g },
  { language: 'ta', pattern: /[\u0b80-\u0bff]/g },
  { language: 'te', pattern: /[\u0c00-\u0c7f]/g },
  { language: 'kn', pattern: /[\u0c80-\u0cff]/g },
  { language: 'ml', pattern: /[\u0d00-\u0d7f]/g },
];

let worker: Worker | null = null;
let workerReady = false;
let workerInitialization: Promise<void> | null = null;
let workerInitializationTimeout: ReturnType<typeof setTimeout> | null = null;
let resolveWorkerInitialization: (() => void) | null = null;
let rejectWorkerInitialization: ((error: Error) => void) | null = null;
let requestId = 0;
let activeRequestId = 0;
let nextWorkerMessageId = 0;
let activeSource: AudioBufferSourceNode | null = null;
let audioContext: AudioContext | null = null;
let activeOnEnd: (() => void) | null = null;
const pendingSynthesis = new Map<number, PendingSynthesis>();

function isMithiLanguage(language: string): language is MithiLanguage {
  return SUPPORTED_LANGUAGES.has(language);
}

export function detectMithiLanguage(text: string, preferredLanguage: string): MithiLanguage | null {
  const counts = SCRIPT_LANGUAGES.map(({ language, pattern }) => ({
    language,
    count: (text.match(pattern) || []).length,
  })).sort((a, b) => b.count - a.count);

  if (counts[0].count >= 2) {
    if (counts[0].language === 'hi' && preferredLanguage === 'mr') return 'mr';
    return counts[0].language;
  }

  const normalizedPreference = preferredLanguage.toLowerCase().trim();
  return isMithiLanguage(normalizedPreference) ? normalizedPreference : null;
}

function cleanSpeechText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\p{Cc}/gu, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>~]/g, ' ')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function getWorkerUrl(): URL {
  if (typeof window === 'undefined') {
    throw new Error('Mithi Tiny requires a browser.');
  }
  return new URL(`${import.meta.env.BASE_URL}mithi/worker.mjs`, window.location.href);
}

function failWorker(error: Error): void {
  if (workerInitializationTimeout) {
    clearTimeout(workerInitializationTimeout);
    workerInitializationTimeout = null;
  }
  const failedWorker = worker;
  worker = null;
  workerReady = false;
  workerInitialization = null;

  const rejectInitialization = rejectWorkerInitialization;
  resolveWorkerInitialization = null;
  rejectWorkerInitialization = null;
  rejectInitialization?.(error);

  for (const pending of pendingSynthesis.values()) {
    pending.reject(error);
  }
  pendingSynthesis.clear();
  failedWorker?.terminate();
}

function handleWorkerMessage(message: MithiWorkerMessage): void {
  if (message.type === 'ready') {
    if (workerInitializationTimeout) {
      clearTimeout(workerInitializationTimeout);
      workerInitializationTimeout = null;
    }
    workerReady = true;
    workerInitialization = null;
    resolveWorkerInitialization?.();
    resolveWorkerInitialization = null;
    rejectWorkerInitialization = null;
    return;
  }

  if (message.type === 'error') {
    const error = new Error(typeof message.message === 'string' ? message.message : 'Synthesis failed.');
    if (typeof message.id === 'number') {
      const pending = pendingSynthesis.get(message.id);
      if (pending) {
        pendingSynthesis.delete(message.id);
        pending.reject(error);
        return;
      }
    }
    if (!workerReady) failWorker(error);
    return;
  }

  if (typeof message.id !== 'number') return;
  const pending = pendingSynthesis.get(message.id);
  if (!pending) return;

  if (message.type === 'chunk') {
    const audio = message.audio;
    if (!(audio instanceof Float32Array)) {
      pendingSynthesis.delete(message.id);
      pending.reject(new Error('Invalid audio chunk.'));
      worker?.postMessage({ type: 'stop' });
      return;
    }
    if (pending.sampleCount + audio.length > MAX_AUDIO_SAMPLES) {
      pendingSynthesis.delete(message.id);
      pending.reject(new Error('Speech output is too long.'));
      worker?.postMessage({ type: 'stop' });
      return;
    }
    pending.chunks.push(audio);
    pending.sampleCount += audio.length;
    return;
  }

  if (message.type === 'done') {
    pendingSynthesis.delete(message.id);
    pending.resolve(pending);
  }
}

function initializeWorker(): Promise<void> {
  if (workerReady) return Promise.resolve();
  if (workerInitialization) return workerInitialization;
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') {
    return Promise.reject(new Error('This browser does not support local Mithi Tiny speech.'));
  }
  if (typeof DecompressionStream === 'undefined') {
    return Promise.reject(new Error('This browser cannot load the compressed Mithi Tiny model.'));
  }

  try {
    const instance = new Worker(getWorkerUrl(), { type: 'module', name: 'mithi-tiny-tts' });
    worker = instance;
    workerInitialization = new Promise<void>((resolve, reject) => {
      resolveWorkerInitialization = resolve;
      rejectWorkerInitialization = reject;
    });
    workerInitializationTimeout = setTimeout(() => {
      failWorker(new Error('Mithi Tiny model loading timed out.'));
    }, MODEL_LOAD_TIMEOUT_MS);
    instance.onmessage = (event: MessageEvent<MithiWorkerMessage>) => {
      handleWorkerMessage(event.data);
    };
    instance.onerror = () => {
      failWorker(new Error('The local Mithi Tiny worker failed.'));
    };
    instance.onmessageerror = () => {
      failWorker(new Error('The local Mithi Tiny worker returned an invalid response.'));
    };
    instance.postMessage({
      type: 'init',
      base: MODEL_URL,
      threads: 1,
      frontend: true,
    });
    return workerInitialization;
  } catch (error) {
    const message = error instanceof Error ? error : new Error('Could not start the local speech worker.');
    const initialization = workerInitialization;
    failWorker(message);
    return initialization || Promise.reject(message);
  }
}

function synthesize(text: string, language: MithiLanguage, voice: MithiVoice, id: number) {
  return new Promise<{ chunks: Float32Array[]; sampleCount: number }>((resolve, reject) => {
    if (!worker) {
      reject(new Error('The local Mithi Tiny worker is unavailable.'));
      return;
    }
    const workerId = ++nextWorkerMessageId;
    pendingSynthesis.set(workerId, { chunks: [], sampleCount: 0, resolve, reject });
    try {
      worker.postMessage({
        type: 'synth',
        id: workerId,
        text,
        lang: language,
        voice,
        opts: { speed: 1, writer_temp: 0.7, pitch_shift: 0.6, seed: 0 },
      });
    } catch (error) {
      pendingSynthesis.delete(workerId);
      reject(error instanceof Error ? error : new Error('Could not start speech generation.'));
    }
  }).then((result) => {
    if (id !== activeRequestId) throw new Error('Speech generation was stopped.');
    return result;
  });
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  if (/too long/.test(message)) return 'This text is too long to speak at once. Try a shorter message.';
  if (/timed out/.test(message)) {
    return 'Mithi Tiny took too long to load. Check your connection and try speaking again.';
  }
  if (/not allowed|autoplay|audio playback could not be resumed/.test(message)) {
    return 'The browser blocked audio playback. Allow sound for this site and try again.';
  }
  if (/memory|allocation|out of memory/.test(message)) {
    return 'Mithi Tiny ran out of browser memory. Close other tabs and try a shorter message.';
  }
  if (/fetch|network|http \d+/.test(message)) {
    return 'Mithi Tiny could not download its model files. Check your connection and try again.';
  }
  return 'Mithi Tiny could not generate speech in this browser. Please try again.';
}

function getAudioContext(): AudioContext {
  if (typeof AudioContext === 'undefined') {
    throw new Error('This browser does not support local audio playback.');
  }
  if (!audioContext || audioContext.state === 'closed') {
    audioContext = new AudioContext();
  }
  return audioContext;
}

function buildAudioBuffer(
  context: AudioContext,
  result: { chunks: Float32Array[]; sampleCount: number }
): AudioBuffer {
  if (result.sampleCount === 0) throw new Error('Mithi Tiny returned empty audio.');
  const buffer = context.createBuffer(1, result.sampleCount, MODEL_SAMPLE_RATE);
  const channel = buffer.getChannelData(0);
  let offset = 0;
  for (const chunk of result.chunks) {
    channel.set(chunk, offset);
    offset += chunk.length;
  }
  result.chunks.length = 0;
  return buffer;
}

export async function speakWithMithi(
  rawText: unknown,
  preferredLanguage: UILanguage | string,
  voice: MithiVoice = 'charvi',
  onEnd?: () => void
): Promise<MithiSpeakResult> {
  const text = cleanSpeechText(rawText);
  const language = detectMithiLanguage(text, preferredLanguage);
  if (!text) {
    return {
      voiceName: null,
      spokenLang: (isMithiLanguage(preferredLanguage) ? preferredLanguage : 'en') as MithiLanguage,
      voiceUnavailable: true,
      fallbackMessage: 'Nothing to speak.',
    };
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return {
      voiceName: null,
      spokenLang: language || 'en',
      voiceUnavailable: true,
      fallbackMessage: `Text is too long to speak. Limit it to ${MAX_TEXT_LENGTH.toLocaleString()} characters.`,
    };
  }
  if (!language) {
    return {
      voiceName: null,
      spokenLang: 'en',
      voiceUnavailable: true,
      fallbackMessage: 'Mithi Tiny does not support the selected speech language.',
    };
  }
  if (voice !== 'satvik' && voice !== 'charvi') {
    return {
      voiceName: null,
      spokenLang: language,
      voiceUnavailable: true,
      fallbackMessage: 'The selected Mithi Tiny voice is not supported.',
    };
  }

  const id = ++requestId;
  activeRequestId = id;
  activeOnEnd = onEnd || null;

  try {
    const context = getAudioContext();
    await context.resume();
    await initializeWorker();
    if (id !== activeRequestId) return { voiceName: null, spokenLang: language, voiceUnavailable: false };

    const generated = await synthesize(text, language, voice, id);
    if (id !== activeRequestId) return { voiceName: null, spokenLang: language, voiceUnavailable: false };

    const buffer = buildAudioBuffer(context, generated);
    if (context.state !== 'running') {
      const resumedState = await context.resume().then(() => context.state);
      if (resumedState !== 'running') throw new Error('Audio playback could not be resumed.');
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => {
      if (activeSource === source) {
        activeSource.disconnect();
        activeSource = null;
        source.buffer = null;
        const finish = activeOnEnd;
        activeOnEnd = null;
        finish?.();
      }
    };
    activeSource = source;
    source.start();

    return {
      voiceName: `Mithi Tiny (${voice === 'charvi' ? 'Charvi' : 'Satvik'})`,
      spokenLang: language,
      voiceUnavailable: false,
    };
  } catch (error) {
    if (id !== activeRequestId) return { voiceName: null, spokenLang: language, voiceUnavailable: false };
    if (activeSource) {
      activeSource.onended = null;
      activeSource.buffer = null;
      try {
        activeSource.disconnect();
      } catch {
        // The audio node may already be disconnected.
      }
      activeSource = null;
    }
    const finish = activeOnEnd;
    activeOnEnd = null;
    finish?.();
    return {
      voiceName: null,
      spokenLang: language,
      voiceUnavailable: true,
      fallbackMessage: safeErrorMessage(error),
    };
  }
}

export function stopMithiSpeech(): void {
  activeRequestId = ++requestId;
  try {
    worker?.postMessage({ type: 'stop' });
  } catch {
    worker?.terminate();
    worker = null;
    workerReady = false;
    workerInitialization = null;
  }
  for (const pending of pendingSynthesis.values()) {
    pending.reject(new Error('Speech generation was stopped.'));
  }
  pendingSynthesis.clear();

  const source = activeSource;
  activeSource = null;
  if (source) {
    source.onended = null;
    try {
      source.buffer = null;
      source.stop();
      source.disconnect();
    } catch {
      // The audio node may already have stopped.
    }
  }
  activeOnEnd = null;
}
