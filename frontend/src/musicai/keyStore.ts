// Music AI API key storage — browser only, never the repo or the build.
//
// The repo is public, so the key must never appear in source, .env files,
// build output, or any request except to https://api.music.ai itself.
// Storage rules (from the BYOK design):
//   - Default: sessionStorage — the key is gone when the tab closes.
//   - Opt-in "remember on this device": localStorage as well.
//   - "Forget key" wipes both.
// The chosen workflow slug is stored in the same place as the key, so a
// remembered key keeps its workflow and a session-only key does not leak
// the choice into long-term storage either.
const SESSION_KEY = 'mss-musicai-key';
const SESSION_WORKFLOW = 'mss-musicai-workflow';
const LOCAL_KEY = 'mss-musicai-key-remembered';
const LOCAL_WORKFLOW = 'mss-musicai-workflow-remembered';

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

export interface StoredMusicAiKey {
  key: string;
  remembered: boolean;
}

/** Returns the stored key, if any. sessionStorage wins over localStorage. */
export function loadMusicAiKey(): StoredMusicAiKey | null {
  if (typeof window === 'undefined') return null;
  const session = safeGet(window.sessionStorage, SESSION_KEY);
  if (session) return { key: session, remembered: false };
  const local = safeGet(window.localStorage, LOCAL_KEY);
  if (local) return { key: local, remembered: true };
  return null;
}

export function saveMusicAiKey(key: string, remember: boolean): void {
  if (typeof window === 'undefined') return;
  safeSet(window.sessionStorage, SESSION_KEY, key);
  if (remember) {
    safeSet(window.localStorage, LOCAL_KEY, key);
  } else {
    safeRemove(window.localStorage, LOCAL_KEY);
  }
}

export function forgetMusicAiKey(): void {
  if (typeof window === 'undefined') return;
  safeRemove(window.sessionStorage, SESSION_KEY);
  safeRemove(window.localStorage, LOCAL_KEY);
  safeRemove(window.sessionStorage, SESSION_WORKFLOW);
  safeRemove(window.localStorage, LOCAL_WORKFLOW);
}

export function loadMusicAiWorkflow(): string | null {
  if (typeof window === 'undefined') return null;
  return (
    safeGet(window.sessionStorage, SESSION_WORKFLOW) ??
    safeGet(window.localStorage, LOCAL_WORKFLOW)
  );
}

export function saveMusicAiWorkflow(slug: string, remember: boolean): void {
  if (typeof window === 'undefined') return;
  safeSet(window.sessionStorage, SESSION_WORKFLOW, slug);
  if (remember) {
    safeSet(window.localStorage, LOCAL_WORKFLOW, slug);
  } else {
    safeRemove(window.localStorage, LOCAL_WORKFLOW);
  }
}
