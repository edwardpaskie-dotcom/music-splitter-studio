// Gemini API key storage — browser only, never the repo or the build.
//
// Same pattern as the Music AI key store (frontend/src/musicai/keyStore.ts):
// the repo is public, so the key must never appear in source, .env files,
// build output, or any request except to
// https://generativelanguage.googleapis.com itself.
//   - Default: sessionStorage — the key is gone when the tab closes.
//   - Opt-in "remember on this device": localStorage as well.
//   - "Forget key" wipes both.
//
// The Gemini key is stored under different keys from the Music AI key —
// they are different providers and must never be confused.
const SESSION_KEY = 'mss-gemini-key';
const LOCAL_KEY = 'mss-gemini-key-remembered';

function safeGet(store: Storage, k: string): string | null {
  try {
    return store.getItem(k);
  } catch {
    return null;
  }
}
function safeSet(store: Storage, k: string, v: string): void {
  try {
    store.setItem(k, v);
  } catch {
    // Storage full or blocked (private mode) — the key simply won't persist.
  }
}
function safeRemove(store: Storage, k: string): void {
  try {
    store.removeItem(k);
  } catch {
    // ignore
  }
}

export interface StoredGeminiKey {
  key: string;
  remembered: boolean;
}

/** Returns the stored key, if any. sessionStorage wins over localStorage. */
export function loadGeminiKey(): StoredGeminiKey | null {
  if (typeof window === 'undefined') return null;
  const session = safeGet(window.sessionStorage, SESSION_KEY);
  if (session) return { key: session, remembered: false };
  const local = safeGet(window.localStorage, LOCAL_KEY);
  if (local) return { key: local, remembered: true };
  return null;
}

export function saveGeminiKey(key: string, remember: boolean): void {
  if (typeof window === 'undefined') return;
  safeSet(window.sessionStorage, SESSION_KEY, key);
  if (remember) {
    safeSet(window.localStorage, LOCAL_KEY, key);
  } else {
    safeRemove(window.localStorage, LOCAL_KEY);
  }
}

export function forgetGeminiKey(): void {
  if (typeof window === 'undefined') return;
  safeRemove(window.sessionStorage, SESSION_KEY);
  safeRemove(window.localStorage, LOCAL_KEY);
}
