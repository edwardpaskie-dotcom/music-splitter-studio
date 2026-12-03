import { useState } from 'react';
import type { LibraryItem } from '../shared/stage2';
import {
  fetchTrackMeta,
  parseSpotifyTrackUrl,
  type SpotifyTrackMeta,
} from './spotify';
import './SpotifyPanel.css';

// Spotify track lookup — metadata only. Paste a track link, see the
// title + album art, play it in Spotify's own embedded player (it streams
// from Spotify; this app downloads nothing), or save a metadata-only
// reference to the library (no audio file).
//
// This panel is NOT behind the AI toggle: it needs no key and sends no
// audio. It makes exactly one request — to Spotify's public oEmbed
// endpoint — and only after the visitor pastes a link and clicks
// "Look up". There is no Spotify Web API login/search flow: oEmbed needs
// no account and covers the paste-a-link case.
export default function SpotifyPanel({
  onSaveReference,
}: {
  /** Called with a metadata-only library item (kind 'spotify', no audio). */
  onSaveReference: (item: LibraryItem) => void;
}) {
  const [input, setInput] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [meta, setMeta] = useState<SpotifyTrackMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  const lookUp = async () => {
    const id = parseSpotifyTrackUrl(input);
    if (!id) {
      setError(
        'That does not look like a Spotify track link. Paste a link like https://open.spotify.com/track/… or a spotify:track:… URI.',
      );
      setMeta(null);
      return;
    }
    setLookingUp(true);
    setError(null);
    setSavedNote(null);
    try {
      setMeta(await fetchTrackMeta(id));
    } catch (e) {
      setMeta(null);
      setError(
        e instanceof Error ? e.message : 'Could not look up that track.',
      );
    } finally {
      setLookingUp(false);
    }
  };

  const saveReference = () => {
    if (!meta) return;
    onSaveReference({
      id: `lib-spotify-${meta.id}`,
      kind: 'spotify',
      name: meta.title,
      folderId: 'songs',
      createdAt: Date.now(),
      spotifyUrl: meta.url,
      duration: null,
    });
    setSavedNote(`Saved “${meta.title}” to the library (Songs) — reference only, no audio stored.`);
  };

  return (
    <section className="spotify-panel" aria-label="Spotify track lookup">
      <h3>Spotify track</h3>
      <p className="muted small">
        Paste a Spotify track link to see it here and play it in Spotify&apos;s embedded player.
        No login, no audio downloaded — the player streams from Spotify. The track title and
        album art come from Spotify&apos;s public oEmbed endpoint; the artist name is not in
        that response, so it is not shown here (the player shows it).
      </p>

      <div className="spotify-row">
        <label>
          <span>Spotify track link</span>
          <input
            type="text"
            data-testid="spotify-link-input"
            value={input}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://open.spotify.com/track/…"
            onChange={(e) => {
              setInput(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void lookUp();
            }}
          />
        </label>
        <button type="button" data-testid="spotify-lookup" onClick={() => void lookUp()} disabled={lookingUp || !input.trim()}>
          {lookingUp ? 'Looking up…' : 'Look up'}
        </button>
      </div>
      {error && (
        <p className="error small" data-testid="spotify-error" role="alert">
          {error}
        </p>
      )}

      {meta && (
        <div className="spotify-result" data-testid="spotify-result">
          <div className="spotify-meta">
            {meta.thumbnailUrl && (
              <img
                src={meta.thumbnailUrl}
                alt={`Album art for ${meta.title}`}
                width={96}
                height={96}
                data-testid="spotify-art"
              />
            )}
            <div>
              <p className="spotify-title" data-testid="spotify-title">
                {meta.title}
              </p>
              <p className="muted small">
                <a href={meta.url} target="_blank" rel="noreferrer" data-testid="spotify-open">
                  Open in Spotify
                </a>
              </p>
              <button type="button" data-testid="spotify-save" onClick={saveReference}>
                Save to library (reference only)
              </button>
            </div>
          </div>
          <iframe
            title={`Spotify player: ${meta.title}`}
            src={meta.embedUrl}
            width="100%"
            height="152"
            frameBorder="0"
            allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
            loading="lazy"
            data-testid="spotify-embed"
          />
        </div>
      )}
      {savedNote && (
        <p className="export-note small" data-testid="spotify-saved" role="status">
          {savedNote}
        </p>
      )}
    </section>
  );
}
