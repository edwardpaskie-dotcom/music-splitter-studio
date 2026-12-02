// Piano roll: ~2 octaves (C3–B4), one column per 16th step.
// Click an empty cell to add a note. Drag a note's body to move it,
// drag its right edge to change its length.
import { useRef, useState } from 'react';
import type { MelodyTrack, PianoNote } from '../shared/stage2';

const LOW_MIDI = 48; // C3
const HIGH_MIDI = 71; // B4
const CELL_W = 28;
const ROW_H = 22;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

let noteCounter = 0;
const nextNoteId = () => `note-${Date.now()}-${noteCounter++}`;

function noteName(midi: number): string {
  return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

interface PianoRollProps {
  track: MelodyTrack;
  bars: number;
  currentStep: number;
  playing: boolean;
  onChangeNotes: (notes: PianoNote[]) => void;
}

interface DragState {
  noteId: string;
  mode: 'move' | 'resize';
  startX: number;
  startY: number;
  origStart: number;
  origPitch: number;
  origLength: number;
  dStep: number;
  dPitch: number;
}

export default function PianoRoll({
  track,
  bars,
  currentStep,
  playing,
  onChangeNotes,
}: PianoRollProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);

  const totalSteps = bars * 16;
  const pitches: number[] = [];
  for (let p = HIGH_MIDI; p >= LOW_MIDI; p--) pitches.push(p);

  const clampNote = (n: PianoNote): PianoNote => {
    const length = Math.max(1, Math.min(n.length, totalSteps - n.start));
    return {
      ...n,
      pitch: Math.max(LOW_MIDI, Math.min(HIGH_MIDI, n.pitch)),
      start: Math.max(0, Math.min(totalSteps - 1, n.start)),
      length,
    };
  };

  const applyDrag = (n: PianoNote, d: DragState): PianoNote => {
    if (n.id !== d.noteId) return n;
    if (d.mode === 'move') {
      return clampNote({ ...n, start: d.origStart + d.dStep, pitch: d.origPitch + d.dPitch });
    }
    return clampNote({ ...n, length: d.origLength + d.dStep });
  };

  const visibleNotes = drag
    ? track.notes.map((n) => applyDrag(n, drag))
    : track.notes;

  const onGridPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.bm-pr-note')) return;
    const rect = gridRef.current?.getBoundingClientRect();
    if (!rect) return;
    const step = Math.floor((e.clientX - rect.left) / CELL_W);
    const row = Math.floor((e.clientY - rect.top) / ROW_H);
    if (step < 0 || step >= totalSteps || row < 0 || row >= pitches.length) return;
    const pitch = pitches[row];
    const note: PianoNote = { id: nextNoteId(), pitch, start: step, length: 2, velocity: 0.9 };
    onChangeNotes([...track.notes, clampNote(note)]);
  };

  const onNotePointerDown = (e: React.PointerEvent<HTMLDivElement>, note: PianoNote) => {
    e.stopPropagation();
    e.preventDefault();
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
    const mode = e.clientX > rect.right - 8 ? 'resize' : 'move';
    const d: DragState = {
      noteId: note.id,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      origStart: note.start,
      origPitch: note.pitch,
      origLength: note.length,
      dStep: 0,
      dPitch: 0,
    };
    dragRef.current = d;
    setDrag(d);
    const onMove = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      const next: DragState = {
        ...cur,
        dStep: Math.round((ev.clientX - cur.startX) / CELL_W),
        dPitch: Math.round(-(ev.clientY - cur.startY) / ROW_H),
      };
      dragRef.current = next;
      setDrag(next);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const cur = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (cur) {
        onChangeNotes(track.notes.map((n) => applyDrag(n, cur)));
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const gridW = totalSteps * CELL_W;
  const gridH = pitches.length * ROW_H;

  return (
    <section className="bm-section" aria-label="Piano roll">
      <div className="bm-section-head">
        <h3>Piano Roll — {track.name}</h3>
        <span className="muted small">
          Click empty space to add a note · drag body to move · drag right edge to resize
        </span>
      </div>
      <div className="bm-pr-wrap">
        <div className="bm-pr-labels">
          {pitches.map((p) => (
            <div key={p} className={`bm-pr-label ${p % 12 === 0 ? 'bm-pr-c' : ''}`}>
              {p % 12 === 0 ? noteName(p) : ''}
            </div>
          ))}
        </div>
        <div
          ref={gridRef}
          className="bm-pr-grid"
          style={{ width: gridW, height: gridH }}
          onPointerDown={onGridPointerDown}
        >
          {/* beat lines */}
          {Array.from({ length: totalSteps }, (_, s) => (
            <div
              key={s}
              className={`bm-pr-vline ${s % 4 === 0 ? 'bm-beat-line' : ''}`}
              style={{ left: s * CELL_W }}
            />
          ))}
          {playing && (
            <div className="bm-pr-playhead" style={{ left: currentStep * CELL_W }} />
          )}
          {visibleNotes.map((n) => {
            const top = (HIGH_MIDI - n.pitch) * ROW_H;
            return (
              <div
                key={n.id}
                className="bm-pr-note"
                style={{
                  left: n.start * CELL_W + 1,
                  top: top + 1,
                  width: Math.max(10, n.length * CELL_W - 2),
                  height: ROW_H - 2,
                }}
                title={`${noteName(n.pitch)} · step ${n.start + 1} · ${n.length} 16ths`}
                onPointerDown={(e) => onNotePointerDown(e, n)}
              >
                <span className="bm-pr-note-name">{noteName(n.pitch)}</span>
                <span className="bm-pr-resize" />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
