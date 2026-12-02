// DEV-ONLY mock for the Mimic backend endpoints.
// The real backend worker is still building /api/mimic/* — this mock lets
// the UI be exercised end to end (detect -> record -> score -> rebuild)
// without it. It is NEVER used in production builds: api.ts enables it
// only when import.meta.env.DEV and VITE_MIMIC_MOCK=1.
// DELETE this file (and the gate in api.ts) once the real endpoints are live
// and verified; nothing else in the app imports it.
import { encodeWav } from '../audioEngine';
import type { DetectedSound, ScoreResult } from './types';
import { midiToName } from './helpers';

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/** Deterministic fake detection: notes of a C-major-ish line across the clip. */
export function mockDetect(
  jobId: string,
  stem: string,
  duration: number,
): { sounds: DetectedSound[]; model: string; stem: string } {
  const scale = [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65];
  const seed = hashString(`${jobId}:${stem}`);
  const sounds: DetectedSound[] = [];
  let t = 0.1;
  let i = 0;
  const dur = Math.max(1, duration || 4);
  while (t < dur - 0.25 && sounds.length < 40) {
    const len = 0.22 + ((seed + i * 37) % 20) / 100; // 0.22..0.41s
    const midi = scale[(seed + i) % scale.length];
    // Every 5th sound is a chord: two overlapping notes.
    const chord = i % 5 === 4;
    sounds.push({
      id: `s${sounds.length + 1}`,
      start: +t.toFixed(2),
      end: +Math.min(dur, t + len).toFixed(2),
      pitch_midi: midi,
      pitch_name: midiToName(midi),
      freq: 440 * Math.pow(2, (midi - 69) / 12),
      confidence: 0.8 + ((seed + i * 13) % 18) / 100,
    });
    if (chord) {
      sounds.push({
        id: `s${sounds.length + 1}`,
        start: +t.toFixed(2),
        end: +Math.min(dur, t + len * 0.9).toFixed(2),
        pitch_midi: midi + 4,
        pitch_name: midiToName(midi + 4),
        freq: 440 * Math.pow(2, (midi + 4 - 69) / 12),
        confidence: 0.85,
      });
    }
    t += len + 0.06;
    i++;
  }
  return { sounds, model: 'mock (dev only — no backend call)', stem };
}

/** Deterministic pseudo-score derived from the take bytes. */
export async function mockScore(
  take: Blob,
  target: DetectedSound,
): Promise<ScoreResult> {
  const buf = new Uint8Array(await take.arrayBuffer());
  let h = 0;
  for (let i = 0; i < Math.min(buf.length, 4096); i += 7) h = (h * 31 + buf[i]) % 100000;
  const score = 55 + (h % 43); // 55..97
  const cents = (h % 81) - 40;
  const timing = (h % 61) - 30;
  const lengthRatio = 0.88 + ((h % 25) / 100);
  const tone = 0.6 + ((h % 35) / 100);
  void target;
  return {
    score,
    cents,
    timing_ms: timing,
    length_ratio: +lengthRatio.toFixed(2),
    tone: +tone.toFixed(2),
    pitch_measurable: true,
    timing_measurable: true,
    tone_available: true,
    pitch_model: 'mock',
    breakdown: {
      pitch: Math.max(0, Math.min(100, 100 - Math.abs(cents))),
      timing: Math.max(0, Math.min(100, 100 - Math.abs(timing) * 2)),
      length: Math.max(0, Math.min(100, Math.round(100 - Math.abs(1 - lengthRatio) * 400))),
      tone: Math.round(tone * 100),
    },
  };
}

/** Mock autotune: returns the take unchanged (the UI still labels it tuned). */
export async function mockAutotune(take: Blob, _targetPitchMidi: number): Promise<Blob> {
  return take;
}

export interface MockRebuildTake {
  soundId: string;
  blob: Blob;
  start: number;
}

/** Mock rebuild: mix the accepted takes at their sound positions into one
 *  WAV via OfflineAudioContext, exactly like the real endpoint's contract
 *  (returns a WAV blob + duration + sounds placed). */
export async function mockRebuild(
  takes: MockRebuildTake[],
): Promise<{ wav: Blob; duration: number; soundsPlaced: number }> {
  const sampleRate = 44100;
  const duration = Math.max(1, ...takes.map((t) => t.start + 1));
  const offline = new OfflineAudioContext(2, Math.ceil(duration * sampleRate), sampleRate);
  let placed = 0;
  for (const t of takes) {
    try {
      const ab = await t.blob.arrayBuffer();
      const buf = await offline.decodeAudioData(ab);
      const src = offline.createBufferSource();
      src.buffer = buf;
      src.connect(offline.destination);
      src.start(t.start);
      placed++;
    } catch {
      // Skip takes that fail to decode; the real endpoint would do the same.
    }
  }
  const rendered = await offline.startRendering();
  const chans: Float32Array[] = [];
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) chans.push(rendered.getChannelData(ch));
  return { wav: encodeWav(chans, sampleRate), duration, soundsPlaced: placed };
}

/** Dev-only synthetic take: a short sine at the target pitch, so the
 *  record -> score flow can be tested headlessly with no microphone. */
export async function mockSyntheticTake(target: DetectedSound): Promise<Blob> {
  const sampleRate = 44100;
  const len = Math.max(0.1, target.end - target.start);
  const offline = new OfflineAudioContext(1, Math.ceil(len * sampleRate), sampleRate);
  const osc = offline.createOscillator();
  osc.frequency.value = target.freq;
  const gain = offline.createGain();
  gain.gain.setValueAtTime(0.0001, 0);
  gain.gain.exponentialRampToValueAtTime(0.5, 0.02);
  gain.gain.setValueAtTime(0.5, Math.max(0.02, len - 0.05));
  gain.gain.exponentialRampToValueAtTime(0.0001, len);
  osc.connect(gain).connect(offline.destination);
  osc.start(0);
  osc.stop(len);
  const rendered = await offline.startRendering();
  return encodeWav([rendered.getChannelData(0)], sampleRate);
}
