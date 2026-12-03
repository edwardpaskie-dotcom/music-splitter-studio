// Web Worker for in-browser splitting. Runs the ONNX sessions off the
// main thread so the UI (progress + cancel) stays responsive.
//
// Loaded by the panel with:
//   new Worker(new URL('./splitWorker.ts', import.meta.url), { type: 'module' })
//
// Messages in:
//   { type: 'split', engine, left, right, modelUrl?, wasmThreads, useWebGpu }
//   { type: 'cancel' }
// Messages out:
//   { type: 'progress', stage, fraction, detail }
//   { type: 'done', stems: [{ name, left, right }] }   (transferables)
//   { type: 'error', message }
//
// Engines:
//   mdx        — Kim_Vocal_2 vocals via WASM (proven, Dec 3 spike).
//   melband    — musetric student vocals via WebGPU (flag-gated; see
//                constants.ENGINE_FLAGS; only enabled after a passing
//                headless probe — SwiftShader is not a real GPU, so a
//                pass here means "loads and produces finite output").
//   bsroformer — silverdaw 4-stem BS-RoFormer, drums/bass/other (+ a
//                vocals output the panel ignores — MDX vocals win).
import * as ort from 'onnxruntime-web';
import { createFft } from './fft';
import { separateVocalsMdx } from './mdx';
import {
  separateStemsBsRoformer,
  separateVocalsMelBand,
} from './roformer';
import { getModelBytes, type FetchProgress } from './modelCache';
import {
  BSROFORMER_MODEL_BYTES,
  BSROFORMER_MODEL_URL,
  BSROFORMER_STEM_ORDER,
  MDX_MODEL_BYTES,
  MDX_MODEL_SHA256,
  MDX_MODEL_URL,
  MDX_N_FFT,
  MELBAND_MODEL_URL,
  ROFORMER_N_FFT,
  type BrowserSplitEngine,
} from './constants';

interface SplitRequest {
  type: 'split';
  engine: BrowserSplitEngine;
  left: Float32Array;
  right: Float32Array;
  /** Override the model URL (dev/test only; default is the HF URL). */
  modelUrl?: string;
  wasmThreads: number;
  useWebGpu: boolean;
}

type WorkerOut =
  | { type: 'progress'; stage: string; fraction: number; detail: string }
  | {
      type: 'done';
      stems: { name: string; left: Float32Array; right: Float32Array }[];
    }
  | { type: 'error'; message: string };

let cancelled = false;

function post(msg: WorkerOut, transfer?: Transferable[]): void {
  (self as unknown as { postMessage(m: unknown, t?: Transferable[]): void }).postMessage(
    msg,
    transfer ?? [],
  );
}

function progress(stage: string, fraction: number, detail: string): void {
  post({ type: 'progress', stage, fraction, detail });
}

function downloadProgress(p: FetchProgress & { phase: string }): void {
  const total = p.total ?? MDX_MODEL_BYTES;
  const frac = total > 0 ? p.loaded / total : 0;
  const mb = (p.loaded / 1048576).toFixed(1);
  const totalMb = (total / 1048576).toFixed(0);
  progress(
    p.phase === 'verifying' ? 'verifying' : 'downloading',
    Math.min(0.99, frac * 0.1),
    p.phase === 'verifying'
      ? 'Checking the downloaded model…'
      : `Downloading the vocals model… ${mb} / ${totalMb} MB (once — it is cached after this)`,
  );
}

async function runMdx(req: SplitRequest): Promise<void> {
  ort.env.wasm.wasmPaths = '/ort/';
  ort.env.wasm.numThreads = Math.max(1, req.wasmThreads);
  const modelUrl = req.modelUrl ?? MDX_MODEL_URL;
  const bytes = await getModelBytes(
    modelUrl,
    MDX_MODEL_SHA256,
    modelUrl === MDX_MODEL_URL ? MDX_MODEL_BYTES : null,
    downloadProgress,
  );
  if (cancelled) throw new DOMException('Split cancelled', 'AbortError');
  progress('loading', 0.12, 'Loading the vocals model…');
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  if (cancelled) throw new DOMException('Split cancelled', 'AbortError');
  const fft = createFft(MDX_N_FFT);
  try {
    const t0 = Date.now();
    const { vocalsL, vocalsR, chunks } = await separateVocalsMdx(
      req.left,
      req.right,
      fft,
      async (input) => {
        const out = await session.run({
          input: new ort.Tensor('float32', input, [1, 4, 3072, 256]),
        });
        return out.output.data as Float32Array;
      },
      {
        isCancelled: () => cancelled,
        onProgress: (p) => {
          const elapsed = (Date.now() - t0) / 1000;
          const perChunk = p.chunk > 0 ? elapsed / p.chunk : null;
          const remain =
            perChunk !== null && p.chunks - p.chunk > 0
              ? ` · about ${Math.round(perChunk * (p.chunks - p.chunk) / 60)} min left`
              : '';
          progress(
            'separating',
            0.1 + 0.9 * p.fraction,
            `Separating vocals… chunk ${p.chunk} of ${p.chunks}${remain}`,
          );
        },
      },
    );
    post(
      { type: 'done', stems: [{ name: 'vocals', left: vocalsL, right: vocalsR }] },
      [vocalsL.buffer, vocalsR.buffer],
    );
    void chunks;
  } finally {
    fft.dispose();
    await session.release?.();
  }
}

async function runMelBand(req: SplitRequest): Promise<void> {
  ort.env.wasm.wasmPaths = '/ort/';
  progress('loading', 0.1, 'Loading the MelBand vocals model (213 MB, once — cached by the browser)…');
  const session = await ort.InferenceSession.create(MELBAND_MODEL_URL, {
    // NOTE: onnxruntime-web 1.22's WebGPU option has no
    // storageBufferCacheMode (musetric's snippet targets a newer ORT);
    // plain { name: 'webgpu' } is the 1.22 spelling.
    executionProviders: [{ name: 'webgpu' }],
    graphOptimizationLevel: 'all',
  });
  if (cancelled) throw new DOMException('Split cancelled', 'AbortError');
  const fft = createFft(ROFORMER_N_FFT);
  try {
    const t0 = Date.now();
    const stem = await separateVocalsMelBand(
      req.left,
      req.right,
      fft,
      async (repr) => {
        const out = await session.run({
          stft_repr: new ort.Tensor('float32', repr, [1, 2050, 1100, 2]),
        });
        return out.masks.data as Float32Array;
      },
      {
        isCancelled: () => cancelled,
        onProgress: (p) => {
          const elapsed = (Date.now() - t0) / 1000;
          const perWindow = p.window > 0 ? elapsed / p.window : null;
          const remain =
            perWindow !== null && p.windows - p.window > 0
              ? ` · about ${Math.round(perWindow * (p.windows - p.window) / 60)} min left`
              : '';
          progress(
            'separating',
            0.1 + 0.9 * p.fraction,
            `Separating vocals (MelBand)… window ${p.window} of ${p.windows}${remain}`,
          );
        },
      },
    );
    post(
      { type: 'done', stems: [{ name: 'vocals', left: stem.L, right: stem.R }] },
      [stem.L.buffer, stem.R.buffer],
    );
  } finally {
    fft.dispose();
    await session.release?.();
  }
}

async function runBsRoformer(req: SplitRequest): Promise<void> {
  ort.env.wasm.wasmPaths = '/ort/';
  ort.env.wasm.numThreads = Math.max(1, req.wasmThreads);
  const modelUrl = req.modelUrl ?? BSROFORMER_MODEL_URL;
  progress('loading', 0.05, 'Loading the BS-RoFormer model (257 MB)…');
  // Single-file graph: load as bytes so the Cache API path works the
  // same as MDX. No published SHA-256 exists for this file, so size is
  // the only check (recorded in constants).
  const bytes = await getModelBytes(
    modelUrl,
    '',
    modelUrl === BSROFORMER_MODEL_URL ? BSROFORMER_MODEL_BYTES : null,
    downloadProgress,
  );
  if (cancelled) throw new DOMException('Split cancelled', 'AbortError');
  const providers: ort.InferenceSession.ExecutionProviderConfig[] = req.useWebGpu
    ? [{ name: 'webgpu' }]
    : ['wasm'];
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: providers,
    graphOptimizationLevel: 'all',
  });
  if (cancelled) throw new DOMException('Split cancelled', 'AbortError');
  const fft = createFft(ROFORMER_N_FFT);
  try {
    const t0 = Date.now();
    const stems = await separateStemsBsRoformer(
      req.left,
      req.right,
      fft,
      async (specReal, specImag) => {
        const out = await session.run({
          spec_real: new ort.Tensor('float32', specReal, [1, 2, 1025, 801]),
          spec_imag: new ort.Tensor('float32', specImag, [1, 2, 1025, 801]),
        });
        return {
          outReal: out.out_spec_real.data as Float32Array,
          outImag: out.out_spec_imag.data as Float32Array,
        };
      },
      {
        isCancelled: () => cancelled,
        onProgress: (p) => {
          const elapsed = (Date.now() - t0) / 1000;
          const perWindow = p.window > 0 ? elapsed / p.window : null;
          const remain =
            perWindow !== null && p.windows - p.window > 0
              ? ` · about ${Math.round(perWindow * (p.windows - p.window) / 60)} min left`
              : '';
          progress(
            'separating',
            0.1 + 0.9 * p.fraction,
            `Separating drums / bass / other (BS-RoFormer)… window ${p.window} of ${p.windows}${remain}`,
          );
        },
      },
    );
    // Model order is drums, bass, other, vocals. The panel ignores the
    // BS vocals (MDX vocals are the proven ones); keep drums/bass/other.
    const wanted = [0, 1, 2];
    const outStems = wanted.map((i) => ({
      name: BSROFORMER_STEM_ORDER[i],
      left: stems[i].L,
      right: stems[i].R,
    }));
    post(
      { type: 'done', stems: outStems },
      outStems.flatMap((s) => [s.left.buffer, s.right.buffer]),
    );
  } finally {
    fft.dispose();
    await session.release?.();
  }
}

self.onmessage = (e: MessageEvent<SplitRequest | { type: 'cancel' }>) => {
  const msg = e.data;
  if (msg.type === 'cancel') {
    cancelled = true;
    return;
  }
  if (msg.type === 'split') {
    cancelled = false;
    const run =
      msg.engine === 'melband'
        ? runMelBand(msg)
        : msg.engine === 'bsroformer'
          ? runBsRoformer(msg)
          : runMdx(msg);
    run.catch((err: unknown) => {
      if (err instanceof DOMException && err.name === 'AbortError') {
        post({ type: 'error', message: 'Split cancelled.' });
        return;
      }
      post({
        type: 'error',
        message: err instanceof Error ? err.message : 'The browser split failed.',
      });
    });
  }
};
