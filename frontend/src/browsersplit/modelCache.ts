// Model download + cache for the browser split (works in the main
// thread and in the worker: fetch, Cache API and crypto.subtle exist in
// both).
//
// The MDX model is a single self-contained .onnx, so the worker loads
// it as bytes (from the Cache API when present) and hands the bytes to
// onnxruntime-web — no URL resolution needed. The MelBand student is
// different: it is a graph + an external .onnx.data file, and ORT
// resolves the .data file relative to the graph URL, so a MelBand
// session must be created from a URL, not from bytes (see the probe
// notes in README). This module therefore only handles the single-file
// case; MelBand creation from its Hugging Face URL is done in the
// worker directly.
import { MDX_MODEL_CACHE_KEY } from './constants';

export interface FetchProgress {
  loaded: number;
  total: number | null;
}

/** Stream a URL to an ArrayBuffer, reporting download progress. */
export async function fetchWithProgress(
  url: string,
  onProgress?: (p: FetchProgress) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Model download failed: HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  const totalHeader = res.headers.get('content-length');
  const total = totalHeader ? Number(totalHeader) : null;
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress?.({ loaded: buf.byteLength, total });
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.length;
      onProgress?.({ loaded, total });
    }
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out.buffer;
}

/** Lowercase hex SHA-256 of a buffer (Web Crypto, secure contexts). */
export async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isCacheAvailable(): boolean {
  try {
    return typeof caches !== 'undefined';
  } catch {
    return false;
  }
}

/**
 * Get a single-file model as bytes: Cache API first (verified against
 * the expected SHA-256 — a corrupt cache entry is deleted and
 * re-downloaded), otherwise download with progress and store it.
 */
export async function getModelBytes(
  url: string,
  expectedSha256: string,
  expectedBytes: number | null,
  onProgress?: (p: FetchProgress & { phase: 'cache-check' | 'downloading' | 'verifying' }) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const cacheAvailable = isCacheAvailable();
  if (cacheAvailable) {
    try {
      const cache = await caches.open(MDX_MODEL_CACHE_KEY);
      const hit = await cache.match(url);
      if (hit) {
        const buf = await hit.arrayBuffer();
        if (!expectedSha256) return buf; // no checksum to check against
        onProgress?.({ loaded: buf.byteLength, total: buf.byteLength, phase: 'verifying' });
        const hash = await sha256Hex(buf);
        if (hash === expectedSha256) return buf;
        // Corrupt / stale entry: drop it and download fresh.
        await cache.delete(url);
      }
    } catch {
      // Cache API unusable (e.g. private mode) — fall through to download.
    }
  }
  onProgress?.({ loaded: 0, total: expectedBytes, phase: 'downloading' });
  const buf = await fetchWithProgress(url, (p) =>
    onProgress?.({ ...p, phase: 'downloading' }),
  signal);
  if (expectedBytes !== null && buf.byteLength !== expectedBytes) {
    throw new Error(
      `Model download is the wrong size: got ${buf.byteLength} bytes, expected ${expectedBytes}.`,
    );
  }
  // An empty expected hash means "no published checksum exists for this
  // model" (BS-RoFormer): verify size only, and say so in the report.
  // Never silently skip a checksum that was supplied.
  if (expectedSha256) {
    onProgress?.({ loaded: buf.byteLength, total: buf.byteLength, phase: 'verifying' });
    const hash = await sha256Hex(buf);
    if (hash !== expectedSha256) {
      throw new Error(
        'Model download failed its checksum — the file may be corrupt or from the wrong source. Nothing was cached.',
      );
    }
  }
  if (cacheAvailable) {
    try {
      const cache = await caches.open(MDX_MODEL_CACHE_KEY);
      await cache.put(url, new Response(buf.slice(0)));
    } catch {
      // Caching is best-effort; the split can still run from memory.
    }
  }
  return buf;
}
