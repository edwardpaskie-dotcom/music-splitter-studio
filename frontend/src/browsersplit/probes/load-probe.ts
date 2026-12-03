// Generic load-only probe: does onnxruntime-web load this model at all?
// Reads ?model=<url>&provider=webgpu|wasm from the page URL and reports
// session-creation success/failure + timing. Used to separate harness
// problems from model problems (e.g. Kim_Vocal_2 loads, MelBand student
// does not) and to test newer ORT versions against the same model.
//
// Run: node run-probe.mjs load --model=/models/<file>.onnx --provider=webgpu
// (see run-probe.mjs for the extra args; ORT_PKG_DIR selects the ORT build).
import * as ort from 'onnxruntime-web';

const R: Record<string, unknown> = {};
function log(...a: unknown[]): void {
  console.log('[load-probe]', ...a);
}

function describeError(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  try {
    return `${typeof e}: ${JSON.stringify(e)}`;
  } catch {
    return `${typeof e}: ${String(e)}`;
  }
}

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const model = params.get('model') ?? '';
  const provider = params.get('provider') ?? 'wasm';
  // Isolation knobs: ?form=url|buffer (buffer = create from a fetched
  // Uint8Array, the way the app worker creates sessions from Cache API
  // bytes); ?threads=N sets ort.env.wasm.numThreads (the app worker
  // uses up to 4 when cross-origin isolated).
  const form = params.get('form') ?? 'url';
  const threadsParam = Number.parseInt(params.get('threads') ?? '', 10);
  if (provider === 'wasm') {
    ort.env.wasm.numThreads = Number.isFinite(threadsParam) && threadsParam > 0 ? threadsParam : 1;
  }
  log(`form=${form} threads=${ort.env.wasm.numThreads}`);
  // Isolation knobs: ?gpu=1 requests a WebGPU adapter first (the
  // melband probe does this before session creation); ?prealloc=N
  // allocates N MB of Float32Arrays first (the melband probe holds
  // ~60 MB of STFT data when it creates the session).
  if (params.get('gpu') === '1' && navigator.gpu) {
    try {
      await navigator.gpu.requestAdapter();
      log('webgpu adapter requested first (isolation knob)');
    } catch {
      log('webgpu adapter request failed (isolation knob)');
    }
  }
  const preallocMB = Number.parseInt(params.get('prealloc') ?? '', 10);
  if (Number.isFinite(preallocMB) && preallocMB > 0) {
    const hold: Float32Array[] = [];
    for (let i = 0; i < preallocMB; i++) hold.push(new Float32Array(262144));
    (window as unknown as { __hold: unknown }).__hold = hold;
    log(`preallocated ${preallocMB} MB (isolation knob)`);
  }
  R.model = model;
  R.provider = provider;
  R.crossOriginIsolated = self.crossOriginIsolated;
  R.ortWebVersion = (
    ort.env as unknown as { versions?: { web?: string } }
  ).versions?.web ?? 'n/a';
  ort.env.wasm.wasmPaths = '/ort/';
  ort.env.logLevel = 'verbose';
  const t0 = performance.now();
  try {
    // Branch (don't pass a string | Uint8Array union): the create()
    // overloads are separate, and a union matches neither. Options are
    // inlined in both branches so they get their contextual types.
    let session: ort.InferenceSession;
    if (form === 'buffer') {
      const bytes = new Uint8Array(await (await fetch(model)).arrayBuffer());
      log('fetched model bytes for buffer-form create:', bytes.length);
      session = await ort.InferenceSession.create(bytes, {
        executionProviders: [provider === 'webgpu' ? { name: 'webgpu' } : 'wasm'],
        graphOptimizationLevel: 'all',
      });
    } else {
      session = await ort.InferenceSession.create(model, {
        executionProviders: [provider === 'webgpu' ? { name: 'webgpu' } : 'wasm'],
        graphOptimizationLevel: 'all',
      });
    }
    R.sessionCreate = { ok: true, ms: Math.round(performance.now() - t0) };
    const names = session.inputNames;
    R.inputs = names;
    log('session created', R.sessionCreate, 'inputs:', names);
    await session.release?.();
  } catch (e) {
    R.sessionCreate = { ok: false, ms: Math.round(performance.now() - t0), error: describeError(e) };
    log('session creation FAILED', R.sessionCreate);
  }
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
