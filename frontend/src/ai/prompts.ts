// Prompt builders for the AI extras — pure functions, unit-tested.
//
// The honest constraint that shapes these prompts: Gemini NEVER hears the
// song. The only thing it ever receives is the text below, built from the
// song's metadata that this app already computed locally (filename,
// duration, detected key, BPM, stem names). Every prompt says so
// explicitly, so the model describes what it can infer from that metadata
// and does not pretend to have listened.
//
// What was CUT on purpose:
//   - Lyrics transcription: needs the audio bytes sent to Google. The
//     inline-data path caps at ~1 MB and the Files API upload is a second,
//     larger flow — not a minimal honest extra. Not shipped.
//   - Chord / chord-progression analysis: without audio, Gemini would be
//     guessing chords from a key name. The app already detects the key
//     locally (librosa); a guessed progression would be fabrication. Not
//     shipped.

export interface SongMeta {
  filename: string;
  /** seconds, or null when unknown */
  duration: number | null;
  /** detected key, e.g. "A minor", or null when unknown */
  key: string | null;
  /** BPM, or null when unknown */
  bpm: number | null;
  /** stem names present, e.g. ["vocals", "drums", "bass"] */
  stems: string[];
}

function describeMeta(meta: SongMeta): string {
  const lines = [`Song file: ${meta.filename}`];
  lines.push(
    `Duration: ${meta.duration !== null ? `${Math.round(meta.duration)} seconds` : 'unknown'}`,
  );
  lines.push(`Detected key: ${meta.key ?? 'unknown'}`);
  lines.push(`Tempo: ${meta.bpm !== null ? `${meta.bpm} BPM` : 'unknown'}`);
  lines.push(
    `Separated stems: ${meta.stems.length > 0 ? meta.stems.join(', ') : 'none yet'}`,
  );
  return lines.join('\n');
}

const HONEST_PREAMBLE =
  'You have NOT heard this song — no audio was sent to you. ' +
  'Work only from the metadata below, which a local audio tool measured. ' +
  'Say clearly when something is a guess from the metadata rather than a fact.';

/** Song description / analysis: mood, likely genre, instruments. */
export function buildAnalysisPrompt(meta: SongMeta): string {
  return (
    `${HONEST_PREAMBLE}\n\n` +
    `${describeMeta(meta)}\n\n` +
    `Write a short description of this song (3–5 sentences): the mood it ` +
    `likely has, the genre it most plausibly belongs to, and which ` +
    `instruments are probably featured, based on the stems listed. If the ` +
    `metadata is too thin to say something, say so instead of inventing it.`
  );
}

/** Mix suggestions: which stems to feature, balance notes. */
export function buildMixPrompt(meta: SongMeta): string {
  return (
    `${HONEST_PREAMBLE}\n\n` +
    `${describeMeta(meta)}\n\n` +
    `Suggest how to mix this song's stems (a short bullet list, 4–6 items): ` +
    `which stems to feature, which to keep back, and any balance or EQ ` +
    `starting points that fit the detected key and tempo. Keep it practical ` +
    `and tied to the stems listed — do not suggest stems that are not there.`
  );
}
