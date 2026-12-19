import { afterEach, describe, expect, it, vi } from 'vitest';
import { synthesizeMultilingualSpeech } from '../../server/ttsService';
import {
  detectSpeechLanguage,
  selectFemaleVoice,
  speakInFemaleVoice,
  speakWithLegacyCloudTts,
  stopSpeaking,
} from '../services/voiceService';

function mockVoice(name: string, lang: string): SpeechSynthesisVoice {
  return {
    name,
    lang,
    default: false,
    localService: true,
    voiceURI: name,
  };
}

describe('Multilingual Female Voice Selection Service', () => {
  const sampleVoices: SpeechSynthesisVoice[] = [
    mockVoice('Microsoft Ravi - English (India)', 'en-IN'),
    mockVoice('Microsoft Neerja Online (Natural) - English (India)', 'en-IN'),
    mockVoice('Microsoft Madhur Online (Natural) - Hindi (India)', 'hi-IN'),
    mockVoice('Microsoft Swara Online (Natural) - Hindi (India)', 'hi-IN'),
    mockVoice('Microsoft Gagan Online (Natural) - Kannada (India)', 'kn-IN'),
    mockVoice('Microsoft Sapna Online (Natural) - Kannada (India)', 'kn-IN'),
    mockVoice('Microsoft Mohan Online (Natural) - Telugu (India)', 'te-IN'),
    mockVoice('Microsoft Shruti Online (Natural) - Telugu (India)', 'te-IN'),
    mockVoice('Microsoft Valluvar Online (Natural) - Tamil (India)', 'ta-IN'),
    mockVoice('Microsoft Pallavi Online (Natural) - Tamil (India)', 'ta-IN'),
  ];

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.SARVAM_API_KEY;
    delete process.env.GOOGLE_TTS_API_KEY;
  });

  it('selects female voices over male voices for English, Kannada, Hindi, Telugu, and Tamil', () => {
    expect(selectFemaleVoice(sampleVoices, 'en')?.name).toContain('Neerja');
    expect(selectFemaleVoice(sampleVoices, 'hi')?.name).toContain('Swara');
    expect(selectFemaleVoice(sampleVoices, 'kn')?.name).toContain('Sapna');
    expect(selectFemaleVoice(sampleVoices, 'te')?.name).toContain('Shruti');
    expect(selectFemaleVoice(sampleVoices, 'ta')?.name).toContain('Pallavi');
  });

  it('returns null instead of silently falling back to English when a regional voice is missing', () => {
    const englishOnly = [mockVoice('Microsoft Neerja - English (India)', 'en-IN')];
    expect(selectFemaleVoice(englishOnly, 'hi')).toBeNull();
    expect(selectFemaleVoice(englishOnly, 'te')).toBeNull();
    expect(selectFemaleVoice(englishOnly, 'kn')).toBeNull();
    expect(selectFemaleVoice(englishOnly, 'ta')).toBeNull();
  });

  it('detects Hindi, Telugu, Kannada, and Tamil scripts and preserves preferredLang for English', () => {
    expect(detectSpeechLanguage('नमस्ते, यह लोन फर्जी हो सकता है।', 'en')).toBe('hi');
    expect(detectSpeechLanguage('నమస్కారం, మీ లోన్ ఆఫర్ అనుమానాస్పదంగా ఉంది.', 'en')).toBe('te');
    expect(detectSpeechLanguage('ನಮಸ್ಕಾರ, ಇದು ನಕಲಿ ಸಾಲದ ಸಂದೇಶವಾಗಿದೆ.', 'en')).toBe('kn');
    expect(detectSpeechLanguage('வணக்கம், இது போலி கடன் செய்தியாக இருக்கலாம்.', 'en')).toBe('ta');
    expect(detectSpeechLanguage('Never share your OTP with anyone.', 'en')).toBe('en');
  });

  it('speaks in the matching language voice when switching languages and reports fallback when missing', () => {
    const spokenUtterances: Array<{ lang: string; voiceName?: string; text: string }> = [];
    class MockUtterance {
      text: string;
      lang = '';
      voice: SpeechSynthesisVoice | null = null;
      pitch = 1;
      rate = 1;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
    vi.stubGlobal('speechSynthesis', {
      speaking: false,
      pending: false,
      cancel: vi.fn(),
      getVoices: () => sampleVoices,
      addEventListener: vi.fn(),
      speak: (u: MockUtterance) => {
        spokenUtterances.push({ lang: u.lang, voiceName: u.voice?.name, text: u.text });
      },
    });

    const hiRes = speakInFemaleVoice('कृपया अपना ओटीपी किसी को न बताएं।', 'en');
    expect(hiRes.voiceUnavailable).toBe(false);
    expect(hiRes.spokenLang).toBe('hi');
    expect(hiRes.voiceName).toContain('Swara');

    const teRes = speakInFemaleVoice('దయచేసి మీ OTP ఎవరికీ చెప్పకండి.', 'hi');
    expect(teRes.voiceUnavailable).toBe(false);
    expect(teRes.spokenLang).toBe('te');
    expect(teRes.voiceName).toContain('Shruti');

    const enRes = speakInFemaleVoice('Never pay upfront processing fees.', 'en');
    expect(enRes.voiceUnavailable).toBe(false);
    expect(enRes.spokenLang).toBe('en');
    expect(enRes.voiceName).toContain('Neerja');

    expect(spokenUtterances.map((u) => u.lang)).toEqual(['hi-IN', 'te-IN', 'en-IN']);

    vi.stubGlobal('speechSynthesis', {
      speaking: false,
      pending: false,
      cancel: vi.fn(),
      getVoices: () => [mockVoice('Microsoft Neerja - English (India)', 'en-IN')],
      addEventListener: vi.fn(),
      speak: vi.fn(),
    });
    const missingKn = speakInFemaleVoice('ನಮಸ್ಕಾರ, ಜಾಗರೂಕರಾಗಿರಿ.', 'kn');
    expect(missingKn.voiceUnavailable).toBe(true);
    expect(missingKn.fallbackMessage).toContain('Kannada');
  });

  it('synthesizes en-IN, hi-IN, te-IN, kn-IN, and ta-IN via Sarvam Cloud TTS and handles errors', async () => {
    process.env.SARVAM_API_KEY = 'test-sarvam-key-123456';
    const capturedLocales: string[] = [];
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body || '{}')) as { target_language_code: string };
      capturedLocales.push(parsed.target_language_code);
      return new Response(JSON.stringify({ audios: ['SGVsbG8='] }), { status: 200 });
    }) as unknown as typeof fetch;

    const samples: Array<[string, 'en' | 'hi' | 'te' | 'kn' | 'ta', string]> = [
      ['Never share your OTP.', 'en', 'en-IN'],
      ['अपना ओटीपी किसी को न दें।', 'hi', 'hi-IN'],
      ['మీ OTP ఎవరికీ చెప్పకండి.', 'te', 'te-IN'],
      ['ನಿಮ್ಮ OTP ಯಾರಿಗೂ ಹೇಳಬೇಡಿ.', 'kn', 'kn-IN'],
      ['உங்கள் OTP ஐ யாரிடமும் பகிராதீர்கள்.', 'ta', 'ta-IN'],
    ];

    for (const [text, lang, expectedLocale] of samples) {
      const res = await synthesizeMultilingualSpeech({ text, lang }, mockFetch);
      expect(res.ok).toBe(true);
      expect(res.provider).toBe('sarvam');
      expect(res.languageCode).toBe(expectedLocale);
      expect(res.audioBase64).toBe('SGVsbG8=');
    }
    expect(capturedLocales).toEqual(['en-IN', 'hi-IN', 'te-IN', 'kn-IN', 'ta-IN']);

    // Rate-limit handling
    const rateLimitedFetch = vi.fn(async () => new Response('{}', { status: 429 })) as unknown as typeof fetch;
    const rlRes = await synthesizeMultilingualSpeech({ text: 'ನಮಸ್ಕಾರ', lang: 'kn' }, rateLimitedFetch);
    expect(rlRes.ok).toBe(false);
    expect(rlRes.status).toBe(429);
    expect(rlRes.code).toBe('TTS_RATE_LIMITED');

    // Missing provider key handling
    delete process.env.SARVAM_API_KEY;
    const unconfRes = await synthesizeMultilingualSpeech({ text: 'ನಮಸ್ಕಾರ', lang: 'kn' });
    expect(unconfRes.ok).toBe(false);
    expect(unconfRes.status).toBe(503);
    expect(unconfRes.code).toBe('TTS_NOT_CONFIGURED');
  });

  it('plays Cloud TTS audio in frontend and revokes object URL on stop/end', async () => {
    const revokeSpy = vi.fn();
    const createUrlSpy = vi.fn(() => 'blob:mock-audio-1');
    const playSpy = vi.fn(async () => {});
    const pauseSpy = vi.fn();

    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: createUrlSpy,
      revokeObjectURL: revokeSpy,
    });
    vi.stubGlobal(
      'Audio',
      class {
        src = '';
        onended: (() => void) | null = null;
        onerror: (() => void) | null = null;
        play = playSpy;
        pause = pauseSpy;
      }
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            ok: true,
            audioBase64: 'SGVsbG8=',
            mimeType: 'audio/mpeg',
            provider: 'sarvam',
          }),
          { status: 200 }
        )
      )
    );

    const res = await speakWithLegacyCloudTts('ನಿಮ್ಮ ಸಾಲದ ಸಂದೇಶವನ್ನು ಪರಿಶೀಲಿಸಿ.', 'kn');
    expect(res.voiceUnavailable).toBe(false);
    expect(res.spokenLang).toBe('kn');
    expect(res.voiceName).toContain('sarvam');
    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledTimes(1);

    stopSpeaking();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-audio-1');
  });
});
