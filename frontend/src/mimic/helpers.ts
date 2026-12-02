// Mimic mode — pure helpers (no DOM, no network). Covered by helpers.test.ts.
import type { DetectedSound, MimicState, SoundStatus } from './types';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** MIDI note number -> name, e.g. 69 -> "A4". */
export function midiToName(midi: number): string {
  const m = Math.round(midi);
  const name = NOTE_NAMES[((m % 12) + 12) % 12];
  const octave = Math.floor(m / 12) - 1;
  return `${name}${octave}`;
}

/** Human-readable pitch error: "+23¢ sharp", "−12¢ flat", "in tune". */
export function formatCents(cents: number): string {
  const rounded = Math.round(cents);
  if (Math.abs(rounded) <= 5) return 'in tune';
  const sign = rounded > 0 ? '+' : '−';
  return `${sign}${Math.abs(rounded)}¢ ${rounded > 0 ? 'sharp' : 'flat'}`;
}

/** Human-readable timing error: "12 ms late", "8 ms early", "on time". */
export function formatTimingMs(ms: number): string {
  const rounded = Math.round(ms);
  if (Math.abs(rounded) <= 5) return 'on time';
  return `${Math.abs(rounded)} ms ${rounded > 0 ? 'late' : 'early'}`;
}

/** "98% of target length" for a length ratio. */
export function formatLengthRatio(ratio: number): string {
  return `${Math.round(ratio * 100)}% of target length`;
}

export function passesThreshold(score: number, threshold: number): boolean {
  return score >= threshold;
}

export function soundDuration(sound: DetectedSound): number {
  return Math.max(0, sound.end - sound.start);
}

export function soundStatus(state: MimicState, soundId: string): SoundStatus {
  if (state.skipped.includes(soundId)) return 'skipped';
  const take = state.takes[soundId];
  if (take?.accepted) return 'accepted';
  if (take) return 'has-take';
  return 'todo';
}

export interface ProgressCounts {
  total: number;
  accepted: number;
  skipped: number;
  done: number; // accepted + skipped
  remaining: number;
}

export function progressCounts(state: MimicState): ProgressCounts {
  const total = state.sounds.length;
  let accepted = 0;
  let skipped = 0;
  for (const s of state.sounds) {
    const st = soundStatus(state, s.id);
    if (st === 'accepted') accepted++;
    else if (st === 'skipped') skipped++;
  }
  const done = accepted + skipped;
  return { total, accepted, skipped, done, remaining: total - done };
}

/** Greedy lane assignment so overlapping (chord) notes stack instead of
 *  covering each other. Returns lane index per sound id + lane count. */
export function assignLanes(sounds: DetectedSound[]): { lanes: Map<string, number>; laneCount: number } {
  const sorted = [...sounds].sort((a, b) => a.start - b.start || a.end - b.end);
  const laneEnds: number[] = [];
  const lanes = new Map<string, number>();
  for (const s of sorted) {
    let lane = laneEnds.findIndex((end) => s.start >= end);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(s.end);
    } else {
      laneEnds[lane] = s.end;
    }
    lanes.set(s.id, lane);
  }
  return { lanes, laneCount: Math.max(1, laneEnds.length) };
}

/** Next sound that still needs work (todo or has-take but not accepted),
 *  searching forward from `fromId` (exclusive), wrapping to the start. */
export function nextUnfinishedId(state: MimicState, fromId: string | null): string | null {
  const ids = state.sounds.map((s) => s.id);
  if (!ids.length) return null;
  const start = fromId ? ids.indexOf(fromId) + 1 : 0;
  const order = [...ids.slice(start), ...ids.slice(0, start)];
  for (const id of order) {
    if (soundStatus(state, id) !== 'accepted' && soundStatus(state, id) !== 'skipped') return id;
  }
  return null;
}

export function prevSoundId(state: MimicState, currentId: string | null): string | null {
  const ids = state.sounds.map((s) => s.id);
  if (!ids.length) return null;
  const i = currentId ? ids.indexOf(currentId) : 0;
  if (i <= 0) return null;
  return ids[i - 1];
}

export function nextSoundId(state: MimicState, currentId: string | null): string | null {
  const ids = state.sounds.map((s) => s.id);
  if (!ids.length) return null;
  const i = currentId ? ids.indexOf(currentId) : -1;
  if (i < 0 || i >= ids.length - 1) return null;
  return ids[i + 1];
}
