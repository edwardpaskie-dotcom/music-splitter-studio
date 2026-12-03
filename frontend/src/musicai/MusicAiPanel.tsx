import { useCallback, useEffect, useRef, useState } from 'react';
import { fileError } from '../api';
import {
  MUSIC_AI_PRICING_URL,
  MusicAiError,
  createJob,
  downloadResult,
  getApplication,
  listWorkflows,
  prepareUpload,
  uploadToSignedUrl,
  waitForJob,
  type MusicAiWorkflow,
} from './api';
import {
  forgetMusicAiKey,
  loadMusicAiKey,
  loadMusicAiWorkflow,
  saveMusicAiKey,
  saveMusicAiWorkflow,
} from './keyStore';
import {
  APP_STEMS,
  estimateCostUsd,
  formatDuration,
  formatUsd,
  mapResultToStems,
  missingStems,
  pickStemWorkflow,
  type AppStem,
} from './stems';
import './MusicAiPanel.css';

export interface MusicAiSplitResult {
  filename: string;
  duration: number;
  musicAiJobId: string;
  stems: { name: AppStem; blob: Blob }[];
}

interface MusicAiPanelProps {
  /** Called with the downloaded stems once a split succeeds. The parent
   * saves the blobs, builds the job + tracks, and selects it. */
  onJobDone: (result: MusicAiSplitResult) => Promise<void>;
}

type Phase =
  | 'idle'
  | 'measuring'
  | 'uploading'
  | 'creating'
  | 'processing'
  | 'downloading'
  | 'importing'
  | 'done'
  | 'error';

const PHASE_LABEL: Record<Phase, string> = {
  idle: '',
  measuring: 'Reading the file…',
  uploading: 'Uploading to Music AI…',
  creating: 'Starting the split…',
  processing: 'Music AI is separating the stems…',
  downloading: 'Downloading the stems…',
  importing: 'Adding the stems to the timeline…',
  done: 'Done.',
  error: 'Something went wrong.',
};

async function measureDuration(file: File): Promise<number | null> {
  try {
    const ctx = new AudioContext();
    try {
      const buf = await ctx.decodeAudioData(await file.arrayBuffer());
      return buf.duration;
    } finally {
      await ctx.close().catch(() => undefined);
    }
  } catch {
    // Fallback: an <audio> element reads duration from the file header.
    return await new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const audio = new Audio();
      audio.preload = 'metadata';
      audio.onloadedmetadata = () => {
        URL.revokeObjectURL(url);
        resolve(Number.isFinite(audio.duration) ? audio.duration : null);
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      audio.src = url;
    });
  }
}

export default function MusicAiPanel({ onJobDone }: MusicAiPanelProps) {
  const [keyInput, setKeyInput] = useState('');
  const [remember, setRemember] = useState(false);
  const [keyState, setKeyState] = useState<'idle' | 'checking' | 'ok' | 'error'>('idle');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [appName, setAppName] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<MusicAiWorkflow[]>([]);
  const [workflowSlug, setWorkflowSlug] = useState('');
  const [workflowError, setWorkflowError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileErrorText, setFileErrorText] = useState<string | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [isCreditsError, setIsCreditsError] = useState(false);
  const cancelRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const autoConnectRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const connect = useCallback(async (key: string, rememberKey: boolean) => {
    setKeyState('checking');
    setKeyError(null);
    setWorkflowError(null);
    try {
      const app = await getApplication(key);
      setAppName(app.name);
      setKeyState('ok');
      saveMusicAiKey(key, rememberKey);
      const storedSlug = loadMusicAiWorkflow();
      let list: MusicAiWorkflow[] = [];
      try {
        list = await listWorkflows(key);
        setWorkflows(list);
      } catch {
        setWorkflowError(
          'Could not list workflows from Music AI — paste a workflow slug below instead.',
        );
      }
      const chosen =
        storedSlug && (list.length === 0 || list.some((w) => w.slug === storedSlug))
          ? storedSlug
          : pickStemWorkflow(list);
      if (chosen) {
        setWorkflowSlug(chosen);
        saveMusicAiWorkflow(chosen, rememberKey);
      }
    } catch (e) {
      setKeyState('error');
      setAppName(null);
      setKeyError(e instanceof Error ? e.message : 'Could not check that key.');
    }
  }, []);

  // Auto-connect once on mount if a key was stored earlier.
  useEffect(() => {
    if (autoConnectRef.current) return;
    autoConnectRef.current = true;
    const stored = loadMusicAiKey();
    if (stored) {
      setKeyInput(stored.key);
      setRemember(stored.remembered);
      void connect(stored.key, stored.remembered);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConnect = () => {
    const key = keyInput.trim();
    if (!key) {
      setKeyError('Paste your Music AI API key first.');
      setKeyState('error');
      return;
    }
    void connect(key, remember);
  };

  const handleForget = () => {
    forgetMusicAiKey();
    setKeyInput('');
    setRemember(false);
    setKeyState('idle');
    setKeyError(null);
    setAppName(null);
    setWorkflows([]);
    setWorkflowSlug('');
    setWorkflowError(null);
  };

  const handleWorkflowSelect = (slug: string) => {
    setWorkflowSlug(slug);
    saveMusicAiWorkflow(slug, remember);
  };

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
    setPhase('measuring');
    setStatusText(PHASE_LABEL.measuring);
    const d = await measureDuration(f);
    setDuration(d);
    setPhase('idle');
    setStatusText(null);
  };

  const handleCancel = () => {
    cancelRef.current = true;
    abortRef.current?.abort();
    setPhase('idle');
    setStatusText('Split cancelled.');
    setErrorText(null);
  };

  const fail = (e: unknown) => {
    if (e instanceof DOMException && e.name === 'AbortError') {
      setPhase('idle');
      setStatusText('Split cancelled.');
      return;
    }
    const msg = e instanceof Error ? e.message : 'The split failed.';
    setErrorText(msg);
    setIsCreditsError(e instanceof MusicAiError && e.kind === 'credits');
    setPhase('error');
    setStatusText(null);
  };

  const runSplit = async () => {
    const key = keyInput.trim();
    if (!key || !workflowSlug || !file) return;
    cancelRef.current = false;
    setErrorText(null);
    setIsCreditsError(false);
    const abort = new AbortController();
    abortRef.current = abort;
    try {
      setPhase('uploading');
      setStatusText(PHASE_LABEL.uploading);
      const { uploadUrl, downloadUrl } = await prepareUpload(key);
      await uploadToSignedUrl(uploadUrl, file, abort.signal);

      setPhase('creating');
      setStatusText(PHASE_LABEL.creating);
      const jobId = await createJob(key, workflowSlug, downloadUrl, `MSS — ${file.name}`);

      setPhase('processing');
      const job = await waitForJob(key, jobId, {
        onTick: (j) => {
          if (cancelRef.current) return;
          setStatusText(
            j.status === 'QUEUED'
              ? 'Music AI is separating the stems… (queued)'
              : 'Music AI is separating the stems… (processing)',
          );
        },
        shouldStop: () => cancelRef.current,
      });

      const mapped = mapResultToStems(job.result);
      const missing = missingStems(job.result);
      if (mapped.length === 0) {
        throw new Error(
          'Music AI finished but returned no stems this app can use. The workflow may not be a stem-separation one.',
        );
      }
      if (missing.length > 0) {
        throw new Error(
          `Music AI finished but did not return these stems: ${missing.join(', ')}. Try a different stem-separation workflow.`,
        );
      }

      setPhase('downloading');
      setStatusText(PHASE_LABEL.downloading);
      const stems: { name: AppStem; blob: Blob }[] = [];
      for (const s of mapped) {
        if (cancelRef.current) throw new DOMException('Aborted', 'AbortError');
        const blob = await downloadResult(s.url, abort.signal);
        stems.push({ name: s.name, blob });
      }

      setPhase('importing');
      setStatusText(PHASE_LABEL.importing);
      await onJobDone({
        filename: file.name,
        duration: duration ?? 0,
        musicAiJobId: jobId,
        stems,
      });
      setPhase('done');
      setStatusText(`Done — ${stems.length} stems from Music AI are in the timeline.`);
    } catch (e) {
      fail(e);
    } finally {
      abortRef.current = null;
    }
  };

  const busy = phase !== 'idle' && phase !== 'done' && phase !== 'error';
  const canSplit = keyState === 'ok' && workflowSlug.trim().length > 0 && file !== null && !busy;
  const cost = duration !== null ? estimateCostUsd(duration) : null;

  return (
    <section className="musicai-panel" aria-label="Split with Music AI">
      <h3>Split with Music AI (your key)</h3>
      <p className="muted small">
        Uses your own Music AI (Moises) API key — the fast, best-quality split. Your key stays in
        this browser only, is never saved in the project, and is sent only to Music AI. Splits run
        on your credits: about $0.42 per minute of song (6 stems × $0.07/min). When credits run
        out, splitting stops and works again automatically once you top up — nothing to rebuild.
      </p>

      <div className="musicai-row">
        <label>
          <span>Music AI API key</span>
          <input
            type="password"
            data-testid="musicai-key-input"
            value={keyInput}
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste your key from the Music AI dashboard"
            onChange={(e) => {
              setKeyInput(e.target.value);
              if (keyState !== 'idle') setKeyState('idle');
            }}
          />
        </label>
        <label className="musicai-remember">
          <input
            type="checkbox"
            data-testid="musicai-remember"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          Remember on this device
        </label>
        <button type="button" data-testid="musicai-connect" onClick={handleConnect} disabled={busy}>
          {keyState === 'checking' ? 'Checking…' : 'Connect'}
        </button>
        {(keyState === 'ok' || keyInput) && (
          <button type="button" data-testid="musicai-forget" onClick={handleForget} disabled={busy}>
            Forget key
          </button>
        )}
      </div>
      {keyState === 'ok' && appName && (
        <p className="export-note small" data-testid="musicai-connected" role="status">
          Connected as “{appName}”.
        </p>
      )}
      {keyState === 'error' && keyError && (
        <p className="error small" data-testid="musicai-key-error" role="alert">
          {keyError}
        </p>
      )}
      <p className="muted small">
        Get a key in the Music AI dashboard (Pay as you go is $0 to start, then usage-based).
        Music AI has no balance endpoint, so this app cannot show your remaining credit — it shows
        the estimated cost before each split instead.
      </p>

      {keyState === 'ok' && (
        <>
          <div className="musicai-row">
            <label>
              <span>Stem-separation workflow</span>
              {workflows.length > 0 ? (
                <select
                  data-testid="musicai-workflow-select"
                  value={workflowSlug}
                  onChange={(e) => handleWorkflowSelect(e.target.value)}
                >
                  <option value="">— pick a workflow —</option>
                  {workflows.map((w) => (
                    <option key={w.id} value={w.slug}>
                      {w.name} ({w.slug})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  data-testid="musicai-workflow-input"
                  value={workflowSlug}
                  placeholder="e.g. music-ai/musical-stems"
                  spellCheck={false}
                  onChange={(e) => handleWorkflowSelect(e.target.value)}
                />
              )}
            </label>
          </div>
          {workflowError && (
            <p className="error small" role="alert">
              {workflowError}
            </p>
          )}
          <p className="muted small">
            The list comes from your own Music AI account. If the slug above is wrong, change it —
            it must be a stem-separation workflow. Music AI also returns keys, strings and wind
            stems; this version imports the same 6 stems as the built-in splitter (vocals, drums,
            bass, guitar, piano, other).
          </p>
        </>
      )}

      <div className="musicai-row">
        <label>
          <span>Song file</span>
          <input
            ref={fileInputRef}
            type="file"
            data-testid="musicai-file-input"
            accept=".mp3,.wav,.flac,.m4a,audio/*"
            onChange={(e) => {
              void handleFile(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
        {file && (
          <span className="muted small" data-testid="musicai-file-info">
            {file.name}
            {duration !== null ? ` · ${formatDuration(duration)}` : ''}
            {cost !== null ? ` · about ${formatUsd(cost)}` : ''}
          </span>
        )}
      </div>
      {fileErrorText && (
        <p className="error small" role="alert">
          {fileErrorText}
        </p>
      )}

      <div className="musicai-row">
        <button
          type="button"
          className="primary"
          data-testid="musicai-split"
          onClick={() => void runSplit()}
          disabled={!canSplit}
        >
          Split with Music AI
        </button>
        {busy && (
          <button type="button" data-testid="musicai-cancel" onClick={handleCancel}>
            Cancel
          </button>
        )}
      </div>

      {statusText && (
        <p className="muted" data-testid="musicai-status" role="status">
          {statusText}
        </p>
      )}
      {phase === 'error' && errorText && (
        <p className="error" data-testid="musicai-error" role="alert">
          {errorText}
          {isCreditsError && (
            <>
              {' '}
              <a href={MUSIC_AI_PRICING_URL} target="_blank" rel="noreferrer">
                Top up at music.ai/pricing
              </a>{' '}
              and retry with the same key.
            </>
          )}
        </p>
      )}
      {phase === 'done' && (
        <p className="export-note" role="status">
          Done — the Music AI stems are in the timeline and saved to the library (Stems).
        </p>
      )}
      <p className="muted small">
        Stems used: {APP_STEMS.join(', ')}. The split runs on Music AI&apos;s servers; this
        browser only uploads your song and downloads the stems back.
      </p>
    </section>
  );
}
