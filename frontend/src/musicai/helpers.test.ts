// Unit tests for the pure Music AI helpers (vitest).
import { describe, expect, it } from 'vitest';
import {
  APP_STEMS,
  estimateCostUsd,
  formatDuration,
  formatUsd,
  mapResultToStems,
  missingStems,
  pickStemWorkflow,
} from './stems';

describe('mapResultToStems', () => {
  const fullResult = {
    vocals: 'https://cdn.music.ai/x/vocals.wav',
    drums: 'https://cdn.music.ai/x/drums.wav',
    bass: 'https://cdn.music.ai/x/bass.wav',
    guitars: 'https://cdn.music.ai/x/guitars.wav',
    piano: 'https://cdn.music.ai/x/piano.wav',
    other: 'https://cdn.music.ai/x/other.wav',
    keys: 'https://cdn.music.ai/x/keys.wav',
    strings: 'https://cdn.music.ai/x/strings.wav',
    wind: 'https://cdn.music.ai/x/wind.wav',
  };
  it('maps the 6 app stems in canonical order, guitars -> guitar', () => {
    const stems = mapResultToStems(fullResult);
    expect(stems.map((s) => s.name)).toEqual([...APP_STEMS]);
    expect(stems.find((s) => s.name === 'guitar')?.url).toBe(fullResult.guitars);
    expect(stems.find((s) => s.name === 'vocals')?.url).toBe(fullResult.vocals);
  });
  it('ignores the extra keys/strings/wind outputs', () => {
    const stems = mapResultToStems(fullResult);
    expect(stems).toHaveLength(6);
    expect(stems.some((s) => s.url.includes('/keys.wav'))).toBe(false);
  });
  it('returns an empty list for a null result', () => {
    expect(mapResultToStems(null)).toEqual([]);
  });
  it('maps what is present and reports the rest as missing', () => {
    const partial = { vocals: 'https://cdn.music.ai/x/vocals.wav', drums: 'https://cdn.music.ai/x/drums.wav' };
    expect(mapResultToStems(partial).map((s) => s.name)).toEqual(['vocals', 'drums']);
    expect(missingStems(partial)).toEqual(['bass', 'guitar', 'piano', 'other']);
    expect(missingStems(fullResult)).toEqual([]);
  });
});

describe('estimateCostUsd', () => {
  it('charges 6 stems x $0.07/min: a 3-minute song is $1.26', () => {
    expect(estimateCostUsd(180)).toBeCloseTo(1.26, 10);
  });
  it('scales with length: 4 seconds is about $0.03', () => {
    expect(estimateCostUsd(4)).toBeCloseTo(0.028, 10);
  });
  it('is 0 for missing or non-positive durations', () => {
    expect(estimateCostUsd(0)).toBe(0);
    expect(estimateCostUsd(-5)).toBe(0);
    expect(estimateCostUsd(Number.NaN)).toBe(0);
  });
});

describe('formatUsd / formatDuration', () => {
  it('formats money with two decimals', () => {
    expect(formatUsd(1.26)).toBe('$1.26');
    expect(formatUsd(0.028)).toBe('$0.03');
  });
  it('formats durations as m:ss', () => {
    expect(formatDuration(180)).toBe('3:00');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(4)).toBe('0:04');
  });
});

describe('pickStemWorkflow', () => {
  const workflows = [
    { slug: 'music-ai/generate-chords', name: 'Generate chords' },
    { slug: 'music-ai/stems-vocals-accompaniment', name: 'Stems — vocals & accompaniment' },
    { slug: 'music-ai/isolate-drums', name: 'Isolate drums' },
  ];
  it('prefers a slug mentioning stems', () => {
    expect(pickStemWorkflow(workflows)).toBe('music-ai/stems-vocals-accompaniment');
  });
  it('falls back to a name match', () => {
    expect(
      pickStemWorkflow([{ slug: 'my-app/custom-1', name: 'Stem separation suite' }]),
    ).toBe('my-app/custom-1');
  });
  it('returns null when nothing looks like stem separation', () => {
    expect(pickStemWorkflow([{ slug: 'music-ai/generate-chords', name: 'Generate chords' }])).toBeNull();
  });
  it('returns null for an empty list', () => {
    expect(pickStemWorkflow([])).toBeNull();
  });
});
