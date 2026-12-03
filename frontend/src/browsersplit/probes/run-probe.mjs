// Headless-probe runner for the browser-split engines (dev tooling, not
// shipped to users).
//
// Usage (from this directory):
//   node run-probe.mjs melband      # musetric MelBand student, WebGPU
//   node run-probe.mjs bsroformer  # silverdaw BS-RoFormer, WebGPU then WASM
//
// It bundles the probe entry with esbuild, serves the bundle + models +
// fixtures + ORT wasm from /tmp/track1-probe with COOP/COEP headers,
// and drives headless Chromium (SwiftShader WebGPU) via playwright-core.
// Prints the probe's JSON results object. The probe writes
// window.__done / __results / __error; the runner waits up to 10 min.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(DIR, '..', '..', '..', '..');
// Models live on persistent disk (not /tmp: /tmp is a 512 MB tmpfs).
const MODELS_DIR = path.join(process.env.HOME ?? '/home/hatch', 'workspace', 'track1-models');
// Optional ORT override for probing a newer onnxruntime-web than the
// app's pinned 1.22: ORT_PKG_DIR=/path/to/onnxruntime-web-package-dir
// (the directory containing its package.json). The probe bundle aliases
// 'onnxruntime-web' to it and /ort/ is served from its dist/.
const ORT_PKG_DIR = process.env.ORT_PKG_DIR ?? '';
const ORT_WASM_DIR = ORT_PKG_DIR
  ? path.join(ORT_PKG_DIR, 'dist')
  : path.join(REPO, 'frontend', 'public', 'ort');
// playwright-core lives in the spike's node_modules (not a frontend dep).
const { chromium } = createRequire(import.meta.url)(
  path.join(REPO, 'spike-browser', 'node_modules', 'playwright-core'),
);
const PROBE_ROOT = '/tmp/track1-probe';
const PORT = 8141;

const PROBES = {
  melband: { entry: 'melband-probe.ts', page: 'melband.html', bundle: 'melband.bundle.js' },
  bsroformer: { entry: 'bs-probe.ts', page: 'bs.html', bundle: 'bs.bundle.js' },
  // Generic load-only probe. Extra args after the probe name are passed
  // as the page's query string, e.g.:
  //   node run-probe.mjs load --model=/models/Kim_Vocal_2.onnx --provider=wasm
  load: { entry: 'load-probe.ts', page: 'load.html', bundle: 'load.bundle.js' },
  // Nested-worker repro: ORT session creation from inside a module
  // worker (see workertest-probe.ts).
  workertest: { entry: 'workertest-probe.ts', page: 'workertest.html', bundle: 'workertest.bundle.js' },
};

const which = process.argv[2];
if (!PROBES[which]) {
  console.error('usage: node run-probe.mjs <melband|bsroformer|load> [extra query args for load]');
  process.exit(2);
}
const probe = PROBES[which];
// Extra CLI args (for the load probe) become the page query string.
const queryString = process.argv.slice(3).join('&').replace(/^--/, '').replace(/--/g, '&');
const pageUrl = `http://localhost:${PORT}/${probe.page}${queryString ? `?${queryString}` : ''}`;

// --- Layout the probe root (models + fixtures + ort wasm as symlinks) ---
fs.mkdirSync(path.join(PROBE_ROOT, 'models'), { recursive: true });
fs.mkdirSync(path.join(PROBE_ROOT, 'fixtures'), { recursive: true });
fs.mkdirSync(path.join(PROBE_ROOT, 'ort'), { recursive: true });
const link = (src, dst) => {
  try {
    fs.unlinkSync(dst);
  } catch {
    /* nothing there yet */
  }
  fs.symlinkSync(src, dst);
};
// MelBand model selection: by default the official two-file student
// (graph + .onnx.data). Set MELBAND_MODEL=single to link the locally
// re-packed single-file copy (weights inlined) instead — that is the
// experiment that proved the external-data file is the sole blocker.
const MELBAND_SRC =
  process.env.MELBAND_MODEL === 'single'
    ? path.join(MODELS_DIR, 'duality_student_core_t1100_single.onnx')
    : path.join(MODELS_DIR, 'duality_student_core_t1100.onnx');
link(MELBAND_SRC, path.join(PROBE_ROOT, 'models', 'duality_student_core_t1100.onnx'));
link(path.join(MODELS_DIR, 'duality_student_core_t1100.onnx.data'), path.join(PROBE_ROOT, 'models', 'duality_student_core_t1100.onnx.data'));
link(path.join(MODELS_DIR, 'bs_roformer_4stem_rhythm_fp16.onnx'), path.join(PROBE_ROOT, 'models', 'bs_roformer_4stem_rhythm_fp16.onnx'));
link(path.join(REPO, 'spike-browser', 'models', 'Kim_Vocal_2.onnx'), path.join(PROBE_ROOT, 'models', 'Kim_Vocal_2.onnx'));
link(path.join(REPO, 'spike-browser', 'models', 'melband', 'melband_duality_v2_core.onnx'), path.join(PROBE_ROOT, 'models', 'melband_duality_v2_core.onnx'));
// The ORT browser bundle for the nested-worker repro (the wasm files
// above are only the runtime binaries, not the JS API).
link(path.join(REPO, 'frontend', 'node_modules', 'onnxruntime-web', 'dist', 'ort.bundle.min.mjs'), path.join(PROBE_ROOT, 'ort', 'ort.bundle.min.mjs'));
link(path.join(REPO, 'spike-browser', 'fixtures', 'mix441.wav'), path.join(PROBE_ROOT, 'fixtures', 'mix441.wav'));
link(path.join(REPO, 'spike-browser', 'fixtures', 'ref_vocals.wav'), path.join(PROBE_ROOT, 'fixtures', 'ref_vocals.wav'));
for (const f of fs.readdirSync(ORT_WASM_DIR)) {
  if (!f.startsWith('ort-wasm-simd-threaded')) continue;
  link(path.join(ORT_WASM_DIR, f), path.join(PROBE_ROOT, 'ort', f));
}

// --- Bundle the probe entry ---
const esbuildBin = path.join(REPO, 'spike-browser', 'node_modules', '.bin', 'esbuild');
const aliasFlag = ORT_PKG_DIR ? ` --alias:onnxruntime-web=${ORT_PKG_DIR}` : '';
execSync(
  // kissfft-js contains node-only branches (require('fs')/require('path')
  // inside ENVIRONMENT_IS_NODE guards); externalize them — they never
  // execute in the browser.
  `"${esbuildBin}" "${path.join(DIR, probe.entry)}" --bundle --format=esm --platform=browser --external:fs --external:path${aliasFlag} --outfile="${path.join(PROBE_ROOT, probe.bundle)}" --log-level=warning`,
  { stdio: 'inherit' },
);
fs.writeFileSync(
  path.join(PROBE_ROOT, probe.page),
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${which} probe</title></head><body><h1>${which} probe</h1><pre>running…</pre><script type="module" src="/${probe.bundle}"></script></body></html>`,
);

// --- Static server with COOP/COEP ---
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.wav': 'audio/wav',
  '.onnx': 'application/octet-stream',
  '.data': 'application/octet-stream',
};
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  console.log('[server] GET', url);
  const fp = path.join(PROBE_ROOT, url === '/' ? probe.page : url);
  if (!fp.startsWith(PROBE_ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
    console.log('[server] 404', url);
    res.writeHead(404);
    res.end('nf');
    return;
  }
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(fp)] || 'application/octet-stream',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(fp).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));
console.log('probe server on', PORT);

const browser = await chromium.launch({
  executablePath: '/home/hatch/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome',
  args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--disable-dev-shm-usage', '--no-sandbox'],
});
const page = await browser.newPage();
page.on('console', (m) => console.log('[page]', m.type(), m.text().slice(0, 400)));
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 400)));
await page.goto(pageUrl, { waitUntil: 'load', timeout: 30000 });
try {
  await page.waitForFunction(() => window.__done, null, { timeout: 600000 });
} catch {
  console.log('TIMEOUT waiting for __done');
}
const res = await page.evaluate(() => ({
  done: window.__done,
  err: window.__error || null,
  results: window.__results || null,
}));
console.log(JSON.stringify(res, null, 1));
await browser.close();
server.close();
process.exit(0);
