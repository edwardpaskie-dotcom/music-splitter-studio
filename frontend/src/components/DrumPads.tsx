// Clickable drum pads for the loaded kit + keyboard triggers.
// Keys 1-9 (and Q W E R T Y U I O) trigger pads in order.
import { useEffect } from 'react';
import type { KitSample } from '../shared/stage2';

interface DrumPadsProps {
  samples: KitSample[];
  onTrigger: (sampleId: string) => void;
}

const DIGIT_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const LETTER_KEYS = ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o'];

export default function DrumPads({ samples, onTrigger }: DrumPadsProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const key = e.key.toLowerCase();
      let idx = DIGIT_KEYS.indexOf(key);
      if (idx === -1) idx = LETTER_KEYS.indexOf(key);
      if (idx >= 0 && idx < samples.length) {
        e.preventDefault();
        onTrigger(samples[idx].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [samples, onTrigger]);

  return (
    <section className="bm-section" aria-label="Drum pads">
      <div className="bm-section-head">
        <h3>Drum Pads</h3>
        <span className="muted small">Keys 1–9 / Q–O play the pads</span>
      </div>
      <div className="bm-pads">
        {samples.map((s, i) => (
          <button
            key={s.id}
            type="button"
            className="bm-pad"
            onClick={() => onTrigger(s.id)}
          >
            <span className="bm-pad-name">{s.name}</span>
            <span className="bm-pad-key">{i < 9 ? `${i + 1}` : ''}</span>
            <span className="bm-pad-cat muted small">{s.category}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
