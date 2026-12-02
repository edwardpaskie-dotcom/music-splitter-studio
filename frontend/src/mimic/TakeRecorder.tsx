// Take recorder for Mimic mode — mic capture with a 4-beat count-in and a
// live level meter, adapted from Stage 2's SampleRecorder. Unlike the
// SampleRecorder it hands the finished WAV blob to the caller (onTake) so
// Mimic can score it; it never writes to the library itself.
// Microphone recording cannot be tested headlessly — needs a real browser.
import { useEffect, useRef, useState } from 'react';
import { encodeWav } from '../audioEngine';
import type { DetectedSound } from './types';
import { mockSyntheticTake } from './mockApi';

interface TakeRecorderProps {
  bpm: number;
  target: DetectedSound;
  /** Dev-mock only: offer a synthetic take so the flow works headlessly. */
  allowSynthetic: boolean;
  onTake: (blob: Blob) => void;
  onCancel: () => void;
}

type Status = 'idle' | 'countin' | 'recording' | 'done';

export default function TakeRecorder({ bpm, target, allowSynthetic, onTake, onCancel }: TakeRecorderProps) {
  const [status, setStatus] = useState<Status>('idle');
  const [countBeat, setCountBeat] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<Blob | null>(null);
  const [takeUrl, setTakeUrl] = useState<string | null>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef(0);
  const elapsedRef = useRef(0);
  const chunksRef = useRef<Blob[]>([]);
  const cancelledRef = useRef(false);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      void ctxRef.current?.close();
      if (takeUrl) URL.revokeObjectURL(takeUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const click = (ctx: AudioContext, at: number, high: boolean) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = high ? 1320 : 880;
    gain.gain.setValueAtTime(0.5, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.08);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.1);
  };

  const startMeter = () => {
    const analyser = analyserRef.current;
    if (!analyser) return;
    const data = new Uint8Array(analyser.fftSize);
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const level = Math.min(1, Math.sqrt(sum / data.length) * 4);
      if (meterRef.current) meterRef.current.style.width = `${Math.round(level * 100)}%`;
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const startRecording = async () => {
    setError(null);
    setRecorded(null);
    if (takeUrl) {
      URL.revokeObjectURL(takeUrl);
      setTakeUrl(null);
    }
    cancelledRef.current = false;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError('Microphone access was denied or is unavailable.');
      return;
    }
    streamRef.current = stream;
    const ctx = new AudioContext();
    ctxRef.current = ctx;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    analyserRef.current = analyser;

    // Count-in: 4 beats at the current BPM, click on each beat.
    setStatus('countin');
    setCountBeat(0);
    const beatDur = 60 / bpm;
    const t0 = ctx.currentTime + 0.05;
    for (let i = 0; i < 4; i++) {
      click(ctx, t0 + i * beatDur, i === 0);
      window.setTimeout(() => {
        if (!cancelledRef.current) setCountBeat(i + 1);
      }, 50 + i * beatDur * 1000);
    }
    startMeter();

    window.setTimeout(() => {
      if (cancelledRef.current) return;
      const rec = new MediaRecorder(stream);
      recorderRef.current = rec;
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        void (async () => {
          try {
            const raw = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
            const ab = await raw.arrayBuffer();
            const buf = await ctx.decodeAudioData(ab);
            const chans: Float32Array[] = [];
            for (let ch = 0; ch < buf.numberOfChannels; ch++) chans.push(buf.getChannelData(ch));
            const wav = encodeWav(chans, buf.sampleRate);
            setRecorded(wav);
            setTakeUrl(URL.createObjectURL(wav));
            setStatus('done');
          } catch {
            setError('Could not convert the recording to WAV.');
            setStatus('idle');
          }
        })();
      };
      rec.start();
      setStatus('recording');
      elapsedRef.current = 0;
      setElapsed(0);
      const started = Date.now();
      const tickElapsed = () => {
        if (cancelledRef.current) return;
        elapsedRef.current = (Date.now() - started) / 1000;
        setElapsed(elapsedRef.current);
        rafRef.current = requestAnimationFrame(tickElapsed);
      };
      rafRef.current = requestAnimationFrame(tickElapsed);
    }, 50 + 4 * beatDur * 1000);
  };

  const stopRecording = () => {
    cancelAnimationFrame(rafRef.current);
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    streamRef.current?.getTracks().forEach((t) => t.stop());
  };

  const useSynthetic = () => {
    void mockSyntheticTake(target).then((blob) => {
      setRecorded(blob);
      setTakeUrl(URL.createObjectURL(blob));
      setStatus('done');
    });
  };

  const targetLen = Math.max(0, target.end - target.start);

  return (
    <section className="mimic-recorder" aria-label="Record your take">
      <div className="mimic-rec-head">
        <h4>Record my take — {target.pitch_name}</h4>
        <span className="muted small">
          Target: {targetLen.toFixed(2)}s · sing the note, then stop
        </span>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="bm-rec-row">
        {status === 'idle' || status === 'done' ? (
          <button type="button" className="primary" onClick={() => void startRecording()}>
            ● Record
          </button>
        ) : (
          <button type="button" onClick={stopRecording}>
            ■ Stop
          </button>
        )}
        {status === 'countin' && (
          <span className="bm-countin">Count-in: {countBeat} / 4 beats @ {bpm} BPM</span>
        )}
        {status === 'recording' && (
          <span className="bm-rec-dot">● Recording… {elapsed.toFixed(1)}s</span>
        )}
        {allowSynthetic && status === 'idle' && (
          <button type="button" onClick={useSynthetic} title="Dev mock only — a synthesized tone at the target pitch, so the score flow works without a microphone.">
            Use synthetic take (dev mock)
          </button>
        )}
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
      <div className="bm-meter" aria-label="Input level">
        <div ref={meterRef} className="bm-meter-fill" />
      </div>
      {status === 'done' && recorded && takeUrl && (
        <div className="bm-rec-row">
          <audio controls src={takeUrl} />
          <button
            type="button"
            className="primary"
            onClick={() => {
              onTake(recorded);
              setRecorded(null);
              setStatus('idle');
            }}
          >
            Use this take
          </button>
          <button
            type="button"
            onClick={() => {
              setRecorded(null);
              setStatus('idle');
            }}
          >
            Re-record
          </button>
        </div>
      )}
    </section>
  );
}
