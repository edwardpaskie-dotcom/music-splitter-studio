# Music Splitter Studio — Stage 2 architecture (shared contract)

## API contract (backend: FastAPI, port 8000; frontend Vite dev proxies /api -> :8000)
- GET  /api/health -> {"status":"ok","compute":"cpu|cuda","redis":true|false,"queue":"rq|local"}
- POST /api/upload (multipart, field "file"; MP3/WAV/FLAC/M4A; max 100MB, 413 over)
  -> {"job_id","filename","status":"queued"}
  Upload creates a split job immediately (queued -> separating -> analyzing -> done|failed).
- GET  /api/jobs/{id}
  -> {"job_id","status","stage","progress":0-100,"filename","duration","key","bpm",
      "stems":[{"name":"vocals|drums|bass|guitar|piano|other","model":"...","url":"/api/jobs/{id}/stems/{name}.wav","size_bytes":N}],
      "error":null|"..."}
- GET  /api/jobs/{id}/stems/{stem}.wav -> audio/wav, header X-Stem-Model: <model used>
- GET  /api/jobs (list recent jobs, optional, small)
- POST /api/library/items (multipart: file + name, kind, folder, duration, extra)
  -> {"id","name","kind","folder","duration","size_bytes","mime","created_at","url"}
  Server-side library storage under data/library/ (100 MB max, 413 over).
- GET  /api/library/items -> list
- GET  /api/library/items/{id}/file -> stored audio file (audio/wav etc.)
- DELETE /api/library/items/{id} -> 204 (404 unknown)

## Separation chain (vocals first)
1. Vocals: python-audio-separator, MelBand-RoFormer vocals model (Kim_Vocal_2 or equivalent).
   Produces vocals.wav + instrumental.
2. Demucs htdemucs_6s on the instrumental (fallback: on the original mix if step 1 failed):
   drums, bass, guitar, piano, other. Discard its vocals stem when RoFormer vocals exist.
3. If a model download/inference fails: fall back gracefully, record per-stem which model
   actually produced it in the job record and the X-Stem-Model header. Never fake strings/wind:
   they live inside "other" in Stage 1; UI says so honestly.
4. Key + BPM via librosa on the uploaded mix.
5. Compute auto-detect: torch.cuda.is_available() -> CUDA else CPU.
6. Queue: RQ + Redis when REDIS_URL reachable; else FastAPI BackgroundTasks in-process.
   Same job-status API either way. Job state on disk under data/jobs/{job_id}/ (JSON + stems).

## Frontend (React + TS + Vite, port 5173)
- Tabs: Split a Song (functional), Beat Maker (functional, Stage 2),
  Arrange (split-view, Stage 2), Mimic (honest "coming in Stage 3" panel).
- Left library (always visible): songs, stems, beats, samples, recordings
  in folders (create/rename/move/delete, search, sort); autosave to
  IndexedDB (metadata key `mss-library`, audio blobs in db
  `mss-audio-blobs`); items survive reload. Shared types in
  `frontend/src/shared/stage2.ts` — do not change the contract without
  updating both sides.
- Timeline (always visible): stacked track rows, wavesurfer.js waveforms, beat-grid snap from BPM,
  play/pause/seek, solo/mute per track.
- Track editor (bottom, selected track): cut/trim/split/copy/paste/delete/fade in-out; volume, pan,
  low/mid/high EQ; pitch shift (semitones+cents) and speed change, independent, live preview via
  Tone.js/Web Audio; undo/redo; zoom; loop region; export selected track or full mix as WAV
  (OfflineAudioContext render acceptable).
- Drag and drop (dnd-kit): library items are draggable (`lib-<id>`); drop
  targets are `drop-track:<trackId>` and `drop-new-track:<jobId>` on each
  track row. Drop factories (`frontend/src/dnd/dropFactories.ts`, pure,
  unit-tested): `snapToBeat`, `trackFromLibraryItem`,
  `clipFromLibraryItem`. Beat/sample/recording/stem/whole-track drops
  create a new track row; clip drops land on the target track at the drop
  position snapped to the beat grid; song drops select the job. The
  Arrange tab renders a second project panel (read-only track rows that
  are themselves drop zones) for cross-project dragging; both projects
  autosave independently.
- Beat Maker (`frontend/src/beat/` + `frontend/src/components/BeatMaker.tsx`):
  step sequencer (16 steps/bar, 1–4 bars), drum pads (keys 1–9/Q–O),
  piano roll (C3–B4), mixer (volume/pan/mute/solo), per-track and master
  FX (Tone.js reverb/delay/filter/compression — live playback only; saved
  WAV is the dry mix), sample recorder (getUserMedia + count-in + level
  meter). `renderPatternToWav` renders a pattern to WAV via
  OfflineAudioContext; saved patterns become library items (kind `beat`)
  with rendered audio, draggable onto any track. Starter kit: 9 WAVs
  synthesized by `scripts/synth_samples.py`, listed in
  `frontend/public/samples/SOURCES.md`. Beat draft persists to IndexedDB
  key `mss-beat-draft`; Beat Maker BPM overrides the timeline grid until
  the job changes.
- AI toggle top right, OFF by default. dnd-kit installed now; cross-section drag comes in Stage 2.

## Packaging
- docker-compose.yml: services frontend, api, worker, redis. One command: docker compose up --build.
- README.md: setup, models downloaded (names + approx sizes), run without Docker (local fallback),
  known limits.
