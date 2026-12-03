// Pure helpers for the Music AI split path (unit-tested, no DOM).
//
// Stem mapping — the app's 6 stems against Music AI's "Musical Stems"
// module outputs (music.ai/modules/stem-separation/musical-stems/, Dec 3
// 2026). The module returns vocals, bass, drums, guitars, keys, piano,
// strings, wind and other. The app imports the 6 it already knows:
//   vocals -> vocals, drums -> drums, bass -> bass,
//   guitar -> guitars (Music AI's key is plural),
//   piano -> piano, other -> other.
// The extra outputs (keys, strings, wind) are not imported in this version;
// the panel says so honestly. Note this module DOES separate strings and
// wind out of "other" — the built-in splitter cannot — so a later stage
// could import them as extra tracks.
//
// Cost — pricing page (music.ai/pricing, Dec 3 2026): each musical stem is
// $0.07/min of input audio. The "Clean up stems" bundle ($0.07/min for
// vocals+bass+drums+guitars+keys) does NOT output 5 stems from a mix — it
// is a cleanup pass for already-separated stems — so there is no bundle
// shortcut. A 6-stem split is 6 x $0.07/min. The pricing page does not say
// whether the all-in-one Musical Stems module bills once or per output
// stem, so the estimate uses per-stem billing (the conservative number)
// and labels itself an estimate.
export const APP_STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'] as const;
export type AppStem = (typeof APP_STEMS)[number];

/** Music AI result key -> app stem name. */
export const MUSIC_AI_TO_APP_STEM: Record<string, AppStem> = {
  vocals: 'vocals',
  drums: 'drums',
  bass: 'bass',
  guitars: 'guitar',
  piano: 'piano',
  other: 'other',
};

/** Extra Musical Stems outputs the app does not import (yet). */
export const MUSIC_AI_EXTRA_STEMS = ['keys', 'strings', 'wind'] as const;

export const PRICE_PER_STEM_PER_MIN = 0.07;

/** Map a job result object ({ stemKey: url }) to the app's 6 stems, in order. */
export function mapResultToStems(result: Record<string, string> | null): { name: AppStem; url: string }[] {
  if (!result) return [];
  const out: { name: AppStem; url: string }[] = [];
  for (const appStem of APP_STEMS) {
    const musicAiKey = Object.keys(MUSIC_AI_TO_APP_STEM).find(
      (k) => MUSIC_AI_TO_APP_STEM[k] === appStem,
    )!;
    const url = result[musicAiKey];
    if (typeof url === 'string' && url.length > 0) {
      out.push({ name: appStem, url });
    }
  }
  return out;
}

/** Which of the app's 6 stems are missing from a job result (for the error message). */
export function missingStems(result: Record<string, string> | null): AppStem[] {
  const present = new Set(mapResultToStems(result).map((s) => s.name));
  return APP_STEMS.filter((s) => !present.has(s));
}

/** Estimated cost in dollars for a split of this length (6 stems x $0.07/min). */
export function estimateCostUsd(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return (APP_STEMS.length * PRICE_PER_STEM_PER_MIN * durationSeconds) / 60;
}

export function formatUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Pick the stem-separation workflow from a discovered list, if any.
 * Prefers a slug/name mentioning stems or separation; otherwise null
 * (the user picks from the list by hand).
 */
export function pickStemWorkflow(
  workflows: { slug: string; name: string }[],
): string | null {
  const bySlug = workflows.find((w) => /stem|separat/i.test(w.slug));
  if (bySlug) return bySlug.slug;
  const byName = workflows.find((w) => /stem|separat/i.test(w.name));
  if (byName) return byName.slug;
  return null;
}
