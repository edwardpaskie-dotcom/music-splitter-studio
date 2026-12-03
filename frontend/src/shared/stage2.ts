// Stage 2 shared contract — written by the coordinator.
// RULE: children must NOT change any existing field/type in this file.
// If you need something extra, define it locally in your own module and
// tell the coordinator in your report.
import type { Clip, TrackSettings } from '../api';

// ---------------------------------------------------------------------------
// Beat Maker
// ---------------------------------------------------------------------------

export interface BeatStepTrack {
  id: string;
  name: string;
  sampleId: string;
  steps: boolean[]; // length = bars * 16
  volume: number; // 0..1
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
}

export interface PianoNote {
  id: string;
  pitch: number; // MIDI note number
  start: number; // in 16th-note steps from pattern start
  length: number; // in 16th-note steps
  velocity: number; // 0..1
}

export interface MelodyTrack {
  id: string;
  name: string;
  sampleId: string;
  notes: PianoNote[];
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
}

export interface BeatPattern {
  id: string;
  name: string;
  bpm: number;
  swing: number; // 0..0.75
  bars: number; // 1..4
  drumTracks: BeatStepTrack[];
  melodyTracks: MelodyTrack[];
  createdAt: number;
  updatedAt: number;
}

export type SampleCategory = 'kick' | 'snare' | 'clap' | 'hat' | 'melodic' | 'user';

export interface KitSample {
  id: string;
  name: string;
  category: SampleCategory;
  url: string; // /samples/xxx.wav for the starter kit, blob: URL for recordings
  duration: number | null;
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

export type LibraryKind = 'song' | 'stem' | 'track' | 'clip' | 'beat' | 'sample' | 'recording' | 'spotify';

export interface LibraryFolder {
  id: string;
  name: string;
}

/** Built-in folder ids. Custom folders use `folder-<n>` ids. */
export const BUILTIN_FOLDERS: LibraryFolder[] = [
  { id: 'songs', name: 'Songs' },
  { id: 'stems', name: 'Stems' },
  { id: 'beats', name: 'Beats' },
  { id: 'samples', name: 'Samples' },
  { id: 'recordings', name: 'Recordings' },
];

export interface LibraryItem {
  id: string;
  kind: LibraryKind;
  name: string;
  folderId: string;
  createdAt: number;
  jobId?: string;
  stemName?: string;
  /** Server/public audio URL (stems, starter-kit samples). */
  url?: string;
  /** IndexedDB audio blob id (saved beats + user recordings). */
  blobId?: string;
  model?: string;
  bpm?: number | null;
  key?: string | null;
  duration?: number | null;
  /** kind 'track' — full track settings incl. clips. */
  track?: TrackSettings;
  /** kind 'clip' — the clip plus the URL of its source audio. */
  clip?: Clip;
  clipSourceUrl?: string;
  /** kind 'beat' — the pattern (audio lives in blobId as rendered WAV). */
  pattern?: BeatPattern;
  /** kind 'sample' — id into the kit sample list. */
  sampleId?: string;
  /** kind 'spotify' — canonical Spotify track URL. Metadata-only reference:
   * no audio blob, no playable URL; double-click opens it in Spotify. */
  spotifyUrl?: string;
}

// ---------------------------------------------------------------------------
// Drag payloads (dnd-kit `data` on draggables / droppables)
// ---------------------------------------------------------------------------

export type DragPayload =
  | { type: 'library-item'; item: LibraryItem }
  | { type: 'track'; trackId: string; jobId: string };

export type DropTarget =
  | { type: 'track'; trackId: string; jobId: string }
  | { type: 'new-track'; jobId: string };

// ---------------------------------------------------------------------------
// Library store API (implemented in src/library/store.ts by the Library child).
// Beat Maker talks to the library ONLY through the props the App passes it
// (onSavePattern / onSaveRecording) — it must NOT import the store.
// ---------------------------------------------------------------------------

export interface LibraryStore {
  loadLibrary(): Promise<{ items: LibraryItem[]; folders: LibraryFolder[] }>;
  saveLibrary(items: LibraryItem[], folders: LibraryFolder[]): Promise<void>;
  saveAudioBlob(blobId: string, blob: Blob): Promise<void>;
  getAudioBlobUrl(blobId: string): Promise<string>; // cached object URL
  deleteAudioBlob(blobId: string): Promise<void>;
  /** Resolve an item to a playable URL (blobId wins, then url). */
  resolveItemUrl(item: LibraryItem): Promise<string>;
}

// ---------------------------------------------------------------------------
// Beat Maker props (implemented in src/components/BeatMaker.tsx)
// ---------------------------------------------------------------------------

export interface BeatMakerProps {
  /** Starter kit + user samples (App composes this list). */
  samples: KitSample[];
  initialPattern: BeatPattern | null;
  /** BPM to start a new pattern with (selected song's BPM). */
  defaultBpm: number;
  onSavePattern: (pattern: BeatPattern, wav: Blob) => void;
  onSaveRecording: (blob: Blob, name: string) => void;
  onPatternChange: (pattern: BeatPattern) => void;
  onBpmChange: (bpm: number) => void;
}

// ---------------------------------------------------------------------------
// Library panel props (implemented in src/components/LibraryPanel.tsx)
// ---------------------------------------------------------------------------

export interface LibraryPanelProps {
  jobs: import('../api').Job[];
  selectedJobId: string | null;
  selectedTrackId: string | null;
  items: LibraryItem[];
  folders: LibraryFolder[];
  backendStatus: string;
  uploadError: string | null;
  uploading: boolean;
  onSelectJob: (jobId: string) => void;
  onSelectTrack: (jobId: string, trackId: string) => void;
  onUploadClick: () => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteItem: (id: string) => void;
  onMoveItem: (id: string, folderId: string) => void;
  /** Called when the user asks to open an item in the timeline (double-click). */
  onOpenItem: (item: LibraryItem) => void;
}

// ---------------------------------------------------------------------------
// Second-project panel props (src/components/SecondProjectPanel.tsx)
// ---------------------------------------------------------------------------

export interface SecondProjectPanelProps {
  jobs: import('../api').Job[];
  tracks: TrackSettings[];
  openJobId: string | null;
  onOpenJob: (jobId: string | null) => void;
  selectedTrackId: string | null;
  onSelectTrack: (trackId: string) => void;
  playhead: number;
  zoom: number;
}
