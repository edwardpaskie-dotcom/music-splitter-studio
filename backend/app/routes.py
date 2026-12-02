"""HTTP routes — exactly per ARCHITECTURE.md."""
import shutil
from pathlib import Path

import soundfile as sf
from fastapi import APIRouter, BackgroundTasks, File, HTTPException, UploadFile
from fastapi.responses import FileResponse

from . import config, jobs, queue

router = APIRouter()


def _public_job(record: dict) -> dict:
    return {
        "job_id": record["job_id"],
        "status": record["status"],
        "stage": record.get("stage", ""),
        "progress": record.get("progress", 0),
        "filename": record["filename"],
        "duration": record.get("duration"),
        "key": record.get("key"),
        "bpm": record.get("bpm"),
        "stems": record.get("stems", []),
        "error": record.get("error"),
    }


@router.get("/api/health")
def health():
    from .separator import _compute
    return {
        "status": "ok",
        "compute": _compute(),
        "redis": queue.redis_available(),
        "queue": queue.queue_kind(),
    }


@router.post("/api/upload")
async def upload(file: UploadFile = File(...),
                 background_tasks: BackgroundTasks = None):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in config.ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{ext}'. "
                   f"Allowed: {sorted(config.ALLOWED_EXTENSIONS)}")
    # Stream to disk while enforcing the size limit (no full read into RAM).
    max_bytes = config.MAX_UPLOAD_MB * 1024 * 1024
    job_id = jobs.new_job_id()
    d = jobs.job_dir(job_id)
    d.mkdir(parents=True, exist_ok=True)
    input_path = d / f"input{ext}"
    size = 0
    try:
        with open(input_path, "wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > max_bytes:
                    out.close()
                    shutil.rmtree(d, ignore_errors=True)
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds {config.MAX_UPLOAD_MB} MB limit")
                out.write(chunk)
    except HTTPException:
        raise
    except Exception as exc:
        shutil.rmtree(d, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Upload failed: {exc}")

    record = jobs.create_job(file.filename, input_path, job_id=job_id)
    queue.enqueue(job_id, background_tasks)
    return {"job_id": job_id, "filename": file.filename, "status": "queued"}


@router.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    record = jobs.load_job(job_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return _public_job(record)


@router.get("/api/jobs")
def list_jobs_route():
    return [_public_job(r) for r in jobs.list_jobs()]


@router.get("/api/jobs/{job_id}/stems/{stem}.wav")
def get_stem(job_id: str, stem: str):
    record = jobs.load_job(job_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Job not found")
    stem_path = jobs.job_dir(job_id) / f"{stem}.wav"
    if not stem_path.exists():
        raise HTTPException(status_code=404, detail="Stem not found")
    model = next((s.get("model", "unknown")
                  for s in record.get("stems", [])
                  if s.get("name") == stem), "unknown")
    return FileResponse(str(stem_path), media_type="audio/wav",
                        headers={"X-Stem-Model": model})
