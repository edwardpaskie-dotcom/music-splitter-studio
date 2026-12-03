// Host-side pipeline for the RoFormer cores (MelBand student vocals,
// BS-RoFormer drums/bass/other). Both cores consume a precomputed STFT
// and return masks / masked spectra; STFT, iSTFT, chunking and
// overlap-add run here, exactly as the model cards prescribe:
//
//  - STFT: torch.stft, n_fft=2048, hop=441, win_length=2048, periodic
//    Hann, center=True (reflect pad), normalized=False.
//  - Window: MelBand T=1100 frames -> (1100-1)*441 = 484,659 samples
//    (~11.0 s); BS-RoFormer T=801 frames -> 352,800 samples (8.0 s).
//  - Chunks overlap 50% with a symmetric Hann window and an accumulated
//    envelope, so chunk boundaries do not click.
//  - MelBand mask layout: stft_repr is [1, 2050, T, 2], index
//    (freq*2 + stereo_channel) — frequency-major, stereo inside each
//    bin (audio-separator's `rearrange(b s f t c -> b (f s) t c)`).
//    The student returns one complex mask in the same layout; apply it
//    with a complex multiply, then unpack and iSTFT.
//  - BS-RoFormer: inputs spec_real/spec_imag [1, 2, 1025, 801]
//    (channel-major), outputs out_spec_real/out_spec_imag
//    [1, 4, 2, 1025, 801], stem order drums, bass, other, vocals.
import {
  BSROFORMER_FRAMES,
  MELBAND_FRAMES,
  ROFORMER_HOP,
  ROFORMER_NBINS,
  ROFORMER_N_FFT,
} from './constants';
import {
  hannPeriodic,
  hannSymmetric,
  istftChannel,
  stftChannel,
  trimCenterPadded,
} from './dsp';
import type { RealFft } from './fft';

export interface RoformerProgress {
  window: number;
  windows: number;
  fraction: number;
}

export interface RoformerRunOptions {
  onProgress?: (p: RoformerProgress) => void;
  isCancelled?: () => boolean;
}

function checkCancelled(opts: RoformerRunOptions): void {
  if (opts.isCancelled?.()) {
    throw new DOMException('Split cancelled', 'AbortError');
  }
}

/** Window length in samples for a fixed frame count T. */
export function roformerWindowSamples(frames: number): number {
  return (frames - 1) * ROFORMER_HOP;
}

/** Number of 50%-overlapped windows for `sampleCount` samples.
 * Windows start every step = windowSamples/2; the last window starts
 * before the end of the song, so the count is ceil(n / step). */
export function roformerWindowCount(sampleCount: number, windowSamples: number): number {
  const step = Math.floor(windowSamples / 2);
  return Math.max(1, Math.ceil(sampleCount / step));
}

/** Pack two STFT results into MelBand stft_repr layout [2050, T, 2]. */
export function packMelBandRepr(
  sL: { data: Float32Array },
  sR: { data: Float32Array },
  frames: number,
): Float32Array {
  const nbins = ROFORMER_NBINS;
  const repr = new Float32Array(2 * nbins * frames * 2);
  for (let f = 0; f < frames; f++) {
    for (let b = 0; b < nbins; b++) {
      const src = (f * nbins + b) * 2;
      const dstBase = ((b * 2) * frames + f) * 2;
      repr[dstBase] = sL.data[src];
      repr[dstBase + 1] = sL.data[src + 1];
      repr[dstBase + 2] = sR.data[src];
      repr[dstBase + 3] = sR.data[src + 1];
    }
  }
  return repr;
}

/**
 * Apply a MelBand complex mask to a stft_repr and unpack to per-channel
 * bin-major re/im arrays ([bin*frames + frame]) ready for iSTFT.
 */
export function applyMelBandMask(
  repr: Float32Array,
  masks: Float32Array,
  frames: number,
): { Lre: Float32Array; Lim: Float32Array; Rre: Float32Array; Rim: Float32Array } {
  const nbins = ROFORMER_NBINS;
  const Lre = new Float32Array(nbins * frames);
  const Lim = new Float32Array(nbins * frames);
  const Rre = new Float32Array(nbins * frames);
  const Rim = new Float32Array(nbins * frames);
  for (let b = 0; b < nbins; b++) {
    for (let f = 0; f < frames; f++) {
      const idx = ((b * 2) * frames + f) * 2;
      const mRe = masks[idx];
      const mIm = masks[idx + 1];
      const lRe = repr[idx];
      const lIm = repr[idx + 1];
      Lre[b * frames + f] = lRe * mRe - lIm * mIm;
      Lim[b * frames + f] = lRe * mIm + lIm * mRe;
      const rRe = repr[idx + 2];
      const rIm = repr[idx + 3];
      Rre[b * frames + f] = rRe * mRe - rIm * mIm;
      Rim[b * frames + f] = rRe * mIm + rIm * mRe;
    }
  }
  return { Lre, Lim, Rre, Rim };
}

/** Pack two STFT results into BS-RoFormer spec_real/spec_imag [2, 1025, T]. */
export function packBsSpecs(
  sL: { data: Float32Array },
  sR: { data: Float32Array },
  frames: number,
): { specReal: Float32Array; specImag: Float32Array } {
  const nbins = ROFORMER_NBINS;
  const specReal = new Float32Array(2 * nbins * frames);
  const specImag = new Float32Array(2 * nbins * frames);
  for (let ch = 0; ch < 2; ch++) {
    const s = ch === 0 ? sL : sR;
    for (let b = 0; b < nbins; b++) {
      for (let f = 0; f < frames; f++) {
        const src = (f * nbins + b) * 2;
        specReal[(ch * nbins + b) * frames + f] = s.data[src];
        specImag[(ch * nbins + b) * frames + f] = s.data[src + 1];
      }
    }
  }
  return { specReal, specImag };
}

/**
 * Unpack one stem (0=drums, 1=bass, 2=other, 3=vocals) from the
 * BS-RoFormer outputs into per-channel bin-major re/im arrays.
 */
export function unpackBsStem(
  outReal: Float32Array,
  outImag: Float32Array,
  stem: number,
  frames: number,
): { Lre: Float32Array; Lim: Float32Array; Rre: Float32Array; Rim: Float32Array } {
  const nbins = ROFORMER_NBINS;
  const Lre = new Float32Array(nbins * frames);
  const Lim = new Float32Array(nbins * frames);
  const Rre = new Float32Array(nbins * frames);
  const Rim = new Float32Array(nbins * frames);
  for (let ch = 0; ch < 2; ch++) {
    const re = ch === 0 ? Lre : Rre;
    const im = ch === 0 ? Lim : Rim;
    for (let b = 0; b < nbins; b++) {
      for (let f = 0; f < frames; f++) {
        const src = ((stem * 2 + ch) * nbins + b) * frames + f;
        re[b * frames + f] = outReal[src];
        im[b * frames + f] = outImag[src];
      }
    }
  }
  return { Lre, Lim, Rre, Rim };
}

/**
 * Generic 50%-overlap windowed separation driver. `runWindow` receives
 * one zero-padded window (windowSamples, stereo) and returns one stereo
 * pair per stem, each windowSamples long. Returns full-length stems.
 */
export async function separateWindowed(
  mixL: Float32Array,
  mixR: Float32Array,
  windowSamples: number,
  stemCount: number,
  runWindow: (
    chunkL: Float32Array,
    chunkR: Float32Array,
  ) => Promise<{ L: Float32Array; R: Float32Array }[]>,
  opts: RoformerRunOptions = {},
): Promise<{ L: Float32Array; R: Float32Array }[]> {
  const n = mixL.length;
  const step = Math.floor(windowSamples / 2);
  const windows = roformerWindowCount(n, windowSamples);
  const win = hannSymmetric(windowSamples);
  const accL: Float32Array[] = [];
  const accR: Float32Array[] = [];
  const env: Float32Array[] = [];
  for (let s = 0; s < stemCount; s++) {
    accL.push(new Float32Array(n));
    accR.push(new Float32Array(n));
    env.push(new Float32Array(n));
  }
  let w = 0;
  for (let start = 0; ; start += step, w++) {
    checkCancelled(opts);
    const chunkL = new Float32Array(windowSamples);
    const chunkR = new Float32Array(windowSamples);
    const avail = Math.min(windowSamples, n - start);
    if (avail > 0) {
      chunkL.set(mixL.subarray(start, start + avail));
      chunkR.set(mixR.subarray(start, start + avail));
    }
    const stems = await runWindow(chunkL, chunkR);
    for (let s = 0; s < stemCount; s++) {
      const outL = stems[s].L;
      const outR = stems[s].R;
      for (let j = 0; j < avail; j++) {
        accL[s][start + j] += outL[j] * win[j];
        accR[s][start + j] += outR[j] * win[j];
        env[s][start + j] += win[j];
      }
    }
    opts.onProgress?.({ window: w + 1, windows, fraction: (w + 1) / windows });
    if (start + step >= n) break;
  }
  return accL.map((_, s) => {
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const e = env[s][j];
      L[j] = e > 1e-8 ? accL[s][j] / e : 0;
      R[j] = e > 1e-8 ? accR[s][j] / e : 0;
    }
    return { L, R };
  });
}

/** STFT both channels of one window (n_fft 2048, hop 441). */
export function stftStereoWindow(
  chunkL: Float32Array,
  chunkR: Float32Array,
  fft: RealFft,
): { sL: { data: Float32Array }; sR: { data: Float32Array }; frames: number } {
  const win = hannPeriodic(ROFORMER_N_FFT);
  const sL = stftChannel(chunkL, fft, win, ROFORMER_N_FFT, ROFORMER_HOP);
  const sR = stftChannel(chunkR, fft, win, ROFORMER_N_FFT, ROFORMER_HOP);
  return { sL, sR, frames: sL.frames };
}

/** iSTFT one stem's masked spectra back to windowSamples of audio. */
export function istftStereoStem(
  spec: { Lre: Float32Array; Lim: Float32Array; Rre: Float32Array; Rim: Float32Array },
  fft: RealFft,
  frames: number,
  windowSamples: number,
): { L: Float32Array; R: Float32Array } {
  const win = hannPeriodic(ROFORMER_N_FFT);
  const yL = trimCenterPadded(
    istftChannel(spec.Lre, spec.Lim, fft, win, ROFORMER_N_FFT, ROFORMER_HOP, frames, ROFORMER_NBINS),
    ROFORMER_N_FFT,
    windowSamples,
  );
  const yR = trimCenterPadded(
    istftChannel(spec.Rre, spec.Rim, fft, win, ROFORMER_N_FFT, ROFORMER_HOP, frames, ROFORMER_NBINS),
    ROFORMER_N_FFT,
    windowSamples,
  );
  return { L: yL, R: yR };
}

/**
 * MelBand student vocals over a whole song (windowed). `runCore` runs
 * one window: input stft_repr [1,2050,1100,2] flat, output masks flat.
 */
export async function separateVocalsMelBand(
  mixL: Float32Array,
  mixR: Float32Array,
  fft: RealFft,
  runCore: (repr: Float32Array) => Promise<Float32Array>,
  opts: RoformerRunOptions = {},
): Promise<{ L: Float32Array; R: Float32Array }> {
  const windowSamples = roformerWindowSamples(MELBAND_FRAMES);
  const [stem] = await separateWindowed(
    mixL,
    mixR,
    windowSamples,
    1,
    async (chunkL, chunkR) => {
      const { sL, sR, frames } = stftStereoWindow(chunkL, chunkR, fft);
      const repr = packMelBandRepr(sL, sR, frames);
      const masks = await runCore(repr);
      const spec = applyMelBandMask(repr, masks, frames);
      return [istftStereoStem(spec, fft, frames, windowSamples)];
    },
    opts,
  );
  return stem;
}

/**
 * BS-RoFormer drums/bass/other (+vocals, index 3) over a whole song.
 * `runCore` runs one window: inputs spec_real/spec_imag [1,2,1025,801]
 * flat, outputs { outReal, outImag } flat [1,4,2,1025,801].
 * Returns stems in model order: drums, bass, other, vocals.
 */
export async function separateStemsBsRoformer(
  mixL: Float32Array,
  mixR: Float32Array,
  fft: RealFft,
  runCore: (specReal: Float32Array, specImag: Float32Array) => Promise<{
    outReal: Float32Array;
    outImag: Float32Array;
  }>,
  opts: RoformerRunOptions = {},
): Promise<{ L: Float32Array; R: Float32Array }[]> {
  const windowSamples = roformerWindowSamples(BSROFORMER_FRAMES);
  return separateWindowed(
    mixL,
    mixR,
    windowSamples,
    4,
    async (chunkL, chunkR) => {
      const { sL, sR, frames } = stftStereoWindow(chunkL, chunkR, fft);
      const { specReal, specImag } = packBsSpecs(sL, sR, frames);
      const { outReal, outImag } = await runCore(specReal, specImag);
      const stems: { L: Float32Array; R: Float32Array }[] = [];
      for (let stem = 0; stem < 4; stem++) {
        stems.push(
          istftStereoStem(unpackBsStem(outReal, outImag, stem, frames), fft, frames, windowSamples),
        );
      }
      return stems;
    },
    opts,
  );
}
