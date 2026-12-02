#!/bin/bash
# Pre-download the separation models into data/models/ (default DATA_DIR).
# The backend skips downloading any model file that already exists there.
# This matters because audio-separator downloads with a hard 300 s requests
# timeout, which is too short for large models on a slow connection — curl
# here has no such limit and resumes (-C -) if interrupted.
# Usage: DATA_DIR=../data bash download_models.sh   (run from backend/)
set -e
DATA_DIR="${DATA_DIR:-$(dirname "$0")/../../data}"
MODELS_DIR="$DATA_DIR/models"
mkdir -p "$MODELS_DIR"
cd "$MODELS_DIR"

dl() { curl -sS -L -C - --retry 5 --retry-delay 10 -o "$1" "$2" && echo "OK $1 $(stat -c%s "$1") bytes"; }

# audio-separator bookkeeping files (fetched from raw.githubusercontent.com
# on every load_model call unless already present)
dl download_checks.json "https://raw.githubusercontent.com/TRvlvr/application_data/main/filelists/download_checks.json"
dl vr_model_data.json "https://raw.githubusercontent.com/TRvlvr/application_data/main/vr_model_data/model_data_new.json"
dl mdx_model_data.json "https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/model_data_new.json"

# Vocals models (tried in this order by the backend)
dl Kim_Vocal_2.onnx "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx"
dl UVR-MDX-NET-Voc_FT.onnx "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx"
# True MelBand RoFormer vocals model (1.7 GB checkpoint). Optional on
# low-RAM machines: the backend skips it unless fully downloaded AND
# ~2.5 GB RAM is free, so a partial/heavy load can never kill a job.
dl melband_roformer_instvox_duality_v2.ckpt "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/melband_roformer_instvox_duality_v2.ckpt"
dl config_melbandroformer_instvoc_duality.yaml "https://github.com/nomadkaraoke/python-audio-separator/releases/download/model-configs/config_melbandroformer_instvoc_duality.yaml"

echo "All model files are in $MODELS_DIR"
echo "Demucs htdemucs_6s weights (5c90dfd2-34c22ccb.th) go to the torch hub"
echo "cache so Demucs skips its download on first use:"
mkdir -p "${TORCH_HOME:-$HOME/.cache/torch}/hub/checkpoints"
curl -sS -L -C - --retry 5 --retry-delay 10 \
  -o "${TORCH_HOME:-$HOME/.cache/torch}/hub/checkpoints/5c90dfd2-34c22ccb.th" \
  "https://dl.fbaipublicfiles.com/demucs/hybrid_transformer/5c90dfd2-34c22ccb.th" \
  && echo "OK Demucs htdemucs_6s weights"
