// Unit tests for the browser-split pure logic (vitest).
// The ONNX sessions are NOT tested here — they need a browser + the
// downloaded models; see the headless Playwright test and probes/.
import { describe, expect, it } from 'vitest';
import { createFft } from './fft';
import {
  correlation,
  hannPeriodic,
  istftChannel,
  peakAbs,
  stftChannel,
} from './dsp';
import {
  assembleMdxInput,
  mdxChunkCount,
  separateVocalsMdx,
  splitMdxOutput,
} from './mdx';
import {
  MDX_CHUNK,
  MDX_DIM_F,
  MDX_HOP,
  MDX_N_FFT,
  MDX_SEGMENT,
} from './constants';
import {
  applyMelBandMask,
  packBsSpecs,
  packMelBandRepr,
  roformerWindowCount,
  roformerWindowSamples,
  unpackBsStem,
} from './roformer';
import { ROFORMER_N_FFT } from './constants';
import { detectCapability, type CapabilityEnv } from './capability';
import { encodeWavStereo, estimateRemainingSeconds, formatClock } from './wav';
import { sha256Hex } from './modelCache';

const DESKTOP: CapabilityEnv = {
  userAgent:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
  hardwareConcurrency: 8,
  crossOriginIsolated: true,
  hasWebGpuApi: true,
};

describe('dsp STFT/iSTFT round trip', () => {
  it('reconstructs a sine tone (corr > 0.999)', () => {
    const fft = createFft(2048);
    const n = 44100;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100);
    const win = hannPeriodic(2048);
    const s = stftChannel(x, fft, win, 2048, 441);
    expect(s.frames).toBe(1 + Math.floor((n + 2048 - 2048) / 441));
    // Rebuild bin-major re/im from the frame-major STFT.
    const frames = s.frames;
    const re = new Float32Array(1025 * frames);
    const im = new Float32Array(1025 * frames);
    for (let f = 0; f < frames; f++) {
      for (let b = 0; b < 1025; b++) {
        re[b * frames + f] = s.data[(f * 1025 + b) * 2];
        im[b * frames + f] = s.data[(f * 1025 + b) * 2 + 1];
      }
    }
    const y = istftChannel(re, im, fft, win, 2048, 441, frames, 1025);
    const trimmed = y.slice(1024, 1024 + n);
    // Edges suffer window-envelope division; compare the middle 80%.
    const mid = (a: Float32Array) => a.slice(Math.floor(n * 0.1), Math.floor(n * 0.9));
    expect(correlation(mid(trimmed), mid(x))).toBeGreaterThan(0.999);
    expect(peakAbs(trimmed)).toBeGreaterThan(0.4);
    fft.dispose();
  });
});

describe('mdx chunking + packing', () => {
  it('4 s of audio is 2 chunks (spike: 2 chunks for the 4 s clip)', () => {
    expect(mdxChunkCount(176400)).toBe(2);
  });
  it('16 s of audio is 4 chunks', () => {
    expect(mdxChunkCount(705600)).toBe(4);
  });
  it('assemble/split round-trips one bin', () => {
    const fft = createFft(MDX_N_FFT);
    const win = hannPeriodic(MDX_N_FFT);
    const chunk = new Float32Array(MDX_CHUNK);
    for (let i = 0; i < chunk.length; i++) {
      chunk[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / 44100);
    }
    const s = stftChannel(chunk, fft, win, MDX_N_FFT, MDX_HOP);
    const input = assembleMdxInput(s, s);
    expect(input.length).toBe(4 * MDX_DIM_F * MDX_SEGMENT);
    const { Lre } = splitMdxOutput(input);
    // Bin 100, frame 10: input L.re == STFT value at that bin/frame.
    const nbins = MDX_N_FFT / 2 + 1;
    expect(Lre[100 * MDX_SEGMENT + 10]).toBeCloseTo(s.data[(10 * nbins + 100) * 2], 5);
    // Bins 0..2 are zeroed by the UVR convention.
    expect(Lre[10]).toBe(0);
    expect(Lre[2 * MDX_SEGMENT + 10]).toBe(0);
    fft.dispose();
  });
  it('identity runner reconstructs the mix (pipeline math, no model)', async () => {
    const fft = createFft(MDX_N_FFT);
    const n = 44100; // 1 s
    const mix = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      mix[i] =
        0.3 * Math.sin((2 * Math.PI * 440 * i) / 44100) +
        0.2 * Math.sin((2 * Math.PI * 110 * i) / 44100);
    }
    const { vocalsL } = await separateVocalsMdx(mix, mix, fft, async (input) => input.slice());
    const mid = (a: Float32Array) => a.slice(Math.floor(n * 0.25), Math.floor(n * 0.75));
    expect(correlation(mid(vocalsL), mid(mix))).toBeGreaterThan(0.99);
    fft.dispose();
  }, 60000);
  it('cancellation between chunks throws AbortError', async () => {
    const fft = createFft(MDX_N_FFT);
    const mix = new Float32Array(44100 * 4);
    let calls = 0;
    await expect(
      separateVocalsMdx(mix, mix, fft, async (input) => input.slice(), {
        isCancelled: () => calls++ >= 1,
      }),
    ).rejects.toThrowError(DOMException);
    fft.dispose();
  }, 60000);
});

describe('roformer packing', () => {
  it('window sizes match the model cards', () => {
    expect(roformerWindowSamples(1100)).toBe(484659); // MelBand ~11 s
    expect(roformerWindowSamples(801)).toBe(352800); // BS-RoFormer 8 s
    expect(roformerWindowCount(176400, 484659)).toBe(1); // 4 s fits one window
    expect(roformerWindowCount(44100 * 30, 352800)).toBe(8); // 30 s, 8 s windows, 50% overlap
  });
  it('MelBand identity mask is a no-op', () => {
    const frames = 4;
    const nbins = 1025;
    const mk = () => {
      const data = new Float32Array(nbins * 2 * frames);
      for (let i = 0; i < data.length; i++) data[i] = Math.sin(i * 0.37) * 0.5;
      return { data };
    };
    const repr = packMelBandRepr(mk(), mk(), frames);
    expect(repr.length).toBe(2 * nbins * frames * 2);
    const identity = new Float32Array(repr.length);
    for (let i = 0; i < identity.length; i += 2) identity[i] = 1; // re=1, im=0
    const { Lre } = applyMelBandMask(repr, identity, frames);
    // (bin 3, frame 2) L re == repr value at ((3*2)*frames + 2)*2.
    expect(Lre[3 * frames + 2]).toBeCloseTo(repr[((3 * 2) * frames + 2) * 2], 6);
  });
  it('BS-RoFormer pack/unpack round-trips a stem', () => {
    const frames = 4;
    const mk = () => {
      const data = new Float32Array(1025 * 2 * frames);
      for (let i = 0; i < data.length; i++) data[i] = Math.cos(i * 0.11) * 0.25;
      return { data };
    };
    const { specReal, specImag } = packBsSpecs(mk(), mk(), frames);
    // Fake 4-stem outputs: stem s gets spec*(s+1).
    const outReal = new Float32Array(4 * 2 * 1025 * frames);
    const outImag = new Float32Array(4 * 2 * 1025 * frames);
    for (let s = 0; s < 4; s++) {
      for (let i = 0; i < specReal.length; i++) {
        outReal[s * specReal.length + i] = specReal[i] * (s + 1);
        outImag[s * specImag.length + i] = specImag[i] * (s + 1);
      }
    }
    const stem2 = unpackBsStem(outReal, outImag, 2, frames);
    // Stem 2 (other) is 3x the input spec; check bin 5, frame 1, L.
    const src = (1 * 1025 + 5) * 2;
    expect(stem2.Lre[5 * frames + 1]).toBeCloseTo(mk().data[src] * 3, 5);
    expect(stem2.Rre[5 * frames + 1]).toBeCloseTo(mk().data[src] * 3, 5);
    expect(ROFORMER_N_FFT).toBe(2048);
  });
});

describe('capability detection', () => {
  it('desktop + isolated + WebGPU is ok with 4 threads', () => {
    const c = detectCapability(DESKTOP);
    expect(c.verdict).toBe('ok');
    expect(c.webGpuLikely).toBe(true);
    expect(c.wasmThreads).toBe(4);
    expect(c.reason).toBe('desktop');
  });
  it('iPhone UA is blocked with a steer-away message', () => {
    const c = detectCapability({
      ...DESKTOP,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    });
    expect(c.verdict).toBe('blocked');
    expect(c.isPhone).toBe(true);
    expect(c.reason).toBe('phone');
    expect(c.message).toMatch(/server split/);
  });
  it('deviceMemory <= 2 GB is blocked', () => {
    const c = detectCapability({ ...DESKTOP, deviceMemory: 2 });
    expect(c.verdict).toBe('blocked');
    expect(c.reason).toBe('low-memory');
  });
  it('not cross-origin isolated is slow, single-threaded', () => {
    const c = detectCapability({ ...DESKTOP, crossOriginIsolated: false });
    expect(c.verdict).toBe('slow');
    expect(c.wasmThreads).toBe(1);
    expect(c.reason).toBe('single-thread');
  });
  it('forced phone profile blocks even a desktop UA (test hook)', () => {
    expect(detectCapability({ ...DESKTOP, forceProfile: 'phone' }).verdict).toBe('blocked');
    expect(detectCapability({ ...DESKTOP, forceProfile: 'desktop' }).verdict).toBe('ok');
  });
});

describe('wav helpers', () => {
  it('encodes a valid RIFF WAV header', () => {
    const blob = encodeWavStereo(new Float32Array([0, 0.5, -0.5]), new Float32Array([0, 0.5, -0.5]));
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + 3 * 4);
    return blob.arrayBuffer().then((buf) => {
      const bytes = new Uint8Array(buf);
      const text = (o: number, n: number) =>
        String.fromCharCode(...bytes.slice(o, o + n));
      expect(text(0, 4)).toBe('RIFF');
      expect(text(8, 4)).toBe('WAVE');
      expect(text(36, 4)).toBe('data');
    });
  });
  it('formatClock + estimateRemainingSeconds', () => {
    expect(formatClock(65)).toBe('1:05');
    expect(formatClock(600)).toBe('10:00');
    expect(estimateRemainingSeconds(40, 3)).toBe(120);
    expect(estimateRemainingSeconds(null, 3)).toBeNull();
  });
});

describe('modelCache sha256', () => {
  it('hashes the known "abc" vector', async () => {
    const buf = new TextEncoder().encode('abc').buffer as ArrayBuffer;
    expect(await sha256Hex(buf)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
