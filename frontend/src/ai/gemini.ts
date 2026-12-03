// Gemini (Google AI Studio) client — browser-direct, bring-your-own-key.
//
// Browser-direct calls verified Dec 3, 2026 (see TESTLOG.md):
//   - A CORS preflight (OPTIONS) from origin http://localhost:5173 to
//     https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent
//     returns `Access-Control-Allow-Origin: http://localhost:5173` and
//     `Access-Control-Allow-Headers: content-type,x-goog-api-key`.
//   - A POST with a fake key returns HTTP 400 "API key not valid" WITH the
//     Access-Control-Allow-Origin header, so the browser can read the error.
//   - The key goes in the `x-goog-api-key` header (NOT `Authorization`).
//     `?key=` in the URL works too, but puts the key in the URL, so the
//     header form is used here.
//   - The raw fetch works; the OpenAI-compatible endpoint
//     (/v1beta/openai/...) does NOT — its preflight lacks the CORS headers
//     (Google AI forum, Jan 2025). The Google JS SDK also adds extra
//     headers that break the preflight on some endpoints. Raw fetch with
//     the two headers above is the call shape that works.
//
// Model: `gemini-3.8-flash` — the current Flash model as of Dec 1, 2026
// (Google's Nov 2, 2026 release notes: `gemini-2.5-flash` is deprecated
// and auto-routes to `gemini-3.5-flash-lite`; `gemini-2.5-pro` routes to
// `gemini-3.8-flash`). Do NOT send `temperature`/`top_p`/`top_k` —
// Google's 3.x migration notes say they are deprecated and ignored on
// these models. No `thinking_budget` either (`thinking_level` replaced
// it); the requests here are minimal and send neither.
//
// What is sent: TEXT ONLY. The prompts (see prompts.ts) contain the
// song's metadata — filename, duration, detected key, BPM, stem names.
// Audio is NEVER sent to Gemini: lyrics transcription would need the
// audio bytes (the inline-data path caps at ~1 MB and the Files API is a
// second, larger flow), so transcription is NOT implemented in this
// version. The UI says so honestly.
export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const GEMINI_MODEL = 'gemini-3.8-flash';
export const GEMINI_API_KEY_URL = 'https://aistudio.google.com/apikey';

export type GeminiErrorKind =
  | 'invalid-key' // 400 "API key not valid" / 401 — bad or missing key
  | 'quota' // 429 — rate limit / free-tier quota exhausted
  | 'blocked' // the prompt/response was blocked by safety filters
  | 'network' // fetch itself failed (offline, CORS, DNS)
  | 'api'; // anything else (incl. a well-formed response with no text)

export class GeminiError extends Error {
  kind: GeminiErrorKind;
  status: number | null;
  constructor(kind: GeminiErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = 'GeminiError';
    this.kind = kind;
    this.status = status;
  }
}

export interface GeminiGenerateResponse {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    finishReason?: string;
  }[];
  promptFeedback?: { blockReason?: string };
  error?: { code?: number; message?: string; status?: string };
}

/** Pull the reply text out of a generateContent response. Pure. */
export function extractText(data: GeminiGenerateResponse): string {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();
  if (text) return text;
  const blocked = data.promptFeedback?.blockReason ?? data.candidates?.[0]?.finishReason;
  if (blocked && blocked !== 'STOP') {
    throw new GeminiError(
      'blocked',
      `Gemini declined to answer (${blocked}). Try a different song or rephrase — nothing was sent but the song's metadata.`,
    );
  }
  throw new GeminiError(
    'api',
    'Gemini answered but returned no text. Try again.',
  );
}

function classifyHttp(status: number, bodyText: string): GeminiError {
  if (status === 400 && /api key not valid/i.test(bodyText)) {
    return new GeminiError(
      'invalid-key',
      'That Gemini key was rejected ("API key not valid"). Check the key in Google AI Studio and paste it again.',
      status,
    );
  }
  if (status === 401) {
    return new GeminiError(
      'invalid-key',
      'That Gemini key was rejected (401). Check the key in Google AI Studio and paste it again.',
      status,
    );
  }
  if (status === 429) {
    return new GeminiError(
      'quota',
      'Gemini rate limit / free-tier quota reached (429). Wait a bit and retry — the free tier resets over time.',
      status,
    );
  }
  return new GeminiError('api', `Gemini returned an unexpected error (${status}).`, status);
}

type FetchFn = typeof fetch;

async function geminiFetch(
  key: string,
  path: string,
  init: RequestInit,
  fetchImpl: FetchFn,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(`${GEMINI_BASE}${path}`, {
      ...init,
      headers: { 'x-goog-api-key': key, ...(init.headers ?? {}) },
    });
  } catch {
    throw new GeminiError(
      'network',
      'Could not reach generativelanguage.googleapis.com — check your connection and try again.',
    );
  }
  if (!res.ok) {
    let body = '';
    try {
      body = await res.text();
    } catch {
      // ignore — the status alone is enough to classify
    }
    throw classifyHttp(res.status, body);
  }
  return res;
}

export interface GeminiModelInfo {
  name: string;
  displayName: string;
}

/**
 * Validate a key with a cheap read-only call: GET the model resource.
 * Returns the model's display name on success. This is the models.get
 * endpoint — it costs no generation tokens.
 */
export async function validateKey(
  key: string,
  fetchImpl: FetchFn = fetch,
): Promise<GeminiModelInfo> {
  const res = await geminiFetch(key, `/models/${GEMINI_MODEL}`, { method: 'GET' }, fetchImpl);
  const data = (await res.json()) as { name?: string; displayName?: string };
  return {
    name: typeof data.name === 'string' ? data.name : `models/${GEMINI_MODEL}`,
    displayName:
      typeof data.displayName === 'string' ? data.displayName : GEMINI_MODEL,
  };
}

/** One text-only generateContent call. Returns the reply text. */
export async function generateText(
  key: string,
  prompt: string,
  fetchImpl: FetchFn = fetch,
): Promise<string> {
  const res = await geminiFetch(
    key,
    `/models/${GEMINI_MODEL}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    },
    fetchImpl,
  );
  const data = (await res.json()) as GeminiGenerateResponse;
  return extractText(data);
}
