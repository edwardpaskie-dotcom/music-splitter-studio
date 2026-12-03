import { useCallback, useEffect, useRef, useState } from 'react';
import type { Job } from '../api';
import { GEMINI_API_KEY_URL, GeminiError, generateText, validateKey } from './gemini';
import { forgetGeminiKey, loadGeminiKey, saveGeminiKey } from './keyStore';
import { buildAnalysisPrompt, buildMixPrompt, type SongMeta } from './prompts';
import './AiExtrasPanel.css';

// AI extras panel — rendered ONLY while the AI toggle is ON (App.tsx
// mounts this component conditionally). Nothing in this panel can run
// while the toggle is off, because the component does not exist then:
// no key is read, no fetch is made, nothing is sent anywhere.
//
// The extras are TEXT ONLY. Gemini receives the selected song's metadata
// (filename, duration, detected key, BPM, stem names) — never audio.
// See prompts.ts for what was deliberately not built (lyrics
// transcription needs audio bytes; chord analysis without audio would be
// guessing).
export default function AiExtrasPanel({ job }: { job: Job | null }) {
  const [keyInput, setKeyInput] = useState('');
  const [remember, setRemember] = useState(false);
  const [keyState, setKeyState] = useState<'idle' | 'checking' | 'ok' | 'error'>('idle');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [modelName, setModelName] = useState<string | null>(null);
  const [running, setRunning] = useState<'analysis' | 'mix' | null>(null);
  const [analysis, setAnalysis] = useState<string | null>(null);
  const [mixNotes, setMixNotes] = useState<string | null>(null);
  const [extraError, setExtraError] = useState<string | null>(null);
  const autoConnectRef = useRef(false);

  const connect = useCallback(async (key: string, rememberKey: boolean) => {
    setKeyState('checking');
    setKeyError(null);
    try {
      const info = await validateKey(key);
      setModelName(info.displayName);
      setKeyState('ok');
      saveGeminiKey(key, rememberKey);
    } catch (e) {
      setKeyState('error');
      setModelName(null);
      setKeyError(e instanceof Error ? e.message : 'Could not check that key.');
    }
  }, []);

  // Auto-connect once on mount if a key was stored earlier.
  useEffect(() => {
    if (autoConnectRef.current) return;
    autoConnectRef.current = true;
    const stored = loadGeminiKey();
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
      setKeyError('Paste your Gemini API key first.');
      setKeyState('error');
      return;
    }
    void connect(key, remember);
  };

  const handleForget = () => {
    forgetGeminiKey();
    setKeyInput('');
    setRemember(false);
    setKeyState('idle');
    setKeyError(null);
    setModelName(null);
  };

  const songMeta: SongMeta | null = job
    ? {
        filename: job.filename,
        duration: job.duration,
        key: job.key,
        bpm: job.bpm,
        stems: job.stems.map((s) => s.name),
      }
    : null;

  const runExtra = async (which: 'analysis' | 'mix') => {
    const key = keyInput.trim();
    if (!key || !songMeta) return;
    setRunning(which);
    setExtraError(null);
    try {
      const prompt =
        which === 'analysis' ? buildAnalysisPrompt(songMeta) : buildMixPrompt(songMeta);
      const text = await generateText(key, prompt);
      if (which === 'analysis') setAnalysis(text);
      else setMixNotes(text);
    } catch (e) {
      setExtraError(
        e instanceof Error
          ? e.message
          : 'Gemini could not answer. Try again.',
      );
      if (e instanceof GeminiError && e.kind === 'invalid-key') {
        setKeyState('error');
        setKeyError(e.message);
      }
    } finally {
      setRunning(null);
    }
  };

  const busy = running !== null;
  const canRun = keyState === 'ok' && songMeta !== null && !busy;

  return (
    <section className="ai-panel" aria-label="AI extras">
      <h3>AI extras (Gemini — your key)</h3>
      <p className="muted small">
        Uses your own Gemini API key (Google AI Studio, free tier). Your key stays in this
        browser only, is never saved in the project, and is sent only to Google&apos;s Gemini
        API. Gemini only ever receives the song&apos;s metadata — filename, duration, detected
        key, BPM, stem names. <strong>No audio is ever sent.</strong> Gemini has not heard
        the song; its answers say when they are guesses from that metadata.
      </p>

      <div className="ai-row">
        <label>
          <span>Gemini API key</span>
          <input
            type="password"
            data-testid="gemini-key-input"
            value={keyInput}
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste your key from Google AI Studio"
            onChange={(e) => {
              setKeyInput(e.target.value);
              if (keyState !== 'idle') setKeyState('idle');
            }}
          />
        </label>
        <label className="ai-remember">
          <input
            type="checkbox"
            data-testid="gemini-remember"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          Remember on this device
        </label>
        <button type="button" data-testid="gemini-connect" onClick={handleConnect} disabled={keyState === 'checking'}>
          {keyState === 'checking' ? 'Checking…' : 'Connect'}
        </button>
        {(keyState === 'ok' || keyInput) && (
          <button type="button" data-testid="gemini-forget" onClick={handleForget} disabled={busy}>
            Forget key
          </button>
        )}
      </div>
      {keyState === 'ok' && modelName && (
        <p className="export-note small" data-testid="gemini-connected" role="status">
          Connected — {modelName}.
        </p>
      )}
      {keyState === 'error' && keyError && (
        <p className="error small" data-testid="gemini-key-error" role="alert">
          {keyError}
        </p>
      )}
      <p className="muted small">
        Get a key at{' '}
        <a href={GEMINI_API_KEY_URL} target="_blank" rel="noreferrer">
          Google AI Studio
        </a>{' '}
        (free tier; the key is yours and its use is billed to your Google account).
      </p>

      {!songMeta && (
        <p className="muted small" data-testid="ai-no-song">
          Upload and split a song first — the extras describe the selected song.
        </p>
      )}
      {songMeta && (
        <p className="muted small" data-testid="ai-song-meta">
          Song: {songMeta.filename}
          {songMeta.duration !== null ? ` · ${Math.round(songMeta.duration)}s` : ''}
          {songMeta.key ? ` · key ${songMeta.key}` : ''}
          {songMeta.bpm !== null ? ` · ${songMeta.bpm} BPM` : ''}
          {songMeta.stems.length ? ` · stems: ${songMeta.stems.join(', ')}` : ''}
        </p>
      )}

      <div className="ai-row">
        <button
          type="button"
          className="primary"
          data-testid="ai-describe"
          onClick={() => void runExtra('analysis')}
          disabled={!canRun}
        >
          {running === 'analysis' ? 'Asking Gemini…' : 'Describe this song'}
        </button>
        <button
          type="button"
          data-testid="ai-mix"
          onClick={() => void runExtra('mix')}
          disabled={!canRun}
        >
          {running === 'mix' ? 'Asking Gemini…' : 'Mix suggestions'}
        </button>
      </div>
      {extraError && (
        <p className="error small" data-testid="ai-error" role="alert">
          {extraError}
        </p>
      )}
      {analysis && (
        <div className="ai-result" data-testid="ai-analysis-result">
          <h4>Song description</h4>
          <p>{analysis}</p>
        </div>
      )}
      {mixNotes && (
        <div className="ai-result" data-testid="ai-mix-result">
          <h4>Mix suggestions</h4>
          <p>{mixNotes}</p>
        </div>
      )}
      <p className="muted small">
        Not built on purpose: lyrics transcription (it would need the audio sent to Google) and
        chord analysis (without audio, Gemini would be guessing chords from a key name).
      </p>
    </section>
  );
}
