import type { Clip, TrackSettings } from '../api';

interface Props {
  track: TrackSettings | null;
  playhead: number;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  canUndo: boolean;
  canRedo: boolean;
  zoom: number;
  exportNote: string | null;
  exporting: boolean;
  onChange: (t: TrackSettings) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSplitAtPlayhead: () => void;
  onCutAtPlayhead: () => void;
  onDeleteClip: () => void;
  onCopyClip: () => void;
  onPasteClip: () => void;
  onTrim: (start: number, end: number) => void;
  onLoopChange: (loop: boolean, start: number, end: number) => void;
  onZoom: (z: number) => void;
  onExportTrack: () => void;
  onExportMix: () => void;
}

function num(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

export default function TrackEditor(p: Props) {
  const t = p.track;
  if (!t) {
    return (
      <section className="editor">
        <h2>Track editor</h2>
        <p className="muted">Upload a song and split it, then select a track above to edit it here.</p>
      </section>
    );
  }
  const clip: Clip | undefined = t.clips.find((c) => p.playhead >= c.start && p.playhead < c.end) ?? t.clips[0];
  const set = (patch: Partial<TrackSettings>) => p.onChange({ ...t, ...patch });
  const setClip = (patch: Partial<Clip>) => {
    if (!clip) return;
    set({ clips: t.clips.map((c) => (c.id === clip.id ? { ...c, ...patch } : c)) });
  };
  return (
    <section className="editor">
      <div className="editor-head">
        <h2>Track editor — {t.stemName}</h2>
        <div className="editor-actions">
          <button onClick={p.onUndo} disabled={!p.canUndo}>Undo</button>
          <button onClick={p.onRedo} disabled={!p.canRedo}>Redo</button>
          <button onClick={p.onSplitAtPlayhead} title="Split the clip at the playhead">Split at playhead</button>
          <button onClick={p.onCutAtPlayhead} title="Remove the part after the playhead from this clip">Cut at playhead</button>
          <button onClick={p.onCopyClip}>Copy clip</button>
          <button onClick={p.onPasteClip}>Paste clip</button>
          <button onClick={p.onDeleteClip}>Delete clip</button>
        </div>
      </div>

      <div className="editor-grid">
        <div className="editor-group">
          <h3>Clip (selected: {clip ? `${clip.start.toFixed(1)}s – ${clip.end.toFixed(1)}s` : 'none'})</h3>
          <label>
            Trim start (s)
            <input type="number" min={0} step={0.1} value={clip ? clip.start.toFixed(1) : 0}
              onChange={(e) => p.onTrim(num(Number(e.target.value), 0), clip ? clip.end : 0)} />
          </label>
          <label>
            Trim end (s)
            <input type="number" min={0} step={0.1} value={clip ? clip.end.toFixed(1) : 0}
              onChange={(e) => p.onTrim(clip ? clip.start : 0, num(Number(e.target.value), 0))} />
          </label>
          <label>
            Fade in (s)
            <input type="range" min={0} max={5} step={0.1} value={clip?.fadeIn ?? 0}
              onChange={(e) => setClip({ fadeIn: Number(e.target.value) })} />
            <span>{(clip?.fadeIn ?? 0).toFixed(1)}s</span>
          </label>
          <label>
            Fade out (s)
            <input type="range" min={0} max={5} step={0.1} value={clip?.fadeOut ?? 0}
              onChange={(e) => setClip({ fadeOut: Number(e.target.value) })} />
            <span>{(clip?.fadeOut ?? 0).toFixed(1)}s</span>
          </label>
          <label>
            Clip gain
            <input type="range" min={0} max={1.5} step={0.01} value={clip?.gain ?? 1}
              onChange={(e) => setClip({ gain: Number(e.target.value) })} />
            <span>{((clip?.gain ?? 1) * 100).toFixed(0)}%</span>
          </label>
        </div>

        <div className="editor-group">
          <h3>Mix</h3>
          <label>
            Volume
            <input type="range" min={0} max={1} step={0.01} value={t.volume} onChange={(e) => set({ volume: Number(e.target.value) })} />
            <span>{(t.volume * 100).toFixed(0)}%</span>
          </label>
          <label>
            Pan
            <input type="range" min={-1} max={1} step={0.01} value={t.pan} onChange={(e) => set({ pan: Number(e.target.value) })} />
            <span>{t.pan < 0 ? `L ${Math.round(-t.pan * 100)}` : t.pan > 0 ? `R ${Math.round(t.pan * 100)}` : 'Centre'}</span>
          </label>
          <h3>EQ (3-band)</h3>
          <label>
            Low
            <input type="range" min={-15} max={15} step={0.5} value={t.eqLow} onChange={(e) => set({ eqLow: Number(e.target.value) })} />
            <span>{t.eqLow.toFixed(1)} dB</span>
          </label>
          <label>
            Mid
            <input type="range" min={-15} max={15} step={0.5} value={t.eqMid} onChange={(e) => set({ eqMid: Number(e.target.value) })} />
            <span>{t.eqMid.toFixed(1)} dB</span>
          </label>
          <label>
            High
            <input type="range" min={-15} max={15} step={0.5} value={t.eqHigh} onChange={(e) => set({ eqHigh: Number(e.target.value) })} />
            <span>{t.eqHigh.toFixed(1)} dB</span>
          </label>
        </div>

        <div className="editor-group">
          <h3>Pitch &amp; speed — independent</h3>
          <label>
            Pitch (semitones)
            <input type="range" min={-12} max={12} step={1} value={t.pitchSemitones} onChange={(e) => set({ pitchSemitones: Number(e.target.value) })} />
            <span>{t.pitchSemitones > 0 ? `+${t.pitchSemitones}` : t.pitchSemitones} st</span>
          </label>
          <label>
            Pitch fine (cents)
            <input type="range" min={-100} max={100} step={1} value={t.pitchCents} onChange={(e) => set({ pitchCents: Number(e.target.value) })} />
            <span>{t.pitchCents > 0 ? `+${t.pitchCents}` : t.pitchCents} ¢</span>
          </label>
          <label>
            Speed
            <input type="range" min={0.5} max={2} step={0.01} value={t.speed} onChange={(e) => set({ speed: Number(e.target.value) })} />
            <span>{t.speed.toFixed(2)}×</span>
          </label>
          <p className="muted small">Pitch and speed are previewed live in the browser. Export applies speed, but not pitch — see the export note.</p>

          <h3>Loop &amp; zoom</h3>
          <label className="check">
            <input type="checkbox" checked={p.loop} onChange={(e) => p.onLoopChange(e.target.checked, p.loopStart, p.loopEnd)} />
            Loop a region
          </label>
          <label>
            Loop start (s)
            <input type="number" min={0} step={0.1} value={p.loopStart} onChange={(e) => p.onLoopChange(p.loop, num(Number(e.target.value), 0), p.loopEnd)} />
          </label>
          <label>
            Loop end (s)
            <input type="number" min={0} step={0.1} value={p.loopEnd} onChange={(e) => p.onLoopChange(p.loop, p.loopStart, num(Number(e.target.value), 0))} />
          </label>
          <label>
            Waveform zoom
            <input type="range" min={20} max={300} step={10} value={p.zoom} onChange={(e) => p.onZoom(Number(e.target.value))} />
            <span>{p.zoom} px/s</span>
          </label>
        </div>

        <div className="editor-group">
          <h3>Export</h3>
          <button className="primary" onClick={p.onExportTrack} disabled={p.exporting}>
            {p.exporting ? 'Rendering…' : 'Export this track as WAV'}
          </button>
          <button className="primary" onClick={p.onExportMix} disabled={p.exporting}>
            {p.exporting ? 'Rendering…' : 'Export full mix as WAV'}
          </button>
          <p className="muted small">
            Export renders in your browser (OfflineAudioContext) and applies clips, fades, volume, pan, EQ and speed.
            Pitch shift is preview-only and is <strong>not</strong> applied to exports in Stage 1.
          </p>
          {p.exportNote && <p className="export-note">{p.exportNote}</p>}
        </div>
      </div>
    </section>
  );
}
