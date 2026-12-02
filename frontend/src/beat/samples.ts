// Starter kit for the Beat Maker (Stage 2).
// All samples are synthesized by scripts/synth_samples.py — see
// frontend/public/samples/SOURCES.md. No third-party audio.
import type {
  BeatPattern,
  BeatStepTrack,
  KitSample,
  MelodyTrack,
  PianoNote,
} from '../shared/stage2';

export const STARTER_KIT: KitSample[] = [
  { id: 'kick', name: 'Kick', category: 'kick', url: '/samples/kick.wav', duration: 0.4 },
  { id: 'snare', name: 'Snare', category: 'snare', url: '/samples/snare.wav', duration: 0.25 },
  { id: 'clap', name: 'Clap', category: 'clap', url: '/samples/clap.wav', duration: 0.3 },
  { id: 'closed-hat', name: 'Closed Hat', category: 'hat', url: '/samples/closed_hat.wav', duration: 0.08 },
  { id: 'open-hat', name: 'Open Hat', category: 'hat', url: '/samples/open_hat.wav', duration: 0.25 },
  { id: 'bass-c2', name: 'Bass C2', category: 'melodic', url: '/samples/bass_c2.wav', duration: 1.2 },
  { id: 'pluck-c4', name: 'Pluck C4', category: 'melodic', url: '/samples/pluck_c4.wav', duration: 1.0 },
  { id: 'pluck-e4', name: 'Pluck E4', category: 'melodic', url: '/samples/pluck_e4.wav', duration: 1.0 },
  { id: 'pluck-g4', name: 'Pluck G4', category: 'melodic', url: '/samples/pluck_g4.wav', duration: 1.0 },
];

/** Base MIDI pitch of each melodic one-shot, for pitch-shifting notes. */
export const SAMPLE_BASE_MIDI: Record<string, number> = {
  'bass-c2': 36,
  'pluck-c4': 60,
  'pluck-e4': 64,
  'pluck-g4': 67,
};

/** MIDI pitch a melodic sample should be treated as (default C4 = 60). */
export function sampleBaseMidi(sampleId: string): number {
  return SAMPLE_BASE_MIDI[sampleId] ?? 60;
}

/** Playback-rate factor to pitch a sample from its base MIDI to `pitch`. */
export function pitchRate(sampleId: string, pitch: number): number {
  return Math.pow(2, (pitch - sampleBaseMidi(sampleId)) / 12);
}

let patternCounter = 0;
const nextPatternId = () => `beat-${Date.now()}-${patternCounter++}`;

function drumTrack(
  id: string,
  name: string,
  sampleId: string,
  steps: boolean[],
): BeatStepTrack {
  return { id, name, sampleId, steps, volume: 0.9, pan: 0, muted: false, solo: false };
}

const STEPS_PER_BAR = 16;

/** Repeat a per-bar step list across `bars` bars. */
function repeatBar(barSteps: number[], bars: number): boolean[] {
  const steps: boolean[] = new Array(bars * STEPS_PER_BAR).fill(false);
  for (let b = 0; b < bars; b++) {
    for (const s of barSteps) steps[b * STEPS_PER_BAR + s] = true;
  }
  return steps;
}

function emptySteps(bars: number): boolean[] {
  return new Array(bars * STEPS_PER_BAR).fill(false);
}

function baseDrumTracks(bars: number, fill: (sampleId: string) => boolean[]): BeatStepTrack[] {
  return [
    drumTrack('drum-kick', 'Kick', 'kick', fill('kick')),
    drumTrack('drum-snare', 'Snare', 'snare', fill('snare')),
    drumTrack('drum-clap', 'Clap', 'clap', fill('clap')),
    drumTrack('drum-closed-hat', 'Closed Hat', 'closed-hat', fill('closed-hat')),
    drumTrack('drum-open-hat', 'Open Hat', 'open-hat', fill('open-hat')),
    drumTrack('drum-empty-1', 'Empty 1', '', emptySteps(bars)),
    drumTrack('drum-empty-2', 'Empty 2', '', emptySteps(bars)),
    drumTrack('drum-empty-3', 'Empty 3', '', emptySteps(bars)),
  ];
}

function melodyTrack(id: string, name: string, sampleId: string, notes: PianoNote[]): MelodyTrack {
  return { id, name, sampleId, notes, volume: 0.8, pan: 0, muted: false, solo: false };
}

function basePattern(bpm: number, name: string, drumFill: (sampleId: string) => boolean[], melody: MelodyTrack[]): BeatPattern {
  const now = Date.now();
  return {
    id: nextPatternId(),
    name,
    bpm,
    swing: 0,
    bars: 2,
    drumTracks: baseDrumTracks(2, drumFill),
    melodyTracks: melody,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Starter groove (per bar, 0-indexed 16th steps, repeated over both bars):
 * kick on 1, 5, 9, 13 (steps 0, 4, 8, 12); snare on 5, 13 (steps 4, 12);
 * closed hats on the off-beat 8ths (steps 2, 6, 10, 14). One melody track
 * plays a simple C4 / E4 / G4 arpeggio over the two bars.
 */
export function defaultPattern(bpm: number): BeatPattern {
  const groove: Record<string, number[]> = {
    kick: [0, 4, 8, 12],
    snare: [4, 12],
    clap: [],
    'closed-hat': [2, 6, 10, 14],
    'open-hat': [],
  };
  const notes: PianoNote[] = [
    { id: 'note-1', pitch: 60, start: 0, length: 2, velocity: 0.9 }, // C4
    { id: 'note-2', pitch: 64, start: 4, length: 2, velocity: 0.9 }, // E4
    { id: 'note-3', pitch: 67, start: 8, length: 2, velocity: 0.9 }, // G4
    { id: 'note-4', pitch: 64, start: 12, length: 2, velocity: 0.9 }, // E4
    { id: 'note-5', pitch: 60, start: 16, length: 2, velocity: 0.9 }, // C4
    { id: 'note-6', pitch: 67, start: 20, length: 2, velocity: 0.9 }, // G4
    { id: 'note-7', pitch: 64, start: 24, length: 2, velocity: 0.9 }, // E4
    { id: 'note-8', pitch: 60, start: 28, length: 2, velocity: 0.9 }, // C4
  ];
  return basePattern(bpm, 'Untitled Beat', (sampleId) =>
    repeatBar(groove[sampleId] ?? [], 2),
    [melodyTrack('melody-1', 'Melody 1', 'pluck-c4', notes)],
  );
}

/** Same track layout as defaultPattern, but with no steps and no notes. */
export function emptyPattern(bpm: number): BeatPattern {
  return basePattern(bpm, 'Untitled Beat', () => emptySteps(2), [
    melodyTrack('melody-1', 'Melody 1', 'pluck-c4', []),
  ]);
}
