// Minimal repro: does onnxruntime-web create a 4-thread WASM session
// from inside a MODULE worker (nested workers = Emscripten pthreads)?
// The app panel hangs at session creation in its Vite-dev module
// worker; the same create() works in the main thread (load-probe) and
// in the spike. This probe isolates "module worker" from "Vite dev".
//
// The worker is built from a Blob URL so no extra bundling is needed;
// it imports the ORT browser bundle from /ort/ (symlinked in by the
// runner) and creates the Kim_Vocal_2 session from fetched bytes with
// 4 threads, exactly like the app worker does.
const R: Record<string, unknown> = {};
function log(...a: unknown[]): void {
  console.log('[workertest-probe]', ...a);
}

const WORKER_SRC = `
self.onmessage = async (e) => {
  const t0 = performance.now();
  try {
    const ort = await import('http://localhost:8141/ort/ort.bundle.min.mjs');
    self.postMessage({ type: 'log', text: 'ort imported, version ' + (ort.env.versions && ort.env.versions.web) });
    // Absolute wasmPaths: the blob worker cannot resolve relative
    // URLs (its base is a blob: URL). The app worker is a real file
    // URL, so '/ort/' works there; this is a repro-only difference.
    ort.env.wasm.wasmPaths = 'http://localhost:8141/ort/';
    ort.env.wasm.numThreads = 4;
    ort.env.logLevel = 'verbose';
    const buf = new Uint8Array(await (await fetch('http://localhost:8141/models/Kim_Vocal_2.onnx')).arrayBuffer());
    self.postMessage({ type: 'log', text: 'fetched ' + buf.length + ' bytes' });
    const session = await ort.InferenceSession.create(buf, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    self.postMessage({ type: 'done', ms: Math.round(performance.now() - t0), inputs: session.inputNames });
  } catch (err) {
    self.postMessage({ type: 'error', text: String(err && err.stack || err).slice(0, 800) });
  }
};
`;

async function main(): Promise<void> {
  R.crossOriginIsolated = self.crossOriginIsolated;
  const blob = new Blob([WORKER_SRC], { type: 'text/javascript' });
  const url = URL.createObjectURL(blob);
  const worker = new Worker(url, { type: 'module' });
  const done = await new Promise<Record<string, unknown>>((resolve) => {
    const timer = setTimeout(() => resolve({ timeout: true }), 120000);
    worker.onmessage = (e) => {
      const msg = e.data as Record<string, unknown>;
      log('worker msg:', msg);
      if (msg.type === 'log') return;
      clearTimeout(timer);
      resolve(msg);
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      resolve({ error: `worker error: ${e.message} @ ${e.filename}:${e.lineno}` });
    };
    worker.postMessage({ type: 'start' });
  });
  R.workerResult = done;
  log('worker result:', done);
  worker.terminate();
  URL.revokeObjectURL(url);
  (window as unknown as { __results: unknown }).__results = R;
  (window as unknown as { __done: boolean }).__done = true;
  log('DONE');
}

main().catch((e: unknown) => {
  R.error = String((e as Error)?.stack ?? e).slice(0, 1000);
  (window as unknown as { __results: unknown }).__results = R;
  (window as unknown as { __done: boolean }).__done = true;
  console.error(e);
});
