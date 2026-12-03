// Host-side STFT / iSTFT, ported from the Dec 3 spike
// (spike-browser/src/mdx-test.mjs) and generalized to any n_fft/hop.
//
// Conventions match torch.stft/torch.istft with center=True,
// normalized=False, periodic Hann window:
//  - STFT reflect-pads by n_fft/2 on both sides before framing.
//  - iSTFT applies the window again and normalizes by the squared-window
//    envelope, then the caller trims the center padding.
// The spike validated this exact code against torch: STFT vs torch STFT
// corr 1.0 (SNR 82.7 dB), STFT->iSTFT round trip corr 1.0 (SNR 77.8 dB).
import type { RealFft } from './fft';

export function hannPeriodic(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

export function hannSymmetric(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

export function reflectPad(x: Float32Array, pad: number): Float32Array {
  const n = x.length;
  const out = new Float32Array(n + 2 * pad);
  out.set(x, pad);
  for (let i = 0; i < pad; i++) {
    out[pad - 1 - i] = x[i + 1];
    out[pad + n + i] = x[n - 2 - i];
  }
  return out;
}

export interface StftResult {
  /** Interleaved [re,im] per bin, frame-major: index (frame*nbins + bin)*2. */
  data: Float32Array;
  frames: number;
  nbins: number;
}

/**
 * STFT of one channel. `x` is the raw (unpadded) signal; the function
 * reflect-pads by nFft/2 each side (torch center=True).
 */
export function stftChannel(
  x: Float32Array,
  fft: RealFft,
  window: Float32Array,
  nFft: number,
  hop: number,
): StftResult {
  const pad = nFft >> 1;
  const padded = reflectPad(x, pad);
  const frames = 1 + Math.floor((padded.length - nFft) / hop);
  const nbins = nFft / 2 + 1;
  const out = new Float32Array(nbins * 2 * frames);
  const buf = new Float32Array(nFft);
  for (let f = 0; f < frames; f++) {
    const s = f * hop;
    for (let i = 0; i < nFft; i++) buf[i] = padded[s + i] * window[i];
    out.set(fft.forward(buf), f * nbins * 2);
  }
  return { data: out, frames, nbins };
}

/**
 * iSTFT of one channel. `re`/`im` are [dimF, frames] (bin-major,
 * index bin*frames + frame); bins above dimF are treated as zero.
 * Returns the untrimmed signal of length (frames-1)*hop + nFft; the
 * caller trims the nFft/2 center padding on each side.
 */
export function istftChannel(
  re: Float32Array,
  im: Float32Array,
  fft: RealFft,
  window: Float32Array,
  nFft: number,
  hop: number,
  frames: number,
  dimF: number,
): Float32Array {
  const nbins = nFft / 2 + 1;
  const outLen = (frames - 1) * hop + nFft;
  const out = new Float32Array(outLen);
  const env = new Float32Array(outLen);
  const buf = new Float32Array(nbins * 2);
  for (let f = 0; f < frames; f++) {
    buf.fill(0);
    for (let b = 0; b < dimF; b++) {
      buf[b * 2] = re[b * frames + f];
      buf[b * 2 + 1] = im[b * frames + f];
    }
    const y = fft.inverse(buf);
    const s = f * hop;
    for (let i = 0; i < nFft; i++) {
      const v = (y[i] / nFft) * window[i];
      out[s + i] += v;
      env[s + i] += window[i] * window[i];
    }
  }
  for (let i = 0; i < outLen; i++) if (env[i] > 1e-8) out[i] /= env[i];
  return out;
}

/** Trim the nFft/2 center padding off an iSTFT result. */
export function trimCenterPadded(
  y: Float32Array,
  nFft: number,
  length: number,
): Float32Array {
  const pad = nFft >> 1;
  return y.slice(pad, pad + length);
}

/** Peak absolute value of a signal (0 for empty). */
export function peakAbs(x: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    if (a > peak) peak = a;
  }
  return peak;
}

/** Pearson correlation between two equal-length signals. */
export function correlation(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let mA = 0;
  let mB = 0;
  for (let i = 0; i < n; i++) {
    mA += a[i];
    mB += b[i];
  }
  mA /= n;
  mB /= n;
  let ssA = 0;
  let ssB = 0;
  let dot = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - mA;
    const db = b[i] - mB;
    ssA += da * da;
    ssB += db * db;
    dot += da * db;
  }
  const denom = Math.sqrt(ssA * ssB);
  return denom === 0 ? 0 : dot / denom;
}
