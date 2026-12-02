"""Config for Music Splitter Studio backend (Stage 1).

All settings come from the environment with sane defaults so the app runs
locally with no Redis and no Docker.
"""
import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]  # ~/workspace/music-splitter-studio

DATA_DIR = Path(os.environ.get(
    "DATA_DIR", str(PROJECT_ROOT / "data")))
REDIS_URL = os.environ.get("REDIS_URL", "redis://localhost:6379/0")
MAX_UPLOAD_MB = int(os.environ.get("MAX_UPLOAD_MB", "100"))
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))

ALLOWED_EXTENSIONS = {".mp3", ".wav", ".flac", ".m4a"}
JOBS_DIR = DATA_DIR / "jobs"
# audio-separator model files live here (pre-downloaded; the library skips
# downloading any file that already exists in this dir). Persistent across
# restarts, unlike the library default /tmp/audio-separator-models/.
MODELS_DIR = DATA_DIR / "models"
QUEUE_NAME = "splits"

# python-audio-separator model files (exact filenames as the package expects
# them — the ".onnx"/".ckpt" extension is REQUIRED; a bare name raises
# ValueError "Model file ... not found"). Tried in order for vocals.
# NOTE: in audio-separator 0.36.0 "Kim_Vocal_2" is an MDX-Net vocals model,
# not a RoFormer — the true MelBand RoFormer vocals model is the
# "InstVoc Duality V2" checkpoint (melband_roformer_instvox_duality_v2.ckpt,
# loaded via the MDXC/RoFormer path with its yaml config). That checkpoint
# is 1.7 GB and too heavy to load on this box's ~700 MB free RAM, so it is
# only attempted when fully downloaded (see EXPECTED_MODEL_BYTES).
ROFORMER_VOCAL_MODELS = [
    "Kim_Vocal_2.onnx",
    "UVR-MDX-NET-Voc_FT.onnx",
    "melband_roformer_instvox_duality_v2.ckpt",
]
# Exact byte sizes (from the release Content-Length). A .ckpt smaller than
# this is a partial download and must be skipped, not loaded (a truncated
# checkpoint makes audio-separator call sys.exit(1)).
EXPECTED_MODEL_BYTES = {
    "melband_roformer_instvox_duality_v2.ckpt": 1719116358,
    "Kim_Vocal_2.onnx": 66759214,
    "UVR-MDX-NET-Voc_FT.onnx": 66762490,
}
DEMUCS_MODEL = "htdemucs_6s"
