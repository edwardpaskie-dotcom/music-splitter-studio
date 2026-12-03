// Headless Playwright e2e for the Track 1 browser split.
//
// Usage (from the repo root):
//   node frontend/src/browsersplit/tests/browser-split.mjs
//
// The script starts the real backend (:8000) and the Vite dev server
// (:5173, COOP/COEP headers on) itself, then drives headless Chromium.
// The 66 MB model is NOT downloaded: the Hugging Face URL is routed to
// the spike's local copy of Kim_Vocal_2.onnx (same bytes — the worker
// still verifies the SHA-256).
//
// Checks:
//   1. App loads; the browser-split panel renders; capability is not
//      "blocked" on this desktop Chromium.
//   2. Capability-detection path: with the localStorage test override
//      set to "phone", the panel steers the user away and disables
//      the split button.
//   3. Progress + cancel: start a split of the 4 s test clip, see chunk
//      progress, cancel, no job is created.
//   4. Full in-browser vocals split of the 4 s clip (the spike's
//      mix441.wav); the produced vocals stem is compared against the
//      server's saved vocals.wav (spike-browser/fixtures/ref_vocals.wav,
//      job 8791ee290b33) — correlation must exceed 0.99 (the spike
//      measured 0.9976, the 16-bit quantization floor).
//   5. The vocals stem lands in the timeline and the library.
//   6. Server-split regression: the same clip still reaches Done via
//      the built-in path.
//
// Prints PASS/FAIL per check and exits non-zero on any failure.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(DIR, '..', '..', '..', '..');
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(REPO, 'spike-browser', 'node_modules', 'playwright-core'));

const MIX = path.join(REPO, 'spike-browser', 'fixtures', 'mix441.wav');
const REF_VOCALS = path.join(REPO, 'spike-browser', 'fixtures', 'ref_vocals.wav');
const MODEL = path.join(REPO, 'spike-browser', 'models', 'Kim_Vocal_2.onnx');
const BACKEND_PORT = 8000;
const FRONTEND_PORT = 5173;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(fn, timeoutMs, label) {
  const t0 = Date.now();
  for (;;) {
    try {
      if (await fn()) return true;
    } catch {
      /* retry */
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout: ${label}`);
    await sleep(1000);
  }
}

function startServer(cmd, args, cwd, label) {
  const child = spawn(cmd, args, { cwd, stdio: 'pipe' });
  child.stdout.on('data', (d) => process.stdout.write(`[${label}] ${d}`));
  child.stderr.on('data', (d) => process.stdout.write(`[${label}:err] ${d}`));
  return child;
}

/** Parse a 16-bit PCM WAV file into Float32 stereo channels. */
function parseWav16(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error(`${filePath}: not a WAV`);
  let off = 12;
  let dataOff = -1;
  let dataLen = 0;
  let channels = 0;
  let bits = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      // fmt chunk layout after the 8-byte chunk header: audioFormat(2),
      // channels(2) at +10, sampleRate(4), byteRate(4), blockAlign(2),
      // bitsPerSample(2) at +22. (An earlier draft read bits at +14 —
      // the middle of byteRate — and rejected every valid 16-bit file.)
      channels = buf.readUInt16LE(off + 10);
      bits = buf.readUInt16LE(off + 22);
    } else if (id === 'data') {
      dataOff = off + 8;
      dataLen = size;
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (dataOff < 0 || bits !== 16) throw new Error(`${filePath}: no 16-bit PCM data chunk`);
  const frames = dataLen / 2 / channels;
  const L = new Float32Array(frames);
  const R = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    L[i] = buf.readInt16LE(dataOff + i * 2 * channels) / 32768;
    R[i] = buf.readInt16LE(dataOff + (i * channels + (channels > 1 ? 1 : 0)) * 2) / 32768;
  }
  return { L, R, frames };
}

function correlation(a, b) {
  const n = Math.min(a.length, b.length);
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
  return dot / Math.sqrt(ssA * ssB || 1);
}

/** Read the browser-split vocals blob out of IndexedDB. */
async function readBrowserVocalsBlob(page) {
  return page.evaluate(async () => {
    // See the cancel check: never open the DB before it exists — a
    // bare indexedDB.open() would create it empty and poison
    // idb-keyval's store creation for the app.
    const dbs = await indexedDB.databases();
    if (!dbs.some((d) => d.name === 'mss-audio-blobs')) return { key: null, keys: [] };
    const openReq = indexedDB.open('mss-audio-blobs');
    const db = await new Promise((resolve, reject) => {
      openReq.onsuccess = () => resolve(openReq.result);
      openReq.onerror = () => reject(new Error('idb open failed'));
    });
    // Fresh profile (or a failed split): no 'blobs' store yet means
    // "no stems", not an error — see the cancel check above.
    if (!db.objectStoreNames.contains('blobs')) return { key: null, keys: [] };
    const keys = await new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', 'readonly');
      const req = tx.objectStore('blobs').getAllKeys();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error('getAllKeys failed'));
    });
    const key = keys.map(String).find((k) => k.startsWith('blob-browser-') && k.includes('vocals'));
    if (!key) return { key: null, keys: keys.map(String) };
    const blob = await new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', 'readonly');
      const req = tx.objectStore('blobs').get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error('get failed'));
    });
    const buf = await blob.arrayBuffer();
    return { key, bytes: Array.from(new Uint8Array(buf)) };
  });
}

async function main() {
  for (const f of [MIX, REF_VOCALS, MODEL]) {
    if (!fs.existsSync(f)) {
      console.error('missing fixture:', f);
      process.exit(2);
    }
  }
  const backend = startServer(
    path.join(REPO, 'backend', '.venv', 'bin', 'uvicorn'),
    ['app.main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT)],
    path.join(REPO, 'backend'),
    'backend',
  );
  // Spawn the vite binary directly (not via `npm run dev`): killing the
  // npm wrapper leaves the vite grandchild orphaned and holding the
  // port, which breaks the next run under --strictPort. --host 127.0.0.1
  // matters too: Vite's default binds [::1] only on this box, and the
  // harness (and Chromium) reach it at 127.0.0.1.
  const frontend = startServer(
    path.join(REPO, 'frontend', 'node_modules', '.bin', 'vite'),
    ['--port', String(FRONTEND_PORT), '--strictPort', '--host', '127.0.0.1'],
    path.join(REPO, 'frontend'),
    'vite',
  );
  let browser = null;
  let statusTimer = null;
  try {
    await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${BACKEND_PORT}/api/health`);
      return r.ok;
    }, 60000, 'backend health');
    await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${FRONTEND_PORT}/`);
      return r.ok;
    }, 60000, 'vite dev');
    console.log('servers up');

    browser = await chromium.launch({
      executablePath: '/home/hatch/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome',
      args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--disable-dev-shm-usage', '--no-sandbox'],
    });
    const context = await browser.newContext();
    const page = await context.newPage();
    // Log page errors as they happen (the errors[] list is only
    // printed at the end, so a timeout would otherwise hide them).
    const errors = [];
    page.on('pageerror', (e) => {
      const s = `PAGEERROR: ${String(e).slice(0, 300)}`;
      errors.push(s);
      console.log(s);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') {
        const s = `console.error: ${m.text().slice(0, 300)}`;
        errors.push(s);
        console.log(s);
      }
    });
    // Log the panel's status every 30 s: if a split stalls, the log
    // shows exactly where it stopped (this caught a real stall in
    // Dec 2026 — the split had failed with an IndexedDB error while
    // the status still read "Separating…").
    statusTimer = setInterval(async () => {
      try {
        const t = await page.textContent('[data-testid="browsersplit-status"]');
        const e = await page.textContent('[data-testid="browsersplit-error"]').catch(() => '');
        console.log(`[status-poll] ${t ?? '<none>'} | err=${e ?? ''}`);
      } catch {
        /* page gone */
      }
    }, 30000);
    // Route the Hugging Face model URL to the local copy (same bytes).
    await page.route(
      '**/huggingface.co/aaatmy/uvr-mdx-net-onnx/resolve/main/Kim_Vocal_2.onnx',
      (route) => route.fulfill({ path: MODEL, contentType: 'application/octet-stream' }),
    );

    // --- 1. App loads, panel renders, capability not blocked ---
    await page.goto(`http://127.0.0.1:${FRONTEND_PORT}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForSelector('[data-testid="browsersplit-split"]', { timeout: 30000 });
    const capText = await page.textContent('[data-testid="browsersplit-capability"]');
    check('panel renders + capability message present', (capText ?? '').length > 20, capText ?? '');
    check('capability is not blocked on desktop Chromium', !(capText ?? '').includes('needs a desktop browser'));
    const isolated = await page.evaluate(() => self.crossOriginIsolated);
    check('page is cross-origin isolated (threaded WASM available)', isolated === true);
    const splitDisabledInitially = await page.isDisabled('[data-testid="browsersplit-split"]');
    check('split disabled before a file is picked', splitDisabledInitially);

    // --- 2. Capability-detection path (forced phone profile) ---
    const page2 = await context.newPage();
    await page2.addInitScript(() => {
      localStorage.setItem('mss-browser-split-capability-override', 'phone');
    });
    await page2.goto(`http://127.0.0.1:${FRONTEND_PORT}/`, { waitUntil: 'load', timeout: 30000 });
    await page2.waitForSelector('[data-testid="browsersplit-capability"]', { timeout: 30000 });
    const capText2 = await page2.textContent('[data-testid="browsersplit-capability"]');
    check('phone profile shows the steer-away message', (capText2 ?? '').includes('needs a desktop browser'), capText2 ?? '');
    await page2.setInputFiles('[data-testid="browsersplit-file-input"]', MIX);
    const splitDisabledPhone = await page2.isDisabled('[data-testid="browsersplit-split"]');
    check('split button disabled on a phone profile', splitDisabledPhone);
    await page2.close();

    // --- 3. Progress + cancel ---
    await page.setInputFiles('[data-testid="browsersplit-file-input"]', MIX);
    await page.waitForSelector('[data-testid="browsersplit-file-info"]', { timeout: 30000 });
    await page.click('[data-testid="browsersplit-split"]');
    await waitFor(async () => {
      const t = (await page.textContent('[data-testid="browsersplit-status"]')) ?? '';
      return /Downloading|Loading|Separating/.test(t);
    }, 120000, 'split progress appears');
    const progressText = await page.textContent('[data-testid="browsersplit-status"]');
    check('progress status appears after starting', /Downloading|Loading|Separating/.test(progressText ?? ''), progressText ?? '');
    await page.click('[data-testid="browsersplit-cancel"]');
    await page.waitForSelector('[data-testid="browsersplit-status"]', { timeout: 15000 });
    const cancelText = await page.textContent('[data-testid="browsersplit-status"]');
    check('cancel reports "Split cancelled."', (cancelText ?? '').includes('Split cancelled'), cancelText ?? '');
    // NOTE: never open 'mss-audio-blobs' directly here. A bare
    // indexedDB.open() CREATES the database (empty, version 1, no
    // object stores) when it does not exist yet — and idb-keyval's
    // createStore() then cannot create the 'blobs' store (its upgrade
    // callback only runs on a version bump), so every later
    // saveAudioBlob() throws NotFoundError and the split fails with
    // "One of the specified object stores was not found." That is
    // exactly what poisoned the e2e5/e2e6 runs: the cancel check opened
    // the DB before the app ever saved a blob. Check existence with
    // indexedDB.databases() (which creates nothing) and only open
    // when the database already exists.
    const jobsAfterCancel = await page.evaluate(async () => {
      const dbs = await indexedDB.databases();
      if (!dbs.some((d) => d.name === 'mss-audio-blobs')) return [];
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('mss-audio-blobs');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(new Error('idb open failed'));
      });
      if (!db.objectStoreNames.contains('blobs')) return [];
      const keys = await new Promise((resolve, reject) => {
        const tx = db.transaction('blobs', 'readonly');
        const req = tx.objectStore('blobs').getAllKeys();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(new Error('keys failed'));
      });
      return keys.map(String).filter((k) => k.startsWith('blob-browser-'));
    });
    check('cancel leaves no browser-split stem in the library', jobsAfterCancel.length === 0, JSON.stringify(jobsAfterCancel));

    // --- 4. Full in-browser vocals split + comparison vs server stem ---
    await page.setInputFiles('[data-testid="browsersplit-file-input"]', MIX);
    await page.waitForSelector('[data-testid="browsersplit-file-info"]', { timeout: 30000 });
    const tSplit0 = Date.now();
    await page.click('[data-testid="browsersplit-split"]');
    await waitFor(async () => {
      const t = (await page.textContent('[data-testid="browsersplit-status"]')) ?? '';
      return t.startsWith('Done —');
    }, 900000, 'browser split finishes');
    const splitSeconds = Math.round((Date.now() - tSplit0) / 1000);
    check('browser split of the 4 s clip finishes', true, `${splitSeconds}s wall`);
    const doneText = await page.textContent('[data-testid="browsersplit-status"]');
    check('done status names 1 stem', (doneText ?? '').includes('1 stem'), doneText ?? '');

    const { key, bytes } = await readBrowserVocalsBlob(page);
    check('vocals stem blob saved to IndexedDB', !!key && (bytes?.length ?? 0) > 0, key ?? 'no key');
    let corrL = 0;
    let corrR = 0;
    if (bytes && bytes.length > 0) {
      const tmpOut = '/tmp/track1-e2e-vocals.wav';
      fs.writeFileSync(tmpOut, Buffer.from(bytes));
      const got = parseWav16(tmpOut);
      const ref = parseWav16(REF_VOCALS);
      corrL = correlation(got.L, ref.L);
      corrR = correlation(got.R, ref.R);
      check('browser vocals vs server vocals.wav corr > 0.99', corrL > 0.99 && corrR > 0.99, `L=${corrL.toFixed(4)} R=${corrR.toFixed(4)}`);
    }

    // --- 5. Stem in timeline + library ---
    const trackText = await page.textContent('main');
    check('vocals track appears in the timeline', (trackText ?? '').toLowerCase().includes('vocals'));
    const libText = await page.textContent('aside');
    check('vocals stem appears in the library', (libText ?? '').toLowerCase().includes('vocals'));

    // --- 6. Server-split regression (same clip, built-in path) ---
    const uploadInput = page.locator('aside input[type="file"]').first();
    await uploadInput.setInputFiles(MIX);
    await waitFor(async () => {
      const text = (await page.textContent('main')) ?? '';
      return text.includes('Done');
    }, 300000, 'server split reaches Done');
    check('server split regression: same clip reaches Done', true);

    check('zero page/console errors during the whole run', errors.length === 0, errors.slice(0, 3).join(' | '));
  } finally {
    if (statusTimer) clearInterval(statusTimer);
    if (browser) await browser.close().catch(() => undefined);
    // SIGKILL: SIGTERM leaves Vite's dev server lingering (it catches
    // SIGTERM for a graceful shutdown that never finishes once the
    // browser is gone), which then holds :5173 and breaks the next run
    // under --strictPort.
    backend.kill('SIGKILL');
    frontend.kill('SIGKILL');
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join('; '));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('E2E harness error:', e);
  process.exit(2);
});
