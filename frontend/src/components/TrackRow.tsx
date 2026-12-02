import { useEffect, useMemo, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { TrackSettings } from '../api';

interface Props {
  track: TrackSettings;
  bpm: number | null;
  duration: number | null;
  selected: boolean;
  playhead: number;
  zoom: number; // px per second
  onSelect: () => void;
  onSeek: (t: number) => void;
  onToggleMute: () => void;
  onToggleSolo: () => void;
  onVolume: (v: number) => void;
}

export default function TrackRow({ track, bpm, duration, selected, playhead, zoom, onSelect, onSeek, onToggleMute, onToggleSolo, onVolume }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: track.id });

  useEffect(() => {
    if (!containerRef.current) return;
    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: '#5b7fa6',
      progressColor: '#4da3ff',
      cursorColor: '#ffffff',
      height: 72,
      barWidth: 2,
      barGap: 1,
      normalize: true,
    });
    wsRef.current = ws;
    ws.on('ready', () => setReady(true));
    ws.on('error', () => setLoadError('Could not load this stem audio. Try the download link, or re-upload the song.'));
    ws.on('click', (t: number) => onSeek(t));
    ws.load(track.url).catch(() => setLoadError('Could not load this stem audio.'));
    return () => {
      ws.destroy();
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track.url]);

  useEffect(() => {
    // WaveSurfer.zoom() throws "No audio loaded" until the waveform has
    // decoded, so only apply zoom once the track is ready.
    if (ready) wsRef.current?.zoom(zoom);
  }, [zoom, ready]);

  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ready) {
      try {
        ws.setTime(playhead);
      } catch {
        /* ignore out-of-range seeks */
      }
    }
  }, [playhead, ready]);

  const beats = useMemo(() => {
    if (!bpm || !duration || bpm <= 0) return [];
    const beatLen = 60 / bpm;
    const out: number[] = [];
    for (let t = 0; t <= duration; t += beatLen) out.push(t);
    return out;
  }, [bpm, duration]);

  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : 1 };

  return (
    <div ref={setNodeRef} style={style} className={`track-row${selected ? ' selected' : ''}`} onClick={onSelect}>
      <div className="track-head">
        <button className="drag-handle" {...attributes} {...listeners} title="Drag to reorder tracks" aria-label="Drag to reorder">
          ⠿
        </button>
        <div className="track-name">
          <strong>{track.stemName}</strong>
          <span className="model">model: {track.model}</span>
        </div>
        <button className={`mini-btn${track.muted ? ' active' : ''}`} onClick={(e) => { e.stopPropagation(); onToggleMute(); }} aria-pressed={track.muted}>
          Mute
        </button>
        <button className={`mini-btn${track.solo ? ' active' : ''}`} onClick={(e) => { e.stopPropagation(); onToggleSolo(); }} aria-pressed={track.solo}>
          Solo
        </button>
        <label className="vol">
          Vol
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={track.volume}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onVolume(Number(e.target.value))}
          />
        </label>
        <a className="download-link" href={track.url} download={`${track.stemName}.wav`} onClick={(e) => e.stopPropagation()}>
          Download WAV
        </a>
      </div>
      <div className="wave-wrap">
        {beats.length > 0 && (
          <div className="beat-grid" aria-hidden="true">
            {beats.map((t) => (
              <span key={t} className="beat-line" style={{ left: `${(t / (duration ?? 1)) * 100}%` }} />
            ))}
          </div>
        )}
        <div ref={containerRef} className="waveform" />
        {!ready && !loadError && <div className="wave-loading">Loading waveform…</div>}
        {loadError && <div className="wave-error">{loadError}</div>}
      </div>
      <div className="track-clips">
        {track.clips.map((c) => (
          <span key={c.id} className="clip-chip">
            clip {c.start.toFixed(1)}s – {c.end.toFixed(1)}s
            {c.fadeIn > 0 ? ` · fade in ${c.fadeIn}s` : ''}
            {c.fadeOut > 0 ? ` · fade out ${c.fadeOut}s` : ''}
          </span>
        ))}
      </div>
    </div>
  );
}
