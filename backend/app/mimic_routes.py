"""Mimic mode API (Stage 3) — endpoints per the coordinator contract.

  POST /api/mimic/detect   JSON {job_id, stem} | {file: library item id}
  POST /api/mimic/score    multipart take/file WAV + target_pitch_midi,
                           target_start, target_end,
                           take_start_offset_ms?, job_id?, stem?
  POST /api/mimic/autotune multipart take/file WAV + target_pitch_midi
                           -> pitch-shifted WAV
  POST /api/mimic/rebuild  JSON {job_id, stem, takes: [{sound_id, audio_b64}]}
                           -> {wav_b64, duration, sounds_placed, ...}

All handlers are sync `def` so the heavy audio work runs in FastAPI's
threadpool instead of blocking the event loop. Uploads are capped by the
same MAX_UPLOAD_MB as the rest of the API.
"""
import base64
import binascii
import re

import numpy as np
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from . import jobs, library, mimic
from .mimic_scoring import midi_to_freq

router = APIRouter()

_STEM_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
MAX_TAKE_BYTES = 20 * 1024 * 1024  # per take, decoded
MAX_TAKES = 200


def _stem_path(job_id: str, stem: str):
    if not _ID_RE.match(job_id or ""):
        raise HTTPException(status_code=400, detail="Invalid job_id")
    if not _STEM_RE.match(stem or ""):
        raise HTTPException(status_code=400, detail="Invalid stem name")
    record = jobs.load_job(job_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Job not found")
    path = jobs.job_dir(job_id) / f"{stem}.wav"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Stem not found")
    return path, stem


def _resolve_detect_source(body: dict):
    """Return (audio path, stem label) for a detect request body."""
    if body.get("job_id"):
        return _stem_path(str(body["job_id"]), str(body.get("stem", "")))
    if body.get("file"):
        item_id = str(body["file"])
        if not _ID_RE.match(item_id):
            raise HTTPException(status_code=400, detail="Invalid file id")
        record = library.load_item(item_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Library item not found")
        files = list(library.item_dir(item_id).glob("file.*"))
        if not files:
            raise HTTPException(status_code=404, detail="Audio file not found")
        return files[0], item_id
    raise HTTPException(status_code=400,
                        detail="Provide {job_id, stem} or {file}")


@router.post("/api/mimic/detect")
def detect(body: dict):
    path, stem = _resolve_detect_source(body or {})
    sounds, model = mimic.detect_sounds(str(path))
    try:
        import soundfile as sf
        truncated = sf.info(str(path)).duration > mimic.MAX_DETECT_SECONDS
    except Exception:
        truncated = False
    return {
        "sounds": sounds,
        "model": model,
        "stem": stem,
        # Detection only analyses the first MAX_DETECT_SECONDS of audio.
        "truncated": truncated,
    }


async def _read_take(take: UploadFile | None, file: UploadFile | None,
                     ) -> tuple[np.ndarray, int]:
    """Read the uploaded take WAV (field `take` preferred, `file` fallback).

    Returns (audio (channels, samples) float32, sr). The frontend sends
    the blob under both field names; either is accepted.
    """
    up = take if take is not None else file
    if up is None:
        raise HTTPException(status_code=400,
                            detail="Upload the take WAV as 'take' or 'file'")
    data = await up.read(MAX_TAKE_BYTES + 1)
    if len(data) > MAX_TAKE_BYTES:
        raise HTTPException(status_code=413, detail="Take exceeds size limit")
    if not data:
        raise HTTPException(status_code=400, detail="Empty take upload")
    try:
        audio, sr = mimic.decode_wav_bytes(data)
    except Exception as exc:
        raise HTTPException(status_code=400,
                            detail=f"Could not decode take WAV: {exc}")
    return audio, sr


def _target_segment(job_id: str | None, stem: str | None,
                    start: float, end: float):
    """Load the target stem segment for the tone comparison, if requested.

    Returns (mono audio at 22050, 22050) or (None, None) when no job/stem
    was given or the segment cannot be read. Never raises: tone is
    optional, and a missing target must not fail scoring.
    """
    if not job_id or not stem:
        return None, None
    try:
        path, _ = _stem_path(job_id, stem)
    except HTTPException:
        return None, None
    try:
        y = mimic._load_mono(str(path), 22050)
        s0 = max(0, int(start * 22050))
        s1 = min(len(y), int(end * 22050))
        if s1 <= s0:
            return None, None
        return y[s0:s1], 22050
    except Exception:
        return None, None


@router.post("/api/mimic/score")
async def score(
    take: UploadFile | None = File(default=None),
    file: UploadFile | None = File(default=None),
    target_pitch_midi: int = Form(...),
    target_start: float = Form(...),
    target_end: float = Form(...),
    take_start_offset_ms: float = Form(default=0.0),
    job_id: str | None = Form(default=None),
    stem: str | None = Form(default=None),
):
    if target_end <= target_start:
        raise HTTPException(status_code=400,
                            detail="target_end must be > target_start")
    if not (0 <= target_pitch_midi <= 127):
        raise HTTPException(status_code=400,
                            detail="target_pitch_midi must be 0-127")
    audio, sr = await _read_take(take, file)
    mono = audio[0] if audio.shape[0] == 1 else np.mean(audio, axis=0)
    target_mono, target_sr = _target_segment(job_id, stem,
                                             target_start, target_end)
    result = mimic.measure_take(
        mono, sr, target_pitch_midi, target_start, target_end,
        take_start_offset_ms=take_start_offset_ms,
        target_mono=target_mono, target_sr=target_sr)
    result["target_freq"] = round(midi_to_freq(target_pitch_midi), 1)
    return result


@router.post("/api/mimic/autotune")
async def autotune(
    take: UploadFile | None = File(default=None),
    file: UploadFile | None = File(default=None),
    target_pitch_midi: int = Form(...),
):
    if not (0 <= target_pitch_midi <= 127):
        raise HTTPException(status_code=400,
                            detail="target_pitch_midi must be 0-127")
    audio, sr = await _read_take(take, file)
    shifted, semitones = mimic.autotune_audio(audio, sr, target_pitch_midi)
    if shifted is None:
        raise HTTPException(
            status_code=400,
            detail="No dominant pitch found in take (silent or unvoiced); "
                   "nothing to tune")
    wav = mimic.encode_wav_bytes(shifted, sr)
    return Response(content=wav, media_type="audio/wav",
                    headers={"X-Semitones-Shifted": str(semitones),
                             "X-Target-Midi": str(target_pitch_midi)})


@router.post("/api/mimic/rebuild")
def rebuild(body: dict):
    job_id = str(body.get("job_id", "") or "")
    stem = str(body.get("stem", "") or "")
    path, _ = _stem_path(job_id, stem)
    takes_in = body.get("takes")
    if not isinstance(takes_in, list) or not takes_in:
        raise HTTPException(status_code=400, detail="takes must be a non-empty list")
    if len(takes_in) > MAX_TAKES:
        raise HTTPException(status_code=400,
                            detail=f"At most {MAX_TAKES} takes per rebuild")
    takes: list[dict] = []
    for i, t in enumerate(takes_in):
        if not isinstance(t, dict) or not t.get("sound_id") or not t.get("audio_b64"):
            raise HTTPException(
                status_code=400,
                detail=f"takes[{i}] needs sound_id and audio_b64")
        try:
            raw = base64.b64decode(t["audio_b64"], validate=True)
        except (binascii.Error, ValueError):
            raise HTTPException(status_code=400,
                                detail=f"takes[{i}].audio_b64 is not valid base64")
        if len(raw) > MAX_TAKE_BYTES:
            raise HTTPException(status_code=413,
                                detail=f"takes[{i}] exceeds size limit")
        try:
            audio, sr = mimic.decode_wav_bytes(raw)
        except Exception as exc:
            raise HTTPException(status_code=400,
                                detail=f"takes[{i}] is not a decodable WAV: {exc}")
        takes.append({"sound_id": str(t["sound_id"]), "audio": audio, "sr": sr})

    rendered = mimic.render_rebuild(str(path), takes)
    lib_id = mimic.save_rebuild_to_library(rendered["wav_bytes"], job_id,
                                           stem, rendered["duration"])
    return {
        "wav_b64": base64.b64encode(rendered["wav_bytes"]).decode("ascii"),
        "duration": rendered["duration"],
        "sounds_placed": rendered["sounds_placed"],
        "skipped_ids": rendered["skipped_ids"],
        "library_item_id": lib_id,
    }
