FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Torch first (CPU wheel) so a failure there is visible early; then the rest.
# NOTE: torch and torchaudio versions must match — the PyTorch CPU index
# tops out at torchaudio 2.11.1, so torch is pinned to 2.11.0 to match.
COPY requirements.txt .
RUN pip install --index-url https://download.pytorch.org/whl/cpu torch==2.11.0 torchaudio==2.11.1 torchvision==0.26.0 \
    && pip install -r requirements.txt

COPY app/ ./app/

ENV DATA_DIR=/data \
    REDIS_URL=redis://redis:6379/0 \
    HOST=0.0.0.0 \
    PORT=8000

EXPOSE 8000

# API service. The worker service reuses this image with:
#   command: python -m app.worker
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
