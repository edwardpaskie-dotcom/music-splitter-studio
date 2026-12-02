# Music Splitter Studio

A browser studio to upload a song, split it into clean per-instrument tracks,
edit them, and export a mix. **Stage 1 is complete**: splitting + timeline +
track editor. **Stage 2 is complete**: library, drag and drop, and Beat Maker.
**Stage 3 is complete**: Mimic mode — per-sound detection,
take scoring, auto-tune, and voice-only rebuild, with the full Mimic
frontend tab (sound blocks, click-to-hear, mic recording, scoring with
adjustable threshold, progress, rebuild export).

## Quick start (Docker — one command)

```bash
docker compose up --build
# open http://localhost:8080
```

Services: `frontend` (React app on :8080, proxies `/api/` to the API),
`api` (FastAPI on :8000), `worker` (RQ worker), `redis`. Uploads, jobs and
downloaded models persist in the `mss-data` volume.

If your network needs an egress proxy for model downloads, export
`HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` before running compose; they are
passed through to the API and worker.

## Run without Docker (local fallback)

No Docker or Redis is required to run Stage 1 locally. When Redis is
unreachable the API runs split jobs in-process via FastAPI BackgroundTasks —
same job-status API, same results. (In-process jobs do not survive a server
restart; RQ + Redis fixes that.)

Backend (Python 3.12, ffmpeg required):

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install --index-url https://download.pytorch.org/whl/cpu \
  torch==2.11.0 torchaudio==2.11.1 torchvision==0.26.0
.venv/bin/pip install -r requirements.txt
bash scripts/download_models.sh   # pre-downloads models (see below)
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Frontend (Node 20+):

```bash
cd frontend
npm install
npm run dev      # http://localhost:5173 (proxies /api -> :8000)
npm run build    # production build; npm run preview serves it on :4173
```

## Mimic mode (Stage 3, backend)

Sing a stem back note by note: the backend detects one sound block per
note in a stem, scores each recorded take (pitch / timing / length /
tone), can snap a take to the target pitch, and rebuilds a voice-only
track with the accepted takes placed at their original positions.

### API

- `POST /api/mimic/detect` JSON `{"job_id", "stem"}` (or `{"file":
  <library item id>}`) → `{"sounds": [{id, start, end, pitch_midi,
  pitch_name, freq, confidence}], "model", "stem", "truncated"}`.
  Detection analyses at most the first 120 s of a stem (`truncated`
  says whether the stem was longer).
- `POST /api/mimic/score` (multipart: take WAV as `take` or `file` +
  `target_pitch_midi`, `target_start`, `target_end`,
  `take_start_offset_ms` optional, `job_id` + `stem` optional) →
  `{"score", "cents", "timing_ms", "length_ratio", "tone",
  "breakdown": {"pitch", "timing", "length", "tone"}}` plus
  `pitch_measurable`, `timing_measurable`, `tone_available`,
  `pitch_model`, `target_freq`. A silent/unvoiced take scores 0;
  `cents`/`timing_ms` read 0.0 then (the contract types them as
  numbers) — check the `*_measurable` flags, not the 0.0.
- `POST /api/mimic/autotune` (multipart: take WAV + `target_pitch_midi`)
  → the pitch-shifted WAV (`audio/wav`, `X-Semitones-Shifted` header).
  400 when the take has no measurable dominant pitch.
- `POST /api/mimic/rebuild` JSON `{"job_id", "stem", "takes":
  [{"sound_id", "audio_b64"}]}` → `{"wav_b64", "duration",
  "sounds_placed", "skipped_ids", "library_item_id"}`. Voice only —
  takes at their detected positions, silence elsewhere, output length
  = stem length. The rebuilt track is also saved as a library recording
  (kind `recording`, folder `recordings`).

### How detection works — and its honest limit

Basic Pitch was tried first and **does not run on this box**: it pins
`tensorflow>=2.4.1,<2.15.1`, and no tensorflow <2.16 wheel exists for
Python 3.12 any more, so pip cannot resolve it at all. A `--no-deps`
install of basic-pitch 0.4.0 + tensorflow 2.16.1 (+ its dependency tree)
into a scratch directory was also attempted — see TESTLOG.md for the
measured outcome. Detection therefore uses **librosa pyin**
(`model: "librosa-pyin"`): f0 tracking segmented into constant-pitch
runs (≥90 ms, above the noise floor, same-pitch runs within 150 ms
merged). It is **monophonic** — overlapping chord notes collapse to the
dominant note — which is the right trade-off for singing/playing one
note at a time, and it runs in ~1 s per 4 s of stem on CPU. If Basic
Pitch ever becomes installable on the deployment machine, `mimic.py`
already tries it first (`_basic_pitch_available()`) and falls back to
pyin on any failure; the API shape is identical either way.

### How scoring works

Weights: pitch 40, timing 25, length 15, tone 20 (see
`backend/app/mimic_scoring.py` — pure functions, unit-tested).
Pitch curve: 100 within ±10 cents, 0 at ±100 cents (a semitone off).
Timing: 100 within ±20 ms, 0 at ±250 ms (first onset in the take minus
`take_start_offset_ms`). Length: 100 at ratio 1.0, 0 at 0.5/1.5
(trimmed take length vs target length). Tone: mean-MFCC cosine
similarity (coefficient 0 dropped — with it, a sine and a square wave
at the same pitch score 0.97 and the metric cannot tell timbres apart;
without it they score 0.81) between the take and the target stem
segment. Tone needs the target audio, so the score endpoint accepts
optional `job_id` + `stem`; **the frontend sends both** (wired up during
Stage 3 integration), so tone is a real comparison in the UI — an in-tune
take measured 0.952 against its target segment. If the fields are ever
missing, tone falls back to neutral (0.5) and the response says so via
`tone_available: false`. When a take has no measurable pitch (silence),
the response carries `pitch_measurable: false` with `cents: 0.0`, and the
UI shows "no pitch detected" instead of the 0.0 value. Pitch is measured with
**torchcrepe "tiny"** (weights bundled in the pip package, no
download; first call ~4.5 s to load the model, ~0.5 s per 1 s of take
when warm; median f0 within 6 cents on sine tones). The "full" CREPE
model was measured at 24.7 s for 2 s of audio and is NOT used. If
torchcrepe fails at runtime, scoring falls back to librosa pyin
(`pitch_model` in the response says which ran).

## Library (Stage 2)

The always-visible left panel now holds everything you split, record, or
create, in folders (Songs / Stems / Beats / Samples / Recordings by
default). Folders can be created and renamed; items can be searched,
sorted (name / newest / kind), moved between folders, and deleted (with an
inline confirm). Library metadata lives in IndexedDB (`mss-library`) and
audio blobs in a second IndexedDB database (`mss-audio-blobs`), so items
survive a page reload. Split songs and their stems are backfilled into the
library automatically; saved beats and microphone recordings land there too.

## Drag and drop (Stage 2)

Library items are first-class draggable objects (dnd-kit). Drag any item
onto any track in the timeline, at any time — no save or export step is
needed, and both sides can be unfinished work:

- **Clip / sample / recording** onto a track → a clip of it at the drop
  position, snapped to the beat grid.
- **Beat pattern** onto a track → rendered as audio and placed at the drop
  position, snapped to the beat grid.
- **Whole track / stem / song** onto a track → added as a new track row.
- **Song** onto the timeline → selects that job.

The **Arrange** tab opens a second project side by side, so you can drag a
clip, pattern, or track from project A onto a track in project B. Both
projects stay editable and unsaved work in either is preserved by autosave.

## Beat Maker (Stage 2)

A full beat workstation under the Beat Maker tab:

- **Step sequencer** — 16 steps per bar, 1–4 bars, one row per sound, with
  playhead, play/stop, and pattern save/load into the library.
- **Drum pads** — clickable and keyboard-triggerable (keys 1–9 / Q–O).
- **Piano roll** — melodic patterns on a grid (C3–B4); click to add a note,
  drag the body to move it, drag the right edge to change its length.
- **Starter kit** — 9 synthesized samples (see below): kick, snare, clap,
  closed hi-hat, open hi-hat, bass C2, and plucks C4 / E4 / G4.
- **Loops** — patterns loop seamlessly; the timeline loop region works too.
- **BPM and swing** — BPM changes apply to the beat and to the timeline grid.
- **Effects** — per-track reverb / delay sends, lowpass filter, and master
  reverb / delay / filter / compression (Tone.js). Live playback only: the
  saved WAV is the dry mix (volume / pan / mute / solo + swing).
- **Mixer** — per-track volume, pan, mute, and solo for beat tracks.
- **Record your own sounds** — microphone recording via getUserMedia, with a
  level meter and a 4-beat count-in; recordings save as named samples in the
  library and work in pads and the sequencer.
- A saved beat pattern is a library item: it can be dragged onto any track
  in any open project.

### Starter-kit samples — source and license

All 9 samples in `frontend/public/samples/` were **synthesized from scratch
with Python** (`scripts/synth_samples.py`, deterministic numpy synthesis,
44.1 kHz mono 16-bit WAV) — no third-party audio, no samples, no license
restrictions. See `frontend/public/samples/SOURCES.md` for the per-sample
synthesis recipe. The script is re-runnable: `python3
scripts/synth_samples.py` regenerates the kit.

## How splitting works (Stage 1)

Chain, vocals first:

1. **Vocals** — `audio-separator` with `Kim_Vocal_2.onnx` (66 MB).
   **Honest note:** `Kim_Vocal_2` is an MDX-Net model, not a MelBand
   RoFormer model — that is what the `audio-separator` package actually
   ships under the vocals-model name. The true MelBand RoFormer vocals
   model, `melband_roformer_instvox_duality_v2.ckpt` (1.7 GB), is
   downloaded by `scripts/download_models.sh` and sits second in the
   try-order, but it is **skipped on low-RAM machines by a guard** (it
   needs ~2.5 GB free to load; this dev box has ~1 GB). On a machine with
   enough RAM it will be attempted first. The model that produced each stem
   is recorded per stem in the job record and in the `X-Stem-Model`
   response header, so you can always see what actually ran.
2. **Drums, bass, guitar, piano, other** — Demucs `htdemucs_6s`
   (weights ~55 MB), run on the instrumental left after vocals removal.
   Its own vocals stem is discarded when the vocals model succeeded.
3. **Key + BPM** — librosa (`beat_track` for BPM; chroma +
   Krumhansl-Schmuckler template matching for key) on the uploaded mix.

Fallbacks are explicit, never silent: if a model download or inference
fails, the job record's `warnings` list says what happened and which model
actually produced each stem.

## Models downloaded (total ~1.8 GB, gitignored under `data/`)

| Model | Size | Used for |
| --- | --- | --- |
| `Kim_Vocal_2.onnx` (MDX-Net) | 66 MB | Vocals (Stage 1 default) |
| `UVR-MDX-NET-Voc_FT.onnx` (MDX-Net) | 66 MB | Vocals fallback |
| `melband_roformer_instvox_duality_v2.ckpt` + yaml | 1.7 GB | Vocals, attempted when RAM allows |
| Demucs `htdemucs_6s` weights (`5c90dfd2-34c22ccb.th`) | 55 MB | Drums / bass / guitar / piano / other |

`bash backend/scripts/download_models.sh` pre-downloads them with curl
(resumable). Without it, the first split downloads them on demand through
the library, which can time out on slow connections.

## API (summary)

- `GET /api/health` → `{"status","compute":"cpu"|"cuda","redis":bool,"queue":"rq"|"local"}`
- `POST /api/upload` (multipart field `file`; MP3/WAV/FLAC/M4A; 100 MB max,
  413 over) → `{"job_id","filename","status":"queued"}`
- `GET /api/jobs/{id}` → status, stage, progress 0–100, `key`, `bpm`,
  `duration`, `stems[]` (`name`, `model`, `url`, `size_bytes`), `warnings`,
  `elapsed_seconds`
- `GET /api/jobs/{id}/stems/{stem}.wav` → WAV + `X-Stem-Model` header
- `GET /api/jobs` → recent jobs
- `POST /api/library/items` (multipart: `file` + `name`, `kind`, `folder`,
  `duration`, `extra`) → `{"id", ...}` (100 MB max)
- `GET /api/library/items` → list; `GET /api/library/items/{id}/file` →
  the stored audio file; `DELETE /api/library/items/{id}` → 204
- `POST /api/mimic/detect`, `POST /api/mimic/score`,
  `POST /api/mimic/autotune`, `POST /api/mimic/rebuild` — see
  "Mimic mode (Stage 3)" above

Job lifecycle: `queued → separating → analyzing → done | failed`. Job state
is a JSON file under `data/jobs/{job_id}/` alongside the input file and
stems, so it survives restarts (in-process jobs themselves do not).

## Project layout

```
backend/            FastAPI app, separator, queue (RQ + local fallback)
frontend/           React + TypeScript + Vite (Tone.js, wavesurfer.js, dnd-kit)
docker-compose.yml  frontend + api + worker + redis
data/               gitignored: uploads, jobs, models
ARCHITECTURE.md     shared backend/frontend contract
TESTLOG.md          what was tested, with evidence
```

## Known limits (Stage 2)

- **CPU splits are slow.** On the 4-CPU dev box: ~40 s for a 4 s clip,
  ~95 s for a 16 s clip. A 3-minute song takes several minutes — the UI
  polls; it does not block. A GPU makes this much faster.
- **Strings/violin and wind are not separated yet.** Anything string- or
  wind-like lives inside `other`. The UI says so honestly; dedicated
  models come in a later stage. Strings are the hardest to separate.
- **RQ + Redis path is not yet verified live** (no Redis on the dev box);
  the code probes Redis once and falls back to in-process jobs. Verify it
  with `docker compose up` on a Docker machine.
- **Track editor, two preview limits:** clip edits (trim/fades) are applied
  at export, not in live playback; pitch shift is preview-only — exports
  apply speed but not pitch. Both are stated in the editor UI.
- **Beat Maker effects are live-playback only.** Reverb, delay, filter, and
  compression shape what you hear while a pattern plays; a saved beat WAV
  is the dry mix (volume / pan / mute / solo + swing). The UI says so.
- **Microphone recording needs a real browser with a mic.** It is
  implemented (getUserMedia + count-in + level meter) but cannot be tested
  headlessly — a manual browser pass is still needed for recording.
- **Mimic detection is monophonic** (librosa pyin — see "Mimic mode"
  above): overlapping chord notes collapse to the dominant note, and
  near-silent stems detect zero sounds (correct — e.g. the loudcore
  clip's vocals stem, peak 0.0005, detects none). Detection covers at
  most the first 120 s of a stem. Tone scoring is neutral (0.5) unless
  the caller passes `job_id` + `stem` to `/score`; the current frontend
  does not send them yet.
- **Real-browser smoke test (Dec 1, headless Chromium + Playwright):**
  17/17 checks passed — app load, Beat Maker play + save, split
  regression (Done, 6 stems), drag saved beat onto a track (6 → 7 rows),
  mix export (verified WAV, 6.55 s), Arrange tab, zero console/page
  errors. Two failures along the way were test-script bugs (a stale
  bounding box, a wrong button label), not app bugs; one real Stage 1
  bug was found and fixed (WaveSurfer `zoom()` throwing "No audio loaded"
  before decode). See TESTLOG.md for the full account.
- Max upload 100 MB. No paid APIs anywhere; all models are free and
  self-hosted. The AI toggle is OFF by default and nothing external exists
  in Stage 2.
