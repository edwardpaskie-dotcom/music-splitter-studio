// Mimic backend client — real endpoints per the Stage 3 contract.
// The dev mock (mockApi.ts) is used ONLY when the app runs in dev mode with
// VITE_MIMIC_MOCK=1; production builds always call the real API.
import type { DetectedSound, ScoreResult } from './types';
import { mockAutotune, mockDetect, mockRebuild, mockScore, type MockRebuildTake } from './mockApi';

export const MIMIC_MOCK_ENABLED =
  import.meta.env.DEV && import.meta.env.VITE_MIMIC_MOCK === '1';

const BASE = '';

async function readError(r: Response): Promise<string> {
  const text = await r.text().catch(() => '');
  return text ? `${r.status} ${text.slice(0, 200)}` : `HTTP ${r.status}`;
}

export interface DetectResponse {
  sounds: DetectedSound[];
  model: string;
  stem: string;
}

export async function detectSounds(jobId: string, stem: string, duration: number): Promise<DetectResponse> {
  if (MIMIC_MOCK_ENABLED) {
    await new Promise((r) => setTimeout(r, 600)); // visible progress state
    return mockDetect(jobId, stem, duration);
  }
  const r = await fetch(`${BASE}/api/mimic/detect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ job_id: jobId, stem }),
  });
  if (!r.ok) throw new Error(`Detect failed: ${await readError(r)}`);
  return (await r.json()) as DetectResponse;
}

export async function scoreTake(
  take: Blob,
  target: DetectedSound,
  jobId?: string,
  stem?: string,
): Promise<ScoreResult> {
  if (MIMIC_MOCK_ENABLED) return mockScore(take, target);
  const fd = new FormData();
  // The contract says "take WAV"; send it under both `take` and `file`
  // so the backend accepts whichever field name it reads.
  fd.append('take', take, 'take.wav');
  fd.append('file', take, 'take.wav');
  fd.append('target_pitch_midi', String(target.pitch_midi));
  fd.append('target_start', String(target.start));
  fd.append('target_end', String(target.end));
  // job_id + stem let the backend compare tone against the real target
  // stem segment; without them tone comes back neutral (0.5, unavailable).
  if (jobId) fd.append('job_id', jobId);
  if (stem) fd.append('stem', stem);
  const r = await fetch(`${BASE}/api/mimic/score`, { method: 'POST', body: fd });
  if (!r.ok) throw new Error(`Score failed: ${await readError(r)}`);
  return (await r.json()) as ScoreResult;
}

export async function autotuneTake(take: Blob, targetPitchMidi: number): Promise<Blob> {
  if (MIMIC_MOCK_ENABLED) return mockAutotune(take, targetPitchMidi);
  const fd = new FormData();
  fd.append('take', take, 'take.wav');
  fd.append('file', take, 'take.wav');
  fd.append('target_pitch_midi', String(targetPitchMidi));
  const r = await fetch(`${BASE}/api/mimic/autotune`, { method: 'POST', body: fd });
  if (!r.ok) throw new Error(`Auto-tune failed: ${await readError(r)}`);
  return await r.blob();
}

export interface RebuildTakeInput {
  soundId: string;
  blob: Blob;
  start: number; // seconds — needed only by the mock mixer
}

export interface RebuildResponse {
  wav: Blob;
  duration: number;
  soundsPlaced: number;
}

export async function rebuildTrack(
  jobId: string,
  stem: string,
  takes: RebuildTakeInput[],
): Promise<RebuildResponse> {
  if (MIMIC_MOCK_ENABLED) {
    const m = await mockRebuild(takes.map((t) => ({ soundId: t.soundId, blob: t.blob, start: t.start }) satisfies MockRebuildTake));
    return m;
  }
  const payload = {
    job_id: jobId,
    stem,
    takes: await Promise.all(
      takes.map(async (t) => ({ sound_id: t.soundId, audio_b64: await blobToBase64(t.blob) })),
    ),
  };
  const r = await fetch(`${BASE}/api/mimic/rebuild`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error(`Rebuild failed: ${await readError(r)}`);
  const data = (await r.json()) as { wav_b64: string; duration: number; sounds_placed: number };
  return { wav: base64ToBlob(data.wav_b64, 'audio/wav'), duration: data.duration, soundsPlaced: data.sounds_placed };
}

/** Confirm the rebuilt track was saved as a library recording server-side
 *  (the rebuild contract says the backend saves it). Returns the server
 *  library items, or throws if the endpoint is unavailable. */
export async function listServerLibrary(): Promise<unknown[]> {
  const r = await fetch(`${BASE}/api/library/items`);
  if (!r.ok) throw new Error(`Library check failed: ${await readError(r)}`);
  return (await r.json()) as unknown[];
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function base64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}
