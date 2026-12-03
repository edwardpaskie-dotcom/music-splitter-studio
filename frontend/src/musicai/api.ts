// Music AI (Moises developer API) client — browser-direct, bring-your-own-key.
//
// Contract verified Dec 3, 2026 against the official docs:
//   - Base URL https://api.music.ai/v1 (auth docs, quick start)
//   - Auth is the raw API key in the `Authorization` header — NOT "Bearer "
//     (the auth doc's curl example is `Authorization: your-api-key-here`).
//   - GET  /upload            -> { uploadUrl, downloadUrl } (signed GCS URLs)
//   - PUT  <uploadUrl>        file bytes, Content-Type = the file's MIME type
//   - POST /job               { name, workflow, params: { inputUrl } } -> { id }
//   - GET  /job/:id           full job: status QUEUED|STARTED|SUCCEEDED|FAILED,
//                             result: { <stem>: <url>, ... }, error: { code, title, message }
//   - GET  /job/:id/status    status only
//   - GET  /workflow          paginated list of workflows (auth-gated; the
//                             `music-ai/` namespace templates are visible here)
//   - GET  /application       { id, name } — key validation only. There is NO
//                             balance/usage endpoint in the API reference, so
//                             the UI shows a cost estimate instead.
//   - Job error codes documented: BAD_INPUT, TIMEOUT, INTERNAL_ERROR.
//     No out-of-credits code is documented; the app treats HTTP 402/403 as
//     the credits/payment case.
//   - Pricing (music.ai/pricing, Dec 3 2026): each musical stem $0.07/min.
//     The "Clean up stems" bundle does NOT output 5 stems from a mix — it
//     is a cleanup pass for already-separated stems — so there is no $0.42
//     bundle shortcut; a 6-stem split is 6 x $0.07/min of audio.
//
// The key is never stored here — see keyStore.ts. It is sent only to
// https://api.music.ai and to the signed upload URL Music AI returns.
export const MUSIC_AI_BASE = 'https://api.music.ai/v1';
export const MUSIC_AI_PRICING_URL = 'https://music.ai/pricing/';

export interface MusicAiWorkflow {
  id: string;
  name: string;
  slug: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface MusicAiJob {
  id: string;
  app: string;
  name: string;
  batchName: string | null;
  metadata: Record<string, unknown>;
  workflow: string;
  workflowParams: Record<string, unknown>;
  status: 'QUEUED' | 'STARTED' | 'SUCCEEDED' | 'FAILED';
  result: Record<string, string> | null;
  error: { code: string; title: string; message: string } | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export type MusicAiErrorKind =
  | 'invalid-key' // 401 — missing or invalid API key
  | 'credits' // 402/403 — out of credits / payment required (undocumented code; see header)
  | 'workflow-not-found' // 404 on POST /job — unknown workflow slug
  | 'bad-input' // 400/422 — invalid fields or workflow params
  | 'network' // fetch itself failed (offline, CORS, DNS)
  | 'api'; // anything else

export class MusicAiError extends Error {
  kind: MusicAiErrorKind;
  status: number | null;
  constructor(kind: MusicAiErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = 'MusicAiError';
    this.kind = kind;
    this.status = status;
  }
}

function classifyHttp(status: number, context: string): MusicAiError {
  if (status === 401) {
    return new MusicAiError(
      'invalid-key',
      'That Music AI key was rejected (401). Check the key in your Music AI dashboard and paste it again.',
      status,
    );
  }
  if (status === 402 || status === 403) {
    return new MusicAiError(
      'credits',
      'Out of credits — top up at music.ai and retry. The same key works again after you refill.',
      status,
    );
  }
  if (status === 404 && context === 'create-job') {
    return new MusicAiError(
      'workflow-not-found',
      'Music AI does not know that workflow slug (404). Pick a stem-separation workflow from the list, or paste a workflow slug from your dashboard.',
      status,
    );
  }
  if (status === 400 || status === 422) {
    return new MusicAiError(
      'bad-input',
      `Music AI rejected the request (${status}). The file may be in a format it cannot read, or the workflow parameters are wrong.`,
      status,
    );
  }
  return new MusicAiError('api', `Music AI returned an unexpected error (${status}).`, status);
}

async function apiFetch(
  key: string,
  path: string,
  init: RequestInit = {},
  context = 'api',
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${MUSIC_AI_BASE}${path}`, {
      ...init,
      headers: { Authorization: key, ...(init.headers ?? {}) },
    });
  } catch {
    throw new MusicAiError(
      'network',
      'Could not reach api.music.ai — check your connection and try again.',
    );
  }
  if (!res.ok) throw classifyHttp(res.status, context);
  return res;
}

/** Validate a key and return the application (account) name. */
export async function getApplication(key: string): Promise<{ id: string; name: string }> {
  const res = await apiFetch(key, '/application');
  return (await res.json()) as { id: string; name: string };
}

/** List the workflows visible to this key (includes the music-ai/ templates). */
export async function listWorkflows(key: string): Promise<MusicAiWorkflow[]> {
  const res = await apiFetch(key, '/workflow?size=100');
  const data = (await res.json()) as { workflows?: MusicAiWorkflow[] };
  return Array.isArray(data.workflows) ? data.workflows : [];
}

/** Step 1 of the upload flow: get a signed upload URL + a download URL. */
export async function prepareUpload(key: string): Promise<{ uploadUrl: string; downloadUrl: string }> {
  const res = await apiFetch(key, '/upload');
  const data = (await res.json()) as { uploadUrl?: string; downloadUrl?: string };
  if (!data.uploadUrl || !data.downloadUrl) {
    throw new MusicAiError('api', 'Music AI did not return an upload URL. Try again.');
  }
  return { uploadUrl: data.uploadUrl, downloadUrl: data.downloadUrl };
}

/** Step 2: PUT the file bytes to the signed URL (no auth header — it is signed). */
export async function uploadToSignedUrl(
  uploadUrl: string,
  file: File,
  signal?: AbortSignal,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
      signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new MusicAiError('network', 'The upload to Music AI storage failed — check your connection and try again.');
  }
  if (!res.ok) {
    throw new MusicAiError('api', `The upload to Music AI storage failed (${res.status}). Try again.`);
  }
}

/** Step 3: create the separation job. Returns the job id. */
export async function createJob(
  key: string,
  workflow: string,
  inputUrl: string,
  name: string,
): Promise<string> {
  const res = await apiFetch(
    key,
    '/job',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, workflow, params: { inputUrl } }),
    },
    'create-job',
  );
  const data = (await res.json()) as { id?: string };
  if (!data.id) throw new MusicAiError('api', 'Music AI did not return a job id. Try again.');
  return data.id;
}

/** Fetch a job by id (full record incl. status, result, error). */
export async function getJob(key: string, jobId: string): Promise<MusicAiJob> {
  const res = await apiFetch(key, `/job/${encodeURIComponent(jobId)}`);
  return (await res.json()) as MusicAiJob;
}

export interface PollOptions {
  intervalMs?: number;
  maxMs?: number;
  onTick?: (job: MusicAiJob) => void;
  shouldStop?: () => boolean;
}

/** Poll until the job SUCCEEDED or FAILED. Throws MusicAiError on failure/timeout. */
export async function waitForJob(
  key: string,
  jobId: string,
  opts: PollOptions = {},
): Promise<MusicAiJob> {
  const intervalMs = opts.intervalMs ?? 3000;
  const maxMs = opts.maxMs ?? 10 * 60 * 1000;
  const started = Date.now();
  for (;;) {
    if (opts.shouldStop?.()) {
      throw new MusicAiError('api', 'Split cancelled.');
    }
    const job = await getJob(key, jobId);
    opts.onTick?.(job);
    if (job.status === 'SUCCEEDED') return job;
    if (job.status === 'FAILED') {
      const e = job.error;
      throw new MusicAiError(
        'api',
        e ? `Music AI could not split this song: ${e.title} — ${e.message}` : 'Music AI could not split this song.',
      );
    }
    if (Date.now() - started > maxMs) {
      throw new MusicAiError(
        'api',
        'Music AI is still working after 10 minutes. Check the job in your Music AI dashboard — it may finish there.',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** Download one result file (a stem URL from the job result). */
export async function downloadResult(url: string, signal?: AbortSignal): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new MusicAiError('network', 'Could not download a stem from Music AI — check your connection and try again.');
  }
  if (!res.ok) {
    throw new MusicAiError('api', `Could not download a stem from Music AI (${res.status}).`);
  }
  return await res.blob();
}
