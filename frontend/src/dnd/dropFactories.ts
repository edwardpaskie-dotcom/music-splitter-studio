// Pure drop factories for Stage 2 drag-and-drop.
// The App calls these on drop; they contain no DOM / React / IndexedDB
// access so they are unit-testable in plain Node.
import type { Clip, TrackSettings } from '../api';
import type { LibraryItem } from '../shared/stage2';

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Snap a time (seconds) to the nearest beat boundary at the given BPM. */
export function snapToBeat(t: number, bpm: number): number {
  if (!bpm || bpm <= 0 || !Number.isFinite(t)) return t;
  const beat = 60 / bpm;
  return Math.round(t / beat) * beat;
}

/**
 * Build a TrackSettings for the target job from a library item.
 * - kind 'track': clone the stored track settings with a new id + target jobId.
 * - kind 'beat' | 'sample' | 'recording' | 'stem': a new track whose audio
 *   is `audioUrl` (the caller resolves blob items to a URL first), with one
 *   clip spanning the item duration (60 s fallback).
 * - other kinds ('song', 'clip'): null — they cannot become a track.
 */
export function trackFromLibraryItem(
  item: LibraryItem,
  targetJobId: string,
  atTime: number,
  _bpm: number,
  audioUrl: string,
): TrackSettings | null {
  if (item.kind === 'track' && item.track) {
    const src = item.track;
    return {
      ...src,
      id: newId(`${targetJobId}:lib`),
      jobId: targetJobId,
      clips: src.clips.map((c) => ({ ...c, id: newId('clip') })),
    };
  }
  if (
    item.kind === 'beat' ||
    item.kind === 'sample' ||
    item.kind === 'recording' ||
    item.kind === 'stem'
  ) {
    const duration =
      item.duration && item.duration > 0 ? item.duration : 60;
    const start = Math.max(0, atTime);
    return {
      id: newId(`${targetJobId}:lib`),
      jobId: targetJobId,
      stemName: item.name,
      url: audioUrl,
      model: item.model ?? 'library',
      volume: 0.9,
      pan: 0,
      muted: false,
      solo: false,
      pitchSemitones: 0,
      pitchCents: 0,
      speed: 1,
      eqLow: 0,
      eqMid: 0,
      eqHigh: 0,
      clips: [
        {
          id: newId('clip'),
          start,
          end: start + duration,
          offset: 0,
          gain: 1,
          fadeIn: 0,
          fadeOut: 0,
        },
      ],
    };
  }
  return null;
}

/**
 * Build a Clip on the target track from a library item of kind 'clip'.
 * The caller snaps `atTime` to the beat grid first (see snapToBeat).
 * Length, gain, fades and source offset are preserved from the source clip.
 * Returns null for any other kind (or a 'clip' item with no stored clip).
 */
export function clipFromLibraryItem(
  item: LibraryItem,
  targetTrack: TrackSettings,
  atTime: number,
): Clip | null {
  if (item.kind !== 'clip' || !item.clip) return null;
  void targetTrack;
  const src = item.clip;
  const length = Math.max(0, src.end - src.start);
  const start = Math.max(0, atTime);
  return {
    id: newId('clip'),
    start,
    end: start + length,
    offset: src.offset,
    gain: src.gain,
    fadeIn: src.fadeIn,
    fadeOut: src.fadeOut,
  };
}
