import { afterEach, describe, expect, it, vi } from 'vitest';
import { speakWithCloudTts, stopSpeaking } from '../services/voiceService';
import { detectMithiLanguage, speakWithMithi } from '../services/mithiTtsService';

class MockWorker {
  static instance: MockWorker | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  messages: Array<Record<string, unknown>> = [];
  terminate = vi.fn();

  constructor(
    public url: URL,
    public options: WorkerOptions
  ) {
    MockWorker.instance = this;
  }

  postMessage(message: Record<string, unknown>): void {
    this.messages.push(message);
    if (message.type === 'init') {
      queueMicrotask(() => this.onmessage?.({ data: { type: 'ready' } } as MessageEvent));
    }
    if (message.type === 'synth') {
      const id = message.id;
      queueMicrotask(() => {
        if (MockAudioContext.instance) MockAudioContext.instance.state = 'suspended';
        this.onmessage?.({
          data: { type: 'chunk', id, audio: new Float32Array([0.1, 0.2, 0.3]) },
        } as MessageEvent);
        this.onmessage?.({ data: { type: 'done', id } } as MessageEvent);
      });
    }
  }
}

class MockAudioContext {
  static instance: MockAudioContext | null = null;
  state = 'running';
  destination = {};
  resume = vi.fn(async () => {
    this.state = 'running';
  });
  constructor() {
    MockAudioContext.instance = this;
  }
  createBuffer = vi.fn(() => ({
    getChannelData: () => new Float32Array(3),
  }));
  createBufferSource = vi.fn(() => ({
    buffer: null as AudioBuffer | null,
    onended: null as (() => void) | null,
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  }));
}

describe('Mithi Tiny browser speech service', () => {
  afterEach(() => {
    stopSpeaking();
    vi.unstubAllGlobals();
    MockAudioContext.instance = null;
  });

  it('rejects empty, unsupported-language, and over-limit text without initializing a worker', async () => {
    const empty = await speakWithMithi('', 'en');
    const unsupported = await speakWithMithi('Hello there.', 'xx');
    const tooLong = await speakWithMithi('x'.repeat(2_001), 'en');

    expect(empty.fallbackMessage).toBe('Nothing to speak.');
    expect(unsupported.fallbackMessage).toContain('does not support');
    expect(tooLong.fallbackMessage).toContain('too long');
    expect(empty.voiceUnavailable).toBe(true);
    expect(unsupported.voiceUnavailable).toBe(true);
    expect(tooLong.voiceUnavailable).toBe(true);
  });

  it('detects supported scripts and routes the existing Speak API to local synthesis', async () => {
    expect(detectMithiLanguage('Never share an OTP.', 'en')).toBe('en');
    expect(detectMithiLanguage('नमस्ते, सावधान रहें।', 'en')).toBe('hi');
    expect(detectMithiLanguage('ನಮಸ್ಕಾರ, ಎಚ್ಚರಿಕೆಯಿಂದಿರಿ.', 'en')).toBe('kn');
    expect(detectMithiLanguage('నమస్కారం, జాగ్రత్తగా ఉండండి.', 'en')).toBe('te');
    expect(detectMithiLanguage('வணக்கம், கவனமாக இருங்கள்.', 'en')).toBe('ta');

    vi.stubGlobal('Worker', MockWorker);
    vi.stubGlobal('DecompressionStream', class {});
    vi.stubGlobal('AudioContext', MockAudioContext);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const samples: Array<[string, 'en' | 'hi' | 'kn' | 'te' | 'ta', 'satvik' | 'charvi']> = [
      ['Speak this English warning.', 'en', 'satvik'],
      ['यह हिंदी चेतावनी है।', 'hi', 'charvi'],
      ['ಇದು ಕನ್ನಡ ಎಚ್ಚರಿಕೆ.', 'kn', 'satvik'],
      ['ఇది తెలుగు హెచ్చరిక.', 'te', 'charvi'],
      ['இது தமிழ் எச்சரிக்கை.', 'ta', 'satvik'],
    ];

    for (const [text, language, voice] of samples) {
      const result = await speakWithCloudTts(text, language, undefined, voice);
      expect(result.voiceUnavailable).toBe(false);
      expect(result.spokenLang).toBe(language);
      expect(result.voiceName).toContain(voice === 'charvi' ? 'Charvi' : 'Satvik');
    }

    const worker = MockWorker.instance;
    expect(worker?.messages.filter((message) => message.type === 'synth')).toEqual(
      samples.map(([text, lang, voice]) =>
        expect.objectContaining({ type: 'synth', text, lang, voice })
      )
    );
    expect(worker?.messages.filter((message) => message.type === 'init')).toHaveLength(1);
    expect(MockAudioContext.instance?.resume).toHaveBeenCalledTimes(samples.length * 2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
