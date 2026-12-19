import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectSpeechLanguage, speakWithPiperTts, stopSpeaking } from '../services/voiceService';

const audioInstances: Array<{
  src: string;
  onended: (() => void) | null;
  onerror: (() => void) | null;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
}> = [];

function installAudioMocks(): void {
  audioInstances.length = 0;
  vi.stubGlobal(
    'Audio',
    class {
      src: string;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = vi.fn(async () => {});
      pause = vi.fn();

      constructor(src: string) {
        this.src = src;
        audioInstances.push(this);
      }
    }
  );
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => `blob:audio-${audioInstances.length}`),
    revokeObjectURL: vi.fn(),
  });
}

function audioResponse(): Response {
  return new Response(new Blob([new Uint8Array(64)], { type: 'audio/wav' }), {
    status: 200,
    headers: {
      'Content-Type': 'audio/wav',
      'X-TTS-Voice': 'kn_IN-google-medium',
    },
  });
}

describe('Piper voice service', () => {
  afterEach(() => {
    stopSpeaking();
    vi.unstubAllGlobals();
  });

  it('detects the selected supported language and recognizes Indic scripts', () => {
    expect(detectSpeechLanguage('Never share an OTP.', 'en')).toBe('en');
    expect(detectSpeechLanguage('सावधान रहें, अपना OTP न दें।', 'en')).toBe('hi');
    expect(detectSpeechLanguage('ಎಚ್ಚರಿಕೆಯಿಂದಿರಿ, OTP ಹಂಚಿಕೊಳ್ಳಬೇಡಿ.', 'en')).toBe('kn');
    expect(detectSpeechLanguage('జాగ్రత్తగా ఉండండి, OTP చెప్పవద్దు.', 'en')).toBe('te');
    expect(detectSpeechLanguage('எச்சரிக்கையாக இருங்கள், OTP பகிர வேண்டாம்.', 'en')).toBe('ta');
  });

  it('sends the detected language to Piper and plays the returned WAV', async () => {
    installAudioMocks();
    const fetchSpy = vi.fn(async () => audioResponse());
    vi.stubGlobal('fetch', fetchSpy);

    const result = await speakWithPiperTts('ಎಚ್ಚರಿಕೆಯಿಂದಿರಿ, ಸಾಲಕ್ಕೆ ಮುಂಗಡ ಶುಲ್ಕ ಕೊಡಬೇಡಿ.', 'en');

    expect(result).toMatchObject({
      voiceName: 'Piper (kn_IN-google-medium)',
      spokenLang: 'kn',
      voiceUnavailable: false,
    });
    expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)).toEqual({
      text: 'ಎಚ್ಚರಿಕೆಯಿಂದಿರಿ, ಸಾಲಕ್ಕೆ ಮುಂಗಡ ಶುಲ್ಕ ಕೊಡಬೇಡಿ.',
      lang: 'kn',
    });
    expect(audioInstances).toHaveLength(1);
    expect(audioInstances[0].play).toHaveBeenCalledOnce();
  });

  it('stops active playback, aborts pending requests, and releases audio resources', async () => {
    installAudioMocks();
    vi.stubGlobal('fetch', vi.fn(async () => audioResponse()));

    await speakWithPiperTts('Never pay an upfront fee.', 'en');
    const firstAudio = audioInstances[0];
    stopSpeaking();

    expect(firstAudio.pause).toHaveBeenCalledOnce();
    expect(firstAudio.src).toBe('');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:audio-0');

    let requestSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            requestSignal = init?.signal as AbortSignal;
            requestSignal.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          })
      )
    );

    const pending = speakWithPiperTts('Never pay an upfront fee.', 'en');
    await Promise.resolve();
    stopSpeaking();
    const result = await pending;

    expect(requestSignal?.aborted).toBe(true);
    expect(result.voiceUnavailable).toBe(false);
  });

  it('reports server errors and does not fall back to browser speech synthesis', async () => {
    const speechSynthesis = { speak: vi.fn(), cancel: vi.fn() };
    vi.stubGlobal('speechSynthesis', speechSynthesis);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ ok: false, error: 'The selected language is not supported by Piper.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );

    const result = await speakWithPiperTts('This text should not be spoken by a fallback.', 'hi');

    expect(result.voiceUnavailable).toBe(true);
    expect(result.fallbackMessage).toContain('not supported');
    expect(speechSynthesis.speak).not.toHaveBeenCalled();
  });

  it('rejects empty and over-limit text before making a request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const empty = await speakWithPiperTts('   ', 'en');
    const long = await speakWithPiperTts('x'.repeat(4001), 'en');

    expect(empty.fallbackMessage).toBe('Nothing to speak.');
    expect(long.fallbackMessage).toContain('4,000');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
