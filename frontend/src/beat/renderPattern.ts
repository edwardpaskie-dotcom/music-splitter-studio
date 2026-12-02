// Offline render of a BeatPattern to a WAV Blob (for saving a beat to the
// library). Uses OfflineAudioContext — no Tone.js, so the step->time math
// stays in exported pure functions that are unit-testable in Node.
import type { BeatPattern } from '../shared/stage2';
import { encodeWav } from '../audioEngine';
import { pitchRate } from './samples';

export const STEPS_PER_BAR = 16;
export const SAMPLE_RATE = 44100;

/** Seconds per 16th-note step at `bpm`. */
export function stepDuration(bpm: number): number {
  return 60 / bpm / 4;
}

/**
 * Time (seconds from pattern start) of a 16th-note `step`.
 * Swing delays odd 16ths within a bar by `swing * stepDuration`
 * (swing 0..0.75, matching Tone.Transport.swing behaviour).
 */
export function stepToTime(
  step: number,
  bpm: number,
  swing: number,
  stepsPerBar: number = STEPS_PER_BAR,
): number {
  const dur = stepDuration(bpm);
  const base = step * dur;
  const odd = (step % stepsPerBar) % 2 === 1;
  return odd ? base + swing * dur : base;
}

/** Total pattern length in seconds. */
export function patternDuration(pattern: BeatPattern): number {
  return pattern.bars * STEPS_PER_BAR * stepDuration(pattern.bpm);
}

interface AudibleTrack {
  volume: number;
  pan: number;
}

/** Effective audibility: muted, or another track soloed and this one isn't. */
export function audibleTracks(pattern: BeatPattern): {
  drums: Map<string, AudibleTrack>;
  melodies: Map<string, AudibleTrack>;
} {
  const all = [...pattern.drumTracks, ...pattern.melodyTracks];
  const anySolo = all.some((t) => t.solo);
  const eff = (t: { volume: number; pan: number; muted: boolean; solo: boolean }): AudibleTrack | null =>
    !t.muted && (!anySolo || t.solo) ? { volume: t.volume, pan: t.pan } : null;
  const drums = new Map<string, AudibleTrack>();
  const melodies = new Map<string, AudibleTrack>();
  for (const t of pattern.drumTracks) {
    const a = eff(t);
    if (a) drums.set(t.id, a);
  }
  for (const t of pattern.melodyTracks) {
    const a = eff(t);
    if (a) melodies.set(t.id, a);
  }
  return { drums, melodies };
}

/**
 * Render the pattern to a WAV Blob. `buffers` maps sampleId -> decoded
 * AudioBuffer (use BeatEngine.getBuffers()). Tracks with no buffer, or
 * with an empty sampleId, are skipped.
 */
export async function renderPatternToWav(
  pattern: BeatPattern,
  buffers: Map<string, AudioBuffer>,
): Promise<Blob> {
  const total = patternDuration(pattern);
  const offline = new OfflineAudioContext(
    2,
    Math.max(1, Math.ceil(total * SAMPLE_RATE)),
    SAMPLE_RATE,
  );
  const { drums, melodies } = audibleTracks(pattern);

  for (const track of pattern.drumTracks) {
    const mix = drums.get(track.id);
    if (!mix) continue;
    const buf = track.sampleId ? buffers.get(track.sampleId) : undefined;
    if (!buf) continue;
    track.steps.forEach((on, step) => {
      if (!on) return;
      const when = stepToTime(step, pattern.bpm, pattern.swing);
      const src = offline.createBufferSource();
      src.buffer = buf;
      const gain = offline.createGain();
      gain.gain.value = mix.volume;
      const pan = offline.createStereoPanner();
      pan.pan.value = mix.pan;
      src.connect(gain).connect(pan).connect(offline.destination);
      src.start(when);
    });
  }

  for (const track of pattern.melodyTracks) {
    const mix = melodies.get(track.id);
    if (!mix) continue;
    const buf = track.sampleId ? buffers.get(track.sampleId) : undefined;
    if (!buf) continue;
    const dur = stepDuration(pattern.bpm);
    for (const note of track.notes) {
      const when = stepToTime(note.start, pattern.bpm, pattern.swing);
      const noteDur = Math.max(0.05, note.length * dur);
      const src = offline.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = pitchRate(track.sampleId, note.pitch);
      const gain = offline.createGain();
      gain.gain.value = mix.volume * note.velocity;
      const pan = offline.createStereoPanner();
      pan.pan.value = mix.pan;
      src.connect(gain).connect(pan).connect(offline.destination);
      src.start(when, 0, noteDur);
    }
  }

  const rendered = await offline.startRendering();
  const chans: Float32Array[] = [];
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
    chans.push(rendered.getChannelData(ch));
  }
  return encodeWav(chans, SAMPLE_RATE);
}
