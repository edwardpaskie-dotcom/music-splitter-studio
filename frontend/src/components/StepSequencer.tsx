// 16-steps-per-bar grid: one row per drum track, click a cell to toggle.
// Shows one bar at a time with navigation for multi-bar patterns.
import { useEffect, useState } from 'react';
import type { BeatPattern } from '../shared/stage2';

interface StepSequencerProps {
  pattern: BeatPattern;
  currentStep: number;
  playing: boolean;
  onToggleStep: (trackId: string, step: number) => void;
}

export default function StepSequencer({
  pattern,
  currentStep,
  playing,
  onToggleStep,
}: StepSequencerProps) {
  const [bar, setBar] = useState(0);

  // Keep the visible bar in range when the pattern shrinks.
  useEffect(() => {
    if (bar >= pattern.bars) setBar(pattern.bars - 1);
  }, [pattern.bars, bar]);

  // Follow the playhead across bars while playing.
  useEffect(() => {
    if (playing) setBar(Math.floor(currentStep / 16));
  }, [playing, currentStep]);

  const barStart = bar * 16;
  const steps = Array.from({ length: 16 }, (_, i) => barStart + i);

  return (
    <section className="bm-section" aria-label="Step sequencer">
      <div className="bm-section-head">
        <h3>Step Sequencer</h3>
        <div className="bm-bar-nav">
          <button
            type="button"
            className="mini-btn"
            disabled={bar <= 0}
            onClick={() => setBar(bar - 1)}
          >
            ‹ Bar
          </button>
          <span className="muted small">
            Bar {bar + 1} of {pattern.bars}
          </span>
          <button
            type="button"
            className="mini-btn"
            disabled={bar >= pattern.bars - 1}
            onClick={() => setBar(bar + 1)}
          >
            Bar ›
          </button>
        </div>
      </div>
      <div className="bm-seq">
        <div className="bm-seq-row bm-seq-head">
          <span className="bm-seq-label" />
          {steps.map((s) => (
            <span
              key={s}
              className={`bm-seq-beatnum ${s % 4 === 0 ? 'bm-beat' : ''} ${
                playing && currentStep === s ? 'bm-playhead' : ''
              }`}
            >
              {(s % 16) + 1}
            </span>
          ))}
        </div>
        {pattern.drumTracks.map((track) => (
          <div key={track.id} className="bm-seq-row">
            <span className="bm-seq-label" title={track.sampleId || 'No sample assigned'}>
              {track.name}
            </span>
            {steps.map((s) => {
              const on = track.steps[s] ?? false;
              const isPlayhead = playing && currentStep === s;
              return (
                <button
                  key={s}
                  type="button"
                  aria-label={`${track.name} step ${(s % 16) + 1} ${on ? 'on' : 'off'}`}
                  aria-pressed={on}
                  disabled={!track.sampleId}
                  className={`bm-step ${on ? 'on' : ''} ${s % 4 === 0 ? 'bm-beat' : ''} ${
                    isPlayhead ? 'bm-playhead' : ''
                  }`}
                  onClick={() => onToggleStep(track.id, s)}
                />
              );
            })}
          </div>
        ))}
      </div>
      <p className="muted small">
        Click a cell to toggle a hit. Numbered columns are 16th notes; bold columns are beats.
      </p>
    </section>
  );
}
