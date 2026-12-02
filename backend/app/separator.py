"""Separation chain (Stage 1), vocals first.

Step 1 — python-audio-separator, MelBand-RoFormer vocals model
         ("Kim_Vocal_2" first, then package fallbacks). -> vocals + instrumental.
Step 2 — Demucs htdemucs_6s on the instrumental (or on the original mix if
         step 1 failed). -> drums, bass, guitar, piano, other (+ vocals,
         discarded when RoFormer vocals exist).
Step 3 — key + BPM with librosa on the uploaded mix (see analysis.py).

Failure handling is mandatory: every step is wrapped so a model-download
failure, OOM, or inference error never crashes the job silently. The job
record keeps a `warnings` list naming each fallback, and every stem records
exactly which model produced it (also surfaced via the X-Stem-Model header).
Strings/wind are NEVER faked — they stay inside "other" in Stage 1.

RAM: this box is very tight (~700 MB free). Models are loaded one at a time
and freed (del + gc.collect()) between steps; Demucs runs in a subprocess
so its memory is released when the process exits.
"""
import gc
import json
import logging
import shutil
import time
from pathlib import Path

import soundfile as sf

from . import config, jobs
from .analysis import analyze

log = logging.getLogger(__name__)

STEM_NAMES = ["vocals", "drums", "bass", "guitar", "piano", "other"]


def _compute() -> str:
    try:
        import torch
        return "cuda" if torch.cuda.is_available() else "cpu"
    except Exception:
        return "cpu"


def _set(job_id: str, **fields):
    jobs.update_job(job_id, **fields)


def _warn(job_id: str, message: str):
    record = jobs.load_job(job_id) or {}
    warnings = record.get("warnings", []) or []
    warnings.append(message)
    jobs.update_job(job_id, warnings=warnings)


def _copy_stem(job_dir: Path, src: Path, name: str) -> Path:
    """Copy/normalise a stem to {job_dir}/{name}.wav (16-bit PCM WAV)."""
    dest = job_dir / f"{name}.wav"
    try:
        data, sr = sf.read(str(src), always_2d=True)
        sf.write(str(dest), data, sr, subtype="PCM_16")
    except Exception:
        shutil.copyfile(src, dest)
    return dest


def _roformer_step(job_id: str, input_path: Path, work_dir: Path):
    """Step 1. Returns (vocals_path, instrumental_path, model_name) or
    (None, None, None) on failure."""
    from audio_separator.separator import Separator

    last_error = None
    for model_name in config.ROFORMER_VOCAL_MODELS:
        # Skip a partially downloaded model file instead of letting the
        # library choke on it (truncated checkpoint -> sys.exit(1)).
        expected = config.EXPECTED_MODEL_BYTES.get(model_name)
        local = config.MODELS_DIR / model_name
        if expected and local.exists() and local.stat().st_size != expected:
            msg = (f"Skipping {model_name}: incomplete download "
                   f"({local.stat().st_size}/{expected} bytes)")
            log.warning(msg)
            _warn(job_id, msg)
            continue
        if model_name.endswith(".ckpt"):
            # A 1.7 GB RoFormer checkpoint needs several GB of RAM to load;
            # attempting it on a box with <2.5 GB free risks the OOM killer
            # taking down the whole server process, not just this job.
            try:
                meminfo = Path("/proc/meminfo").read_text()
                avail_kb = int([l for l in meminfo.splitlines()
                                if l.startswith("MemAvailable")][0]
                               .split()[1])
            except Exception:
                avail_kb = 0
            if avail_kb < 2_500_000:
                msg = (f"Skipping {model_name}: only {avail_kb // 1024} MB "
                       "RAM free, a 1.7 GB checkpoint needs ~2.5 GB+ free")
                log.warning(msg)
                _warn(job_id, msg)
                continue
        try:
            _set(job_id, stage=f"Separating vocals ({model_name})",
                 progress=15)
            config.MODELS_DIR.mkdir(parents=True, exist_ok=True)
            separator = Separator(
                log_level=20,
                output_dir=str(work_dir),
                output_format="WAV",
                model_file_dir=str(config.MODELS_DIR),
            )
            separator.load_model(model_filename=model_name)
            outputs = separator.separate(str(input_path))
            del separator
            gc.collect()
            vocals = instrumental = None
            for out in outputs or []:
                p = Path(out)
                if not p.is_absolute():
                    p = work_dir / p
                low = p.name.lower()
                if "vocal" in low and "instrumental" not in low:
                    vocals = p
                elif "instrumental" in low or "accompaniment" in low:
                    instrumental = p
            if vocals is None:
                # Fall back to globbing the output dir.
                for p in work_dir.glob("*.wav"):
                    low = p.name.lower()
                    if "vocal" in low and "instrumental" not in low:
                        vocals = p
                    elif "instrumental" in low:
                        instrumental = p
            if vocals is not None and vocals.exists():
                return vocals, instrumental, model_name
            last_error = f"{model_name}: no vocals stem produced"
        except BaseException as exc:  # noqa: BLE001 — audio-separator can
            # raise SystemExit (it calls sys.exit(1) on a corrupt model
            # file); that must be caught here or the whole job dies.
            last_error = f"{model_name}: {exc}"
            log.warning("RoFormer model %s failed: %s", model_name, exc)
            # Record EACH failed model immediately so the job record shows
            # the whole chain, not just the last failure.
            _warn(job_id, f"Vocals model {model_name} failed: {exc}")
            try:
                gc.collect()
            except Exception:
                pass
    _warn(job_id, f"RoFormer vocals step failed (last error: {last_error}); "
                  "falling back to Demucs-only separation.")
    return None, None, None


def _demucs_step(job_id: str, source_path: Path, work_dir: Path) -> Path | None:
    """Step 2. Runs Demucs htdemucs_6s IN-PROCESS (not the CLI) and writes
    one WAV per stem with soundfile.

    Why not `python -m demucs`: the CLI saves stems via torchaudio.save,
    which in torchaudio 2.11 unconditionally requires torchcodec — and no
    torchcodec release loads on this box (0.17 needs torch >= 2.12;
    0.5 needs FFmpeg 4 system libs, but the box has FFmpeg 8). The
    in-process API avoids torchaudio.save entirely: audio is loaded with
    soundfile, resampled with torchaudio.functional (pure torch ops), and
    stems are written with soundfile. Model weights come from the torch
    hub cache (pre-downloaded by scripts/download_models.sh).
    """
    try:
        import torch
        from demucs.apply import apply_model
        from demucs.pretrained import get_model

        _set(job_id, stage="Separating instruments (Demucs)", progress=50)
        model = get_model(config.DEMUCS_MODEL)
        model.cpu().eval()
        data, sr = sf.read(str(source_path), always_2d=True)
        wav = torch.from_numpy(data.T.astype("float32"))  # (ch, samples)
        if sr != model.samplerate:
            import torchaudio.functional as taf
            wav = taf.resample(wav, sr, model.samplerate)
        with torch.no_grad():
            sources = apply_model(model, wav[None], device="cpu")[0]
        out_dir = work_dir / "demucs"
        out_dir.mkdir(parents=True, exist_ok=True)
        for idx, name in enumerate(model.sources):
            stem = sources[idx].cpu().numpy().T  # (samples, ch)
            sf.write(str(out_dir / f"{name}.wav"), stem,
                     model.samplerate, subtype="PCM_16")
        del model, sources, wav
        gc.collect()
        return out_dir
    except BaseException as exc:  # noqa: BLE001 — OOM etc. must not kill job
        log.warning("Demucs failed: %s", exc)
        _warn(job_id, f"Demucs failed: {exc}")
        gc.collect()
        return None


def run_job(job_id: str) -> None:
    """Full pipeline for one job. Never raises — failures land in job.json."""
    record = jobs.load_job(job_id)
    if record is None:
        return
    job_dir = jobs.job_dir(job_id)
    input_path = Path(record["input_file"])
    compute = _compute()
    stems: dict[str, dict] = {}  # name -> {"path": str, "model": str}
    t0 = time.time()
    try:
        _set(job_id, status="separating",
             stage="Separating vocals", progress=10, compute=compute)
        work_dir = job_dir / "work"
        work_dir.mkdir(parents=True, exist_ok=True)

        vocals_path, instrumental_path, roformer_model = _roformer_step(
            job_id, input_path, work_dir)

        demucs_source = instrumental_path or input_path
        if instrumental_path is None:
            _warn(job_id, "No instrumental from RoFormer; "
                          "running Demucs on the original mix.")
        _set(job_id, stage="Separating instruments (Demucs)", progress=50)
        demucs_dir = _demucs_step(job_id, demucs_source, work_dir)

        demucs_model = f"demucs {config.DEMUCS_MODEL}"
        if demucs_dir is not None:
            for name in ["vocals", "drums", "bass", "guitar", "piano",
                         "other"]:
                src = demucs_dir / f"{name}.wav"
                if src.exists():
                    # Discard Demucs vocals when RoFormer vocals exist.
                    if name == "vocals" and vocals_path is not None:
                        continue
                    stems[name] = {"path": str(src), "model": demucs_model}
        if vocals_path is not None:
            stems["vocals"] = {
                "path": str(vocals_path),
                "model": f"audio-separator {roformer_model}",
            }

        if not stems:
            raise RuntimeError(
                "Both separation steps failed — no stems produced. "
                "See warnings for details.")

        # Copy stems into the job dir as {name}.wav.
        _set(job_id, stage="Saving stems", progress=70)
        final_stems = []
        for name in STEM_NAMES:
            if name not in stems:
                continue
            dest = _copy_stem(job_dir, Path(stems[name]["path"]), name)
            final_stems.append({
                "name": name,
                "model": stems[name]["model"],
                "url": f"/api/jobs/{job_id}/stems/{name}.wav",
                "size_bytes": dest.stat().st_size,
            })

        # Step 3 — analysis on the uploaded mix.
        _set(job_id, status="analyzing", stage="Analyzing key and tempo",
             progress=85, stems=final_stems)
        try:
            result = analyze(str(input_path))
            key, bpm, duration = (result["key"], result["bpm"],
                                  result["duration"])
        except Exception as exc:
            _warn(job_id, f"Key/BPM analysis failed: {exc}")
            key, bpm, duration = "Unknown", None, record.get("duration")

        _set(job_id, status="done", stage="Done", progress=100,
             key=key, bpm=bpm, duration=duration, stems=final_stems,
             error=None)
    except BaseException as exc:  # noqa: BLE001 — see _roformer_step.
        _set(job_id, status="failed", stage="Failed", progress=100,
             error=f"{type(exc).__name__}: {exc}")
    finally:
        # Free the work dir (intermediates) but keep job.json + stems.
        try:
            shutil.rmtree(job_dir / "work", ignore_errors=True)
        except Exception:
            pass
        gc.collect()
        record = jobs.load_job(job_id) or {}
        if record.get("status") == "done":
            record["elapsed_seconds"] = round(time.time() - t0, 1)
            jobs.save_job(record)
