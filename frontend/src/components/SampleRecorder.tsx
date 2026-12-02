// Microphone recorder: count-in of 4 beats at the current BPM (with
// clicks), live level meter, stop -> WAV (via encodeWav), then Save calls
// onSaveRecording(wavBlob, name) so the App can store it in the library.
import { useEffect, useRef, useState } from 'react';
import { encodeWav } from '../audioEngine';

interface SampleRecorderProps {
  bpm: number;
  onSaveRecording: (blob: Blob, name: string) => void;
}

type Status = 'idle' | 'countin' | 'recording' | 'done';

export default function SampleRecorder({ bpm, onSaveRecording }: SampleRecorderProps) {
  const [name, setName] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [countBeat, setCountBeat] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<Blob | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef(0);
  const chunksRef = useRef<Blob[]>([]);
  const cancelledRef = useRef(false);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      void ctxRef.current?.close();
    };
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
    setSavedMsg(null);
    setRecorded(null);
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
            for (let ch = 0; ch < buf.numberOfChannels; ch++) {
              chans.push(buf.getChannelData(ch));
            }
            setRecorded(encodeWav(chans, buf.sampleRate));
            setStatus('done');
          } catch {
            setError('Could not convert the recording to WAV.');
            setStatus('idle');
          }
        })();
      };
      rec.start();
      setStatus('recording');
    }, 50 + 4 * beatDur * 1000);
  };

  const stopRecording = () => {
    cancelAnimationFrame(rafRef.current);
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    streamRef.current?.getTracks().forEach((t) => t.stop());
  };

  const save = () => {
    if (!recorded) return;
    const finalName = name.trim() || `Recording ${new Date().toLocaleTimeString()}`;
    onSaveRecording(recorded, finalName);
    setSavedMsg(`Saved “${finalName}” to the library.`);
    setRecorded(null);
    setStatus('idle');
    setName('');
  };

  return (
    <section className="bm-section" aria-label="Sample recorder">
      <div className="bm-section-head">
        <h3>Record Your Own Sample</h3>
        <span className="muted small">Mic → WAV, saved to the library as a recording</span>
      </div>
      {error && <p className="error">{error}</p>}
      {savedMsg && <p className="export-note">{savedMsg}</p>}
      <div className="bm-rec-row">
        <label>
          Name
          <input
            type="text"
            value={name}
            placeholder="e.g. My clap"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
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
        {status === 'recording' && <span className="bm-rec-dot">● Recording…</span>}
      </div>
      <div className="bm-meter" aria-label="Input level">
        <div ref={meterRef} className="bm-meter-fill" />
      </div>
      {status === 'done' && recorded && (
        <div className="bm-rec-row">
          <span className="muted small">
            Take ready ({(recorded.size / 1024).toFixed(0)} KB WAV)
          </span>
          <button type="button" className="primary" onClick={save}>
            Save to Library
          </button>
          <button type="button" onClick={() => { setRecorded(null); setStatus('idle'); }}>
            Discard
          </button>
        </div>
      )}
    </section>
  );
}
