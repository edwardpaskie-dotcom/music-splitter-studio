# TESTLOG — Stage 1

Environment: this dev box. Python 3.12.3, Node v24.22.1, npm 10.9.4,
ffmpeg 8.1.2. No Docker, no redis-server, no GPU. 4 CPUs, ~7.7 GB RAM
(~700 MB–1 GB free at test time). 147 GB disk free.

## Backend install

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install --index-url https://download.pytorch.org/whl/cpu \
  torch==2.11.0 torchaudio==2.11.1 torchvision==0.26.0
.venv/bin/pip install -r requirements.txt
bash scripts/download_models.sh
```

Result: all installed and import-verified. Venv 1.6 GB. Models on disk
1.8 GB under `data/models/` (gitignored). Notes: torch/torchaudio must be
the matched CPU trio (torch 2.11.0 / torchaudio 2.11.1 / torchvision
0.26.0) — newer torch breaks torchaudio loading, PyPI torchaudio needs
CUDA. Demucs runs in-process via its API, not the CLI (torchaudio.save
needs torchcodec, which does not load on this box).

## Backend API tests (live, uvicorn :8000)

- `GET /api/health` → `{"status":"ok","compute":"cpu","redis":false,"queue":"local"}` ✓

### Clip 1 — synthetic 16 s WAV (numpy: 120 BPM, A-minor melody + bass line + noise-burst drums; ground truth known)

- Job `e79fefa17b95`: **done in 96.2 s** (upload → done).
- Key **A minor** (correct). BPM **117.5** (true 120).
- All 6 stems, verified as distinct valid 16.00 s PCM WAVs (ffprobe + md5/RMS):
  vocals — `audio-separator Kim_Vocal_2.onnx`; drums, bass, guitar,
  piano, other — `demucs htdemucs_6s`.

### Clip 2 — real music, Wikimedia Commons

`Fastcore and loudcore music combined example.wav` by Bingboh (4 s, CC,
https://upload.wikimedia.org/wikipedia/commons/b/b0/Fastcore_and_loudcore_music_combined_example.wav)

- Job `8791ee290b33`: **done in 37.3 s**. Key C major, BPM 117.5.
- Same 6 stems, same per-stem models. Vocals stem re-downloaded and
  ffprobe-verified (4.00 s WAV, `X-Stem-Model: audio-separator
  Kim_Vocal_2.onnx`, `content-type: audio/wav`).

### Error paths

- Bad extension → 400 ✓; unknown job → 404 ✓; oversize → 413 ✓ (tested
  with a 1 MB-limit instance on port 8001). `GET /api/jobs` lists jobs
  including ones from before a restart (persistence confirmed).

### Model fallback notes (all recorded in job `warnings`, not silent)

- audio-separator's in-library download has a hard 300 s timeout; this
  box's proxy is ~330 KB/s to GitHub releases, so models are pre-downloaded
  with curl into `data/models/` (first job failed exactly this way).
- `Kim_Vocal_2` is an MDX-Net model, not RoFormer. The true MelBand
  RoFormer model (`melband_roformer_instvox_duality_v2.ckpt`, 1.7 GB) is
  downloaded and in the try-order, but skipped on this box by a RAM guard
  (needs ~2.5 GB free). It will be attempted on a bigger machine.
- RQ path untested here (no redis-server); worker module imports fine.

## Frontend tests

```bash
cd frontend
npm install     # clean, no errors
npm run build   # tsc -b && vite build — zero errors (run twice)
npm run dev     # Vite on :5173
npm run preview # production build on :4173
```

- Build output: `dist/index.html` 0.47 kB, CSS 5.6 kB, JS 586.75 kB
  (gzip 166 kB). One non-fatal warning: chunk >500 kB (Tone +
  WaveSurfer); code-split later.
- Dev server: `curl :5173/` returns the app HTML with title
  "Music Splitter Studio" ✓. Preview serves HTML + JS assets with 200 ✓.
- Backend was not running when the frontend was first built, so the
  upload→poll→done flow was verified against a contract-conformant stub
  API in `/tmp/mss-stub/` (health 200, upload 200, poll 50% → done with
  6 stems + key/BPM, stem WAV 200, 176,444 bytes) through the Vite proxy.

## End-to-end integration (coordinator, real backend + Vite proxy)

Backend still running (PID 5009, `:8000`, `queue: local`); Vite dev
server started on `:5173`.

```bash
curl -F "file=@data/jobs/8791ee290b33/input.wav;filename=e2e-test.wav" \
  http://127.0.0.1:5173/api/upload
# poll http://127.0.0.1:5173/api/jobs/<id> every 5 s
```

- Job `c3a5ea6dd4f9` (the 4 s real clip, re-uploaded through the Vite
  proxy): `separating` → `done`, **~35 s**, progress 15 → 50 → 100.
- Result: key C major, BPM 117.5, duration 4.0 s; 6 stems
  (vocals `audio-separator Kim_Vocal_2.onnx`; drums/bass/guitar/piano/
  other `demucs htdemucs_6s`), each 705,644 bytes.
- Stem download through the proxy:
  `GET /api/jobs/c3a5ea6dd4f9/stems/vocals.wav` → 200,
  `x-stem-model: audio-separator Kim_Vocal_2.onnx`,
  `content-type: audio/wav`; ffprobe: pcm_s16le, 44100 Hz, stereo,
  4.000000 s ✓.
- Production build re-run after integration: passes, same output.

## NOT verified (honest gaps)

- No real-browser click-through test (no live-browser tool in this
  environment). Playback, waveform rendering, drag-reorder and export are
  code-complete but untested in a real browser — a manual browser pass
  with a real split job is still needed.
- RQ + Redis queue path not verified live (needs Docker). `docker
  compose up --build` has not been run anywhere (no Docker on this box).
- RoFormer vocals model not executed on this box (RAM guard; see above).

---

# TESTLOG — Stage 2

Environment: same dev box (Python 3.12.3, Node v24.22.1, ffmpeg 8.1.2,
no Docker, no redis-server, no GPU, 4 CPUs, ~6 GB RAM). Stage 1 dev
servers had stopped; both were restarted (backend :8000, Vite :5173) and
health-checked before building.

## Library + drag and drop

Files: `frontend/src/library/store.ts` (idb-keyval metadata key
`mss-library`, blobs in IndexedDB db `mss-audio-blobs`, blob-wins-then-URL
resolution), `frontend/src/components/LibraryPanel.tsx` (+ CSS),
`frontend/src/components/SecondProjectPanel.tsx` (+ CSS),
`frontend/src/dnd/dropFactories.ts` (pure), `frontend/src/dnd/TrackDropZone.tsx`
(+ CSS), `backend/app/library.py` (mounted in `main.py`).

- `npm run build` — zero errors.
- Node unit tests for the drop factories (snapToBeat, trackFromLibraryItem,
  clipFromLibraryItem): **24/24 PASS** (transpiled with tsc; esbuild is not
  installed — Vite 8 uses rolldown).
- Library backend (separate uvicorn on :8001): upload / list / fetch
  byte-identical / delete / 404 / 400 all passed; `data/library/` left
  empty after the test.

## Beat Maker

Files: `scripts/synth_samples.py`, `frontend/public/samples/` (9 WAVs +
SOURCES.md), `frontend/src/beat/samples.ts`, `frontend/src/beat/engine.ts`,
`frontend/src/beat/renderPattern.ts`, `frontend/src/components/BeatMaker.tsx`
(+ CSS), `StepSequencer.tsx`, `DrumPads.tsx`, `PianoRoll.tsx`,
`BeatMixer.tsx`, `SampleRecorder.tsx`.

- `npm run build` — zero errors (only the pre-existing >500 kB chunk
  warning).
- Starter-kit samples: ffprobe confirms all 9 are pcm_s16le 44.1 kHz mono,
  RMS 0.068–0.233, none silent. All synthesized in-repo (no third-party
  audio); see `frontend/public/samples/SOURCES.md`.
- Node unit tests (pattern math, rendering helpers): **32/32 PASS**
  (esbuild 0.28.2 via npx, /tmp/beat-test/).

## Integration

`App.tsx` rewritten (~700 lines, full read first): DndContext wraps
`.main`; LibraryPanel in the aside; Beat Maker tab renders BeatMaker +
timeline; Arrange tab renders the main timeline + SecondProjectPanel;
Mimic tab still a "coming in Stage 3" panel. Drop handling resolves blob
URLs via the store, drop time from pointer position over the drop zone
(fraction of row width × song duration, fallback playhead), snapped to the
beat grid. Beat wiring: latest saved library beat as `initialPattern`,
draft pattern in IndexedDB key `mss-beat-draft`, BPM override from Beat
Maker applies to the timeline grid (cleared on job switch). Backend
restarted to load the library router: health
`{"status":"ok","compute":"cpu","redis":false,"queue":"local"}` and
`GET /api/library/items` → `[]`.

- `npm run build` — zero errors (only the pre-existing chunk warning).

## Real-browser smoke test (headless Chromium + Playwright, Dec 1)

Chromium found in `~/.cache/ms-playwright` (chromium_headless_shell-1254);
playwright-core 1.55.0 installed in /tmp/pwtest; script
`/tmp/pwtest/stage2.mjs` (app load → Beat Maker play + save → upload 4 s
clip and wait for Done → drag saved beat onto first track → export mix
download and verify RIFF WAV → Arrange tab).

### First run — 8/10 passed

- PASS app loads; library visible; tabs present; Beat Maker tab renders;
  9 drum pads; beat plays (transport shows Pause); pattern saves to
  library; saved beat appears in library ("Untitled Beat" under Beats).
- FAIL split regression: `page.waitForSelector('.job-folder:has-text("Done")')`
  timed out after 300 s — **but the split had actually completed
  server-side**: job `45cb190f259b` (the uploaded 4 s clip) reached `done`
  with all 6 stems (vocals Kim_Vocal_2, rest demucs htdemucs_6s; key C
  major, BPM 117.5; separation 46 s), and the frontend had fetched all six
  stem WAVs. A focused repro (`/tmp/pwtest/repro.mjs`) run right after
  showed 8 job folders on load, several already "Done" and visible, and the
  new upload progressing normally — the selector matches. The first-run
  timeout was not reproduced; cause unknown (possibly a transient
  render/poll race in that run). The test was re-run with a diagnostic dump
  of the job list right after upload.
- FAIL no console/page errors: **3× PAGEERROR "No audio loaded"** —
  root cause found: `TrackRow.tsx` called `ws.zoom(zoom)` in a mount
  effect, before WaveSurfer had decoded any audio; WaveSurfer's `zoom()`
  throws when `decodedData` is null. Fixed: zoom is now applied only once
  the track is ready (`ready` flag from the WaveSurfer `ready` event).
  This was a Stage 1 bug, first surfaced by the real-browser test.

### Second run — 12/13 passed

- All Beat Maker, split-regression (Done, 6 stems, 6 rows), and
  no-console-errors checks passed (the zoom fix eliminated the
  PAGEERRORs). The DIAG dump right after upload showed only the new job
  folder (`input.wav — Separating vocals 15%`); the older jobs were not
  listed at that moment — not investigated further, since the split check
  that follows matched the new job and later runs showed the full list.
- FAIL drag beat onto track: `text=/Added .* as a new track/` never
  appeared. Diagnosed with focused repros (`/tmp/pwtest/drag-repro.mjs`,
  `drag-events.mjs`, `drag-order.mjs`): the drag itself works (pointerdown
  lands on the grip, `dragging` class + transform appear after a 40 px
  move). **Root cause was a bug in the test, not the app:** the test read
  the grip's bounding box, then called `row.scrollIntoViewIfNeeded()`,
  which moved the page — the grip shifted from y=349 to y=1023 — so the
  mouse pressed empty space (`P.muted small`, "Backend: Backend OK…")
  and no drag ever started. Fixed by scrolling both elements into view
  first and reading both boxes after all scrolling.

### Third run — drag fixed, export selector wrong (test bug)

- Drag passed: `Added "Untitled Beat" as a new track at 2.6s.`, track
  count 6 → 7, beat row shows the pattern name.
- FAIL export click: `locator('button', { hasText: 'Export mix' })`
  timed out — the button's real label is **"Export full mix as WAV"**
  (no "Export mix" substring). Test selector fixed; no app change.

### Fourth run (final) — 17/17 passed

- All checks passed in 48 s: app load, library, tabs, Beat Maker render,
  9 pads, play, save, saved beat in library, split Done, 6 stems, 6 rows,
  drag (6 → 7 tracks), export, Arrange tab, zero console/page errors.
- Export verified independently: `/tmp/pwtest/mix.wav` — ffprobe:
  pcm_s16le, 44100 Hz, stereo, **6.55 s, 1,156,028 bytes, RIFF header**.
  Expected length matches: 6 stems × 4.0 s plus the beat (2 bars at
  120 BPM = 4.0 s) dropped at 2.6 s (beat-grid snap) ends at ~6.6 s.

## NOT verified in Stage 2 (honest gaps)

- Microphone recording: implemented (getUserMedia + count-in + level
  meter) but untestable headlessly — needs a real browser with a mic.
- Drag gestures beyond the scripted Playwright mouse drag; real-browser
  drag-and-drop feel (pointer, touch) still needs a manual pass.
- RQ + Redis queue path still not verified live (no Docker on this box);
  `docker compose up` still never run anywhere.
- RoFormer vocals model still not executed on this box (RAM guard).

## Stage 3 — Mimic mode (Dec 1, frontend worker)

### What was built
- `frontend/src/mimic/` — types, pure helpers (+ vitest, 12 tests), real API
  client (`api.ts`, contract field names as specified), dev mock (`mockApi.ts`,
  gated on `VITE_MIMIC_MOCK=1` in dev only), IndexedDB persistence
  (`store.ts`: state in `mss-mimic-v1`, take audio in `mss-audio-blobs`),
  `TakeRecorder.tsx` (mic + 4-beat count-in + level meter, adapted from
  SampleRecorder), `MimicPanel.tsx` + `MimicPanel.css`.
- Mimic tab replaces the Stage 3 placeholder in `App.tsx`: stem selector
  (vocals first), Detect, sound blocks on a dedicated strip (overlapping
  chord notes stack into lanes), click a block to hear only that sound
  (stem slice via AudioContext), record/score/accept/accept-anyway/try-again/
  auto-tune/skip/redo, adjustable threshold (default 70), progress header
  ("N of M sounds done"), prev/next/jump, export rebuilt track (downloads
  the WAV and saves it to the library as a recording, then confirms via
  GET /api/library/items).
- `npm test` (vitest, added as a devDep + `test` script) — 12/12 pass.
  `npm run build` — zero errors. `npm run lint` — 0 errors, 2 warnings in
  MimicPanel (set-state-in-effect, same class already used in App.tsx).

### Real-browser smoke test (headless Chromium + Playwright, /tmp/pwtest/stage3.mjs)
- Mock mode (`VITE_MIMIC_MOCK=1` on :5174): **19/19 passed** — app load,
  Mimic tab, detect (12 blocks incl. a chord stack), block click -> detail,
  synthetic take -> score 59 with full breakdown -> accept, skip, rebuild
  downloads a valid WAV (194,088 bytes, RIFF header), rebuilt track in the
  library, reload restores blocks + progress, Split/Beat Maker tabs still
  render, zero console/page errors.
- Real-backend mode (:5173): **7/7 passed** — detect on the bass stem finds
  the 1 real note (C2, 3.09–3.18s, confidence 18%, model librosa-pyin),
  block click -> detail panel, zero console/page errors.
- Real endpoints verified by curl (backend worker's code, landed mid-test):
  detect 200 (contract shape; 0 sounds on vocals/piano/guitar/drums/other
  of this synthetic 4s clip, 1 on bass); score 200 (74.7 for a C2 sine,
  89.7 for an A4 sine, breakdown included); autotune 200 for a clear A4
  take; rebuild 200 (`wav_b64`, duration 4.0, sounds_placed 1) and the
  rebuilt track is saved server-side as a library recording
  ("Mimic — bass (e86649)", model mimic-rebuild).

### Bugs found and fixed while testing (pre-existing, Stage 1/2 code)
- **Fresh-profile restore race (App.tsx):** the mount-time autosave wrote
  the default empty state to IndexedDB, and a second StrictMode run of the
  load effect read that empty snapshot back, clobbering the server job list
  (14 jobs -> 0) and the active tab (Mimic -> Split a Song). Fixed with a
  `hydratedRef` guard: autosave is skipped until the persisted state has
  been read back. Same pattern already guards the library save.
- **Duplicate library keys (App.tsx backfill):** the StrictMode double
  effect run computed the same `missing` items twice and appended both
  copies (React duplicate-key console errors for every song/stem). Fixed
  by deduping inside the `setLibItems` updater by id.

### NOT verified in Stage 3 (honest gaps)
- Microphone recording: implemented (getUserMedia + count-in + level
  meter) but untestable headlessly — needs a real browser with a mic. The
  score/accept/rebuild flow was verified headlessly with a synthetic take
  (mock) and with curl-generated WAVs (real backend).
- Real-backend score/autotune/rebuild through the UI (not just curl):
  needs a real take, i.e. the mic pass above.
- Autotune 400s on very low takes: the backend returns "No dominant pitch
  found in take (silent or unvoiced); nothing to tune" for a 65 Hz C2 sine
  (0.35s); a clear 440 Hz take autotunes fine (200, valid WAV). Backend
  pitch-detection edge on low frequencies — flagged to the coordinator.
- The live detector finds 0 sounds on most stems of the synthetic 4s test
  clip (vocals/piano/guitar/drums/other); only bass yields 1 note at 18%
  confidence. A real song with sung vocals still needs a live detect pass.
- The mock (`src/mimic/mockApi.ts`, `VITE_MIMIC_MOCK=1` gate) should be
  deleted once the real endpoints are trusted; it is never used in
  production builds.

---

# TESTLOG — Stage 3 (backend: Mimic mode)

Environment: same dev box (Python 3.12.3, ffmpeg 8.1.2, no Docker,
no redis-server, no GPU, 4 CPUs, ~7.9 GB RAM, ~700 MB–1.5 GB free at
test time). Backend restarted to load the new router (uvicorn :8000);
Vite :5173 untouched. Test clips synthesized with numpy
(`/home/hatch/bp-test/make_clips.py`): 4 s melody A4 0–1 s / C5 1–2 s /
E5 2–3 s / silence 3–4 s, plus 1 s takes (A4 440 Hz, A4 +100 cents
466.16 Hz, C5 523.25 Hz, 0.5 s A4, A4 square wave, silence). A fake job
`mimictest1` (job.json + the melody as `vocals.wav`) stands in for a
split job with known ground truth.

## New files

`backend/app/mimic.py` (detection, scoring features, auto-tune,
rebuild), `backend/app/mimic_scoring.py` (pure scoring math),
`backend/app/mimic_routes.py` (4 endpoints, mounted in `main.py`),
`backend/tests/test_mimic_scoring.py`. `requirements.txt`: added
`torchcrepe==0.0.24`, `pytest==9.2.0` (dev).

## Basic Pitch — tried, does not run on this box

- `pip install basic-pitch` (dry run): resolver backtracks through
  every version and fails. basic-pitch 0.4.0 pins
  `tensorflow>=2.4.1,<2.15.1`, and no tensorflow <2.16 wheel exists for
  Python 3.12 any more (`ERROR: Could not find a version that satisfies
  the requirement tensorflow<2.15.1,>=2.4.1`). It also pins
  `resampy<0.4.3` while librosa 0.11 ships resampy 0.4.3.
- Scratch attempt (`/home/hatch/bp-test/libs`, NOT in the app venv):
  `pip install --target ... --no-deps basic-pitch==0.4.0
  tensorflow==2.16.1 mir-eval pretty-midi resampy==0.4.2` — 1.7 GB.
  First attempt died on `/tmp` (512 MB tmpfs) filling during the
  590 MB TF wheel download (`OSError: [Errno 28]`); retried with
  `TMPDIR` on /home. Import then failed on missing transitive deps
  (`mido`, `wrapt`) because of `--no-deps`; installing TF 2.16.1's
  full dep tree into the scratch dir succeeded (keras 3.15.1,
  protobuf 4.25.9, numpy 1.26.4, …).
- **Final verdict — incompatible both ways (measured Dec 1):**
  with scratch-first `PYTHONPATH` (numpy 1.26.4), the venv's scipy
  (built for numpy 2) fails — `AttributeError: module 'numpy' has no
  attribute 'long'`. With venv-first `PYTHONPATH` (numpy 2.2.1),
  TF 2.16.1 fails — `AttributeError: np.complex_ was removed in the
  NumPy 2.0 release`. TF 2.16 needs numpy <2; the rest of this app's
  stack needs numpy 2. Basic Pitch therefore cannot coexist with
  this app's venv. Standalone check (system python, scratch only):
  `import tensorflow` works — **12.8 s, peak RSS 480 MB** for the
  import alone, before any model loads — so even a separate
  Basic Pitch service would be very tight on this box (~1.5 GB
  available). Not pursued further: the pyin fallback is built,
  tested, and documented, and the task says not to force it.
- Decision either way: detection ships as librosa pyin
  (`model: "librosa-pyin"`), monophonic by design. `mimic.py` tries
  Basic Pitch first whenever it is importable and falls back to pyin
  on any failure, so a machine where it installs gets polyphonic
  detection with no API change.

## torchcrepe — measured, tiny model used

- `pip install torchcrepe` → 0.0.24, deps already satisfied (torch,
  librosa), weights bundled in the package (no download).
- Fresh process, 2 s sine (440 Hz then 523 Hz), model "full":
  import 0.5 s, predict **24.7 s**, peak RSS **701 MB**, median f0
  478 Hz (correct for the mixed clip). Too slow for interactive
  scoring — NOT used.
- Same clip, model "tiny": first call 4.5 s (model load), warmed
  **0.5 s per 1 s of audio**, peak RSS **460 MB** (whole process,
  torch included), median f0 within **6 cents** on 440/523 Hz sine
  tones, periodicity 0.92–0.96. **Tiny is what scoring uses**, with a
  librosa-pyin fallback if torchcrepe ever fails (`pitch_model` in
  the score response says which ran).

## Detection (librosa pyin) — live curl

- `POST /api/mimic/detect {"job_id":"mimictest1","stem":"vocals"}`
  → 3 sounds, **exactly the ground truth**: A4 0.000–0.975,
  C5 1.022–1.974, E5 2.020–3.065, confidence 0.985 each; 4.7 s wall
  (first call, includes librosa import), peak RSS 274 MB for the
  test process. In-process repeat: 7.0 s wall.
- Real split job `e79fefa17b95` (16 s synthetic clip, Stage 1):
  bass stem → A2/E2/G2 notes, piano stem → A4/C5/E5/G4 notes — both
  match the clip's known bass line / melody; vocals + guitar stems →
  `[]` (correct: that clip has no vocals/guitar, those stems are
  near-silent leakage).
- Real split job `8791ee290b33` (4 s loudcore) vocals stem → `[]`.
  Verified correct, not a bug: the stem is near-silent (peak 0.0005,
  RMS 6.9e-05, pyin voiced_prob median 0.01) — Kim_Vocal_2 removed
  everything; there is nothing to mimic.
- `{"file": "<library item id>"}` path also verified: detect on the
  rebuilt library item below recovered A4 at 0 s and C5 at ~2.0 s.
- Error paths: unknown job 404, unknown stem 404, `stem: "../input"`
  400, `{}` 400.

## Scoring — live curl (target = melody s1: A4, 0–0.975 s)

- In-tune A4 sine take (with `job_id`+`stem` for tone): **score 98.9**,
  cents +6.3, timing 23.2 ms, length_ratio 1.026, tone 1.0. First call
  9.9 s (CREPE warm-up), later calls ~1.6 s.
- +100-cent take (466.16 Hz): cents +106.3, pitch breakdown 0,
  **score 58.9** (timing/length/tone still high — correct, the take
  was on time and the same timbre).
- Silence take: **score 0.0**, `pitch_measurable: false`,
  `timing_measurable: false`, length_ratio 0.0. (A librosa-trim quirk
  first gave silence a 94.9 length score — trim returns the whole
  array for all-zero input; fixed by returning 0.0 for near-silence
  in `trimmed_duration`, and by forcing total 0 when no pitch is
  measurable so the neutral tone component cannot gift a silent take
  10 points.)
- 0.5 s take, frontend's exact call shape (`file` field, no job_id):
  score 75.0, length_ratio 0.513, breakdown length 2.6,
  `tone_available: false`, tone 0.5 (neutral — frontend sends no
  target audio; see README).
- Square-wave A4 vs sine target: tone **0.81** after dropping MFCC
  coefficient 0 (with c0 it was 0.97 — the metric could not tell a
  sine from a square wave; measured cos 0.941 with c0 vs 0.618
  without; a 6 dB level change stays at ~1.0).
- Error paths: missing `target_pitch_midi` 422, undecodable WAV 400.

## Auto-tune — live curl

- `POST /api/mimic/autotune` C5 take → A4: 200, WAV 44.1 kHz mono
  1.0 s, `X-Semitones-Shifted: -3.0`. Scoring the tuned file vs A4
  gives cents **+7.9** (was ~+300) — end-to-end verified through the
  score endpoint. (First attempt 500'd: `freq_to_midi` used
  `math.log2` on a numpy array in `dominant_pitch_midi` — same bug
  class as in detection, fixed with numpy; a `freq_to_midi` array use
  in `_detect_pyin` was fixed the same way.)
- Silence take → 400 "No dominant pitch found".

## Rebuild — live curl

- `POST /api/mimic/rebuild` with takes s1 (A4 sine) + s3 (C5 sine) +
  bogus s99: `sounds_placed: 2`, `skipped_ids: ["s99"]`,
  duration 4.0, `library_item_id: ca7e4f54a7e5`. 1.9 s wall.
- Rebuilt WAV verified (ffprobe: pcm_s16le, 44100 Hz, mono, 4.0 s):
  RMS 0.352 in 0–0.9 s (A4, FFT peak 440.0 Hz), **0.000** in the
  1.0–2.0 s gap, RMS 0.354 in 2.1–3.0 s (C5, FFT peak 523.8 Hz),
  0.000 in the tail — sample-accurate placement, silence elsewhere.
- Library save verified: `GET /api/library/items` lists
  `Mimic — vocals (mimict)` (recording, 4.0 s).
- Error paths: bad base64 400, empty takes 400.

## Unit tests

```bash
cd backend && .venv/bin/python -m pytest tests/ -q
```

**13/13 PASS** (`tests/test_mimic_scoring.py`: cents/midi conversions,
all four component curves, weights 40/25/15/20, perfect take = 100,
sharp+late take composition, silence = 0 with flags, no-target-audio
neutral tone, bounds).

## Regression (existing endpoints, after the Stage 3 change)

- `GET /api/health` → `{"status":"ok","compute":"cpu","redis":false,"queue":"local"}`
- `GET /api/jobs/8791ee290b33` → done, 6 stems; `GET /api/jobs` → 15 jobs
- `GET /api/jobs/8791ee290b33/stems/vocals.wav` → 200,
  `X-Stem-Model: audio-separator Kim_Vocal_2.onnx`
- `GET /api/library/items` → 2 items (incl. the rebuild above)

## NOT verified in Stage 3 (honest gaps)

- Basic Pitch inference was never measured end to end: the model
  cannot run in this app's venv (numpy 1 vs 2 conflict, proven both
  directions above) and was not pursued further.
- The Mimic frontend tab against these endpoints (separate worker's
  job); the backend was verified with curl only.
- Real-voice takes (all takes above are synthesized sine/square
  tones); microphone recording still needs a real browser with a mic.
- RQ + Redis queue path still not verified live (no Docker on this
  box). Detection/scoring run synchronously in-process (short stems
  are seconds); the existing split-job queue was not reused for
  Mimic because the contract is request → response.

## Stage 3 — coordinator integration (Dec 1, 2026)

Both workers' code integrated by the coordinator. Two contract gaps found
and fixed in the frontend (files: `frontend/src/mimic/api.ts`,
`types.ts`, `MimicPanel.tsx`, `mockApi.ts`):

1. **Tone was neutral in the UI.** `scoreTake()` never sent `job_id`/`stem`,
   so the backend had no target audio and returned tone 0.5 /
   `tone_available: false`. The score call now sends both; verified live:
   an in-tune A2 take scores tone 0.952 with `tone_available: true`.
2. **Silent takes read as "in tune".** The backend returns `cents: 0.0` /
   `timing_ms: 0.0` for silence with `pitch_measurable: false`, but the
   `ScoreResult` type had no measurability flags and the UI printed the
   0.0 values. The type now carries `pitch_measurable` /
   `timing_measurable` / `tone_available` (+ `pitch_model`, `target_freq`),
   and the UI shows "no pitch detected" / "no onset detected" /
   "not compared" instead. Verified live: silence scores 0.0 with
   `pitch_measurable: false`.

### Coordinator end-to-end test (script `/tmp/mimic_e2e.py`, all curl, real backend)

- Fresh split of the 4 s test clip through the API: done in 41 s,
  key C major, BPM 117.5, 6 stems (Stage 1 regression still green).
- Detect on the 16 s clip (job `e79fefa17b95`, A minor), bass stem:
  16 sounds in 3.6 s, model `librosa-pyin` (A2/E2/G2 pattern, exact).
- Score of a synthetic in-tune A2 take (110 Hz sine, target length):
  **98.7**, cents +3.6, timing 23.2 ms, tone 0.952, `tone_available: true`.
- Silence take: score 0.0, `pitch_measurable: false`.
- Rebuild with the accepted take: `sounds_placed: 1`, duration 16.0 s,
  saved as library item `2e836aa069e9`; ffprobe confirms valid WAV
  (pcm_s16le, 44.1 kHz, stereo, 16.000000 s). **ALL E2E CHECKS PASSED.**

### Headless-browser tests (Playwright + chromium headless shell)

- Real backend (`/tmp/pwtest/stage3-coord.mjs`, :5173): **12/12 PASS** —
  app loads, job `synth.wav` selectable, Mimic detect finds 16 blocks
  (first A2), block click opens the record flow, no mock badge,
  Beat Maker renders, zero console/page errors.
- Mock flow after the coordinator fixes (`/tmp/pwtest/stage3-mock.mjs`,
  :5174, `VITE_MIMIC_MOCK=1`): **10/10 PASS** — mock detect (40 blocks),
  synthetic take → Score it (94/100, breakdown with tone % match, no
  false "no pitch detected") → accept → "1 of 40 sounds done" → export
  rebuilt track downloads a valid RIFF WAV (194,088 bytes), zero errors.
- One test-script bug on the way (not an app bug): the first mock run
  stalled because the script skipped the recorder's second step — after
  "Use synthetic take" renders the tone you must click "Use this take"
  to submit it.

### Known limit found during integration — knife-edge detection

The fresh 4 s clip's bass stem detects **0 sounds**, while the identical
input split earlier (job `e866495e22e7`) detects **1** (C2, 3.09–3.18 s).
Both stems measure nearly identically (peak 0.4165 vs 0.4147,
RMS 0.0255 vs 0.0282). The note is exactly 90 ms long — the detector's
minimum run length — so tiny numeric differences between split runs flip
it in/out. Detection is fine on real content (16/16 bass + piano notes
on the 16 s clip), but borderline ~90 ms notes are unstable run to run.
Monophonic pyin collapses chords to the dominant note; detection is
capped at the first 120 s (`truncated` flag).

### Still NOT verified (honest gaps, unchanged)

- Microphone recording and scoring of a real voice take (all takes here
  are synthesized tones; mic needs a real browser + mic).
- Basic Pitch inference end to end (cannot install in this venv; see the
  backend section above). Real-song vocals detection still needs a live
  pass on sung vocals — synthetic clips have near-silent vocals stems
  (correctly returning zero sounds).
- Auto-tune on very low takes: 400s with "No dominant pitch found" on a
  65 Hz C2 sine (clear 440 Hz take works, re-scores at +7.9 cents).
- RQ + Redis path and `docker compose up` (no Docker/Redis on this box).
- Only one vite dev server can run per project dir (`vite:command-lock`);
  the mock run needed the :5173 server stopped first.

---

# TESTLOG — Music AI (Moises) BYOK split (Dec 3, 2026)

Environment: same dev box. No real Music AI API key exists — everything
below is verified against the official docs + a mocked API. A live pass
with a real key is still needed (see "NOT verified").

## API contract (verified against music.ai docs, Dec 3 2026)

- Base `https://api.music.ai/v1`; auth is the **raw** API key in the
  `Authorization` header (the auth doc's curl shows
  `Authorization: your-api-key-here` — NOT `Bearer `).
- `GET /application` -> `{id, name}` (key validation only; NO
  balance/usage endpoint exists in the API reference).
- `GET /workflow?size=100` -> `{workflows: [{id, name, slug, description,
  createdAt, updatedAt}]}` — the auth-gated discovery mechanism for the
  `music-ai/` template workflows. No template slug for musical stems is
  published in the docs, the SDKs (only `music-ai/generate-chords`,
  `music-ai/isolate-drums`, `music-ai/stems-vocals-accompaniment` appear
  as examples), or the marketing pages — so the app discovers the list
  with the user's own key and auto-selects a slug/name matching
  stem/separation, with an editable slug field as fallback.
- `GET /upload` -> `{uploadUrl, downloadUrl}`; `PUT` file bytes to
  `uploadUrl` with `Content-Type` = the file's MIME type (no auth header
  — signed GCS URL); `POST /job {name, workflow, params: {inputUrl}}` ->
  `{id}`; poll `GET /job/:id` until `SUCCEEDED`/`FAILED`
  (`QUEUED|STARTED|SUCCEEDED|FAILED`; `result: {<stem>: <url>}`;
  `error: {code, title, message}` — documented codes BAD_INPUT, TIMEOUT,
  INTERNAL_ERROR; no out-of-credits code is documented, so the app treats
  HTTP 402/403 as the credits case).
- Pricing (music.ai/pricing, Dec 3 2026): each musical stem $0.07/min;
  Pay as you go $0 to start, 2 concurrent jobs, 48h storage;
  Professional $25/mo incl. $25 credit, 10 concurrent jobs.
- **Bundle question — answered NO:** the "Clean up stems" module
  ($0.07/min, vocals+bass+drums+guitars+keys) does NOT output 5 stems
  from a mix — it is a cleanup pass for already-separated stems (per an
  independent review + the module's own framing). There is no $0.42/song
  bundle. Honest cost: 6 stems x $0.07/min = $0.42/min of audio
  ($1.26 per 3-min song). Whether the all-in-one Musical Stems module
  bills once or per output stem is not stated on the pricing page; the
  app's estimate uses per-stem billing (conservative) and says so.
- Stem mapping: Musical Stems module outputs vocals, bass, drums,
  guitars, keys, piano, strings, wind, other; the app imports vocals,
  drums, bass, guitar (from `guitars`), piano, other. Keys/strings/wind
  are returned but not imported in this version. Note the module DOES
  separate strings and wind out of "other", which the built-in splitter
  cannot.

## What was built

Files: `frontend/src/musicai/api.ts` (REST client), `keyStore.ts`
(sessionStorage default, opt-in localStorage, Forget wipes both),
`stems.ts` (pure mapping + cost estimate), `MusicAiPanel.tsx` +
`MusicAiPanel.css` (key field, Connect/Forget, workflow select + editable
slug, file picker, cost estimate, progress + cancel, out-of-credits
message with pricing link), `helpers.test.ts` (vitest).
`App.tsx`: panel rendered at the top of the Split tab; `handleMusicAiDone`
saves stem blobs to IndexedDB (`blob-musicai-<jobId>-<stem>`), builds a
local `Job` (`musicai-<musicAiJobId>`, model `music-ai`), tracks via the
existing `trackForStem`, and library stem items with `blobId`; the mount
effect now loads persisted state + library together and re-resolves
Music AI track URLs from the blobs BEFORE first render (an earlier
post-mount rehydration attempt let WaveSurfer fetch dead blob: URLs and
log 12 ERR_FILE_NOT_FOUND errors — fixed by the restructure; the errors
are gone in the final run). Server split path untouched.

## Tests

- `npm test` (vitest): **25/25 PASS** — 12 Mimic (unchanged) + 13 new
  Music AI helpers (stem mapping incl. guitars->guitar, extras ignored,
  missing-stem reporting, $1.26/3-min cost, workflow auto-pick).
- `npm run build`: zero errors (only the pre-existing >500 kB chunk
  warning). `npm run lint`: 0 errors; 10 warnings, one new
  (set-state-in-effect in the panel's mount auto-connect — same class
  already used in App.tsx/MimicPanel).
- Headless-browser test (`/tmp/mss-musicai/musicai.mjs`, Playwright +
  chromium headless shell, Music AI fully mocked, real backend :8000):
  **24/24 PASS** — panel renders; split disabled pre-key; connect shows
  "Connected as Test App"; key in sessionStorage only by default;
  workflow auto-selected to `music-ai/musical-stems` from a 3-workflow
  list; remember-on writes localStorage too; Forget wipes both storages
  and the input; cost estimate "about $0.03" for the 4 s clip; mocked
  split completes to Done (polled QUEUED->STARTED->SUCCEEDED); job POST
  used the discovered slug + signed download URL; every Music AI call
  sent the raw key (no `Bearer` prefix); no key sent to the app backend;
  imported job duration is the measured 4.0 s; all 6 stems in the
  timeline and the library; stems survive a page reload (persisted state
  + blob rehydration, zero console errors); 402 -> "Out of credits" with
  a link to music.ai/pricing; 401 -> invalid-key message and split stays
  disabled; server-split regression: the 4 s clip still reaches Done via
  the built-in path.
- First run: 22/23 — the cost-estimate check read the file info before
  `decodeAudioData` finished (test timing, not an app bug; fixed by
  waiting for the estimate text) and the reload showed the 12 dead-blob
  console errors (real app wart; fixed by the load restructure above).

## NOT verified (honest gaps)

- No live call to Music AI has ever been made (no key). Unverified with
  a real key: the workflow slug discovery returns, the signed-URL PUT
  from a browser, stem downloads from cdn.music.ai (CORS there is
  unverified — the earlier research verified CORS only on api.music.ai),
  the real per-song charge, and the exact 402/out-of-credits behaviour.
  The first real split needs a key from the Music AI dashboard (Pay as
  you go, $0 to start).
- Microphone recording still untested headlessly (pre-existing gap).
- RQ + Redis path and `docker compose up` still never run (pre-existing).

## Track 1 — Split in browser (Dec 3, 2026)

Branch `track1-browser-split` (from master 10104fa). Headless Chromium
(chromium-1254) + SwiftShader WebGPU; no real GPU. Full environment
notes in `frontend/src/browsersplit/probes/README.md`.

### What was built

- `frontend/src/browsersplit/`: `splitWorker.ts` (module Web Worker,
  onnxruntime-web 1.22.0), `mdx.ts` (Kim_Vocal_2 pipeline ported from
  the spike), `roformer.ts` (shared MelBand + BS-RoFormer host pipeline),
  `dsp.ts`/`fft.ts` (STFT/iSTFT, kissfft-js), `modelCache.ts` (Cache API
  + SHA-256), `capability.ts`, `wav.ts`, `BrowserSplitPanel.tsx`.
  App.tsx: 5 minimal hunks (import, `isBlobJobId`, dead-blob re-resolve
  generalised to `browser-` jobs, `handleBrowserSplitDone`, panel
  render). `vite.config.ts`: COOP/COEP headers + ort-wasm plugin (copies
  the 4 ORT wasm files to `public/ort/`, gitignored) + dev middleware
  serving `/ort/*` raw (see the two bugs below).
- `frontend/src/browsersplit/probes/`: headless probes
  (`run-probe.mjs melband | bsroformer | load | workertest`) and
  `frontend/src/browsersplit/tests/browser-split.mjs` (Playwright e2e).

### Model serving (verified Dec 3, 2026)

- Kim_Vocal_2 fetched at runtime from
  `https://huggingface.co/aaatmy/uvr-mdx-net-onnx/resolve/main/Kim_Vocal_2.onnx`
  (SHA-256 `ce74ef3b…cde9c8b`, 66,759,214 bytes). curl: final CDN response
  carries `access-control-allow-origin: *`. Cloudflare Pages caps a
  single asset at 25 MiB (verified against
  developers.cloudflare.com/pages/platform/limits/), so the model is NOT
  bundled; it is cached in the Cache API + checksum-verified. Never
  committed to git.

### MelBand verdict: NOT shipped (official prebuilt does not load in ORT Web)

- musetric student
  (`huggingface.co/musetric/mel-band-roformer-duality-student-onnx`,
  Apache-2.0; graph 5,539,495 B SHA-256 `0198c50e…a594`, data
  213,244,940 B SHA-256 `d7bea7fa…c335b`; opset 23 / IR 10, fp16 weights,
  T=1100): session creation fails in ORT Web 1.22.0, 1.23.2 and 1.31.1,
  WebGPU and WASM, with `Failed to load external data file
  "duality_student_core_t1100.onnx.data", error: Module.MountedFiles is
  not available` — the `.data` file is never fetched. Python ORT 1.23.2
  loads the same files fine (native FS), so it is Web-specific.
  Down-converting to opset 22 is impossible: the graph uses
  `RMSNormalization` (140 nodes), introduced in opset 23.
- Single-file repack (weights inlined, 218,748,727 bytes, verified zero
  external tensors anywhere): loaded ONCE in ORT Web 1.22 WASM (12.4 s),
  then failed consistently on 1.22 and 1.31.1 (1.5–2.8 s) with `failed
  to load external data file: /models/duality_student_core_t1100_single.onnx`.
  Control: the opset-17 teacher export (861 MB) loads in ORT Web 1.22
  WASM, and Kim_Vocal_2 loads — so the failure is specific to this
  export/size, not RoFormer graphs generally. `ENGINE_FLAGS.melband`
  stays false; the worker path is implemented behind the flag.

### BS-RoFormer verdict: NOT shipped (session creates, run fails)

- `silverdaw/bs-roformer-rhythm-onnx` (MIT; single fp16 graph,
  269,457,840 bytes, opset 17; inputs `spec_real`/`spec_imag` float32
  `[1,2,1025,801]`; outputs `[1,4,2,1025,801]`; stem order
  drums/bass/other/vocals; 8 s window). Session creation: WebGPU 12.1 s,
  WASM 10.8 s (ORT Web 1.22, headless Chromium). Run failures: WebGPU
  and WebGPU+WASM — `Concat` pipeline: `The number of storage buffers
  (63) in the Compute stage exceeds the maximum per-stage limit (8)`
  (SwiftShader limit; real-GPU behaviour unverified). Pure WASM (4
  threads): bare C++ number after ~10–15 s of compute, no ORT log
  output. Same window natively in Python ORT 1.22 gets OOM-killed on
  this box — memory is the likeliest cause but not proven from the
  browser's silent failure. `ENGINE_FLAGS.bsroformer` stays false.

### Guitar/piano decision

No in-browser source exists — NOT faked. The panel returns vocals only
(and says so); guitar/piano stay server/API-only. They are not folded
into "other".

### Tests

- Vitest: **42/42 pass** (3 files) on this branch — musicai 13, Mimic
  12, browsersplit 17 new — including 17 new browser-split tests
  (STFT/iSTFT round trip corr > 0.999, MDX chunk counts,
  assemble/split round trip, identity-runner reconstruction corr > 0.99,
  cancellation, RoFormer packing/windows, capability cases, WAV header,
  SHA-256 vector).
- `npm run build`: passes (tsc + vite; pre-existing >500 kB chunk
  warning only). `npm run lint`: **0 errors, 11 warnings** (all
  pre-existing, none in browsersplit files).
- Headless Playwright e2e (`browser-split.mjs`, real backend :8000 +
  Vite dev :5173, HF model URL routed to the local spike copy):
  **17/17 checks pass** — panel renders, capability not blocked,
  cross-origin isolated, split disabled pre-file, phone profile
  steer-away + disabled split, progress + cancel (no stem left), full
  4 s browser split finishes (**89 s wall**), Done names 1 stem, vocals
  blob in IndexedDB, **browser vocals vs server vocals.wav corr L=0.9955
  R=0.9957** (> 0.99; spike measured 0.9976, the 16-bit quantization
  floor), vocals in timeline + library, server-split regression reaches
  Done, zero page/console errors.
- Nested-worker repro (`workertest` probe): a module worker creates the
  Kim_Vocal_2 session from bytes with 4 threads in 3.1 s on the plain
  static server — module workers + pthreads work; the Vite-dev hang
  below was Vite-specific, not a worker limitation.

### Two real bugs found by the e2e (both fixed, both in this branch)

1. Vite dev returns HTTP 500 for `/ort/*.mjs?import` ("should not be
   imported from source code") — every browser split failed with `no
   available backend found ... Failed to fetch dynamically imported
   module`. Fixed: the Vite plugin now serves `/ort/*` straight from
   disk in dev (query string ignored).
2. Chrome blocks the Emscripten pthread module workers with
   `net::ERR_BLOCKED_BY_RESPONSE` unless the `/ort/` responses carry
   `Cross-Origin-Embedder-Policy: require-corp` themselves — a dynamic
   `import()` of the same URL works, only the worker load needs it.
   Session creation hung silently for 600 s before this was found.
   Fixed in the same dev middleware. Production (static `dist/ort/`)
   needs neither workaround.
3. Harness bug (test-only, also fixed): the cancel check did a bare
   `indexedDB.open('mss-audio-blobs')`, which CREATES the database empty
   (v1, no stores); idb-keyval then cannot create the `blobs` store, so
   every later `saveAudioBlob` threw NotFoundError and the split failed
   after chunk 1 with `One of the specified object stores was not
   found.` The harness now checks existence with
   `indexedDB.databases()` and only opens when the DB exists. The app
   itself was never the problem — but note the footgun: anything that
   opens that DB name directly before the app saves a blob will poison
   it the same way.

### NOT verified (honest gaps)

- No real-GPU run of any browser model; MelBand WebGPU and BS-RoFormer
  on a real GPU unverified (all SwiftShader). A 3-minute song's browser
  time on a real laptop is estimated from ~31× real-time, not measured.
- No real phone tested (phone behaviour is by capability detection
  only). The Hugging Face mirror is a community copy, not an official
  UVR host.

## Stage 4 — AI extras (Gemini BYOK) + Spotify (Dec 3, 2026, track2-stage4)

### What the AI toggle actually was before this change

It existed, but it was a placeholder — not missing, not a real feature.
`App.tsx` held `aiExtras` state (default `false`, persisted in
idb-keyval), a top-right checkbox labelled "AI extras: On/Off" with the
title "When off, nothing is sent anywhere. Stage 2 has no external AI
service.", and `toggleAi` only flipped the state and, when turning on,
set the note "AI extras are ON, but Stage 2 has no external AI service
— nothing is sent anywhere." No panel, no service, no network. There
were zero Spotify/Gemini mentions anywhere in the code or docs, and no
`aiToggle`/`aiEnabled` identifiers (the state is `aiExtras`/
`setAiExtras`). This track made the toggle real: the AI panel is
mounted only while it is on, so nothing external can happen while it
is off — no key is read, no fetch is made, no audio is sent anywhere.

### Browser-direct verification (live, Dec 3, 2026 — no key needed)

- **Gemini**: CORS preflight (OPTIONS, origin http://localhost:5173) to
  `generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent`
  returns `Access-Control-Allow-Origin: http://localhost:5173` and
  `Access-Control-Allow-Headers: content-type,x-goog-api-key`. A POST
  with a fake key returns HTTP 400 "API key not valid" WITH the CORS
  header, so the browser can read the error. Raw fetch with the
  `x-goog-api-key` header works; the OpenAI-compatible endpoint
  (/v1beta/openai/...) does NOT (preflight lacks CORS headers), and the
  JS SDK adds headers that break the preflight on some endpoints.
- **Model**: `gemini-3.8-flash` is the current Flash model (Google's Nov
  2, 2026 release notes: `gemini-2.5-flash` deprecated Dec 1, 2026 and
  auto-routes to `gemini-3.5-flash-lite`). No `temperature`/`top_p`/
  `top_k` are sent — deprecated/ignored on 3.x models.
- **Spotify oEmbed**: `GET https://open.spotify.com/oembed?url=<track>`
  returns 200 with `Access-Control-Allow-Origin: *` (verified live with
  track 4uLU6hMCjMI75M1A2tKUQC — "Never Gonna Give You Up", title +
  thumbnail + iframe_url). No auth, no login.

### What was built

Files: `frontend/src/ai/gemini.ts` (REST client: `validateKey` via GET
model resource, `generateText` via POST :generateContent, error kinds
invalid-key/quota/blocked/network/api), `keyStore.ts` (same pattern as
Music AI: sessionStorage default, opt-in localStorage, Forget wipes
both; separate storage keys so the two providers can never be
confused), `prompts.ts` (pure prompt builders), `AiExtrasPanel.tsx` +
`.css` (key field, Connect/Forget, Describe + Mix suggestions),
`spotify.ts` (URL parsing + oEmbed client, pure + mocked-fetch),
`SpotifyPanel.tsx` + `.css` (paste link, title/art, embed iframe,
Open in Spotify, save-to-library), `helpers.test.ts` (vitest).
`App.tsx`: toggle now mounts/unmounts the panel (stale "Stage 2 has
no external AI service" note removed); Spotify panel on the Split tab;
`openLibraryItem` opens `spotify` items in a new tab. `shared/stage2.ts`:
new `LibraryKind 'spotify'` + `spotifyUrl` field (metadata-only
reference, no audio). `LibraryPanel.tsx`: honest tooltip for Spotify
items. Stages 1–3, the server split and the Music AI path untouched
(their files were not modified).

The extras are TEXT ONLY: Gemini receives the selected song's metadata
(filename, duration, detected key, BPM, stem names) — never audio.
Two extras shipped: song description/analysis (mood/genre/instruments)
and mix suggestions. CUT on purpose, stated in the UI and README:
lyrics transcription (needs audio bytes sent to Google; inline-data
caps at ~1 MB, Files API is a second larger flow) and chord analysis
(without audio Gemini would guess chords from a key name; the app
already detects key locally). No Spotify Web API search/login flow:
oEmbed covers paste-a-link with no account, token or scope, so a login
flow would add risk for nothing.

Spotify panel is NOT behind the AI toggle: it needs no key and sends no
audio. It makes exactly one request — to Spotify's public oEmbed
endpoint — and only after the visitor pastes a link and clicks "Look
up". The oEmbed response has no artist name, so the UI shows title +
art only (the embedded player shows the artist). The embed player
streams from Spotify; the app downloads nothing.

### Tests

- `npm test` (vitest): **46/46 PASS** — 12 Mimic + 13 Music AI
  (unchanged) + 21 new Stage 4 (prompt builders incl. the no-audio
  assertion, Gemini response parsing + error classification, Spotify
  URL parsing, oEmbed mapping, keyStore session/remember/forget).
- `npm run build`: at first check `tsc -b` failed ONLY on the parallel
  track's untracked `frontend/src/browsersplit/mdx.ts` (unused
  `MDX_OVERLAP`; not this track's file, not touched) — with that
  directory excluded, `tsc` was clean for this branch and `npx vite
  build` succeeded (only the pre-existing >500 kB chunk warning). The
  parallel track fixed their file during this run, so the final
  `npm run build` passes clean (`tsc -b --force`, exit 0). `npm run
  lint`: 0 errors; 13 warnings, one new (set-state-in-effect in the
  panel's mount auto-connect — same class as the pre-existing
  MusicAiPanel one).
- Full `npm test` at the end: **63 passed** across 4 files — 46 from
  this branch (12 Mimic + 13 Music AI + 21 Stage 4) plus 17 from the
  parallel track's untracked `browsersplit/helpers.test.ts`.
- Headless-browser test (`/tmp/mss-stage4/stage4.mjs`, Playwright +
  chromium headless shell, Gemini + Spotify fully mocked, Vite dev
  server; run with `node /tmp/mss-stage4/stage4.mjs`): **43/43 PASS**
  — toggle OFF by default, panel absent, zero external requests on
  load and on toggle-on alone; extras disabled with no song; Connect
  shows "Gemini 3.8 Flash", key in sessionStorage only, validate is a
  GET (no generation), key sent as `x-goog-api-key` (no Authorization);
  seeded finished song shows metadata; Describe + Mix run against the
  mock (request body asserted metadata-only, no audio/base64);
  remember-on writes localStorage too and auto-connects after reload
  from localStorage alone (session key dropped first); Forget wipes
  both storages and clears the input; 400 invalid key shows the
  rejected message and extras stay disabled; bad Spotify link errors
  with no request; good link shows title/art/iframe/Open-in-Spotify
  with exactly one oEmbed request; save-to-library adds a "Spotify"
  library entry (reference only); toggle-off removes the panel; audit:
  every external request went only to Gemini/Spotify and the key never
  appears in a request URL. First run: 41/43 — the remember-on check
  failed because Forget resets the remember checkbox (test-script bug,
  not an app bug; fixed by re-checking it) and the final console-error
  check tripped on the browser's own "Failed to load resource: 400"
  line for the deliberately mocked invalid-key response (expected;
  filtered with a comment).
- Server-split regression (real backend :8000, same 4 s clip as the
  Music AI track): upload → Done, 6 stems, key C major, 117.5 BPM.
  Backend untouched by this track; stopped afterwards.
- Note: the dev server these tests ran against had the parallel
  in-browser-split track's in-flight `vite.config.ts` (COOP/COEP
  headers) active; the mocked oEmbed fetch and iframe still passed
  under those headers.

### NOT verified (honest gaps)

- No live call to Gemini has ever been made (no key). Unverified with
  a real key: the GET-model validation, a real generateContent answer,
  the real per-token charge on the visitor's Google account, and the
  exact 429/quota behaviour. A real key from Google AI Studio (free
  tier) is needed for the first live extra.
- No live Spotify oEmbed call from the app itself — the endpoint was
  verified live with curl (200, CORS `*`), but the in-app lookup ran
  against the mock only. The embed iframe's real playback was not
  tested (the test stubs the frame); Spotify serves it, the app only
  points at it.
- Microphone recording still untested headlessly (pre-existing gap).
- RQ + Redis path and `docker compose up` still never run (pre-existing).

## Merge verification — all three tracks on master (Dec 3, 2026, coordinator)

Branches `track3-deploy` (225f7c9), `track2-stage4` (1b1c72c) and
`track1-browser-split` (e0645c9) merged into master (merge commits
334a7e9, 45071c7, 95dd888). Conflicts in `App.tsx` (both tracks mount
panels in the Split tab), `vite.config.ts` (Track 1's ORT plugin +
preview headers vs Track 3's preview headers), `README.md` and
`TESTLOG.md` (both tracks added sections at the same spot) were
resolved by keeping both sides; `vite.config.ts` now uses one shared
headers object with CORP `same-origin` to match `public/_headers`
exactly (the `/ort/` dev middleware still sets CORP `cross-origin`
on the WASM files, as Track 1 tested).

- `npm test` on merged master: **63/63 pass** (12 Mimic + 13 Music AI
  + 21 Stage 4 + 17 browser-split).
- `npm run build`: clean (pre-existing chunk-size warning only; main
  JS 698 kB / 197 kB gzip).
- `npm run lint`: 0 errors, 11 warnings (pre-existing class).
- Production preview smoke (`/tmp/mss-merge-smoke.mjs`, headless
  Chromium): **10/10 pass** — crossOriginIsolated true,
  SharedArrayBuffer available, all panels present (browser split, AI
  extras, Spotify, Music AI, Beat Maker, Mimic), zero console/page
  errors. Preview headers verified by curl (`/` and
  `/ort/ort-wasm-simd-threaded.wasm`, both 200 with COOP/COEP/CORP).
- Track 1 e2e re-run on merged master
  (`frontend/src/browsersplit/tests/browser-split.mjs`): **17/17
  pass** — 4 s browser split in 98 s wall, browser vocals vs server
  vocals corr L=0.9955 R=0.9957, server-split regression Done, zero
  page/console errors.
- No key material anywhere in the merged tree (grep over source);
  `frontend/public/ort/` (generated WASM, gitignored) was not
  committed.
- Incident: the first merge commit briefly contained the untracked
  `spike-browser/` scratch dir (49 files — the coordinator's
  `git add -A` swept it in). Fixed by amending the merge commit
  (95dd888, parents unchanged) to remove it, and `spike-browser/` is
  now in the root `.gitignore`. The spike files stay on disk,
  untracked. No model files or node_modules were ever committed.
