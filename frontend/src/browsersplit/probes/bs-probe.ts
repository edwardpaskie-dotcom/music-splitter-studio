// Headless probe: silverdaw BS-RoFormer 4-stem (257 MB fp16) in Chromium
// via onnxruntime-web.
//
// Run: `node run-probe.mjs bsroformer` from this directory. See README.
//
// Checks, in order: environment, session creation (WebGPU first, then
// WASM if WebGPU fails), one 8 s window run on the 4 s test clip,
// output finiteness per stem, per-stem energy, and the sum-of-stems
// vs mix check (the four stems should reconstruct approximately the
// mix — a strong end-to-end sanity signal that needs no reference
// stems).
//
// Same SwiftShader honesty limit as the MelBand probe: a pass means
// "loads and produces finite output under ORT Web", not "fast on a
// real GPU"; a SwiftShader OOM does not prove a real GPU would fail.
import * as ort from 'onnxruntime-web';
import { createFft } from '../fft';
import { correlation, peakAbs } from '../dsp';
import { separateStemsBsRoformer } from '../roformer';
import { BSROFORMER_STEM_ORDER, ROFORMER_N_FFT } from '../constants';

const R: Record<string, unknown> = {};
function log(...a: unknown[]): void {
  console.log('[bs-probe]', ...a);
}

function describeError(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  try {
    return `${typeof e}: ${JSON.stringify(e)}`;
  } catch {
    return `${typeof e}: ${String(e)}`;
  }
}

async function decodeWav(url: string): Promise<{ L: Float32Array; R: Float32Array }> {
  const buf = await (await fetch(url)).arrayBuffer();
  const ctx = new OfflineAudioContext(2, 1, 44100);
  const ab = await ctx.decodeAudioData(buf);
  return { L: ab.getChannelData(0), R: ab.getChannelData(1) };
}

function finiteStats(a: Float32Array): { finite: boolean; min: number; max: number; rms: number } {
  let min = Infinity;
  let max = -Infinity;
  let ss = 0;
  let finite = true;
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (!Number.isFinite(v)) finite = false;
    else {
      if (v < min) min = v;
      if (v > max) max = v;
      ss += v * v;
    }
  }
  return { finite, min, max, rms: Math.sqrt(ss / a.length) };
}

async function main(): Promise<void> {
  R.crossOriginIsolated = self.crossOriginIsolated;
  R.hardwareConcurrency = navigator.hardwareConcurrency;
  const perfMem = (performance as Performance & {
    memory?: { jsHeapSizeLimit?: number; usedJSHeapSize?: number };
  }).memory;
  R.heapLimitMB = perfMem?.jsHeapSizeLimit
    ? Math.round(perfMem.jsHeapSizeLimit / 1048576)
    : null;
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      R.webgpu = { adapter: !!adapter };
    } catch (e) {
      R.webgpu = { error: String(e) };
    }
  } else {
    R.webgpu = { adapter: false, reason: 'navigator.gpu undefined' };
  }
  ort.env.wasm.wasmPaths = '/ort/';
  // Verbose ORT logging: run failures in the Web build surface as bare
  // numbers (a C++ exception across the WASM boundary); the log lines
  // are the only way to see the real reason.
  ort.env.logLevel = 'verbose';
  // Query knobs (dev only): ?provider=webgpu|wasm|mixed selects the
  // execution provider set; ?threads=N sets ort.env.wasm.numThreads.
  // Default (webgpu) matches the app worker's WebGPU-first behaviour.
  // The mixed set [{webgpu}, wasm] lets ORT partition the graph so ops
  // WebGPU cannot run (e.g. a 63-input Concat, which SwiftShader
  // rejects: "storage buffers (63) exceeds the maximum per-stage
  // limit (8)") fall back to WASM instead of failing the run.
  const params = new URLSearchParams(location.search);
  const providerChoice = params.get('provider') ?? 'webgpu';
  const threads = Number.parseInt(params.get('threads') ?? '1', 10);
  ort.env.wasm.numThreads = Number.isFinite(threads) && threads > 0 ? threads : 1;
  log(`provider=${providerChoice} wasmThreads=${ort.env.wasm.numThreads}`);
  log('ort web version', (ort.env as unknown as { versions?: { web?: string } }).versions?.web ?? 'n/a');

  const mix = await decodeWav('/fixtures/mix441.wav');
  R.mix = { len: mix.L.length, peakL: peakAbs(mix.L) };

  // --- Session creation: WebGPU first, WASM fallback ---
  let session: ort.InferenceSession | null = null;
  let providerUsed = '';
  const tCreate0 = performance.now();
  const providerSets: Record<string, ort.InferenceSession.SessionOptions['executionProviders']> = {
    webgpu: [{ name: 'webgpu' }],
    wasm: ['wasm'],
    mixed: [{ name: 'webgpu' }, 'wasm'],
  };
  const firstSet = providerSets[providerChoice] ?? providerSets.webgpu;
  try {
    session = await ort.InferenceSession.create('/models/bs_roformer_4stem_rhythm_fp16.onnx', {
      executionProviders: firstSet,
      graphOptimizationLevel: 'all',
    });
    providerUsed = providerChoice;
  } catch (e) {
    R.sessionCreateFirst = {
      provider: providerChoice,
      ms: Math.round(performance.now() - tCreate0),
      error: describeError(e),
    };
    log('first session creation FAILED', R.sessionCreateFirst);
    const tWasm0 = performance.now();
    try {
      session = await ort.InferenceSession.create('/models/bs_roformer_4stem_rhythm_fp16.onnx', {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      providerUsed = 'wasm';
      R.sessionCreateWasm = { ms: Math.round(performance.now() - tWasm0) };
    } catch (e2) {
      R.sessionCreateWasm = {
        ms: Math.round(performance.now() - tWasm0),
        error: describeError(e2),
      };
      throw new Error('both WebGPU and WASM session creation failed');
    }
  }
  R.sessionCreate = { provider: providerUsed, ms: Math.round(performance.now() - tCreate0) };
  log('session created', R.sessionCreate);

  // --- One window run (whole 4 s clip, zero-padded to the 8 s window) ---
  const fft = createFft(ROFORMER_N_FFT);
  const tRun0 = performance.now();
  const stems = await separateStemsBsRoformer(mix.L, mix.R, fft, async (specReal, specImag) => {
    const out = await session!.run({
      spec_real: new ort.Tensor('float32', specReal, [1, 2, 1025, 801]),
      spec_imag: new ort.Tensor('float32', specImag, [1, 2, 1025, 801]),
    });
    return {
      outReal: out.out_spec_real.data as Float32Array,
      outImag: out.out_spec_imag.data as Float32Array,
    };
  });
  R.run = { provider: providerUsed, ms: Math.round(performance.now() - tRun0) };
  log('run done', R.run);

  const perStem: Record<string, unknown> = {};
  const sumL = new Float32Array(mix.L.length);
  const sumR = new Float32Array(mix.R.length);
  stems.forEach((stem, i) => {
    const name = BSROFORMER_STEM_ORDER[i];
    const sL = finiteStats(stem.L);
    const sR = finiteStats(stem.R);
    perStem[name] = { rmsL: +sL.rms.toFixed(5), peakL: +sL.max.toFixed(4), finite: sL.finite && sR.finite };
    for (let j = 0; j < sumL.length; j++) {
      sumL[j] += stem.L[j];
      sumR[j] += stem.R[j];
    }
    if (!sL.finite || !sR.finite) throw new Error(`stem ${name} contains NaN/Inf`);
  });
  R.stems = perStem;
  R.sumVsMix = {
    corrL: +correlation(sumL, mix.L).toFixed(4),
    corrR: +correlation(sumR, mix.R).toFixed(4),
  };
  log('stems', R.stems, 'sum vs mix', R.sumVsMix);
  const perfMemAfter = (performance as Performance & {
    memory?: { usedJSHeapSize?: number };
  }).memory;
  R.heapAfterMB = perfMemAfter?.usedJSHeapSize
    ? Math.round(perfMemAfter.usedJSHeapSize / 1048576)
    : null;
  fft.dispose();
  await session.release?.();
  (window as unknown as { __results: unknown }).__results = R;
  (window as unknown as { __done: boolean }).__done = true;
  log('DONE');
}

main().catch((e: unknown) => {
  R.error = String((e as Error)?.stack ?? e).slice(0, 1000);
  (window as unknown as { __error: string }).__error = String((e as Error)?.stack ?? e);
  (window as unknown as { __results: unknown }).__results = R;
  (window as unknown as { __done: boolean }).__done = true;
  console.error(e);
});
