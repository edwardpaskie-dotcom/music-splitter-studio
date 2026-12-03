// WAV encode/decode helpers for browser-split stems (pure, unit-tested).
// The worker returns Float32 stereo; the panel encodes to a 16-bit PCM
// WAV Blob, exactly the format the timeline/library path already accepts
// (same as server stems and Music AI downloads).

/** Encode stereo Float32 (-1..1) as a 16-bit PCM WAV Blob (44.1 kHz). */
export function encodeWavStereo(
  left: Float32Array,
  right: Float32Array,
  sampleRate = 44100,
): Blob {
  const n = Math.min(left.length, right.length);
  const bytesPerSample = 2;
  const blockAlign = 2 * bytesPerSample;
  const dataSize = n * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(44 + i * 4, Math.round(l * 32767), true);
    view.setInt16(44 + i * 4 + 2, Math.round(r * 32767), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/** Decode a WAV Blob's PCM data to Float32 stereo via AudioContext.
 * (Used by the panel to resample/decode the uploaded song to 44.1 kHz
 * stereo before handing it to the worker.) */
export async function decodeToStereo44100(
  file: File | Blob,
): Promise<{ left: Float32Array; right: Float32Array; duration: number }> {
  const ctx = new AudioContext({ sampleRate: 44100 });
  try {
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const left = new Float32Array(buf.getChannelData(0));
    const right = buf.numberOfChannels > 1 ? new Float32Array(buf.getChannelData(1)) : left.slice();
    return { left, right, duration: buf.duration };
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

/** Format seconds as m:ss for the progress UI. */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Estimated remaining time from measured per-chunk seconds and chunks
 * left. Returns null when nothing has been measured yet.
 */
export function estimateRemainingSeconds(
  secondsPerChunk: number | null,
  chunksLeft: number,
): number | null {
  if (secondsPerChunk === null || chunksLeft <= 0) return null;
  return secondsPerChunk * chunksLeft;
}
