// Mimic mode (Stage 3) — re-record a stem sound by sound with your voice.
// Flow: pick a stem -> Detect sounds -> click a block to hear just that
// sound -> Record my take (mic, 4-beat count-in) -> Score it -> Accept (or
// Accept anyway below threshold) -> Export rebuilt track.
// State autosaves to IndexedDB (see store.ts); take audio lives in the
// existing 'mss-audio-blobs' database.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Job } from '../api';
import type { LibraryItem } from '../shared/stage2';
import { getAudioBlobUrl, saveAudioBlob } from '../library/store';
import {
  autotuneTake,
  detectSounds,
  listServerLibrary,
  MIMIC_MOCK_ENABLED,
  rebuildTrack,
  scoreTake,
} from './api';
import { deleteTakeBlob, loadMimicStates, saveMimicStates, saveTakeBlob, type MimicStateMap } from './store';
import { emptyMimicState, type DetectedSound, type MimicState } from './types';
import {
  assignLanes,
  formatCents,
  formatLengthRatio,
  formatTimingMs,
  nextSoundId,
  nextUnfinishedId,
  passesThreshold,
  prevSoundId,
  progressCounts,
  soundDuration,
  soundStatus,
} from './helpers';
import TakeRecorder from './TakeRecorder';
import './MimicPanel.css';

interface MimicPanelProps {
  job: Job | null;
  onAddLibraryItem: (item: LibraryItem) => void;
}

const PX_PER_SEC = 90;
const LANE_HEIGHT = 34;

export default function MimicPanel({ job, onAddLibraryItem }: MimicPanelProps) {
  const [states, setStates] = useState<MimicStateMap>({});
  const [statesLoaded, setStatesLoaded] = useState(false);
  const [stem, setStem] = useState('vocals');
  const [detecting, setDetecting] = useState(false);
  const [detectElapsed, setDetectElapsed] = useState(0);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [scoring, setScoring] = useState(false);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [autotuning, setAutotuning] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildNote, setRebuildNote] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [takeUrl, setTakeUrl] = useState<string | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const bufferCacheRef = useRef(new Map<string, AudioBuffer>());
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const detectTimerRef = useRef<number | null>(null);

  // ---- Load persisted Mimic state ------------------------------------------
  useEffect(() => {
    void loadMimicStates()
      .then((s) => {
        setStates(s);
        setStatesLoaded(true);
      })
      .catch(() => setStatesLoaded(true));
    return () => {
      if (detectTimerRef.current) window.clearInterval(detectTimerRef.current);
      try {
        sourceRef.current?.stop();
      } catch {
        /* already stopped */
      }
      void audioCtxRef.current?.close();
    };
  }, []);

  // Autosave on every state change (after initial load).
  useEffect(() => {
    if (!statesLoaded) return;
    void saveMimicStates(states).catch(() => undefined);
  }, [states, statesLoaded]);

  // Keep the stem selector valid for the selected job (vocals first).
  useEffect(() => {
    if (!job) return;
    const names = job.stems.map((s) => s.name);
    if (!names.includes(stem)) {
      setStem(names.includes('vocals') ? 'vocals' : names[0] ?? 'vocals');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.job_id]);

  const stateKey = job ? `${job.job_id}:${stem}` : '';
  const state: MimicState | null = job ? states[stateKey] ?? null : null;
  const counts = useMemo(() => (state ? progressCounts(state) : null), [state]);
  const selectedSound: DetectedSound | null = useMemo(() => {
    if (!state) return null;
    return state.sounds.find((s) => s.id === state.selectedSoundId) ?? null;
  }, [state]);
  const selectedTake = selectedSound && state ? state.takes[selectedSound.id] ?? null : null;
  const { lanes, laneCount } = useMemo(
    () => assignLanes(state?.sounds ?? []),
    [state?.sounds],
  );
  const duration = job?.duration ?? (state ? Math.max(0, ...state.sounds.map((s) => s.end)) : 0);
  const stemUrl = job?.stems.find((s) => s.name === stem)?.url ?? null;

  const updateState = useCallback(
    (fn: (prev: MimicState) => MimicState) => {
      if (!job) return;
      setStates((prev) => {
        const cur = prev[stateKey] ?? emptyMimicState(job.job_id, stem);
        return { ...prev, [stateKey]: fn(cur) };
      });
    },
    [job, stateKey, stem],
  );

  // Resolve the selected take's audio URL for playback.
  useEffect(() => {
    let cancelled = false;
    if (!selectedTake) {
      setTakeUrl(null);
      return;
    }
    void getAudioBlobUrl(selectedTake.blobId)
      .then((url) => {
        if (!cancelled) setTakeUrl(url);
      })
      .catch(() => {
        if (!cancelled) setTakeUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTake]);

  // ---- Isolated playback: hear ONLY one detected sound ----------------------
  const stopPreview = useCallback(() => {
    try {
      sourceRef.current?.stop();
    } catch {
      /* already stopped */
    }
    sourceRef.current = null;
    setPlayingId(null);
  }, []);

  const playSound = useCallback(
    async (sound: DetectedSound) => {
      if (!stemUrl) return;
      stopPreview();
      try {
        if (!audioCtxRef.current) audioCtxRef.current = new AudioContext();
        const ctx = audioCtxRef.current;
        await ctx.resume();
        let buf = bufferCacheRef.current.get(stemUrl);
        if (!buf) {
          const res = await fetch(stemUrl);
          if (!res.ok) throw new Error(`Could not load stem (${res.status})`);
          buf = await ctx.decodeAudioData(await res.arrayBuffer());
          bufferCacheRef.current.set(stemUrl, buf);
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        const len = soundDuration(sound);
        src.onended = () => {
          if (sourceRef.current === src) setPlayingId(null);
        };
        src.start(0, sound.start, len);
        sourceRef.current = src;
        setPlayingId(sound.id);
      } catch {
        setPlayingId(null);
      }
    },
    [stemUrl, stopPreview],
  );

  const selectSound = useCallback(
    (id: string) => {
      stopPreview();
      setRecording(false);
      updateState((prev) => ({ ...prev, selectedSoundId: id }));
    },
    [stopPreview, updateState],
  );

  // ---- Detect ----------------------------------------------------------------
  const doDetect = useCallback(async () => {
    if (!job) return;
    setDetecting(true);
    setDetectError(null);
    setDetectElapsed(0);
    const started = Date.now();
    detectTimerRef.current = window.setInterval(() => {
      setDetectElapsed((Date.now() - started) / 1000);
    }, 500);
    try {
      const res = await detectSounds(job.job_id, stem, job.duration ?? 0);
      updateState((prev) => ({
        ...prev,
        sounds: res.sounds,
        model: res.model,
        detectedAt: Date.now(),
        selectedSoundId: res.sounds[0]?.id ?? null,
        takes: {},
        skipped: [],
      }));
    } catch (e) {
      setDetectError(e instanceof Error ? e.message : 'Detection failed.');
    } finally {
      if (detectTimerRef.current) window.clearInterval(detectTimerRef.current);
      setDetecting(false);
    }
  }, [job, stem, updateState]);

  // ---- Takes ------------------------------------------------------------------
  const handleTake = useCallback(
    async (blob: Blob) => {
      if (!job || !selectedSound) return;
      setRecording(false);
      try {
        const blobId = await saveTakeBlob(job.job_id, selectedSound.id, blob);
        const old = state?.takes[selectedSound.id];
        if (old) void deleteTakeBlob(old.blobId);
        updateState((prev) => ({
          ...prev,
          takes: {
            ...prev.takes,
            [selectedSound.id]: {
              soundId: selectedSound.id,
              blobId,
              tuned: false,
              accepted: false,
              score: null,
              createdAt: Date.now(),
            },
          },
          skipped: prev.skipped.filter((id) => id !== selectedSound.id),
        }));
      } catch (e) {
        setScoreError(e instanceof Error ? `Could not save the take: ${e.message}` : 'Could not save the take.');
      }
    },
    [job, selectedSound, state, updateState],
  );

  const doScore = useCallback(async () => {
    if (!selectedSound || !selectedTake) return;
    setScoring(true);
    setScoreError(null);
    try {
      const url = await getAudioBlobUrl(selectedTake.blobId);
      const blob = await (await fetch(url)).blob();
      const score = await scoreTake(blob, selectedSound, job?.job_id, state?.stem);
      updateState((prev) => {
        const take = prev.takes[selectedSound.id];
        if (!take) return prev;
        return { ...prev, takes: { ...prev.takes, [selectedSound.id]: { ...take, score } } };
      });
    } catch (e) {
      setScoreError(e instanceof Error ? e.message : 'Scoring failed.');
    } finally {
      setScoring(false);
    }
  }, [selectedSound, selectedTake, updateState, job, state]);

  const doAutotune = useCallback(async () => {
    if (!selectedSound || !selectedTake) return;
    setAutotuning(true);
    setScoreError(null);
    try {
      const url = await getAudioBlobUrl(selectedTake.blobId);
      const blob = await (await fetch(url)).blob();
      const tuned = await autotuneTake(blob, selectedSound.pitch_midi);
      const blobId = await saveTakeBlob(job!.job_id, selectedSound.id, tuned);
      const oldId = selectedTake.blobId;
      updateState((prev) => {
        const take = prev.takes[selectedSound.id];
        if (!take) return prev;
        return {
          ...prev,
          takes: {
            ...prev.takes,
            [selectedSound.id]: { ...take, blobId, tuned: true, score: null, accepted: false },
          },
        };
      });
      void deleteTakeBlob(oldId);
    } catch (e) {
      setScoreError(e instanceof Error ? e.message : 'Auto-tune failed.');
    } finally {
      setAutotuning(false);
    }
  }, [job, selectedSound, selectedTake, updateState]);

  const acceptCurrent = useCallback(() => {
    if (!selectedSound) return;
    updateState((prev) => {
      const take = prev.takes[selectedSound.id];
      if (!take) return prev;
      return {
        ...prev,
        takes: { ...prev.takes, [selectedSound.id]: { ...take, accepted: true } },
        skipped: prev.skipped.filter((id) => id !== selectedSound.id),
      };
    });
    if (state) {
      const next = nextUnfinishedId(
        { ...state, takes: selectedTake ? { ...state.takes, [selectedSound.id]: { ...selectedTake, accepted: true } } : state.takes },
        selectedSound.id,
      );
      if (next) selectSound(next);
    }
  }, [selectedSound, selectedTake, state, updateState, selectSound]);

  const skipCurrent = useCallback(() => {
    if (!selectedSound || !state) return;
    updateState((prev) => {
      const take = prev.takes[selectedSound.id];
      const takes = take ? { ...prev.takes, [selectedSound.id]: { ...take, accepted: false } } : prev.takes;
      return { ...prev, takes, skipped: [...prev.skipped, selectedSound.id] };
    });
    const next = nextUnfinishedId(
      { ...state, skipped: [...state.skipped, selectedSound.id] },
      selectedSound.id,
    );
    if (next) selectSound(next);
  }, [selectedSound, state, updateState, selectSound]);

  const redoCurrent = useCallback(() => {
    if (!selectedSound || !selectedTake) return;
    const blobId = selectedTake.blobId;
    updateState((prev) => {
      const takes = { ...prev.takes };
      delete takes[selectedSound.id];
      return { ...prev, takes, skipped: prev.skipped.filter((id) => id !== selectedSound.id) };
    });
    void deleteTakeBlob(blobId);
  }, [selectedSound, selectedTake, updateState]);

  // ---- Rebuild ------------------------------------------------------------------
  const doRebuild = useCallback(async () => {
    if (!job || !state) return;
    const accepted = state.sounds.filter((s) => state.takes[s.id]?.accepted);
    if (!accepted.length) return;
    setRebuilding(true);
    setRebuildNote(null);
    try {
      const takes = await Promise.all(
        accepted.map(async (s) => {
          const take = state.takes[s.id]!;
          const url = await getAudioBlobUrl(take.blobId);
          return { soundId: s.id, blob: await (await fetch(url)).blob(), start: s.start };
        }),
      );
      const res = await rebuildTrack(job.job_id, stem, takes);
      // Download the rebuilt WAV.
      const url = URL.createObjectURL(res.wav);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${job.filename.replace(/\.[^.]+$/, '')}-${stem}-mimic.wav`;
      a.click();
      URL.revokeObjectURL(url);
      // Save it in the local library as a recording.
      const blobId = `mimic-rebuilt-${job.job_id}-${stem}-${Date.now()}`;
      await saveAudioBlob(blobId, res.wav);
      onAddLibraryItem({
        id: `lib-mimic-${job.job_id}-${stem}-${Date.now()}`,
        kind: 'recording',
        name: `Mimic — ${stem} (${job.filename})`,
        folderId: 'recordings',
        createdAt: Date.now(),
        blobId,
        jobId: job.job_id,
        stemName: stem,
        duration: res.duration,
      });
      // Confirm the server-side library recording (rebuild contract says
      // the backend saves it too); local save already happened above.
      let serverNote = '';
      try {
        const items = await listServerLibrary();
        serverNote = ` Server library lists ${items.length} item(s).`;
      } catch {
        serverNote = ' Server library check failed — the track is still saved locally in Recordings.';
      }
      setRebuildNote(
        `Rebuilt track downloaded (${res.soundsPlaced} sound(s) placed, ${res.duration.toFixed(1)}s) and saved to the library as a recording.${serverNote}`,
      );
    } catch (e) {
      setRebuildNote(e instanceof Error ? `Rebuild failed: ${e.message}` : 'Rebuild failed.');
    } finally {
      setRebuilding(false);
    }
  }, [job, state, stem, onAddLibraryItem]);

  // ---- Render -------------------------------------------------------------------
  if (!job) {
    return (
      <section className="mimic-panel">
        <h2>Mimic</h2>
        <p className="muted empty-state">Upload a song first — Mimic re-records one of its split stems, sound by sound.</p>
      </section>
    );
  }
  if (job.status !== 'done') {
    return (
      <section className="mimic-panel">
        <h2>Mimic</h2>
        <p className="muted empty-state">“{job.filename}” is still splitting ({job.stage} — {job.progress}%). Mimic opens once the stems are ready.</p>
      </section>
    );
  }

  const stripWidth = Math.max(600, Math.ceil(duration * PX_PER_SEC));
  const acceptedCount = counts?.accepted ?? 0;
  const score = selectedTake?.score ?? null;
  const passes = score ? passesThreshold(score.score, state?.threshold ?? 70) : false;

  return (
    <section className="mimic-panel">
      <div className="mimic-head">
        <h2>Mimic — {job.filename}</h2>
        {MIMIC_MOCK_ENABLED && (
          <span className="mimic-mock-badge" title="Dev mock only (VITE_MIMIC_MOCK=1). No backend calls are made; remove the mock once the real endpoints are live.">
            DEV MOCK — no backend calls
          </span>
        )}
      </div>

      <div className="mimic-controls">
        <label>
          Stem
          <select value={stem} onChange={(e) => { stopPreview(); setRecording(false); setStem(e.target.value); }}>
            {job.stems.map((s) => (
              <option key={s.name} value={s.name}>{s.name}</option>
            ))}
          </select>
        </label>
        <button type="button" className="primary" onClick={() => void doDetect()} disabled={detecting}>
          {detecting ? `Detecting sounds… ${detectElapsed.toFixed(0)}s` : state?.sounds.length ? 'Detect sounds again' : 'Detect sounds'}
        </button>
        <label className="mimic-threshold">
          Good enough: <strong>{state?.threshold ?? 70}</strong>
          <input
            type="range"
            min={0}
            max={100}
            value={state?.threshold ?? 70}
            onChange={(e) => updateState((prev) => ({ ...prev, threshold: Number(e.target.value) }))}
            aria-label="Good enough score threshold"
          />
        </label>
        <span className="mimic-progress" role="status">
          {counts ? `${counts.done} of ${counts.total} sounds done (${counts.accepted} accepted · ${counts.skipped} skipped)` : 'No sounds detected yet'}
        </span>
        <button
          type="button"
          className="primary"
          onClick={() => void doRebuild()}
          disabled={rebuilding || acceptedCount === 0}
          title={acceptedCount === 0 ? 'Accept at least one take first' : `Rebuild from ${acceptedCount} accepted take(s)`}
        >
          {rebuilding ? 'Rebuilding…' : `Export rebuilt track (${acceptedCount})`}
        </button>
      </div>
      {detectError && <p className="error">{detectError}</p>}
      {rebuildNote && <p className="export-note" role="status">{rebuildNote}</p>}
      {state?.model && (
        <p className="muted small">
          {state.sounds.length} sound(s) detected{state.model ? ` · model: ${state.model}` : ''}
          {state.detectedAt ? ` · ${new Date(state.detectedAt).toLocaleTimeString()}` : ''}
        </p>
      )}

      {!state?.sounds.length && !detecting && state?.detectedAt && (
        <p className="muted empty-state">
          No sounds detected in the {stem} stem — the detector found no clear notes here. Try another stem or a different song.
        </p>
      )}
      {!state?.sounds.length && !detecting && !state?.detectedAt && (
        <p className="muted empty-state">
          Pick a stem (vocals first) and press “Detect sounds”. Each detected note becomes a block below — click one to hear just that sound.
        </p>
      )}

      {state && state.sounds.length > 0 && (
        <>
          <div className="mimic-strip-scroll">
            <div className="mimic-strip" style={{ width: stripWidth, height: laneCount * LANE_HEIGHT + 22 }}>
              <div className="mimic-ruler">
                {Array.from({ length: Math.ceil(duration) + 1 }, (_, i) => (
                  <span key={i} className="mimic-tick" style={{ left: i * PX_PER_SEC }}>{i}s</span>
                ))}
              </div>
              {state.sounds.map((s, idx) => {
                const st = soundStatus(state, s.id);
                const lane = lanes.get(s.id) ?? 0;
                const left = s.start * PX_PER_SEC;
                const width = Math.max(8, soundDuration(s) * PX_PER_SEC);
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={`mimic-block st-${st}${state.selectedSoundId === s.id ? ' selected' : ''}${playingId === s.id ? ' playing' : ''}`}
                    style={{ left, width, top: 22 + lane * LANE_HEIGHT }}
                    title={`#${idx + 1} · ${s.pitch_name} · ${s.start.toFixed(2)}s–${s.end.toFixed(2)}s (${soundDuration(s).toFixed(2)}s) · confidence ${Math.round(s.confidence * 100)}% · ${st}`}
                    onClick={() => {
                      selectSound(s.id);
                      void playSound(s);
                    }}
                  >
                    <span className="mimic-block-label">{s.pitch_name}</span>
                    <span className="mimic-block-time">{s.start.toFixed(1)}s</span>
                    {st === 'accepted' && <span className="mimic-block-mark">✓</span>}
                    {st === 'skipped' && <span className="mimic-block-mark">↷</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mimic-nav">
            <button type="button" onClick={() => { const p = prevSoundId(state, state.selectedSoundId); if (p) selectSound(p); }} disabled={!prevSoundId(state, state.selectedSoundId)}>← Prev</button>
            <select
              value={state.selectedSoundId ?? ''}
              onChange={(e) => selectSound(e.target.value)}
              aria-label="Jump to sound"
            >
              {state.sounds.map((s, idx) => (
                <option key={s.id} value={s.id}>
                  #{idx + 1} · {s.pitch_name} · {s.start.toFixed(2)}s · {soundStatus(state, s.id)}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => { const n = nextSoundId(state, state.selectedSoundId); if (n) selectSound(n); }} disabled={!nextSoundId(state, state.selectedSoundId)}>Next →</button>
            <button type="button" onClick={() => { const n = nextUnfinishedId(state, state.selectedSoundId); if (n) selectSound(n); }} disabled={!nextUnfinishedId(state, state.selectedSoundId)}>
              Next unfinished
            </button>
          </div>

          {selectedSound && (
            <div className="mimic-detail">
              <div className="mimic-detail-head">
                <h3>
                  #{state.sounds.findIndex((s) => s.id === selectedSound.id) + 1} of {state.sounds.length} — {selectedSound.pitch_name}
                  <span className="muted"> · {selectedSound.start.toFixed(2)}s–{selectedSound.end.toFixed(2)}s ({soundDuration(selectedSound).toFixed(2)}s) · {selectedSound.freq.toFixed(1)} Hz · confidence {Math.round(selectedSound.confidence * 100)}%</span>
                </h3>
                <span className={`mimic-status st-${soundStatus(state, selectedSound.id)}`}>{soundStatus(state, selectedSound.id)}</span>
              </div>
              <div className="mimic-actions">
                <button type="button" onClick={() => void playSound(selectedSound)}>
                  {playingId === selectedSound.id ? '♪ Playing…' : '▶ Play original'}
                </button>
                <button type="button" onClick={stopPreview} disabled={playingId !== selectedSound.id}>■ Stop</button>
                <button type="button" className="primary" onClick={() => setRecording((r) => !r)}>
                  {recording ? 'Close recorder' : selectedTake ? '● Re-record my take' : '● Record my take'}
                </button>
                {takeUrl && selectedTake && (
                  <audio controls src={takeUrl} className="mimic-take-audio" />
                )}
                {selectedTake && (
                  <button type="button" onClick={() => void doScore()} disabled={scoring}>
                    {scoring ? 'Scoring…' : score ? 'Score again' : 'Score it'}
                  </button>
                )}
                {selectedTake && (
                  <button type="button" onClick={() => void doAutotune()} disabled={autotuning}>
                    {autotuning ? 'Auto-tuning…' : selectedTake.tuned ? 'Auto-tuned ✓ — tune again' : 'Auto-tune take'}
                  </button>
                )}
                {selectedTake && !selectedTake.accepted && score && (
                  passes ? (
                    <button type="button" className="primary" onClick={acceptCurrent}>Accept ✓ ({score.score} ≥ {state.threshold})</button>
                  ) : (
                    <button type="button" className="primary" onClick={acceptCurrent}>Accept anyway ({score.score} &lt; {state.threshold})</button>
                  )
                )}
                {selectedTake && !selectedTake.accepted && score && !passes && (
                  <button type="button" onClick={() => setRecording(true)}>Try again</button>
                )}
                {selectedTake && !selectedTake.accepted && !score && (
                  <button type="button" onClick={acceptCurrent}>Accept without scoring</button>
                )}
                {selectedTake?.accepted && <span className="export-note">Accepted ✓</span>}
                {selectedTake && (
                  <button type="button" onClick={redoCurrent}>Redo (clear take)</button>
                )}
                <button type="button" onClick={skipCurrent}>Skip ↷</button>
              </div>
              {scoreError && <p className="error">{scoreError}</p>}
              {recording && (
                <TakeRecorder
                  bpm={job.bpm ?? 120}
                  target={selectedSound}
                  allowSynthetic={MIMIC_MOCK_ENABLED}
                  onTake={(blob) => void handleTake(blob)}
                  onCancel={() => setRecording(false)}
                />
              )}
              {score && selectedTake && (
                <div className="mimic-score">
                  <div className="mimic-score-big">
                    <span className="mimic-score-num">{score.score}</span>
                    <span className="muted">/ 100 · {passes ? `passes your threshold (${state.threshold})` : `below your threshold (${state.threshold}) — try again or accept anyway`}</span>
                  </div>
                  <div className="mimic-breakdown">
                    <div>Pitch: <strong>{score.breakdown.pitch}</strong> <span className="muted">({score.pitch_measurable === false ? 'no pitch detected' : formatCents(score.cents)})</span></div>
                    <div>Timing: <strong>{score.breakdown.timing}</strong> <span className="muted">({score.timing_measurable === false ? 'no onset detected' : formatTimingMs(score.timing_ms)})</span></div>
                    <div>Length: <strong>{score.breakdown.length}</strong> <span className="muted">({formatLengthRatio(score.length_ratio)})</span></div>
                    <div>Tone: <strong>{score.breakdown.tone}</strong> <span className="muted">({score.tone_available === false ? 'not compared' : `${Math.round(score.tone * 100)}% match`})</span></div>
                  </div>
                  {selectedTake.tuned && <p className="muted small">This take was auto-tuned to {selectedSound.pitch_name} — score it again to check the tuned version.</p>}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
