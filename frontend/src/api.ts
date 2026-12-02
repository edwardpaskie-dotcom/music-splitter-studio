// Shared API contract — see ../ARCHITECTURE.md
export interface StemInfo {
  name: string;
  model: string;
  url: string;
  size_bytes: number;
}
export interface Job {
  job_id: string;
  status: string; // queued | separating | analyzing | done | failed
  stage: string;
  progress: number;
  filename: string;
  duration: number | null;
  key: string | null;
  bpm: number | null;
  stems: StemInfo[];
  error: string | null;
}
export interface Clip {
  id: string;
  start: number; // seconds on the timeline
  end: number;
  offset: number; // seconds into the source stem audio
  gain: number; // 0..1.5
  fadeIn: number; // seconds
  fadeOut: number; // seconds
}
export interface TrackSettings {
  id: string; // `${jobId}:${stemName}`
  jobId: string;
  stemName: string;
  url: string;
  model: string;
  volume: number; // 0..1
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
  pitchSemitones: number;
  pitchCents: number;
  speed: number; // 0.5..2, independent of pitch
  eqLow: number; // dB -15..15
  eqMid: number;
  eqHigh: number;
  clips: Clip[];
}
export interface PersistedState {
  jobs: Job[];
  tracks: TrackSettings[];
  selectedJobId: string | null;
  selectedTrackId: string | null;
  aiExtras: boolean;
  tab: string;
}

const BASE = '';

export async function checkHealth(): Promise<unknown> {
  const r = await fetch(`${BASE}/api/health`);
  if (!r.ok) throw new Error(`Health check failed: ${r.status}`);
  return r.json();
}

export async function uploadFile(file: File): Promise<Job> {
  const fd = new FormData();
  fd.append('file', file);
  const r = await fetch(`${BASE}/api/upload`, { method: 'POST', body: fd });
  if (r.status === 413) throw new Error('File is over the 100 MB limit.');
  if (!r.ok) throw new Error(`Upload failed: ${r.status} ${await r.text()}`);
  const data = await r.json();
  // Contract returns {job_id, filename, status}; poll for the full job record.
  return data as Job;
}

export async function getJob(id: string): Promise<Job> {
  const r = await fetch(`${BASE}/api/jobs/${encodeURIComponent(id)}`);
  if (!r.ok) throw new Error(`Job lookup failed: ${r.status}`);
  return (await r.json()) as Job;
}

export async function listJobs(): Promise<Job[]> {
  const r = await fetch(`${BASE}/api/jobs`);
  if (!r.ok) return [];
  return (await r.json()) as Job[];
}

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const ACCEPTED_EXT = ['mp3', 'wav', 'flac', 'm4a'];
export function fileError(file: File): string | null {
  if (file.size > MAX_FILE_BYTES) return `“${file.name}” is over the 100 MB limit — pick a smaller file.`;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!ACCEPTED_EXT.includes(ext)) return `“${file.name}” is not MP3, WAV, FLAC or M4A.`;
  return null;
}
export function defaultClips(duration: number | null): Clip[] {
  const end = duration && duration > 0 ? duration : 60;
  return [{ id: 'clip-1', start: 0, end, offset: 0, gain: 1, fadeIn: 0, fadeOut: 0 }];
}
export function trackForStem(job: Job, stem: StemInfo): TrackSettings {
  return {
    id: `${job.job_id}:${stem.name}`,
    jobId: job.job_id,
    stemName: stem.name,
    url: stem.url,
    model: stem.model,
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
    clips: defaultClips(job.duration),
  };
}
