// Mimic mode (Stage 3) — shared types.
// API field names match the backend contract exactly (see coordinator task):
// detect -> sounds[] with id/start/end/pitch_midi/pitch_name/freq/confidence
// score  -> score/cents/timing_ms/length_ratio/tone/breakdown{pitch,timing,length,tone}
// rebuild -> takes[] with {sound_id, audio_b64}

export interface DetectedSound {
  id: string;
  start: number; // seconds into the stem
  end: number;
  pitch_midi: number;
  pitch_name: string; // e.g. "A4"
  freq: number; // Hz
  confidence: number; // 0..1
}

export interface ScoreBreakdown {
  pitch: number; // 0..100
  timing: number;
  length: number;
  tone: number;
}

export interface ScoreResult {
  score: number; // 0..100
  cents: number; // signed: + = sharp, - = flat
  timing_ms: number; // signed: + = late, - = early
  length_ratio: number; // take length / target length
  tone: number; // 0..1
  breakdown: ScoreBreakdown;
  // Measurability flags from the backend. When a flag is false the
  // corresponding numeric field reads 0.0 and must NOT be shown as a
  // real measurement (e.g. a silent take has cents 0.0 but no pitch).
  pitch_measurable?: boolean;
  timing_measurable?: boolean;
  tone_available?: boolean;
  pitch_model?: string;
  target_freq?: number;
}

/** One recorded take for one detected sound. Audio lives in the
 *  'mss-audio-blobs' IndexedDB database under blobId (see store.ts). */
export interface MimicTake {
  soundId: string;
  blobId: string;
  tuned: boolean; // true if this take went through /api/mimic/autotune
  accepted: boolean; // user accepted it (auto-accept suggestion or "accept anyway")
  score: ScoreResult | null;
  createdAt: number;
}

export type SoundStatus = 'todo' | 'has-take' | 'accepted' | 'skipped';

export interface MimicState {
  jobId: string;
  stem: string;
  sounds: DetectedSound[];
  takes: Record<string, MimicTake>; // keyed by sound id
  skipped: string[]; // sound ids
  threshold: number; // "good enough" score, 0..100
  selectedSoundId: string | null;
  model: string | null;
  detectedAt: number | null;
}

export const DEFAULT_THRESHOLD = 70;

export function emptyMimicState(jobId: string, stem: string): MimicState {
  return {
    jobId,
    stem,
    sounds: [],
    takes: {},
    skipped: [],
    threshold: DEFAULT_THRESHOLD,
    selectedSoundId: null,
    model: null,
    detectedAt: null,
  };
}
