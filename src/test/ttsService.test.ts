import { describe, expect, it, vi } from 'vitest';
import { getPiperHealth, synthesizePiperSpeech } from '../../server/ttsService';

const WAV = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45,
  ...new Array(36).fill(0),
]);

describe('Piper server TTS service', () => {
  it('validates input and rejects unsupported languages without calling the worker', async () => {
    const fetchMock = vi.fn();

    const empty = await synthesizePiperSpeech({ text: '  ', lang: 'en' }, fetchMock);
    const unsupported = await synthesizePiperSpeech({ text: 'hello', lang: 'xx' }, fetchMock);
    const tooLong = await synthesizePiperSpeech({ text: 'x'.repeat(4001), lang: 'en' }, fetchMock);

    expect(empty.code).toBe('INVALID_INPUT');
    expect(unsupported.code).toBe('UNSUPPORTED_LANGUAGE');
    expect(tooLong.code).toBe('TEXT_TOO_LONG');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends each supported language to the worker and returns browser-compatible WAV', async () => {
    const seenLanguages: string[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seenLanguages.push((JSON.parse(String(init?.body)) as { lang: string }).lang);
      return new Response(WAV, { status: 200, headers: { 'Content-Type': 'audio/wav' } });
    }) as typeof fetch;

    for (const lang of ['en', 'hi', 'kn', 'te', 'ta'] as const) {
      const result = await synthesizePiperSpeech({ text: 'A sample sentence.', lang }, fetchMock);
      expect(result.ok).toBe(true);
      expect(result.mimeType).toBe('audio/wav');
      expect(result.audio?.subarray(0, 4).toString('ascii')).toBe('RIFF');
    }

    expect(seenLanguages).toEqual(['en', 'hi', 'kn', 'te', 'ta']);
  });

  it('surfaces worker failures as safe errors', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ code: 'TTS_MODEL_MISSING', error: 'The Piper voice model is not installed.' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as typeof fetch;

    const result = await synthesizePiperSpeech({ text: 'Hello.', lang: 'en' }, fetchMock);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(result.code).toBe('TTS_MODEL_MISSING');
    expect(result.errorMessage).toContain('not installed');
  });

  it('reports the model as not ready until the worker reports a loaded voice', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          provider: 'piper',
          model: 'rhasspy/piper-voices',
          configured: true,
          modelLoaded: false,
          loadedLanguage: null,
          availableLanguages: ['en', 'hi', 'kn', 'te', 'ta'],
          device: 'CPU',
          ready: false,
        }),
        { status: 200 }
      )
    ) as typeof fetch;

    const health = await getPiperHealth(fetchMock);

    expect(health.provider).toBe('piper');
    expect(health.configured).toBe(true);
    expect(health.ready).toBe(false);
    expect(health.modelLoaded).toBe(false);
  });
});
