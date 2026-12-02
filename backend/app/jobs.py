"""Job store: one directory per job under DATA_DIR/jobs/{job_id}/.

Contents: job.json (the record, rewritten on every state change),
the uploaded input file (input.<ext>), and the produced stems
({name}.wav). This is the source of truth — a restart loses nothing.
"""
import json
import time
import uuid
from pathlib import Path
from typing import Any, Optional

from . import config


def new_job_id() -> str:
    return uuid.uuid4().hex[:12]


def job_dir(job_id: str) -> Path:
    return config.JOBS_DIR / job_id


def job_path(job_id: str) -> Path:
    return job_dir(job_id) / "job.json"


def create_job(filename: str, input_path: Path,
               job_id: str | None = None) -> dict:
    job_id = job_id or new_job_id()
    d = job_dir(job_id)
    d.mkdir(parents=True, exist_ok=True)
    now = time.time()
    record = {
        "job_id": job_id,
        "status": "queued",
        "stage": "Queued — waiting to start",
        "progress": 0,
        "filename": filename,
        "input_file": str(input_path),
        "duration": None,
        "key": None,
        "bpm": None,
        "compute": None,
        "stems": [],
        "error": None,
        "created_at": now,
        "updated_at": now,
    }
    save_job(record)
    return record


def load_job(job_id: str) -> Optional[dict]:
    p = job_path(job_id)
    if not p.exists():
        return None
    return json.loads(p.read_text())


def save_job(record: dict) -> None:
    record["updated_at"] = time.time()
    p = job_path(record["job_id"])
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(record, indent=2))
    tmp.replace(p)


def update_job(job_id: str, **fields: Any) -> Optional[dict]:
    record = load_job(job_id)
    if record is None:
        return None
    record.update(fields)
    save_job(record)
    return record


def list_jobs(limit: int = 20) -> list[dict]:
    jobs: list[dict] = []
    if not config.JOBS_DIR.exists():
        return jobs
    for p in sorted(config.JOBS_DIR.glob("*/job.json"),
                    key=lambda x: x.stat().st_mtime, reverse=True)[:limit]:
        try:
            jobs.append(json.loads(p.read_text()))
        except Exception:
            continue
    return jobs
