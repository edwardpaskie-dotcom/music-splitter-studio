// Spotify track lookup — metadata only, no audio, no login.
//
// A pasted Spotify track link is resolved through Spotify's public oEmbed
// endpoint, which needs NO auth and NO login:
//   GET https://open.spotify.com/oembed?url=<track url>
// Verified live Dec 3, 2026: it returns 200 with
// `Access-Control-Allow-Origin: *`, so a browser fetch works directly.
// The response carries the track title, album art (`thumbnail_url`) and
// the embed player URL (`iframe_url`). It does NOT include the artist
// name — the UI shows the title and art only, and the embedded player
// itself shows the artist.
//
// The embed player streams from Spotify in the user's browser; this app
// downloads nothing from Spotify. There is NO Spotify Web API
// search/login flow here — oEmbed covers the "paste a link, see the track"
// case with no account, no token and no extra scope, so a login flow
// would add risk and surface for nothing. If track search is ever wanted,
// that is the point to revisit it.
//
// "Save to library" stores a metadata-only reference item (kind
// 'spotify', no audio blob, no URL to play) — see App.tsx / stage2.ts.

export const SPOTIFY_OEMBED_BASE = 'https://open.spotify.com/oembed';

export type SpotifyErrorKind = 'invalid-url' | 'not-found' | 'network' | 'api';

export class SpotifyError extends Error {
  kind: SpotifyErrorKind;
  status: number | null;
  constructor(kind: SpotifyErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = 'SpotifyError';
    this.kind = kind;
    this.status = status;
  }
}

export interface SpotifyTrackMeta {
  /** Spotify track id (22 base-62 chars) */
  id: string;
  /** Canonical track URL */
  url: string;
  /** Track title (oEmbed does not return the artist — see header) */
  title: string;
  /** Album art URL, or null when oEmbed returns none */
  thumbnailUrl: string | null;
  /** Player iframe URL from oEmbed (falls back to the embed URL built from the id) */
  embedUrl: string;
}

const TRACK_ID_RE = /^[0-9A-Za-z]{22}$/;

/** Extract the track id from the ways a user pastes a Spotify track link. */
export function parseSpotifyTrackUrl(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  // spotify:track:<id>
  const uri = /^spotify:track:([0-9A-Za-z]{22})$/.exec(s);
  if (uri && TRACK_ID_RE.test(uri[1])) return uri[1];
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (url.hostname !== 'open.spotify.com' && url.hostname !== 'play.spotify.com') {
    return null;
  }
  const m = /^\/track\/([0-9A-Za-z]{22})(?:\/.*)?$/.exec(url.pathname);
  if (m && TRACK_ID_RE.test(m[1])) return m[1];
  // Embed URLs: /embed/track/<id>
  const e = /^\/embed\/track\/([0-9A-Za-z]{22})(?:\/.*)?$/.exec(url.pathname);
  if (e && TRACK_ID_RE.test(e[1])) return e[1];
  return null;
}

export function trackUrlFor(id: string): string {
  return `https://open.spotify.com/track/${id}`;
}

export function embedUrlFor(id: string): string {
  return `https://open.spotify.com/embed/track/${id}`;
}

type FetchFn = typeof fetch;

/** Fetch track metadata from Spotify's public oEmbed endpoint (no auth). */
export async function fetchTrackMeta(
  id: string,
  fetchImpl: FetchFn = fetch,
): Promise<SpotifyTrackMeta> {
  const trackUrl = trackUrlFor(id);
  let res: Response;
  try {
    res = await fetchImpl(
      `${SPOTIFY_OEMBED_BASE}?url=${encodeURIComponent(trackUrl)}`,
    );
  } catch {
    throw new SpotifyError(
      'network',
      'Could not reach Spotify — check your connection and try again.',
    );
  }
  if (res.status === 404) {
    throw new SpotifyError(
      'not-found',
      'Spotify does not know that track link (404). Check the link and try again.',
      404,
    );
  }
  if (!res.ok) {
    throw new SpotifyError(
      'api',
      `Spotify returned an unexpected error (${res.status}).`,
      res.status,
    );
  }
  const data = (await res.json()) as {
    title?: unknown;
    thumbnail_url?: unknown;
    iframe_url?: unknown;
  };
  const title = typeof data.title === 'string' && data.title.trim() ? data.title : 'Unknown track';
  const thumbnailUrl =
    typeof data.thumbnail_url === 'string' && data.thumbnail_url ? data.thumbnail_url : null;
  const embedUrl =
    typeof data.iframe_url === 'string' && data.iframe_url
      ? data.iframe_url
      : embedUrlFor(id);
  return { id, url: trackUrl, title, thumbnailUrl, embedUrl };
}
