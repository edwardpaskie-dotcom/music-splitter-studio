import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fileError } from '../api';
import {
  collectCapabilityEnv,
  detectCapability,
  type Capability,
} from './capability';
import { ENGINE_FLAGS, MDX_MODEL_URL_OVERRIDE, type BrowserSplitEngine } from './constants';
import { decodeToStereo44100, encodeWavStereo, formatClock } from './wav';
import { formatDuration } from '../musicai/stems';
import './BrowserSplitPanel.css';

export interface BrowserSplitStem {
  name: string;
  blob: Blob;
  /** Per-stem model tag, e.g. 'browser-mdx', 'browser-bs-roformer'. */
  model: string;
}

export interface BrowserSplitResult {
  filename: string;
  duration: number;
  browserJobId: string;
  stems: BrowserSplitStem[];
}

interface BrowserSplitPanelProps {
  /** Called with the produced stems once a split succeeds. The parent
   * saves the blobs, builds the job + tracks, and selects it — the same
   * path the Music AI panel uses. */
  onJobDone: (result: BrowserSplitResult) => Promise<void>;
}

type Phase = 'idle' | 'decoding' | 'running' | 'encoding' | 'done' | 'error';

export default function BrowserSplitPanel({ onJobDone }: BrowserSplitPanelProps) {
  // Capability is environment state, not an effect: compute it once as
  // the initial state (avoids a setState-in-effect warning).
  const [capability] = useState<Capability>(() =>
    detectCapability(collectCapabilityEnv()),
  );
  const [file, setFile] = useState<File | null>(null);
  const [fileErrorText, setFileErrorText] = useState<string | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [vocalsEngine, setVocalsEngine] = useState<BrowserSplitEngine>('mdx');
  const [alsoBs, setAlsoBs] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [fraction, setFraction] = useState(0);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const workerRef = useRef<Worker | null>(null);
  const cancelledRef = useRef(false);
  /** Rejects the in-flight runEngine promise (used by Cancel). */
  const cancelRunRef = useRef<(() => void) | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  const blocked = capability.verdict === 'blocked';
  const busy = phase === 'decoding' || phase === 'running' || phase === 'encoding';
  const canSplit = !blocked && file !== null && !busy;

  const startTimer = useCallback(() => {
    const t0 = Date.now();
    setElapsed(0);
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - t0) / 1000));
    }, 1000);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const handleFile = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    const err = fileError(f);
    if (err) {
      setFileErrorText(err);
      setFile(null);
      setDuration(null);
      return;
    }
    setFileErrorText(null);
    setFile(f);
    setDuration(null);
    setPhase('decoding');
    setStatusText('Reading the file…');
    try {
      const decoded = await decodeToStereo44100(f);
      setDuration(decoded.duration);
    } catch {
      // Duration is nice-to-have; the worker path decodes again anyway.
      setDuration(null);
    }
    setPhase('idle');
    setStatusText(null);
  };

  /** Run one engine in a fresh worker; resolves with its stems. */
  const runEngine = useCallback(
    (engine: BrowserSplitEngine, left: Float32Array, right: Float32Array, cap: Capability) => {
      return new Promise<{ name: string; left: Float32Array; right: Float32Array }[]>(
        (resolve, reject) => {
          const worker = new Worker(new URL('./splitWorker.ts', import.meta.url), {
            type: 'module',
          });
          workerRef.current = worker;
          const onError = (e: ErrorEvent) => {
            worker.terminate();
            cancelRunRef.current = null;
            reject(new Error(`Browser split worker failed: ${e.message}`));
          };
          cancelRunRef.current = () => {
            worker.removeEventListener('error', onError);
            worker.terminate();
            if (workerRef.current === worker) workerRef.current = null;
            cancelRunRef.current = null;
            reject(new DOMException('Split cancelled', 'AbortError'));
          };
          worker.addEventListener('error', onError);
          worker.onmessage = (e: MessageEvent) => {
            const msg = e.data as
              | { type: 'progress'; stage: string; fraction: number; detail: string }
              | { type: 'done'; stems: { name: string; left: Float32Array; right: Float32Array }[] }
              | { type: 'error'; message: string };
            if (msg.type === 'progress') {
              setFraction(msg.fraction);
              setStatusText(msg.detail);
            } else if (msg.type === 'done') {
              worker.removeEventListener('error', onError);
              worker.terminate();
              if (workerRef.current === worker) workerRef.current = null;
              cancelRunRef.current = null;
              resolve(msg.stems);
            } else if (msg.type === 'error') {
              worker.removeEventListener('error', onError);
              worker.terminate();
              if (workerRef.current === worker) workerRef.current = null;
              cancelRunRef.current = null;
              reject(new Error(msg.message));
            }
          };
          worker.postMessage(
            {
              type: 'split',
              engine,
              left,
              right,
              modelUrl:
                engine === 'mdx' && MDX_MODEL_URL_OVERRIDE ? MDX_MODEL_URL_OVERRIDE : undefined,
              wasmThreads: cap.wasmThreads,
              useWebGpu: cap.webGpuLikely,
            },
            [left.buffer, right.buffer],
          );
        },
      );
    },
    [],
  );

  const handleCancel = () => {
    cancelledRef.current = true;
    // Reject the in-flight engine promise (terminates its worker); the
    // runSplit catch below turns the AbortError into the idle state.
    cancelRunRef.current?.();
    workerRef.current?.terminate();
    workerRef.current = null;
    stopTimer();
    setPhase('idle');
    setFraction(0);
    setStatusText('Split cancelled.');
    setErrorText(null);
  };

  const runSplit = async () => {
    if (!file) return;
    cancelledRef.current = false;
    setErrorText(null);
    setPhase('decoding');
    setFraction(0);
    setStatusText('Reading the file…');
    startTimer();
    try {
      const { left, right, duration: dur } = await decodeToStereo44100(file);
      setDuration(dur);
      if (cancelledRef.current) return;
      setPhase('running');
      // Vocals first (MDX, or MelBand when chosen), then optionally
      // drums/bass/other from BS-RoFormer as a second worker pass over
      // the same decoded audio.
      const allStems: { name: string; left: Float32Array; right: Float32Array }[] = [];
      const vocals = await runEngine(
        vocalsEngine,
        left.slice(),
        right.slice(),
        capability,
      );
      allStems.push(...vocals);
      if (cancelledRef.current) return;
      if (alsoBs) {
        setStatusText('Vocals done — now separating drums / bass / other…');
        const rest = await runEngine('bsroformer', left, right, capability);
        allStems.push(...rest);
      }
      if (cancelledRef.current) return;
      setPhase('encoding');
      setStatusText('Adding the stems to the timeline…');
      const stems: BrowserSplitStem[] = allStems.map((s) => ({
        name: s.name,
        blob: encodeWavStereo(s.left, s.right, 44100),
        model:
          s.name === 'vocals'
            ? vocalsEngine === 'melband'
              ? 'browser-melband'
              : 'browser-mdx'
            : 'browser-bs-roformer',
      }));
      const browserJobId = `browser-${Date.now().toString(36)}`;
      await onJobDone({ filename: file.name, duration: dur, browserJobId, stems });
      stopTimer();
      setPhase('done');
      setFraction(1);
      setStatusText(
        `Done — ${stems.length} stem${stems.length === 1 ? '' : 's'} from the browser split are in the timeline.`,
      );
    } catch (e) {
      stopTimer();
      if (e instanceof DOMException && e.name === 'AbortError') {
        setPhase('idle');
        setStatusText('Split cancelled.');
        return;
      }
      setPhase('error');
      setStatusText(null);
      setErrorText(e instanceof Error ? e.message : 'The browser split failed.');
    }
  };

  const engineOptions = useMemo(() => {
    const opts: { value: BrowserSplitEngine; label: string; note: string }[] = [
      {
        value: 'mdx',
        label: 'Vocals — MDX (Kim_Vocal_2)',
        note: 'Proven in-browser. Slow: ~30–35 min for a 3-minute song on a weak laptop.',
      },
    ];
    if (ENGINE_FLAGS.melband) {
      opts.push({
        value: 'melband',
        label: 'Vocals — MelBand RoFormer student (better quality)',
        note: 'Needs WebGPU. 213 MB download on first use.',
      });
    }
    return opts;
  }, []);

  return (
    <section className="browsersplit-panel" aria-label="Split in browser">
      <h3>Split in browser (free, slow)</h3>
      <p className="muted small">
        Separates the song on this device with free open-source models — nothing is uploaded
        anywhere and no key or payment is needed. It is slow: vocals take roughly 30–60 minutes
        for a 3-minute song on a laptop. Guitar and piano have no in-browser model: this split
        returns vocals{ENGINE_FLAGS.bsroformer ? ' (and, optionally, drums / bass / other)' : ''} only.
        For guitar and piano, use the server split above or the Music AI key split below.
      </p>

      <p
        className={blocked ? 'error small' : 'muted small'}
        data-testid="browsersplit-capability"
        role="status"
      >
        {capability.message}
      </p>

      <div className="musicai-row">
        <label>
          <span>Song file</span>
          <input
            type="file"
            data-testid="browsersplit-file-input"
            accept=".mp3,.wav,.flac,.m4a,audio/*"
            disabled={busy}
            onChange={(e) => {
              void handleFile(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
        {file && (
          <span className="muted small" data-testid="browsersplit-file-info">
            {file.name}
            {duration !== null ? ` · ${formatDuration(duration)}` : ''}
          </span>
        )}
      </div>
      {fileErrorText && (
        <p className="error small" role="alert">
          {fileErrorText}
        </p>
      )}

      <div className="musicai-row">
        <label>
          <span>Vocals model</span>
          <select
            data-testid="browsersplit-engine"
            value={vocalsEngine}
            disabled={busy}
            onChange={(e) => setVocalsEngine(e.target.value as BrowserSplitEngine)}
          >
            {engineOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <span className="muted small">
          {engineOptions.find((o) => o.value === vocalsEngine)?.note}
        </span>
      </div>

      {ENGINE_FLAGS.bsroformer && (
        <div className="musicai-row">
          <label className="musicai-remember">
            <input
              type="checkbox"
              data-testid="browsersplit-also-bs"
              checked={alsoBs}
              disabled={busy}
              onChange={(e) => setAlsoBs(e.target.checked)}
            />
            Also separate drums / bass / other (BS-RoFormer, second pass)
          </label>
        </div>
      )}

      <div className="musicai-row">
        <button
          type="button"
          className="primary"
          data-testid="browsersplit-split"
          onClick={() => void runSplit()}
          disabled={!canSplit}
        >
          Split in browser
        </button>
        {busy && (
          <button type="button" data-testid="browsersplit-cancel" onClick={handleCancel}>
            Cancel
          </button>
        )}
        {busy && <span className="muted small">Elapsed {formatClock(elapsed)}</span>}
      </div>

      {busy && (
        <div
          className="browsersplit-progress"
          data-testid="browsersplit-progress"
          role="progressbar"
          aria-valuenow={Math.round(fraction * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="browsersplit-progress-bar"
            style={{ width: `${Math.round(fraction * 100)}%` }}
          />
        </div>
      )}

      {statusText && (
        <p className="muted" data-testid="browsersplit-status" role="status">
          {statusText}
        </p>
      )}
      {phase === 'error' && errorText && (
        <p className="error" data-testid="browsersplit-error" role="alert">
          {errorText}
        </p>
      )}
      {phase === 'done' && (
        <p className="export-note" role="status">
          Done — the browser-split stems are in the timeline and saved to the library (Stems).
          Guitar and piano were not separated: no in-browser model exists for them.
        </p>
      )}
      <p className="muted small">
        First visit downloads the 66 MB vocals model from Hugging Face (cached afterwards). The
        model&apos;s checksum is verified before it runs. No audio ever leaves this device.
      </p>
    </section>
  );
}
