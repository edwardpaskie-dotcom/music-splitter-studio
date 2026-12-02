// Per-track mixer: volume / pan / mute / solo for drum + melody tracks,
// plus per-track effect sends (reverb, delay) and lowpass filter cutoff.
import type { BeatStepTrack, MelodyTrack } from '../shared/stage2';
import type { TrackFx, TrackMix } from '../beat/engine';

export type MixKind = 'drum' | 'melody';

interface BeatMixerProps {
  drumTracks: BeatStepTrack[];
  melodyTracks: MelodyTrack[];
  trackFx: Record<string, TrackFx>;
  onMixChange: (kind: MixKind, trackId: string, mix: Partial<TrackMix>) => void;
  onFxChange: (kind: MixKind, trackId: string, fx: Partial<TrackFx>) => void;
}

interface Row {
  kind: MixKind;
  id: string;
  name: string;
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
}

function MixRow({
  row,
  fx,
  onMixChange,
  onFxChange,
}: {
  row: Row;
  fx: TrackFx;
  onMixChange: (mix: Partial<TrackMix>) => void;
  onFxChange: (fx: Partial<TrackFx>) => void;
}) {
  return (
    <div className="bm-mix-row">
      <span className="bm-mix-name">{row.name}</span>
      <label className="bm-mix-ctl">
        Vol
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={row.volume}
          onChange={(e) => onMixChange({ volume: Number(e.target.value) })}
        />
        <span className="bm-mix-val">{Math.round(row.volume * 100)}%</span>
      </label>
      <label className="bm-mix-ctl">
        Pan
        <input
          type="range"
          min={-1}
          max={1}
          step={0.01}
          value={row.pan}
          onChange={(e) => onMixChange({ pan: Number(e.target.value) })}
        />
        <span className="bm-mix-val">{row.pan === 0 ? 'C' : row.pan < 0 ? `L${Math.round(-row.pan * 100)}` : `R${Math.round(row.pan * 100)}`}</span>
      </label>
      <div className="bm-mix-btns">
        <button
          type="button"
          className={`mini-btn ${row.muted ? 'active' : ''}`}
          onClick={() => onMixChange({ muted: !row.muted })}
        >
          M
        </button>
        <button
          type="button"
          className={`mini-btn ${row.solo ? 'active' : ''}`}
          onClick={() => onMixChange({ solo: !row.solo })}
        >
          S
        </button>
      </div>
      <label className="bm-mix-ctl">
        Reverb
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={fx.reverb}
          onChange={(e) => onFxChange({ reverb: Number(e.target.value) })}
        />
      </label>
      <label className="bm-mix-ctl">
        Delay
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={fx.delay}
          onChange={(e) => onFxChange({ delay: Number(e.target.value) })}
        />
      </label>
      <label className="bm-mix-ctl">
        Filter
        <input
          type="range"
          min={200}
          max={20000}
          step={100}
          value={fx.filterCutoff}
          onChange={(e) => onFxChange({ filterCutoff: Number(e.target.value) })}
        />
        <span className="bm-mix-val">
          {fx.filterCutoff >= 1000 ? `${(fx.filterCutoff / 1000).toFixed(1)}k` : fx.filterCutoff} Hz
        </span>
      </label>
    </div>
  );
}

export default function BeatMixer({
  drumTracks,
  melodyTracks,
  trackFx,
  onMixChange,
  onFxChange,
}: BeatMixerProps) {
  const rows: Row[] = [
    ...drumTracks.map((t) => ({
      kind: 'drum' as MixKind,
      id: t.id,
      name: t.name,
      volume: t.volume,
      pan: t.pan,
      muted: t.muted,
      solo: t.solo,
    })),
    ...melodyTracks.map((t) => ({
      kind: 'melody' as MixKind,
      id: t.id,
      name: t.name,
      volume: t.volume,
      pan: t.pan,
      muted: t.muted,
      solo: t.solo,
    })),
  ];
  const defaultFx: TrackFx = { reverb: 0, delay: 0, filterCutoff: 20000 };
  return (
    <section className="bm-section" aria-label="Mixer">
      <div className="bm-section-head">
        <h3>Mixer &amp; Track Effects</h3>
        <span className="muted small">Reverb / delay are sends; filter is a lowpass cutoff</span>
      </div>
      <div className="bm-mix">
        {rows.map((row) => (
          <MixRow
            key={row.id}
            row={row}
            fx={trackFx[row.id] ?? defaultFx}
            onMixChange={(mix) => onMixChange(row.kind, row.id, mix)}
            onFxChange={(fx) => onFxChange(row.kind, row.id, fx)}
          />
        ))}
      </div>
    </section>
  );
}
