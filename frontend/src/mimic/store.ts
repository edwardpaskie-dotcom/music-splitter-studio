// Mimic persistence — autosaves alongside the existing project autosave.
// - Mimic state (sounds, takes metadata, accepted/skipped, threshold) lives
//   in the default idb-keyval store under 'mss-mimic-v1', keyed by
//   `${jobId}:${stem}` so each stem pass is kept separately.
// - Take audio lives in the existing 'mss-audio-blobs' database via the
//   library store's saveAudioBlob (same db the Beat Maker uses).
import { get, set } from 'idb-keyval';
import type { MimicState } from './types';
import { deleteAudioBlob, saveAudioBlob } from '../library/store';

const MIMIC_KEY = 'mss-mimic-v1';

export type MimicStateMap = Record<string, MimicState>;

export async function loadMimicStates(): Promise<MimicStateMap> {
  const stored = await get<MimicStateMap>(MIMIC_KEY);
  return stored ?? {};
}

export async function saveMimicStates(states: MimicStateMap): Promise<void> {
  await set(MIMIC_KEY, states);
}

/** Store a take WAV blob; returns the blobId to record in the take. */
export async function saveTakeBlob(jobId: string, soundId: string, blob: Blob): Promise<string> {
  const blobId = `mimic-take-${jobId}-${soundId}-${Date.now()}`;
  await saveAudioBlob(blobId, blob);
  return blobId;
}

export async function deleteTakeBlob(blobId: string): Promise<void> {
  await deleteAudioBlob(blobId).catch(() => undefined);
}
