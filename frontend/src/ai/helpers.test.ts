// Unit tests for the Stage 4 AI extras + Spotify pure logic (vitest).
// No real keys, no live calls — the Gemini/Spotify clients are exercised
// with injected fetch fakes; the headless-browser test covers the UI.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { extractText, generateText, validateKey, GEMINI_MODEL, GeminiError } from './gemini';
import { buildAnalysisPrompt, buildMixPrompt, type SongMeta } from './prompts';
import {
  embedUrlFor,
  fetchTrackMeta,
  parseSpotifyTrackUrl,
  SpotifyError,
  trackUrlFor,
} from './spotify';
import { forgetGeminiKey, loadGeminiKey, saveGeminiKey } from './keyStore';

const META: SongMeta = {
  filename: 'test-song.mp3',
  duration: 180,
  key: 'A minor',
  bpm: 120,
  stems: ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'],
};

describe('buildAnalysisPrompt / buildMixPrompt', () => {
  it('includes only metadata — filename, duration, key, BPM, stem names', () => {
    const p = buildAnalysisPrompt(META);
    expect(p).toContain('test-song.mp3');
    expect(p).toContain('180 seconds');
    expect(p).toContain('A minor');
    expect(p).toContain('120 BPM');
    expect(p).toContain('vocals, drums, bass, guitar, piano, other');
  });
  it('never contains audio, base64, or an inline-data payload', () => {
    for (const p of [buildAnalysisPrompt(META), buildMixPrompt(META)]) {
      expect(p).not.toMatch(/base64|inlineData|data:audio|wav|mp3.*bytes/i);
      // The only "mp3" allowed is the filename itself.
      expect(p.replace('test-song.mp3', '')).not.toContain('mp3');
    }
  });
  it('tells the model it has not heard the song', () => {
    expect(buildAnalysisPrompt(META)).toContain('You have NOT heard this song');
    expect(buildMixPrompt(META)).toContain('You have NOT heard this song');
  });
  it('handles unknown metadata without inventing values', () => {
    const p = buildAnalysisPrompt({
      filename: 'x.wav',
      duration: null,
      key: null,
      bpm: null,
      stems: [],
    });
    expect(p).toContain('unknown');
    expect(p).toContain('none yet');
    expect(p).not.toContain('null');
  });
  it('mix prompt only suggests stems that exist', () => {
    expect(buildMixPrompt(META)).toContain('do not suggest stems that are not there');
  });
});

describe('extractText', () => {
  it('joins multi-part text', () => {
    expect(
      extractText({
        candidates: [
          { content: { parts: [{ text: 'Hello ' }, { text: 'world' }] } },
        ],
      }),
    ).toBe('Hello world');
  });
  it('throws blocked when the response was filtered', () => {
    expect(() =>
      extractText({ candidates: [], promptFeedback: { blockReason: 'SAFETY' } }),
    ).toThrowError(GeminiError);
    try {
      extractText({ candidates: [], promptFeedback: { blockReason: 'SAFETY' } });
    } catch (e) {
      expect((e as GeminiError).kind).toBe('blocked');
    }
  });
  it('throws api when candidates carry no text', () => {
    expect(() => extractText({ candidates: [{ content: { parts: [] } }] })).toThrowError(
      /no text/,
    );
  });
});

describe('generateText / validateKey (mocked fetch)', () => {
  const okJson = (body: unknown, status = 200) =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    }) as Response;

  it('posts to the current Flash model with the x-goog-api-key header', async () => {
    const fetchImpl = vi.fn(async () =>
      okJson({ candidates: [{ content: { parts: [{ text: 'A moody ballad.' }] } }] }),
    );
    const text = await generateText('k-test', 'describe', fetchImpl as unknown as typeof fetch);
    expect(text).toBe('A moody ballad.');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(`/models/${GEMINI_MODEL}:generateContent`);
    expect(url).toContain('generativelanguage.googleapis.com');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('k-test');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    const body = JSON.parse(init.body as string) as { contents: unknown[] };
    expect(JSON.stringify(body)).not.toContain('inlineData');
    expect(JSON.stringify(body)).not.toContain('base64');
  });
  it('validates a key with a GET on the model resource, not a generation', async () => {
    const fetchImpl = vi.fn(async () =>
      okJson({ name: `models/${GEMINI_MODEL}`, displayName: 'Gemini 3.8 Flash' }),
    );
    const info = await validateKey('k-test', fetchImpl as unknown as typeof fetch);
    expect(info.displayName).toBe('Gemini 3.8 Flash');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(`/models/${GEMINI_MODEL}`);
    expect(url).not.toContain(':generateContent');
    expect(init.method).toBe('GET');
  });
  it('classifies "API key not valid" as invalid-key', async () => {
    const fetchImpl = vi.fn(async () =>
      okJson({ error: { message: 'API key not valid. Please pass a valid API key.' } }, 400),
    );
    await expect(
      generateText('bad', 'x', fetchImpl as unknown as typeof fetch),
    ).rejects.toMatchObject({ kind: 'invalid-key' });
  });
  it('classifies 429 as quota', async () => {
    const fetchImpl = vi.fn(async () => okJson({ error: { message: 'quota' } }, 429));
    await expect(
      generateText('k', 'x', fetchImpl as unknown as typeof fetch),
    ).rejects.toMatchObject({ kind: 'quota' });
  });
  it('classifies a fetch failure as network', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(
      generateText('k', 'x', fetchImpl as unknown as typeof fetch),
    ).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('parseSpotifyTrackUrl', () => {
  const ID = '4uLU6hMCjMI75M1A2tKUQC';
  it('accepts open.spotify.com track links, with query strings', () => {
    expect(parseSpotifyTrackUrl(`https://open.spotify.com/track/${ID}`)).toBe(ID);
    expect(
      parseSpotifyTrackUrl(`https://open.spotify.com/track/${ID}?si=abc123`),
    ).toBe(ID);
  });
  it('accepts spotify:track: URIs and embed URLs', () => {
    expect(parseSpotifyTrackUrl(`spotify:track:${ID}`)).toBe(ID);
    expect(
      parseSpotifyTrackUrl(`https://open.spotify.com/embed/track/${ID}?utm_source=oembed`),
    ).toBe(ID);
  });
  it('rejects albums, artists, other hosts, and bare ids', () => {
    expect(parseSpotifyTrackUrl(`https://open.spotify.com/album/${ID}`)).toBeNull();
    expect(parseSpotifyTrackUrl(`https://open.spotify.com/artist/${ID}`)).toBeNull();
    expect(parseSpotifyTrackUrl('https://example.com/track/' + ID)).toBeNull();
    expect(parseSpotifyTrackUrl(ID)).toBeNull();
    expect(parseSpotifyTrackUrl('')).toBeNull();
    expect(parseSpotifyTrackUrl('not a link')).toBeNull();
  });
  it('trackUrlFor / embedUrlFor build canonical URLs', () => {
    expect(trackUrlFor(ID)).toBe(`https://open.spotify.com/track/${ID}`);
    expect(embedUrlFor(ID)).toBe(`https://open.spotify.com/embed/track/${ID}`);
  });
});

describe('fetchTrackMeta (mocked fetch)', () => {
  const ID = '4uLU6hMCjMI75M1A2tKUQC';
  it('maps the oEmbed response to title, art, and embed URL', async () => {
    const fetchImpl = vi.fn(async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          title: 'Never Gonna Give You Up',
          thumbnail_url: 'https://image-cdn-fa.spotifycdn.com/image/abc',
          iframe_url: `https://open.spotify.com/embed/track/${ID}?utm_source=oembed`,
          provider_name: 'Spotify',
        }),
      }) as Response,
    );
    const meta = await fetchTrackMeta(ID, fetchImpl as unknown as typeof fetch);
    expect(meta.title).toBe('Never Gonna Give You Up');
    expect(meta.thumbnailUrl).toContain('spotifycdn.com');
    expect(meta.embedUrl).toContain('/embed/track/' + ID);
    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toBe(
      `https://open.spotify.com/oembed?url=${encodeURIComponent(trackUrlFor(ID))}`,
    );
  });
  it('falls back to the built embed URL when oEmbed omits iframe_url', async () => {
    const fetchImpl = vi.fn(async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ title: 'T', thumbnail_url: null }),
      }) as Response,
    );
    const meta = await fetchTrackMeta(ID, fetchImpl as unknown as typeof fetch);
    expect(meta.embedUrl).toBe(embedUrlFor(ID));
    expect(meta.thumbnailUrl).toBeNull();
  });
  it('maps 404 to not-found', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 404 }) as Response);
    await expect(
      fetchTrackMeta(ID, fetchImpl as unknown as typeof fetch),
    ).rejects.toMatchObject({ kind: 'not-found' });
    try {
      await fetchTrackMeta(ID, fetchImpl as unknown as typeof fetch);
    } catch (e) {
      expect(e).toBeInstanceOf(SpotifyError);
    }
  });
});

describe('Gemini keyStore (same pattern as Music AI)', () => {
  // Vitest runs in node (no jsdom installed), so the store's `window`
  // guard would no-op. Install a fake window with in-memory storages.
  function memoryStorage(): Storage {
    const map = new Map<string, string>();
    return {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (k: string) => map.get(k) ?? null,
      key: (i: number) => [...map.keys()][i] ?? null,
      removeItem: (k: string) => {
        map.delete(k);
      },
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    } as Storage;
  }
  const fakeSession = memoryStorage();
  const fakeLocal = memoryStorage();
  const prevWindow = (globalThis as { window?: unknown }).window;
  beforeAll(() => {
    (globalThis as { window?: unknown }).window = {
      sessionStorage: fakeSession,
      localStorage: fakeLocal,
    };
  });
  afterAll(() => {
    (globalThis as { window?: unknown }).window = prevWindow;
  });

  it('defaults to sessionStorage, remembers to localStorage, forget wipes both', () => {
    fakeSession.clear();
    fakeLocal.clear();
    expect(loadGeminiKey()).toBeNull();
    saveGeminiKey('k-session', false);
    expect(loadGeminiKey()).toEqual({ key: 'k-session', remembered: false });
    expect(fakeLocal.getItem('mss-gemini-key-remembered')).toBeNull();
    saveGeminiKey('k-remembered', true);
    expect(fakeLocal.getItem('mss-gemini-key-remembered')).toBe('k-remembered');
    expect(loadGeminiKey()?.key).toBe('k-remembered');
    forgetGeminiKey();
    expect(loadGeminiKey()).toBeNull();
    expect(fakeSession.getItem('mss-gemini-key')).toBeNull();
    expect(fakeLocal.getItem('mss-gemini-key-remembered')).toBeNull();
  });
});
