// Library store — implements the LibraryStore interface from
// src/shared/stage2.ts using idb-keyval.
//
// - Library metadata (items + folders) lives in the default idb-keyval
//   store under key 'mss-library'; first run seeds BUILTIN_FOLDERS.
// - Audio blobs live in a dedicated IndexedDB database 'mss-audio-blobs'
//   (store 'blobs'), keyed by blobId. Object URLs are cached in memory so
//   repeated resolveItemUrl calls for the same blob return the same URL.
import { createStore, del, get, set } from 'idb-keyval';
import {
  BUILTIN_FOLDERS,
  type LibraryFolder,
  type LibraryItem,
  type LibraryStore,
} from '../shared/stage2';

const LIBRARY_KEY = 'mss-library';
const BLOB_DB = 'mss-audio-blobs';
const BLOB_STORE = 'blobs';

const blobStore = createStore(BLOB_DB, BLOB_STORE);

// In-memory cache of object URLs created for blob ids.
const urlCache = new Map<string, string>();

export async function loadLibrary(): Promise<{
  items: LibraryItem[];
  folders: LibraryFolder[];
}> {
  const stored = await get<{ items: LibraryItem[]; folders: LibraryFolder[] }>(
    LIBRARY_KEY,
  );
  if (stored && Array.isArray(stored.items) && Array.isArray(stored.folders)) {
    return stored;
  }
  // First run: seed with the built-in folders and an empty item list.
  const seeded = { items: [], folders: [...BUILTIN_FOLDERS] };
  await set(LIBRARY_KEY, seeded);
  return seeded;
}

export async function saveLibrary(
  items: LibraryItem[],
  folders: LibraryFolder[],
): Promise<void> {
  await set(LIBRARY_KEY, { items, folders });
}

export async function saveAudioBlob(blobId: string, blob: Blob): Promise<void> {
  await set(blobId, blob, blobStore);
  // Drop any stale cached URL for this id so the next resolve re-creates it.
  const old = urlCache.get(blobId);
  if (old) {
    URL.revokeObjectURL(old);
    urlCache.delete(blobId);
  }
}

export async function getAudioBlobUrl(blobId: string): Promise<string> {
  const cached = urlCache.get(blobId);
  if (cached) return cached;
  const blob = await get<Blob>(blobId, blobStore);
  if (!blob) throw new Error(`No audio blob stored for id ${blobId}`);
  const url = URL.createObjectURL(blob);
  urlCache.set(blobId, url);
  return url;
}

export async function deleteAudioBlob(blobId: string): Promise<void> {
  await del(blobId, blobStore);
  const cached = urlCache.get(blobId);
  if (cached) {
    URL.revokeObjectURL(cached);
    urlCache.delete(blobId);
  }
}

/** Resolve an item to a playable URL (blobId wins, then url). */
export async function resolveItemUrl(item: LibraryItem): Promise<string> {
  if (item.blobId) return getAudioBlobUrl(item.blobId);
  if (item.url) return item.url;
  throw new Error(`Library item ${item.id} has no audio source`);
}

export const libraryStore: LibraryStore = {
  loadLibrary,
  saveLibrary,
  saveAudioBlob,
  getAudioBlobUrl,
  deleteAudioBlob,
  resolveItemUrl,
};
