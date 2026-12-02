"""Library items API — Stage 2.

Server-side storage for uploaded library audio (beats, recordings, etc.):
one directory per item under DATA_DIR/library/{item_id}/ holding the audio
file plus meta.json (the record). Same size limit and config pattern as the
split-upload routes in routes.py.
"""
import json
import shutil
import time
import uuid
from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from . import config

router = APIRouter()

LIBRARY_DIR = config.DATA_DIR / "library"


def new_item_id() -> str:
    return uuid.uuid4().hex[:12]


def item_dir(item_id: str) -> Path:
    return LIBRARY_DIR / item_id


def meta_path(item_id: str) -> Path:
    return item_dir(item_id) / "meta.json"


def _public_item(record: dict) -> dict:
    return {
        "id": record["id"],
        "name": record.get("name", ""),
        "kind": record.get("kind", ""),
        "folderId": record.get("folderId", ""),
        "bpm": record.get("bpm"),
        "key": record.get("key"),
        "duration": record.get("duration"),
        "model": record.get("model"),
        "filename": record.get("filename"),
        "url": f"/api/library/items/{record['id']}/file",
        "created_at": record.get("created_at"),
    }


def load_item(item_id: str) -> dict | None:
    p = meta_path(item_id)
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text())
    except Exception:
        return None


def list_items() -> list[dict]:
    items: list[dict] = []
    if not LIBRARY_DIR.exists():
        return items
    for p in sorted(LIBRARY_DIR.glob("*/meta.json"),
                    key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            items.append(json.loads(p.read_text()))
        except Exception:
            continue
    return items


@router.post("/api/library/items")
async def upload_item(file: UploadFile = File(...), meta: str = Form(...)):
    try:
        meta_data = json.loads(meta)
    except Exception:
        raise HTTPException(status_code=400, detail="meta is not valid JSON")
    if not isinstance(meta_data, dict):
        raise HTTPException(status_code=400, detail="meta must be a JSON object")
    name = str(meta_data.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="meta.name is required")
    ext = Path(file.filename or "").suffix.lower()
    if ext not in config.ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{ext}'. "
                   f"Allowed: {sorted(config.ALLOWED_EXTENSIONS)}")

    # Stream to disk while enforcing the size limit (no full read into RAM).
    max_bytes = config.MAX_UPLOAD_MB * 1024 * 1024
    item_id = new_item_id()
    d = item_dir(item_id)
    d.mkdir(parents=True, exist_ok=True)
    audio_path = d / f"file{ext}"
    size = 0
    try:
        with open(audio_path, "wb") as out:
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

    record = {
        "id": item_id,
        "name": name,
        "kind": str(meta_data.get("kind") or "recording"),
        "folderId": str(meta_data.get("folderId") or "recordings"),
        "bpm": meta_data.get("bpm"),
        "key": meta_data.get("key"),
        "duration": meta_data.get("duration"),
        "model": meta_data.get("model"),
        "filename": file.filename,
        "created_at": time.time(),
    }
    meta_path(item_id).write_text(json.dumps(record, indent=2))
    return _public_item(record)


@router.get("/api/library/items")
def list_library_items():
    return [_public_item(r) for r in list_items()]


@router.get("/api/library/items/{item_id}/file")
def get_library_item_file(item_id: str):
    record = load_item(item_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Library item not found")
    for p in item_dir(item_id).glob("file.*"):
        return FileResponse(str(p), media_type="audio/wav")
    raise HTTPException(status_code=404, detail="Audio file not found")


@router.delete("/api/library/items/{item_id}")
def delete_library_item(item_id: str):
    record = load_item(item_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Library item not found")
    shutil.rmtree(item_dir(item_id), ignore_errors=True)
    return {"deleted": item_id}
