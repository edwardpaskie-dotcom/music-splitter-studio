// Beat Maker (Stage 2) — implements BeatMakerProps from
// frontend/src/shared/stage2.ts.
// Transport + step sequencer + drum pads + piano roll + mixer/FX + mic
// recorder. Playback runs through BeatEngine (Tone.js); saving renders the
// pattern offline to WAV and hands (pattern, wav) to the App, which stores
// it as a library item (kind 'beat').
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BeatPattern, BeatMakerProps, MelodyTrack, PianoNote } from '../shared/stage2';
import { BeatEngine } from '../beat/engine';
import type { MasterFx, TrackFx, TrackMix } from '../beat/engine';
import { defaultPattern, emptyPattern } from '../beat/samples';
import { renderPatternToWav } from '../beat/renderPattern';
import StepSequencer from './StepSequencer';
import DrumPads from './DrumPads';
import PianoRoll from './PianoRoll';
import BeatMixer from './BeatMixer';
import type { MixKind } from './BeatMixer';
import SampleRecorder from './SampleRecorder';
import './BeatMaker.css';

const DEFAULT_TRACK_FX: TrackFx = { reverb: 0, delay: 0, filterCutoff: 20000 };

let melodyCounter = 0;

export default function BeatMaker({
  samples,
  initialPattern,
  defaultBpm,
  onSavePattern,
  onSaveRecording,
  onPatternChange,
  onBpmChange,
}: BeatMakerProps) {
  const [pattern, setPattern] = useState<BeatPattern>(
    () => initialPattern ?? defaultPattern(defaultBpm),
  );
  const [playing, setPlaying] = useState(false);
  const [currentStep, setCurrentStep] = useState(0);
  const [selectedMelodyId, setSelectedMelodyId] = useState<string | null>(
    () => initialPattern?.melodyTracks[0]?.id ?? 'melody-1',
  );
  const [trackFx, setTrackFx] = useState<Record<string, TrackFx>>({});
  const [masterFx, setMasterFx] = useState<MasterFx>({
    reverb: 0,
    delay: 0,
    filterCutoff: 20000,
  });
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const engineRef = useRef<BeatEngine | null>(null);
  const loadedInitialIdRef = useRef<string | null>(initialPattern?.id ?? null);
  const initialPatternRef = useRef<BeatPattern | null>(initialPattern);
  const onPatternChangeRef = useRef(onPatternChange);
  onPatternChangeRef.current = onPatternChange;
  const onBpmChangeRef = useRef(onBpmChange);
  onBpmChangeRef.current = onBpmChange;

  const engine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new BeatEngine();
      engineRef.current.onStep = (s) => setCurrentStep(s);
    }
    return engineRef.current;
  }, []);

  // Engine lifecycle.
  useEffect(() => {
    const eng = engine();
    return () => {
      eng.dispose();
      engineRef.current = null;
    };
  }, [engine]);

  // (Re)load kit samples whenever the App's sample list changes
  // (e.g. a user recording was added).
  useEffect(() => {
    void engine().loadSamples(samples);
  }, [samples, engine]);

  // Keep the engine on the current pattern and tell the App about edits.
  useEffect(() => {
    engine().setPattern(pattern);
    onPatternChangeRef.current(pattern);
  }, [pattern, engine]);

  // If the App hands us a different saved pattern, load it.
  useEffect(() => {
    initialPatternRef.current = initialPattern;
    if (initialPattern && initialPattern.id !== loadedInitialIdRef.current) {
      loadedInitialIdRef.current = initialPattern.id;
      setPattern(initialPattern);
      setSelectedMelodyId(initialPattern.melodyTracks[0]?.id ?? null);
      setPlaying(false);
      setCurrentStep(0);
    }
  }, [initialPattern]);

  const updatePattern = useCallback(
    (fn: (p: BeatPattern) => BeatPattern) => {
      setPattern((prev) => {
        const next = fn(prev);
        return { ...next, updatedAt: Date.now() };
      });
    },
    [],
  );

  // ---- transport -----------------------------------------------------------

  const handlePlay = useCallback(() => {
    void engine()
      .play()
      .then(() => setPlaying(true));
  }, [engine]);

  const handlePause = useCallback(() => {
    engine().pause();
    setPlaying(false);
  }, [engine]);

  const handleStop = useCallback(() => {
    engine().stop();
    setPlaying(false);
    setCurrentStep(0);
  }, [engine]);

  const handleBpm = useCallback(
    (bpm: number) => {
      const clamped = Math.max(40, Math.min(220, Math.round(bpm) || 120));
      updatePattern((p) => ({ ...p, bpm: clamped }));
      engine().setBpm(clamped);
      onBpmChangeRef.current(clamped);
    },
    [engine, updatePattern],
  );

  const handleSwing = useCallback(
    (swing: number) => {
      updatePattern((p) => ({ ...p, swing }));
      engine().setSwing(swing);
    },
    [engine, updatePattern],
  );

  // ---- pattern edits ---------------------------------------------------------

  const toggleStep = useCallback(
    (trackId: string, step: number) => {
      updatePattern((p) => ({
        ...p,
        drumTracks: p.drumTracks.map((t) =>
          t.id === trackId
            ? { ...t, steps: t.steps.map((v, i) => (i === step ? !v : v)) }
            : t,
        ),
      }));
    },
    [updatePattern],
  );

  const changeBars = useCallback(
    (bars: number) => {
      updatePattern((p) => ({
        ...p,
        bars,
        drumTracks: p.drumTracks.map((t) => ({
          ...t,
          steps:
            t.steps.length < bars * 16
              ? [...t.steps, ...new Array(bars * 16 - t.steps.length).fill(false)]
              : t.steps.slice(0, bars * 16),
        })),
        melodyTracks: p.melodyTracks.map((t) => ({
          ...t,
          notes: t.notes.filter((n) => n.start < bars * 16),
        })),
      }));
    },
    [updatePattern],
  );

  const changeNotes = useCallback(
    (trackId: string, notes: PianoNote[]) => {
      updatePattern((p) => ({
        ...p,
        melodyTracks: p.melodyTracks.map((t) => (t.id === trackId ? { ...t, notes } : t)),
      }));
    },
    [updatePattern],
  );

  const addMelodyTrack = useCallback(() => {
    const id = `melody-${Date.now()}-${melodyCounter++}`;
    const track: MelodyTrack = {
      id,
      name: `Melody ${pattern.melodyTracks.length + 1}`,
      sampleId: 'pluck-c4',
      notes: [],
      volume: 0.8,
      pan: 0,
      muted: false,
      solo: false,
    };
    updatePattern((p) => ({ ...p, melodyTracks: [...p.melodyTracks, track] }));
    setSelectedMelodyId(id);
  }, [pattern.melodyTracks.length, updatePattern]);

  const changeMelodySample = useCallback(
    (trackId: string, sampleId: string) => {
      updatePattern((p) => ({
        ...p,
        melodyTracks: p.melodyTracks.map((t) =>
          t.id === trackId ? { ...t, sampleId } : t,
        ),
      }));
    },
    [updatePattern],
  );

  const handleMixChange = useCallback(
    (kind: MixKind, trackId: string, mix: Partial<TrackMix>) => {
      updatePattern((p) => {
        if (kind === 'drum') {
          return {
            ...p,
            drumTracks: p.drumTracks.map((t) => (t.id === trackId ? { ...t, ...mix } : t)),
          };
        }
        return {
          ...p,
          melodyTracks: p.melodyTracks.map((t) => (t.id === trackId ? { ...t, ...mix } : t)),
        };
      });
      engine().setTrackMix(trackId, mix);
    },
    [engine, updatePattern],
  );

  const handleFxChange = useCallback(
    (_kind: MixKind, trackId: string, fx: Partial<TrackFx>) => {
      setTrackFx((prev) => ({
        ...prev,
        [trackId]: { ...(prev[trackId] ?? DEFAULT_TRACK_FX), ...fx },
      }));
      engine().setTrackFx(trackId, fx);
    },
    [engine],
  );

  const handleMasterFx = useCallback(
    (fx: Partial<MasterFx>) => {
      const next = { ...masterFx, ...fx };
      setMasterFx(next);
      engine().setMasterFx(next);
    },
    [engine, masterFx],
  );

  // ---- save / load -----------------------------------------------------------

  const handleSave = useCallback(() => {
    setSaving(true);
    setSaveError(null);
    setSaveMsg(null);
    void (async () => {
      try {
        const eng = engine();
        // Make sure the kit is decoded before rendering (a fast Save
        // right after mount could otherwise render silence).
        await eng.loadSamples(samples);
        const wav = await renderPatternToWav(pattern, eng.getBuffers());
        const saved = { ...pattern, updatedAt: Date.now() };
        onSavePattern(saved, wav);
        setSaveMsg(`Saved “${saved.name}” to the library (Beats).`);
      } catch (e) {
        setSaveError(e instanceof Error ? e.message : 'Could not render the pattern.');
      } finally {
        setSaving(false);
      }
    })();
  }, [engine, onSavePattern, pattern, samples]);

  const handleLoad = useCallback(() => {
    const src = initialPatternRef.current;
    const next = src ? { ...src, updatedAt: Date.now() } : defaultPattern(defaultBpm);
    loadedInitialIdRef.current = src?.id ?? null;
    handleStop();
    setPattern(next);
    setSelectedMelodyId(next.melodyTracks[0]?.id ?? null);
    setSaveMsg(src ? `Loaded “${src.name}”.` : 'Reset to a fresh pattern.');
  }, [defaultBpm, handleStop]);

  const handleNew = useCallback(() => {
    handleStop();
    const next = emptyPattern(pattern.bpm);
    setPattern(next);
    setSelectedMelodyId(next.melodyTracks[0]?.id ?? null);
    setSaveMsg('Started a blank pattern.');
  }, [handleStop, pattern.bpm]);

  const selectedMelody =
    pattern.melodyTracks.find((t) => t.id === selectedMelodyId) ??
    pattern.melodyTracks[0];
  const melodicSamples = samples.filter((s) => s.category === 'melodic' || s.category === 'user');

  return (
    <div className="beatmaker">
      <div className="bm-transport">
        <button type="button" className="primary transport-btn" onClick={playing ? handlePause : handlePlay}>
          {playing ? '⏸ Pause' : '▶ Play'}
        </button>
        <button type="button" className="transport-btn" onClick={handleStop}>
          ■ Stop
        </button>
        <label className="bm-ctl">
          BPM
          <input
            type="number"
            min={40}
            max={220}
            value={pattern.bpm}
            onChange={(e) => handleBpm(Number(e.target.value))}
          />
        </label>
        <label className="bm-ctl">
          Swing {Math.round(pattern.swing * 100)}%
          <input
            type="range"
            min={0}
            max={0.75}
            step={0.01}
            value={pattern.swing}
            onChange={(e) => handleSwing(Number(e.target.value))}
          />
        </label>
        <label className="bm-ctl">
          Bars
          <select value={pattern.bars} onChange={(e) => changeBars(Number(e.target.value))}>
            {[1, 2, 3, 4].map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
        <label className="bm-ctl bm-name">
          Pattern name
          <input
            type="text"
            value={pattern.name}
            onChange={(e) =>
              updatePattern((p) => ({ ...p, name: e.target.value }))
            }
          />
        </label>
      </div>

      <div className="bm-actions">
        <button type="button" className="primary" onClick={handleSave} disabled={saving}>
          {saving ? 'Rendering…' : 'Save Pattern'}
        </button>
        <button type="button" onClick={handleLoad}>
          Load Saved Pattern
        </button>
        <button type="button" onClick={handleNew}>
          New Blank Pattern
        </button>
        {saveMsg && <span className="export-note">{saveMsg}</span>}
        {saveError && <span className="error">{saveError}</span>}
      </div>

      <p className="bm-note muted small">
        A saved pattern is a library item: it appears in the library under Beats with its
        rendered WAV audio, and can be dragged onto a track like any other library item.
      </p>

      <StepSequencer
        pattern={pattern}
        currentStep={currentStep}
        playing={playing}
        onToggleStep={toggleStep}
      />

      <DrumPads samples={samples} onTrigger={(id) => void engine().triggerPad(id)} />

      <div className="bm-section">
        <div className="bm-section-head">
          <h3>Melody</h3>
          <div className="bm-melody-tabs">
            {pattern.melodyTracks.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`mini-btn ${selectedMelody?.id === t.id ? 'active' : ''}`}
                onClick={() => setSelectedMelodyId(t.id)}
              >
                {t.name}
              </button>
            ))}
            <button type="button" className="mini-btn" onClick={addMelodyTrack}>
              + Track
            </button>
            {selectedMelody && (
              <label className="bm-ctl">
                Sound
                <select
                  value={selectedMelody.sampleId}
                  onChange={(e) => changeMelodySample(selectedMelody.id, e.target.value)}
                >
                  {melodicSamples.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </div>
        {selectedMelody ? (
          <PianoRoll
            track={selectedMelody}
            bars={pattern.bars}
            currentStep={currentStep}
            playing={playing}
            onChangeNotes={(notes) => changeNotes(selectedMelody.id, notes)}
          />
        ) : (
          <p className="muted">No melody track yet — add one above.</p>
        )}
      </div>

      <BeatMixer
        drumTracks={pattern.drumTracks}
        melodyTracks={pattern.melodyTracks}
        trackFx={trackFx}
        onMixChange={handleMixChange}
        onFxChange={handleFxChange}
      />

      <section className="bm-section" aria-label="Master effects">
        <div className="bm-section-head">
          <h3>Master Effects</h3>
          <span className="muted small">
            Live playback only — the saved WAV is the dry mix (volume / pan / mute / solo +
            swing)
          </span>
        </div>
        <div className="bm-master-fx">
          <label className="bm-mix-ctl">
            Reverb
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={masterFx.reverb}
              onChange={(e) => handleMasterFx({ reverb: Number(e.target.value) })}
            />
          </label>
          <label className="bm-mix-ctl">
            Delay
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={masterFx.delay}
              onChange={(e) => handleMasterFx({ delay: Number(e.target.value) })}
            />
          </label>
          <label className="bm-mix-ctl">
            Filter
            <input
              type="range"
              min={200}
              max={20000}
              step={100}
              value={masterFx.filterCutoff}
              onChange={(e) => handleMasterFx({ filterCutoff: Number(e.target.value) })}
            />
            <span className="bm-mix-val">
              {masterFx.filterCutoff >= 1000
                ? `${(masterFx.filterCutoff / 1000).toFixed(1)}k`
                : masterFx.filterCutoff}{' '}
              Hz
            </span>
          </label>
        </div>
      </section>

      <SampleRecorder bpm={pattern.bpm} onSaveRecording={onSaveRecording} />
    </div>
  );
}
