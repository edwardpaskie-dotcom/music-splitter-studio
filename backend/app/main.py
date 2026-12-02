"""FastAPI entrypoint for Music Splitter Studio backend (Stage 1)."""
import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import config
from .library import LIBRARY_DIR, router as library_router
from .mimic_routes import router as mimic_router
from .routes import router

logging.basicConfig(level=logging.INFO)

app = FastAPI(title="Music Splitter Studio API", version="0.1.0-stage1")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(router)
app.include_router(library_router)
app.include_router(mimic_router)


@app.on_event("startup")
async def startup():
    config.JOBS_DIR.mkdir(parents=True, exist_ok=True)
    LIBRARY_DIR.mkdir(parents=True, exist_ok=True)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host=config.HOST, port=config.PORT,
                reload=False)
