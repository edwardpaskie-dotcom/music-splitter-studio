// Kim_Vocal_2 MDX-Net pipeline, ported from the Dec 3 spike
// (spike-browser/src/mdx-test.mjs `separateVocals`) with no changes to
// the math — only the ONNX session is injected, so this file is
// unit-testable with a mock runner and reusable from the worker.
//
// The spike measured this exact pipeline in-browser: full pipeline vs
// the server's saved vocals.wav corr 0.9976 (the 16-bit quantization
// floor — the Python demix vs the same reference is 0.997638).
import {
  MDX_CHUNK,
  MDX_COMPENSATE,
  MDX_DIM_F,
  MDX_GEN,
  MDX_HOP,
  MDX_N_FFT,
  MDX_SEGMENT,
  MDX_STEP,
  MDX_TRIM,
} from './constants';
import {
  hannPeriodic,
  hannSymmetric,
  istftChannel,
  stftChannel,
} from './dsp';
import type { RealFft } from './fft';

export interface MdxProgress {
  /** Chunks finished so far. */
  chunk: number;
  /** Total chunks for this song. */
  chunks: number;
  /** 0..1 across the whole separation (chunk progress). */
  fraction: number;
}

export interface MdxRunOptions {
  /** Called after each chunk; throw / return to abort is not needed —
   * set `isCancelled` instead, checked between chunks. */
  onProgress?: (p: MdxProgress) => void;
  /** Checked between chunks; when true the run stops after the current
   * chunk and throws a DOMException('Aborted', 'AbortError'). */
  isCancelled?: () => boolean;
}

/** Number of chunks the MDX pipeline will run for `sampleCount` samples. */
export function mdxChunkCount(sampleCount: number): number {
  const pad = MDX_GEN + MDX_TRIM - (sampleCount % MDX_GEN);
  const m = MDX_TRIM + sampleCount + pad;
  let chunks = 0;
  for (let i = 0; i < m; i += MDX_STEP) chunks++;
  return chunks;
}

/**
 * Assemble the model input [1,4,3072,256] from two STFT results:
 * channels L.re, L.im, R.re, R.im; bins 0..2 zeroed (as in UVR).
 */
export function assembleMdxInput(
  sL: { data: Float32Array },
  sR: { data: Float32Array },
): Float32Array {
  const input = new Float32Array(4 * MDX_DIM_F * MDX_SEGMENT);
  const nbins = MDX_N_FFT / 2 + 1;
  const frames = MDX_SEGMENT;
  const chan = MDX_DIM_F * frames;
  for (let f = 0; f < frames; f++) {
    for (let b = 3; b < MDX_DIM_F; b++) {
      const base = b * frames + f;
      input[base] = sL.data[(f * nbins + b) * 2];
      input[chan + base] = sL.data[(f * nbins + b) * 2 + 1];
      input[2 * chan + base] = sR.data[(f * nbins + b) * 2];
      input[3 * chan + base] = sR.data[(f * nbins + b) * 2 + 1];
    }
  }
  return input;
}

/** Split a flat model output [1,4,3072,256] into per-channel re/im views. */
export function splitMdxOutput(o: Float32Array): {
  Lre: Float32Array;
  Lim: Float32Array;
  Rre: Float32Array;
  Rim: Float32Array;
} {
  const n = MDX_DIM_F * MDX_SEGMENT;
  return {
    Lre: o.subarray(0, n),
    Lim: o.subarray(n, 2 * n),
    Rre: o.subarray(2 * n, 3 * n),
    Rim: o.subarray(3 * n, 4 * n),
  };
}

/**
 * Separate vocals from a stereo mix (44.1 kHz, equal-length L/R).
 *
 * `runModel` runs one MDX chunk: input Float32Array [1,4,3072,256],
 * output Float32Array of the same shape. The worker passes a real
 * onnxruntime-web session; tests pass a mock.
 */
export async function separateVocalsMdx(
  mixL: Float32Array,
  mixR: Float32Array,
  fft: RealFft,
  runModel: (input: Float32Array) => Promise<Float32Array>,
  opts: MdxRunOptions = {},
): Promise<{ vocalsL: Float32Array; vocalsR: Float32Array; chunks: number }> {
  const n = mixL.length;
  const win = hannPeriodic(MDX_N_FFT);
  const pad = MDX_GEN + MDX_TRIM - (n % MDX_GEN);
  const m = MDX_TRIM + n + pad;
  const mixLpad = new Float32Array(m);
  const mixRpad = new Float32Array(m);
  mixLpad.set(mixL, MDX_TRIM);
  mixRpad.set(mixR, MDX_TRIM);
  const resL = new Float32Array(m);
  const resR = new Float32Array(m);
  const divL = new Float32Array(m);
  const divR = new Float32Array(m);
  const totalChunks = mdxChunkCount(n);
  let chunks = 0;
  for (let i = 0; i < m; i += MDX_STEP) {
    if (opts.isCancelled?.()) {
      throw new DOMException('Split cancelled', 'AbortError');
    }
    const start = i;
    const end = Math.min(i + MDX_CHUNK, m);
    const actual = end - start;
    const cL = new Float32Array(MDX_CHUNK);
    const cR = new Float32Array(MDX_CHUNK);
    cL.set(mixLpad.subarray(start, end));
    cR.set(mixRpad.subarray(start, end));
    const sL = stftChannel(cL, fft, win, MDX_N_FFT, MDX_HOP);
    const sR = stftChannel(cR, fft, win, MDX_N_FFT, MDX_HOP);
    const input = assembleMdxInput(sL, sR);
    const out = await runModel(input);
    const { Lre, Lim, Rre, Rim } = splitMdxOutput(out);
    // istftChannel returns the untrimmed (frames-1)*hop+nFft signal;
    // the spike trims the nFft/2 center pad to exactly CHUNK samples.
    const yL = istftChannel(Lre, Lim, fft, win, MDX_N_FFT, MDX_HOP, MDX_SEGMENT, MDX_DIM_F).slice(
      MDX_TRIM,
      MDX_TRIM + MDX_CHUNK,
    );
    const yR = istftChannel(Rre, Rim, fft, win, MDX_N_FFT, MDX_HOP, MDX_SEGMENT, MDX_DIM_F).slice(
      MDX_TRIM,
      MDX_TRIM + MDX_CHUNK,
    );
    // Overlap-add with a symmetric Hann window over the actual
    // (possibly short) tail.
    const w = hannSymmetric(actual);
    for (let j = 0; j < actual; j++) {
      resL[start + j] += yL[j] * w[j];
      divL[start + j] += w[j];
      resR[start + j] += yR[j] * w[j];
      divR[start + j] += w[j];
    }
    chunks++;
    opts.onProgress?.({ chunk: chunks, chunks: totalChunks, fraction: chunks / totalChunks });
  }
  const vL = new Float32Array(n);
  const vR = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    vL[j] = (resL[MDX_TRIM + j] / divL[MDX_TRIM + j]) * MDX_COMPENSATE;
    vR[j] = (resR[MDX_TRIM + j] / divR[MDX_TRIM + j]) * MDX_COMPENSATE;
  }
  return { vocalsL: vL, vocalsR: vR, chunks };
}
