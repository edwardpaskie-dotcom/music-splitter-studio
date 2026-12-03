// Headless probe: musetric MelBand RoFormer student (213 MB fp16) in
// Chromium via onnxruntime-web WebGPU.
//
// Run: `node run-probe.mjs melband` from this directory (builds the
// bundle with esbuild, serves it with COOP/COEP, drives headless
// Chromium with SwiftShader WebGPU). See README in this directory.
//
// What it checks, in order: environment (crossOriginIsolated, WebGPU
// adapter), session creation from the .onnx + .onnx.data pair, one
// 11 s window run on the 4 s test clip, output finiteness, and a
// mask-apply + iSTFT sanity check (vocals energy sane, vocals correlate
// with the mix but are not the mix).
//
// HONEST LIMIT, stated up front: SwiftShader is a software WebGPU
// implementation. A pass here means "the graph loads and produces
// finite output under ORT Web" — it says nothing about speed on a real
// GPU, and a SwiftShader OOM says nothing about a real GPU either.
import * as ort from 'onnxruntime-web';
import { createFft } from '../fft';
import { correlation, peakAbs } from '../dsp';
import {
  applyMelBandMask,
  istftStereoStem,
  packMelBandRepr,
  roformerWindowSamples,
  stftStereoWindow,
} from '../roformer';
import { MELBAND_FRAMES, ROFORMER_N_FFT } from '../constants';

const R: Record<string, unknown> = {};
function log(...a: unknown[]): void {
  console.log('[melband-probe]', ...a);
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

function finiteStats(a: Float32Array): { finite: boolean; min: number; max: number; meanAbs: number } {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let finite = true;
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (!Number.isFinite(v)) finite = false;
    else {
      if (v < min) min = v;
      if (v > max) max = v;
      sum += Math.abs(v);
    }
  }
  return { finite, min, max, meanAbs: sum / a.length };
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
      if (adapter) {
        const info = await (
          adapter as unknown as {
            requestAdapterInfo?: () => Promise<unknown>;
            info?: unknown;
          }
        ).requestAdapterInfo?.();
        R.webgpu = { adapter: true, info: info ?? null };
      }
    } catch (e) {
      R.webgpu = { error: String(e) };
    }
  } else {
    R.webgpu = { adapter: false, reason: 'navigator.gpu undefined' };
  }
  ort.env.wasm.wasmPaths = '/ort/';
  // Verbose ORT logging: session-creation failures in the Web build
  // surface as bare numbers (a C++ exception across the WASM boundary),
  // so the log lines are the only way to see the real reason.
  ort.env.logLevel = 'verbose';
  // Query knobs (dev only): ?webgpu=0 skips the WebGPU attempt (a failed
  // WebGPU session creation may poison the shared wasm module for the
  // WASM fallback), ?threads=N sets ort.env.wasm.numThreads.
  const params = new URLSearchParams(location.search);
  const skipWebgpu = params.get('webgpu') === '0';
  const threads = Number.parseInt(params.get('threads') ?? '', 10);
  if (Number.isFinite(threads) && threads > 0) {
    ort.env.wasm.numThreads = threads;
    log(`wasm threads forced to ${threads} via ?threads=`);
  }
  log('ort web version', (ort.env as unknown as { versions?: { web?: string } }).versions?.web ?? 'n/a');

  const mix = await decodeWav('/fixtures/mix441.wav');
  R.mix = { len: mix.L.length, peakL: peakAbs(mix.L) };

  const windowSamples = roformerWindowSamples(MELBAND_FRAMES);
  R.windowSamples = windowSamples;
  const chunkL = new Float32Array(windowSamples);
  const chunkR = new Float32Array(windowSamples);
  chunkL.set(mix.L);
  chunkR.set(mix.R);

  // --- Session creation ---
  // WebGPU first (unless ?webgpu=0), then WASM (URL form, then buffer
  // form). The WASM fallback runs whether WebGPU failed or was skipped,
  // so the ?webgpu=0 ?threads=1 combination tests a clean WASM-only
  // load — the load-only probe proved that config works for the
  // single-file repack (12.4 s, ORT 1.22), while the default 4-thread
  // config and the 218 MB buffer form both failed.
  const tCreate0 = performance.now();
  let session: ort.InferenceSession | undefined;
  let webgpuError: unknown = null;
  if (skipWebgpu) {
    R.sessionCreate = { provider: 'webgpu', skipped: true };
    log('webgpu attempt skipped via ?webgpu=0');
    webgpuError = 'skipped';
  } else {
    try {
      session = await ort.InferenceSession.create('/models/duality_student_core_t1100.onnx', {
        executionProviders: [{ name: 'webgpu' }],
        graphOptimizationLevel: 'all',
      });
      R.sessionCreate = { provider: 'webgpu', ms: Math.round(performance.now() - tCreate0) };
      log('session created (webgpu)', R.sessionCreate);
    } catch (e) {
      webgpuError = e;
      R.sessionCreate = {
        provider: 'webgpu',
        ms: Math.round(performance.now() - tCreate0),
        error: describeError(e),
      };
      log('webgpu session creation FAILED', R.sessionCreate);
    }
  }
  if (!session) {
    const tWasm0 = performance.now();
    try {
      session = await ort.InferenceSession.create('/models/duality_student_core_t1100.onnx', {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      R.sessionCreateWasm = { form: 'url', ms: Math.round(performance.now() - tWasm0) };
      log('wasm session created from URL');
    } catch (e2) {
      R.sessionCreateWasm = {
        form: 'url',
        ms: Math.round(performance.now() - tWasm0),
        error: describeError(e2),
      };
      const tWasm1 = performance.now();
      try {
        const buf = new Uint8Array(await (await fetch('/models/duality_student_core_t1100.onnx')).arrayBuffer());
        log('fetched graph bytes for buffer-form create:', buf.length);
        session = await ort.InferenceSession.create(buf, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        });
        R.sessionCreateWasm = { form: 'buffer', ms: Math.round(performance.now() - tWasm1) };
        log('wasm session created from buffer');
      } catch (e3) {
        R.sessionCreateWasm = {
          form: 'buffer',
          ms: Math.round(performance.now() - tWasm1),
          error: describeError(e3),
        };
        throw new Error(
          `both WebGPU and WASM session creation failed: ${describeError(webgpuError)}`,
        );
      }
    }
  }

  // --- One window run ---
  const fft = createFft(ROFORMER_N_FFT);
  const { sL, sR, frames } = stftStereoWindow(chunkL, chunkR, fft);
  R.frames = frames;
  const repr = packMelBandRepr(sL, sR, frames);
  const tRun0 = performance.now();
  const out = await session.run({
    stft_repr: new ort.Tensor('float32', repr, [1, 2050, 1100, 2]),
  });
  const runMs = performance.now() - tRun0;
  const masks = out.masks.data as Float32Array;
  R.run = { ms: Math.round(runMs), outputShape: (out.masks as ort.Tensor).dims };
  const stats = finiteStats(masks);
  R.masks = stats;
  log('run done', R.run, 'masks finite:', stats.finite, 'meanAbs:', stats.meanAbs.toFixed(4));
  if (!stats.finite) throw new Error('masks contain NaN/Inf');

  // --- Mask apply + iSTFT sanity ---
  const spec = applyMelBandMask(repr, masks, frames);
  const stem = istftStereoStem(spec, fft, frames, windowSamples);
  const vocalsL = stem.L.slice(0, mix.L.length);
  const vocalsR = stem.R.slice(0, mix.R.length);
  R.vocals = {
    rmsL: Math.sqrt(vocalsL.reduce((s, v) => s + v * v, 0) / vocalsL.length),
    peakL: peakAbs(vocalsL),
    corrVsMixL: correlation(vocalsL, mix.L),
    finite: finiteStats(vocalsL).finite && finiteStats(vocalsR).finite,
  };
  log('vocals sanity', R.vocals);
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
