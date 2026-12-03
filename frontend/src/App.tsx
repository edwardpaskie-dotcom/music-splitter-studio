import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { get, set } from 'idb-keyval';
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, arrayMove } from '@dnd-kit/sortable';
import { checkHealth, fileError, getJob, listJobs, trackForStem, uploadFile } from './api';
import type { Clip, Job, PersistedState, StemInfo, TrackSettings } from './api';
import { Engine, fetchAudioBuffer, renderMix } from './audioEngine';
import TrackRow from './components/TrackRow';
import TrackEditor from './components/TrackEditor';
import { LibraryPanel } from './components/LibraryPanel';
import { SecondProjectPanel } from './components/SecondProjectPanel';
import BeatMaker from './components/BeatMaker';
import MimicPanel from './mimic/MimicPanel';
import MusicAiPanel, { type MusicAiSplitResult } from './musicai/MusicAiPanel';
import BrowserSplitPanel, { type BrowserSplitResult } from './browsersplit/BrowserSplitPanel';
import AiExtrasPanel from './ai/AiExtrasPanel';
import SpotifyPanel from './ai/SpotifyPanel';
import { STARTER_KIT } from './beat/samples';
import { patternDuration } from './beat/renderPattern';
import { libraryStore, loadLibrary, saveLibrary, saveAudioBlob, deleteAudioBlob, getAudioBlobUrl } from './library/store';
import { snapToBeat, trackFromLibraryItem, clipFromLibraryItem } from './dnd/dropFactories';
import { TrackDropZone, NewTrackDropZone } from './dnd/TrackDropZone';
import type { BeatPattern, KitSample, LibraryFolder, LibraryItem } from './shared/stage2';
import { BUILTIN_FOLDERS } from './shared/stage2';
import './App.css';

const STORE_KEY = 'music-splitter-studio-v1';
const BEAT_DRAFT_KEY = 'mss-beat-draft';
const TABS = ['Split a Song', 'Mimic', 'Beat Maker', 'Arrange'] as const;
type Tab = (typeof TABS)[number];

let clipCounter = 100;
const nextClipId = () => `clip-${Date.now()}-${clipCounter++}`;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Jobs whose stems live in IndexedDB blobs (Music AI + browser splits)
 * rather than on the server — their track URLs are blob: URLs that die
 * on reload and must be re-resolved from the blobs. */
const isBlobJobId = (jobId: string) =>
  jobId.startsWith('musicai-') || jobId.startsWith('browser-');

export default function App() {
  const [tab, setTab] = useState<Tab>('Split a Song');
  const [aiExtras, setAiExtras] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tracks, setTracks] = useState<TrackSettings[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [backendStatus, setBackendStatus] = useState<string>('checking…');
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [loop, setLoop] = useState(false);
  const [loopStart, setLoopStart] = useState(0);
  const [loopEnd, setLoopEnd] = useState(8);
  const [zoom, setZoom] = useState(60);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<Clip | null>(null);
  const [history, setHistory] = useState<TrackSettings[][]>([]);
  const [future, setFuture] = useState<TrackSettings[][]>([]);
  const engineRef = useRef<Engine | null>(null);
  const pollRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  // ---- Stage 2 state --------------------------------------------------------
  const [libItems, setLibItems] = useState<LibraryItem[]>([]);
  const [libFolders, setLibFolders] = useState<LibraryFolder[]>([...BUILTIN_FOLDERS]);
  const libLoadedRef = useRef(false);
  const [beatDraft, setBeatDraft] = useState<BeatPattern | null>(null);
  const [savedBeat, setSavedBeat] = useState<BeatPattern | null>(null);
  const [userSamples, setUserSamples] = useState<KitSample[]>([]);
  const [bpmOverride, setBpmOverride] = useState<number | null>(null);
  const [secondJobId, setSecondJobId] = useState<string | null>(null);
  const [dropNote, setDropNote] = useState<string | null>(null);
  // Guards the autosave below: until the persisted state has been read
  // back, the mount-time autosave would write the default (empty) state
  // and a second StrictMode run of the load effect could read that empty
  // snapshot back, clobbering the real restore (fresh-profile race that
  // wiped the server job list and the active tab).
  const hydratedRef = useRef(false);

  const engine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new Engine();
      engineRef.current.onTime = (t) => setPlayhead(t);
    }
    return engineRef.current;
  }, []);

  // ---- Load persisted state -------------------------------------------------
  useEffect(() => {
    // Load persisted state and the library together: Music AI stems live in
    // IndexedDB blobs, and their track URLs are blob: URLs, which die on
    // reload — so those URLs are re-resolved from the stored blobs BEFORE
    // the tracks are first rendered (otherwise WaveSurfer tries to fetch
    // the dead URLs and logs errors).
    void (async () => {
      const [saved, lib] = await Promise.all([
        get(STORE_KEY).catch(() => undefined) as Promise<PersistedState | undefined>,
        loadLibrary().catch(() => ({ items: [], folders: [...BUILTIN_FOLDERS] })),
      ]);
      setLibItems(lib.items);
      setLibFolders(lib.folders);
      libLoadedRef.current = true;
      const latestBeat = [...lib.items]
        .filter((i) => i.kind === 'beat' && i.pattern)
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (latestBeat?.pattern) setSavedBeat(latestBeat.pattern);
      if (saved) {
        let tracks = saved.tracks ?? [];
        // Jobs whose stems live in IndexedDB blobs (Music AI + browser
        // splits) have blob: URLs, which die on reload — re-resolve them
        // from the stored blobs BEFORE the tracks are first rendered.
        const dead = tracks.filter(
          (t) => isBlobJobId(t.jobId) && t.url.startsWith('blob:'),
        );
        if (dead.length) {
          tracks = await Promise.all(
            tracks.map(async (t) => {
              if (!isBlobJobId(t.jobId)) return t;
              const item = lib.items.find(
                (i) => i.id === `lib-stem-${t.jobId}-${t.stemName}` && i.blobId,
              );
              if (!item?.blobId) return t;
              try {
                const url = await getAudioBlobUrl(item.blobId);
                return { ...t, url };
              } catch {
                return t;
              }
            }),
          );
        }
        setJobs(saved.jobs ?? []);
        setTracks(tracks);
        setSelectedJobId(saved.selectedJobId);
        setSelectedTrackId(saved.selectedTrackId);
        setAiExtras(saved.aiExtras ?? false);
        if (saved.tab && (TABS as readonly string[]).includes(saved.tab)) setTab(saved.tab as Tab);
      }
      hydratedRef.current = true;
    })();
    void get<BeatPattern>(BEAT_DRAFT_KEY).then((draft) => {
      if (draft) setBeatDraft(draft);
    }).catch(() => undefined);
    void checkHealth()
      .then((h) => setBackendStatus(`Backend OK — ${JSON.stringify(h)}`))
      .catch(() => setBackendStatus('Backend not reachable on :8000 — upload will fail until the API is running.'));
    void listJobs().then((js) => {
      if (js.length) setJobs((prev) => (prev.length ? prev : js));
    }).catch(() => undefined);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
      engineRef.current?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Autosave -------------------------------------------------------------
  useEffect(() => {
    if (!hydratedRef.current) return; // don't persist defaults before restore
    const state: PersistedState = { jobs, tracks, selectedJobId, selectedTrackId, aiExtras, tab };
    void set(STORE_KEY, state);
  }, [jobs, tracks, selectedJobId, selectedTrackId, aiExtras, tab]);

  // Persist library on every mutation (after initial load).
  useEffect(() => {
    if (!libLoadedRef.current) return;
    void saveLibrary(libItems, libFolders);
  }, [libItems, libFolders]);

  // Backfill library items for split songs + stems (Stage 1 jobs had none).
  useEffect(() => {
    if (!libLoadedRef.current) return;
    const missing: LibraryItem[] = [];
    for (const job of jobs) {
      if (job.status !== 'done') continue;
      if (!libItems.some((i) => i.kind === 'song' && i.jobId === job.job_id)) {
        missing.push({
          id: `lib-song-${job.job_id}`,
          kind: 'song',
          name: job.filename,
          folderId: 'songs',
          createdAt: Date.now(),
          jobId: job.job_id,
          bpm: job.bpm,
          key: job.key,
          duration: job.duration,
        });
      }
      for (const s of job.stems) {
        if (!libItems.some((i) => i.kind === 'stem' && i.jobId === job.job_id && i.stemName === s.name)) {
          missing.push({
            id: `lib-stem-${job.job_id}-${s.name}`,
            kind: 'stem',
            name: s.name,
            folderId: 'stems',
            createdAt: Date.now(),
            jobId: job.job_id,
            stemName: s.name,
            url: s.url,
            model: s.model,
            bpm: job.bpm,
            key: job.key,
            duration: job.duration,
          });
        }
      }
    }
    // Guard against StrictMode double-invoking this effect with the same
    // stale libItems snapshot: dedupe inside the updater by id.
    if (missing.length) {
      setLibItems((prev) => {
        const ids = new Set(prev.map((i) => i.id));
        const fresh = missing.filter((m) => !ids.has(m.id));
        return fresh.length ? [...prev, ...fresh] : prev;
      });
    }
  }, [jobs, libItems]);

  // Resolve user-recorded samples (library kind 'recording') to KitSamples.
  useEffect(() => {
    let cancelled = false;
    const recordings = libItems.filter((i) => i.kind === 'recording' && i.blobId);
    if (!recordings.length) {
      setUserSamples([]);
      return;
    }
    void Promise.all(
      recordings.map(async (item) => {
        const url = await libraryStore.getAudioBlobUrl(item.blobId!);
        const sample: KitSample = {
          id: `user-${item.id}`,
          name: item.name,
          category: 'user',
          url,
          duration: item.duration ?? null,
        };
        return sample;
      }),
    ).then((samples) => {
      if (!cancelled) setUserSamples(samples);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [libItems]);

  const selectedJob = useMemo(() => jobs.find((j) => j.job_id === selectedJobId) ?? null, [jobs, selectedJobId]);
  const jobTracks = useMemo(() => tracks.filter((t) => t.jobId === selectedJobId), [tracks, selectedJobId]);
  const selectedTrack = useMemo(() => tracks.find((t) => t.id === selectedTrackId) ?? null, [tracks, selectedTrackId]);
  const effectiveBpm = bpmOverride ?? selectedJob?.bpm ?? null;
  const allSamples = useMemo<KitSample[]>(() => [...STARTER_KIT, ...userSamples], [userSamples]);
  const secondJobTracks = useMemo(
    () => (secondJobId ? tracks.filter((t) => t.jobId === secondJobId) : []),
    [tracks, secondJobId],
  );

  // Beat Maker BPM override applies to the selected song's timeline grid too.
  useEffect(() => {
    setBpmOverride(null);
  }, [selectedJobId]);

  // Keep engine settings in sync whenever tracks change.
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    for (const t of tracks) eng.applySettings(t);
    eng.applySoloMute(tracks);
  }, [tracks]);

  // ---- Upload + polling ------------------------------------------------------
  const startPolling = useCallback((jobId: string) => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    pollRef.current = window.setInterval(() => {
      void getJob(jobId)
        .then((job) => {
          setJobs((prev) => prev.map((j) => (j.job_id === jobId ? job : j)));
          if (job.status === 'done') {
            if (pollRef.current) window.clearInterval(pollRef.current);
            setTracks((prev) => {
              const existing = new Set(prev.filter((t) => t.jobId === jobId).map((t) => t.id));
              const fresh = job.stems.filter((s) => !existing.has(`${jobId}:${s.name}`)).map((s) => trackForStem(job, s));
              return [...prev, ...fresh];
            });
            setSelectedJobId(jobId);
            const first = job.stems[0];
            if (first) setSelectedTrackId(`${jobId}:${first.name}`);
          } else if (job.status === 'failed') {
            if (pollRef.current) window.clearInterval(pollRef.current);
            setUploadError(job.error ?? 'The split failed. Try another file.');
          }
        })
        .catch(() => undefined);
    }, 2000);
  }, []);

  const handleFiles = useCallback(
    async (files: FileList | File[]) => {
      const file = Array.from(files)[0];
      if (!file) return;
      const err = fileError(file);
      if (err) {
        setUploadError(err);
        return;
      }
      setUploadError(null);
      setUploading(true);
      try {
        const created = await uploadFile(file);
        const jobId = created.job_id;
        const stub: Job = {
          job_id: jobId,
          status: created.status ?? 'queued',
          stage: 'queued',
          progress: 0,
          filename: created.filename ?? file.name,
          duration: null,
          key: null,
          bpm: null,
          stems: [],
          error: null,
        };
        setJobs((prev) => [stub, ...prev]);
        setSelectedJobId(jobId);
        startPolling(jobId);
      } catch (e) {
        setUploadError(e instanceof Error ? e.message : 'Upload failed.');
      } finally {
        setUploading(false);
      }
    },
    [startPolling],
  );

  // ---- Music AI (bring-your-own-key) split ----------------------------------
  // The panel downloads the stems; here they are saved to IndexedDB blobs
  // (so they survive reload) and wired into the same job/track/library
  // machinery as a server split. The backfill effect adds the song item;
  // the stem items are created here with blobId so they are not recreated
  // without one.
  const handleMusicAiDone = useCallback(async (result: MusicAiSplitResult) => {
    const jobId = `musicai-${result.musicAiJobId}`;
    const stemInfos: StemInfo[] = [];
    const libStemItems: LibraryItem[] = [];
    for (const s of result.stems) {
      const blobId = `blob-musicai-${jobId}-${s.name}`;
      await saveAudioBlob(blobId, s.blob);
      const url = await getAudioBlobUrl(blobId);
      stemInfos.push({ name: s.name, model: 'music-ai', url, size_bytes: s.blob.size });
      libStemItems.push({
        id: `lib-stem-${jobId}-${s.name}`,
        kind: 'stem',
        name: s.name,
        folderId: 'stems',
        createdAt: Date.now(),
        jobId,
        stemName: s.name,
        url,
        blobId,
        model: 'music-ai',
        duration: result.duration,
      });
    }
    const job: Job = {
      job_id: jobId,
      status: 'done',
      stage: 'done',
      progress: 100,
      filename: result.filename,
      duration: result.duration || null,
      key: null,
      bpm: null,
      stems: stemInfos,
      error: null,
    };
    setJobs((prev) => [job, ...prev.filter((j) => j.job_id !== jobId)]);
    setLibItems((prev) => {
      const ids = new Set(prev.map((i) => i.id));
      const fresh = libStemItems.filter((m) => !ids.has(m.id));
      return fresh.length ? [...prev, ...fresh] : prev;
    });
    setTracks((prev) => {
      const existing = new Set(prev.filter((t) => t.jobId === jobId).map((t) => t.id));
      const fresh = stemInfos
        .filter((s) => !existing.has(`${jobId}:${s.name}`))
        .map((s) => trackForStem(job, s));
      return [...prev, ...fresh];
    });
    setSelectedJobId(jobId);
    const first = stemInfos[0];
    if (first) setSelectedTrackId(`${jobId}:${first.name}`);
    setDropNote(`Music AI split done — ${stemInfos.length} stems in the timeline.`);
  }, []);

  // ---- Browser split (Track 1: in-browser MDX / RoFormer) --------------
  // Same shape as handleMusicAiDone: the panel produces the stems; here
  // they are saved to IndexedDB blobs and wired into the same job /
  // track / library machinery as a server split. The job id carries the
  // `browser-` prefix so the mount effect re-resolves its blob: URLs
  // after a reload (see isBlobJobId).
  const handleBrowserSplitDone = useCallback(async (result: BrowserSplitResult) => {
    const jobId = result.browserJobId;
    const stemInfos: StemInfo[] = [];
    const libStemItems: LibraryItem[] = [];
    for (const s of result.stems) {
      const blobId = `blob-browser-${jobId}-${s.name}`;
      await saveAudioBlob(blobId, s.blob);
      const url = await getAudioBlobUrl(blobId);
      stemInfos.push({ name: s.name, model: s.model, url, size_bytes: s.blob.size });
      libStemItems.push({
        id: `lib-stem-${jobId}-${s.name}`,
        kind: 'stem',
        name: s.name,
        folderId: 'stems',
        createdAt: Date.now(),
        jobId,
        stemName: s.name,
        url,
        blobId,
        model: s.model,
        duration: result.duration,
      });
    }
    const job: Job = {
      job_id: jobId,
      status: 'done',
      stage: 'done',
      progress: 100,
      filename: result.filename,
      duration: result.duration || null,
      key: null,
      bpm: null,
      stems: stemInfos,
      error: null,
    };
    setJobs((prev) => [job, ...prev.filter((j) => j.job_id !== jobId)]);
    setLibItems((prev) => {
      const ids = new Set(prev.map((i) => i.id));
      const fresh = libStemItems.filter((m) => !ids.has(m.id));
      return fresh.length ? [...prev, ...fresh] : prev;
    });
    setTracks((prev) => {
      const existing = new Set(prev.filter((t) => t.jobId === jobId).map((t) => t.id));
      const fresh = stemInfos
        .filter((s) => !existing.has(`${jobId}:${s.name}`))
        .map((s) => trackForStem(job, s));
      return [...prev, ...fresh];
    });
    setSelectedJobId(jobId);
    const first = stemInfos[0];
    if (first) setSelectedTrackId(`${jobId}:${first.name}`);
    setDropNote(
      `Browser split done — ${stemInfos.length} stem${stemInfos.length === 1 ? '' : 's'} in the timeline (guitar/piano not separated in-browser).`,
    );
  }, []);

  // Resume polling for any job still running after reload.
  useEffect(() => {
    const running = jobs.find((j) => j.status !== 'done' && j.status !== 'failed');
    if (running) startPolling(running.job_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Transport --------------------------------------------------------------
  const doPlay = useCallback(async () => {
    if (!jobTracks.length) return;
    const eng = engine();
    eng.loop = loop;
    eng.loopStart = loopStart;
    eng.loopEnd = loopEnd;
    try {
      await eng.play(jobTracks, playhead);
      setPlaying(true);
    } catch (e) {
      setUploadError(e instanceof Error ? `Playback failed: ${e.message}` : 'Playback failed.');
    }
  }, [engine, jobTracks, loop, loopStart, loopEnd, playhead]);

  const doPause = useCallback(() => {
    engine().pause();
    setPlaying(false);
  }, [engine]);

  const doStop = useCallback(() => {
    engine().stop();
    setPlaying(false);
    setPlayhead(0);
  }, [engine]);

  const seek = useCallback(
    (t: number) => {
      const bpm = effectiveBpm;
      let snapped = t;
      if (bpm && bpm > 0) {
        const beat = 60 / bpm;
        snapped = Math.round(t / beat) * beat;
      }
      setPlayhead(snapped);
      const eng = engineRef.current;
      if (eng) {
        eng.seekTo(snapped);
        if (playing) void doPlay();
      }
    },
    [effectiveBpm, playing, doPlay],
  );

  // ---- Track edits (with undo/redo) -------------------------------------------
  const pushHistory = (prev: TrackSettings[]) => {
    setHistory((h) => [...h.slice(-49), prev]);
    setFuture([]);
  };
  const updateTrack = useCallback((next: TrackSettings) => {
    pushHistory(tracks);
    setTracks((prev) => prev.map((t) => (t.id === next.id ? next : t)));
  }, [tracks]);
  const undo = () => {
    if (!history.length) return;
    const prev = history[history.length - 1];
    setFuture((f) => [tracks, ...f]);
    setTracks(prev);
    setHistory(history.slice(0, -1));
  };
  const redo = () => {
    if (!future.length) return;
    const next = future[0];
    setHistory((h) => [...h, tracks]);
    setTracks(next);
    setFuture(future.slice(1));
  };

  const selectedClip = selectedTrack
    ? selectedTrack.clips.find((c) => playhead >= c.start && playhead < c.end) ?? selectedTrack.clips[0]
    : undefined;

  const splitAtPlayhead = () => {
    if (!selectedTrack || !selectedClip) return;
    if (playhead <= selectedClip.start || playhead >= selectedClip.end) return;
    const a: Clip = { ...selectedClip, end: playhead, fadeOut: 0 };
    const b: Clip = { ...selectedClip, id: nextClipId(), start: playhead, offset: selectedClip.offset + (playhead - selectedClip.start), fadeIn: 0 };
    updateTrack({ ...selectedTrack, clips: selectedTrack.clips.flatMap((c) => (c.id === selectedClip.id ? [a, b] : [c])) });
  };
  const cutAtPlayhead = () => {
    if (!selectedTrack || !selectedClip) return;
    if (playhead <= selectedClip.start || playhead >= selectedClip.end) return;
    updateTrack({ ...selectedTrack, clips: selectedTrack.clips.map((c) => (c.id === selectedClip.id ? { ...c, end: playhead } : c)) });
  };
  const deleteClip = () => {
    if (!selectedTrack || !selectedClip) return;
    updateTrack({ ...selectedTrack, clips: selectedTrack.clips.filter((c) => c.id !== selectedClip.id) });
  };
  const copyClip = () => {
    if (selectedClip) setClipboard({ ...selectedClip });
  };
  const pasteClip = () => {
    if (!selectedTrack || !clipboard) return;
    const pasted: Clip = { ...clipboard, id: nextClipId(), start: playhead, end: playhead + (clipboard.end - clipboard.start) };
    updateTrack({ ...selectedTrack, clips: [...selectedTrack.clips, pasted].sort((a, b) => a.start - b.start) });
  };
  const trimClip = (start: number, end: number) => {
    if (!selectedTrack || !selectedClip) return;
    if (start < 0 || end <= start) return;
    updateTrack({
      ...selectedTrack,
      clips: selectedTrack.clips.map((c) =>
        c.id === selectedClip.id ? { ...c, start, end, offset: c.offset + (start - c.start) } : c,
      ),
    });
  };

  // ---- Library mutations ------------------------------------------------------
  const createFolder = useCallback((name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setLibFolders((prev) => [...prev, { id: newId('folder'), name: trimmed }]);
  }, []);
  const renameFolder = useCallback((id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setLibFolders((prev) => prev.map((f) => (f.id === id ? { ...f, name: trimmed } : f)));
  }, []);
  const deleteLibraryItem = useCallback((id: string) => {
    setLibItems((prev) => {
      const item = prev.find((i) => i.id === id);
      if (item?.blobId) void deleteAudioBlob(item.blobId).catch(() => undefined);
      return prev.filter((i) => i.id !== id);
    });
  }, []);
  const moveLibraryItem = useCallback((id: string, folderId: string) => {
    setLibItems((prev) => prev.map((i) => (i.id === id ? { ...i, folderId } : i)));
  }, []);

  // ---- Beat Maker wiring ------------------------------------------------------
  const handleSavePattern = useCallback(async (pattern: BeatPattern, wav: Blob) => {
    const blobId = `blob-${pattern.id}`;
    try {
      await saveAudioBlob(blobId, wav);
    } catch (e) {
      setDropNote(e instanceof Error ? `Could not save pattern audio: ${e.message}` : 'Could not save pattern audio.');
      return;
    }
    const item: LibraryItem = {
      id: `lib-beat-${pattern.id}`,
      kind: 'beat',
      name: pattern.name || 'Untitled beat',
      folderId: 'beats',
      createdAt: Date.now(),
      blobId,
      pattern,
      bpm: pattern.bpm,
      duration: patternDuration(pattern),
    };
    setLibItems((prev) => {
      const rest = prev.filter((i) => i.id !== item.id);
      return [item, ...rest];
    });
    setSavedBeat(pattern);
    setDropNote(`Saved “${item.name}” to the library (Beats). Drag it onto any track.`);
  }, []);

  const handleSaveRecording = useCallback(async (blob: Blob, name: string) => {
    const id = `rec-${Date.now()}`;
    const blobId = `blob-${id}`;
    let duration: number | null = null;
    try {
      const ctx = new AudioContext();
      const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
      duration = buf.duration;
      await ctx.close();
    } catch {
      duration = null;
    }
    try {
      await saveAudioBlob(blobId, blob);
    } catch (e) {
      setDropNote(e instanceof Error ? `Could not save recording: ${e.message}` : 'Could not save recording.');
      return;
    }
    const item: LibraryItem = {
      id,
      kind: 'recording',
      name: name.trim() || 'My recording',
      folderId: 'recordings',
      createdAt: Date.now(),
      blobId,
      duration,
    };
    setLibItems((prev) => [item, ...prev]);
    setDropNote(`Saved “${item.name}” to the library (Recordings) — it is now a pad sound too.`);
  }, []);

  const handlePatternChange = useCallback((pattern: BeatPattern) => {
    setBeatDraft(pattern);
    void set(BEAT_DRAFT_KEY, pattern);
  }, []);

  // ---- Open a library item in the timeline ------------------------------------
  const openLibraryItem = useCallback(async (item: LibraryItem) => {
    if (item.kind === 'spotify' && item.spotifyUrl) {
      window.open(item.spotifyUrl, '_blank', 'noopener');
      return;
    }
    if (item.kind === 'song' && item.jobId) {
      setSelectedJobId(item.jobId);
      setTab('Split a Song');
      return;
    }
    if (item.kind === 'stem' && item.jobId) {
      setSelectedJobId(item.jobId);
      setSelectedTrackId(`${item.jobId}:${item.stemName}`);
      setTab('Split a Song');
      return;
    }
    if (!selectedJobId) {
      setDropNote('Upload a song first — there is no project to open this in yet.');
      return;
    }
    if (item.kind === 'clip' && item.jobId && item.clip) {
      setSelectedJobId(item.jobId);
      const trackId = `${item.jobId}:${item.stemName ?? ''}`;
      setSelectedTrackId(trackId);
      setPlayhead(item.clip.start);
      setTab('Split a Song');
      return;
    }
    try {
      const audioUrl = await libraryStore.resolveItemUrl(item);
      const nt = trackFromLibraryItem(item, selectedJobId, playhead, effectiveBpm ?? 0, audioUrl);
      if (nt) {
        pushHistory(tracks);
        setTracks((prev) => [...prev, nt]);
        setSelectedTrackId(nt.id);
        setTab('Split a Song');
        setDropNote(`Added “${item.name}” as a track at ${playhead.toFixed(1)}s.`);
      }
    } catch (e) {
      setDropNote(e instanceof Error ? `Could not open “${item.name}”: ${e.message}` : `Could not open “${item.name}”.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedJobId, playhead, effectiveBpm, tracks]);

  // ---- dnd-kit: reorder + library drops ----------------------------------------
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  // Drop time from the pointer position over the drop zone (fraction of the
  // row width x the target song's duration); falls back to the playhead.
  const dropTimeFor = (e: DragEndEvent, duration: number | null): number => {
    const overRect = e.over?.rect;
    const activeRect = e.active.rect.current.translated;
    if (overRect && activeRect && duration && duration > 0) {
      const centerX = activeRect.left + activeRect.width / 2;
      const frac = Math.min(1, Math.max(0, (centerX - overRect.left) / Math.max(1, overRect.width)));
      return frac * duration;
    }
    return playhead;
  };

  const handleLibraryDrop = useCallback(async (item: LibraryItem, target: { type: 'track'; trackId: string; jobId: string } | { type: 'new-track'; jobId: string }, e: DragEndEvent) => {
    const targetJob = jobs.find((j) => j.job_id === target.jobId);
    const bpm = targetJob?.job_id === selectedJobId ? effectiveBpm : targetJob?.bpm ?? null;
    const t = snapToBeat(dropTimeFor(e, targetJob?.duration ?? null), bpm ?? 0);
    if (item.kind === 'song') {
      if (item.jobId) setSelectedJobId(item.jobId);
      return;
    }
    if (target.type === 'track') {
      const targetTrack = tracks.find((tr) => tr.id === target.trackId);
      if (!targetTrack) return;
      if (item.kind === 'clip') {
        const clip = clipFromLibraryItem(item, targetTrack, t);
        if (clip) {
          updateTrack({ ...targetTrack, clips: [...targetTrack.clips, clip].sort((a, b) => a.start - b.start) });
          setSelectedTrackId(targetTrack.id);
          setDropNote(`Placed clip on “${targetTrack.stemName}” at ${t.toFixed(1)}s.`);
        }
        return;
      }
      // Beat / sample / recording / stem / whole track -> a new track row.
      const audioUrl = await libraryStore.resolveItemUrl(item).catch(() => null);
      if (!audioUrl) {
        setDropNote(`“${item.name}” has no audio to drop.`);
        return;
      }
      const nt = trackFromLibraryItem(item, target.jobId, t, bpm ?? 0, audioUrl);
      if (nt) {
        pushHistory(tracks);
        setTracks((prev) => [...prev, nt]);
        setSelectedJobId(target.jobId);
        setSelectedTrackId(nt.id);
        setDropNote(`Added “${item.name}” as a new track at ${t.toFixed(1)}s.`);
      }
      return;
    }
    // New-track zone.
    if (item.kind === 'clip' && item.clip && item.clipSourceUrl) {
      const length = Math.max(0, item.clip.end - item.clip.start);
      const nt: TrackSettings = {
        id: newId(`${target.jobId}:lib`),
        jobId: target.jobId,
        stemName: item.name,
        url: item.clipSourceUrl,
        model: item.model ?? 'library',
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
        clips: [{ id: nextClipId(), start: t, end: t + length, offset: item.clip.offset, gain: item.clip.gain, fadeIn: item.clip.fadeIn, fadeOut: item.clip.fadeOut }],
      };
      pushHistory(tracks);
      setTracks((prev) => [...prev, nt]);
      setSelectedJobId(target.jobId);
      setSelectedTrackId(nt.id);
      setDropNote(`Added “${item.name}” as a new track at ${t.toFixed(1)}s.`);
      return;
    }
    const audioUrl = await libraryStore.resolveItemUrl(item).catch(() => null);
    if (!audioUrl) {
      setDropNote(`“${item.name}” has no audio to drop.`);
      return;
    }
    const nt = trackFromLibraryItem(item, target.jobId, t, bpm ?? 0, audioUrl);
    if (nt) {
      pushHistory(tracks);
      setTracks((prev) => [...prev, nt]);
      setSelectedJobId(target.jobId);
      setSelectedTrackId(nt.id);
      setDropNote(`Added “${item.name}” as a new track at ${t.toFixed(1)}s.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, tracks, selectedJobId, effectiveBpm, playhead]);

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over) return;
    const activeData = active.data.current as { type?: string; item?: LibraryItem } | undefined;
    if (activeData?.type === 'library-item' && activeData.item) {
      const overData = over.data.current as { type?: string; trackId?: string; jobId?: string } | undefined;
      let target: { type: 'track'; trackId: string; jobId: string } | { type: 'new-track'; jobId: string } | null = null;
      if (overData?.type === 'track' && overData.trackId && overData.jobId) {
        target = { type: 'track', trackId: overData.trackId, jobId: overData.jobId };
      } else if (overData?.type === 'new-track' && overData.jobId) {
        target = { type: 'new-track', jobId: overData.jobId };
      } else {
        // Dropped over a sortable track row itself (no drop-zone data):
        // treat it as a drop onto that track.
        const t = tracks.find((tr) => tr.id === String(over.id));
        if (t) target = { type: 'track', trackId: t.id, jobId: t.jobId };
      }
      if (target) void handleLibraryDrop(activeData.item, target, e);
      return;
    }
    if (active.id === over.id) return;
    setTracks((prev) => {
      const jobIds = prev.filter((t) => t.jobId === selectedJobId).map((t) => t.id);
      const oldIndex = jobIds.indexOf(String(active.id));
      const newIndex = jobIds.indexOf(String(over.id));
      if (oldIndex < 0 || newIndex < 0) return prev;
      const reorderedJob = arrayMove(jobIds, oldIndex, newIndex);
      const byId = new Map(prev.map((t) => [t.id, t]));
      const others = prev.filter((t) => t.jobId !== selectedJobId);
      const reordered = reorderedJob.map((id) => byId.get(id)!).filter(Boolean);
      return [...others, ...reordered];
    });
  };

  // ---- Export -------------------------------------------------------------------
  const doExport = async (onlySelected: boolean) => {
    const list = onlySelected && selectedTrack ? [selectedTrack] : jobTracks;
    if (!list.length) return;
    setExporting(true);
    setExportNote(null);
    try {
      const inputs = await Promise.all(
        list.map(async (t) => ({ buffer: await fetchAudioBuffer(t.url), track: t })),
      );
      const blob = await renderMix(inputs);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = onlySelected ? `${selectedTrack?.stemName ?? 'track'}.wav` : `${selectedJob?.filename ?? 'mix'}-mix.wav`;
      a.click();
      URL.revokeObjectURL(url);
      setExportNote('Export downloaded. Note: pitch shift is preview-only and was not applied to this WAV.');
    } catch (e) {
      setExportNote(e instanceof Error ? `Export failed: ${e.message}` : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  // The AI toggle is real in Stage 4: the panel (AiExtrasPanel) is mounted
  // only while it is on, so nothing external can happen while it is off —
  // no key is read, no fetch is made, no audio is sent anywhere. Before
  // Stage 4 this was a placeholder that only showed a note.
  const toggleAi = () => {
    setAiExtras(!aiExtras);
  };

  // Spotify reference items are metadata-only (no audio): double-click
  // opens the track in Spotify instead of adding a timeline track.
  const handleSaveSpotifyReference = useCallback((item: LibraryItem) => {
    setLibItems((prev) =>
      prev.some((i) => i.id === item.id) ? prev : [item, ...prev],
    );
    setDropNote(`Saved “${item.name}” to the library (Songs) — reference only, no audio stored.`);
  }, []);

  // ---- Shared timeline render ---------------------------------------------------
  const renderTimeline = () => (
    <>
      <div className="transport">
        <button className="transport-btn" onClick={() => { if (playing) doPause(); else void doPlay(); }} disabled={!jobTracks.length}>
          {playing ? '⏸ Pause' : '▶ Play'}
        </button>
        <button className="transport-btn" onClick={doStop} disabled={!jobTracks.length}>⏹ Stop</button>
        <span className="playhead-readout">
          {playhead.toFixed(1)}s{selectedJob?.duration ? ` / ${selectedJob.duration.toFixed(1)}s` : ''}
          {effectiveBpm ? ` · ${effectiveBpm} BPM${bpmOverride ? ' (beat)' : ''}` : ''}
          {selectedJob?.key ? ` · key ${selectedJob.key}` : ''}
        </span>
        <span className="muted small">Seek snaps to the beat grid when BPM is known.</span>
      </div>

      {!selectedJob && <p className="muted empty-state">Upload a song to see its stems here as stacked tracks.</p>}
      {selectedJob && selectedJob.status !== 'done' && (
        <p className="muted empty-state">Splitting “{selectedJob.filename}”… {selectedJob.stage} — {selectedJob.progress}%</p>
      )}
      {selectedJob?.status === 'done' && jobTracks.length === 0 && (
        <p className="muted empty-state">This split finished but produced no stems.</p>
      )}

      <SortableContext items={jobTracks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <div className="track-list">
          {jobTracks.map((t) => (
            <TrackDropZone key={t.id} trackId={t.id} jobId={t.jobId}>
              <TrackRow
                track={t}
                bpm={effectiveBpm}
                duration={selectedJob?.duration ?? null}
                selected={t.id === selectedTrackId}
                playhead={playhead}
                zoom={zoom}
                onSelect={() => setSelectedTrackId(t.id)}
                onSeek={seek}
                onToggleMute={() => updateTrack({ ...t, muted: !t.muted })}
                onToggleSolo={() => updateTrack({ ...t, solo: !t.solo })}
                onVolume={(v) => updateTrack({ ...t, volume: v })}
              />
            </TrackDropZone>
          ))}
        </div>
      </SortableContext>
      {jobTracks.length > 0 && selectedJobId && (
        <NewTrackDropZone jobId={selectedJobId}>
          <span>Drop a library item here to add it as a new track · drag a track by its ⠿ handle to reorder</span>
        </NewTrackDropZone>
      )}
      {dropNote && <p className="export-note" role="status">{dropNote}</p>}
    </>
  );

  return (
    <div className="app">
      <header className="topbar">
        <h1>Music Splitter Studio</h1>
        <nav className="tabs" aria-label="Tools">
          {TABS.map((t) => (
            <button key={t} className={tab === t ? 'tab active' : 'tab'} onClick={() => setTab(t)} aria-current={tab === t}>
              {t}
            </button>
          ))}
        </nav>
        <label className="ai-toggle" title="When off, nothing is sent anywhere. When on, the AI extras panel appears — Gemini only ever receives the selected song's metadata, never audio.">
          <input type="checkbox" checked={aiExtras} onChange={toggleAi} />
          AI extras: {aiExtras ? 'On' : 'Off'}
        </label>
      </header>

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <div className="main">
          <aside className="library">
            <LibraryPanel
              jobs={jobs}
              selectedJobId={selectedJobId}
              selectedTrackId={selectedTrackId}
              items={libItems}
              folders={libFolders}
              backendStatus={backendStatus}
              uploadError={uploadError}
              uploading={uploading}
              onSelectJob={(id) => setSelectedJobId(id)}
              onSelectTrack={(jobId, trackId) => {
                setSelectedJobId(jobId);
                setSelectedTrackId(trackId);
              }}
              onUploadClick={() => fileInputRef.current?.click()}
              onCreateFolder={createFolder}
              onRenameFolder={renameFolder}
              onDeleteItem={deleteLibraryItem}
              onMoveItem={moveLibraryItem}
              onOpenItem={(item) => void openLibraryItem(item)}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp3,.wav,.flac,.m4a,audio/*"
              hidden
              onChange={(e) => {
                if (e.target.files) void handleFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <div
              className={`dropzone${dragOver ? ' over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleFiles(e.dataTransfer.files);
              }}
            >
              <p><strong>Drop a song here</strong> to upload it</p>
            </div>
          </aside>

          <main className="timeline-area">
            {tab === 'Mimic' ? (
              <MimicPanel
                job={selectedJob}
                onAddLibraryItem={(item) => setLibItems((prev) => [item, ...prev])}
              />
            ) : tab === 'Beat Maker' ? (
              <section className="beatmaker-tab">
                <BeatMaker
                  samples={allSamples}
                  initialPattern={savedBeat ?? beatDraft}
                  defaultBpm={effectiveBpm ?? 120}
                  onSavePattern={(p, wav) => void handleSavePattern(p, wav)}
                  onSaveRecording={(blob, name) => void handleSaveRecording(blob, name)}
                  onPatternChange={handlePatternChange}
                  onBpmChange={(bpm) => setBpmOverride(bpm)}
                />
                <hr className="section-divider" />
                <h3 className="timeline-heading">Timeline — {selectedJob?.filename ?? 'no song yet'}</h3>
                {renderTimeline()}
              </section>
            ) : tab === 'Arrange' ? (
              <div className="arrange-view">
                <section className="arrange-main">
                  <h3 className="timeline-heading">Main project — {selectedJob?.filename ?? 'no song yet'}</h3>
                  {renderTimeline()}
                </section>
                <SecondProjectPanel
                  jobs={jobs.filter((j) => j.job_id !== selectedJobId)}
                  tracks={secondJobTracks}
                  openJobId={secondJobId}
                  onOpenJob={setSecondJobId}
                  selectedTrackId={selectedTrackId}
                  onSelectTrack={(trackId) => {
                    if (secondJobId) setSelectedJobId(secondJobId);
                    setSelectedTrackId(trackId);
                  }}
                  playhead={playhead}
                  zoom={zoom}
                />
              </div>
            ) : (
              <>
                <MusicAiPanel onJobDone={handleMusicAiDone} />
                {/* ---- Track 1: in-browser split (MDX vocals + RoFormer) ---- */}
                <BrowserSplitPanel onJobDone={handleBrowserSplitDone} />
                {aiExtras && <AiExtrasPanel job={selectedJob} />}
                <SpotifyPanel onSaveReference={handleSaveSpotifyReference} />
                {renderTimeline()}
              </>
            )}
          </main>
        </div>
      </DndContext>

      <TrackEditor
        track={selectedTrack}
        playhead={playhead}
        loop={loop}
        loopStart={loopStart}
        loopEnd={loopEnd}
        canUndo={history.length > 0}
        canRedo={future.length > 0}
        zoom={zoom}
        exportNote={exportNote}
        exporting={exporting}
        onChange={updateTrack}
        onUndo={undo}
        onRedo={redo}
        onSplitAtPlayhead={splitAtPlayhead}
        onCutAtPlayhead={cutAtPlayhead}
        onDeleteClip={deleteClip}
        onCopyClip={copyClip}
        onPasteClip={pasteClip}
        onTrim={trimClip}
        onLoopChange={(l, s, e) => {
          setLoop(l);
          setLoopStart(s);
          setLoopEnd(e);
          const eng = engineRef.current;
          if (eng) {
            eng.loop = l;
            eng.loopStart = s;
            eng.loopEnd = e;
          }
        }}
        onZoom={setZoom}
        onExportTrack={() => void doExport(true)}
        onExportMix={() => void doExport(false)}
      />
    </div>
  );
}
