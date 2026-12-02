"""Mimic mode audio engine (Stage 3, backend only).

Detection
---------
Preferred: Basic Pitch (polyphonic — each chord note is its own sound).
Measured on this dev box (Dec 1, 2026): Basic Pitch 0.4.0 cannot even be
installed on Python 3.12 — it pins tensorflow>=2.4.1,<2.15.1, and no
tensorflow <2.16 wheel exists for this Python/platform any more, so pip
cannot resolve it (see TESTLOG.md). A --no-deps install of basic-pitch +
tensorflow 2.16.1 was also attempted (see TESTLOG.md). So detection here
is the librosa fallback: pyin f0 tracking segmented into constant-pitch
runs. It is MONOPHONIC: overlapping chord notes collapse to the dominant
note. For its main use — singing/playing one note at a time into Mimic —
that is the right trade-off, and it runs in ~1 s on a 4 s clip on CPU.
Model string reported to the client: "librosa-pyin" (or "basic-pitch"
if that path ever becomes importable on the deployment machine).

Scoring pitch
-------------
torchcrepe "tiny" (weights bundled in the pip package, no download).
Measured: first call ~4.5 s (model load), warmed ~0.5 s per 1 s of take,
peak RSS 460 MB for the whole test process (torch included); median f0
within 6 cents on sine tones at 440/523 Hz. The "full" model was also
measured — 24.7 s for 2 s of audio, peak 701 MB — too slow for
interactive scoring, so it is NOT used. If torchcrepe ever fails at
runtime, scoring falls back to librosa pyin (documented in the response
via `pitch_model`).

Tone similarity: mean-MFCC cosine similarity between the take
and the target stem segment, mapped to [0, 1] (coefficient 0 dropped —
see tone_similarity). A rough timbre proxy —
mic/room/voice all differ from the studio stem — which is why tone is
only 20% of the score. Needs the target audio: the /score endpoint
accepts optional job_id + stem form fields; without them tone is neutral
(0.5) and `tone_available` is false.

Timing: first onset in the take (librosa onset_detect) minus the
optional take_start_offset_ms the client passes when it knows the
recording alignment; 0 if the client passes nothing and recording
started at the target sound's start. No onset (silence) -> unmeasurable.

Auto-tune: dominant pitch of the take (pyin median) snapped to the
target MIDI note with librosa pitch_shift (semitone shift, fractional).

Rebuild: each accepted take decoded, resampled to the stem rate, and
added at its detected sound's start sample. Voice only — silence
elsewhere, never the original stem mixed in. Output length = stem
length, so the rebuilt track lines up with the song.
"""
import base64
import io
import logging
import math
import threading

import numpy as np
import soundfile as sf

from .mimic_scoring import (
    cents_diff, midi_to_freq, midi_to_name,
)

log = logging.getLogger(__name__)

# Detection only looks at the first N seconds of a stem: pyin on a full
# 3-minute stem would block the request for a minute. The UI detects on
# the stem the user is mimicking; 120 s covers any single practice pass.
MAX_DETECT_SECONDS = 120.0
DETECT_SR = 22050
# Scoring pitch runs on the take resampled to CREPE's native rate.
CREPE_SR = 16000
# A detected sound must last at least ~90 ms and be above the noise floor.
MIN_SOUND_SECONDS = 0.09
SILENCE_RMS_FLOOR = 0.003
SILENCE_RMS_RELATIVE = 0.03

MODEL_LIBROSA = "librosa-pyin"
MODEL_BASIC_PITCH = "basic-pitch"

_crepe_lock = threading.Lock()
_crepe_warmed = False


# --------------------------------------------------------------------------
# small helpers
# --------------------------------------------------------------------------

def _load_mono(path: str, sr: int, max_seconds: float | None = None):
    """Load an audio file as mono float32 at `sr`, optionally truncated."""
    import librosa
    y, _ = librosa.load(path, sr=sr, mono=True)
    if max_seconds is not None:
        y = y[: int(max_seconds * sr)]
    return y


def decode_wav_bytes(data: bytes):
    """Decode WAV bytes -> (audio [shape (channels, samples) float32], sr).

    Always returns 2-D (channels-first); mono files get one channel.
    """
    y, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    return y.T, int(sr)  # (channels, samples)


def encode_wav_bytes(y: np.ndarray, sr: int) -> bytes:
    """Encode (channels, samples) float32 -> 16-bit PCM WAV bytes."""
    buf = io.BytesIO()
    sf.write(buf, np.asarray(y).T, sr, subtype="PCM_16", format="WAV")
    return buf.getvalue()


def _resample(y: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
    if orig_sr == target_sr:
        return y
    import librosa
    return librosa.resample(y, orig_sr=orig_sr, target_sr=target_sr)


# --------------------------------------------------------------------------
# detection
# --------------------------------------------------------------------------

def _basic_pitch_available() -> bool:
    try:
        import basic_pitch  # noqa: F401
        return True
    except Exception:
        return False


def _detect_basic_pitch(path: str) -> list[dict]:
    """Polyphonic detection via Basic Pitch. Only runs where it installs."""
    from basic_pitch.inference import predict
    from basic_pitch import ICASSP_2022_MODEL_PATH
    _, midi_data, note_events = predict(path, ICASSP_2022_MODEL_PATH)
    del midi_data
    sounds = []
    for i, (start, end, pitch_midi, amplitude, _bend) in enumerate(note_events):
        if end - start < MIN_SOUND_SECONDS:
            continue
        midi = int(round(pitch_midi))
        sounds.append({
            "id": f"s{i + 1}",
            "start": round(float(start), 3),
            "end": round(float(end), 3),
            "pitch_midi": midi,
            "pitch_name": midi_to_name(midi),
            "freq": round(midi_to_freq(midi), 1),
            "confidence": round(max(0.0, min(1.0, float(amplitude))), 3),
        })
    return sounds


def _detect_pyin(path: str) -> list[dict]:
    """Monophonic detection: pyin f0 track -> constant-pitch runs.

    A run is a maximal stretch of frames whose rounded MIDI note is the
    same, bridging unvoiced gaps of <= 2 frames (~46 ms). Runs shorter
    than MIN_SOUND_SECONDS or below the RMS floor are dropped.
    """
    import librosa
    y = _load_mono(path, DETECT_SR, MAX_DETECT_SECONDS)
    if len(y) < 2048 or float(np.max(np.abs(y))) < 1e-4:
        return []
    hop = 512
    f0, _flags, voiced_prob = librosa.pyin(
        y, fmin=librosa.note_to_hz("C2"), fmax=librosa.note_to_hz("C7"),
        sr=DETECT_SR, frame_length=2048, hop_length=hop)
    times = librosa.times_like(f0, sr=DETECT_SR, hop_length=hop)
    frame_dur = hop / DETECT_SR

    # Per-frame rounded MIDI label, -1 where unvoiced.
    labels = np.full(len(f0), -1, dtype=int)
    midi_float = np.full(len(f0), np.nan)
    voiced = ~np.isnan(f0) & (voiced_prob > 0.15)
    midi_float[voiced] = 69.0 + 12.0 * np.log2(f0[voiced] / 440.0)
    labels[voiced] = np.round(midi_float[voiced]).astype(int)

    # Bridge short unvoiced gaps flanked by the same label.
    for i in range(1, len(labels) - 1):
        if labels[i] == -1 and labels[i - 1] != -1 and labels[i - 1] == labels[i + 1]:
            labels[i] = labels[i - 1]
    # Bridge a single unvoiced frame between equal labels (gap of 2).
    for i in range(1, len(labels) - 2):
        if labels[i] == -1 and labels[i + 1] == -1 \
                and labels[i - 1] != -1 and labels[i - 1] == labels[i + 2]:
            labels[i] = labels[i + 2]
            labels[i + 1] = labels[i + 2]

    rms_global = float(np.sqrt(np.mean(y ** 2))) if len(y) else 0.0
    rms_floor = max(SILENCE_RMS_FLOOR, SILENCE_RMS_RELATIVE * rms_global)

    sounds: list[dict] = []
    i = 0
    n = len(labels)
    while i < n:
        if labels[i] == -1:
            i += 1
            continue
        j = i
        while j + 1 < n and labels[j + 1] == labels[i]:
            j += 1
        # run = frames [i, j]
        if (j - i + 1) * frame_dur >= MIN_SOUND_SECONDS:
            start_s, end_s = float(times[i]), float(times[j] + frame_dur)
            seg = y[int(start_s * DETECT_SR): max(int(end_s * DETECT_SR),
                                                   int(start_s * DETECT_SR) + 1)]
            seg_rms = float(np.sqrt(np.mean(seg ** 2))) if len(seg) else 0.0
            if seg_rms >= rms_floor:
                f0_run = f0[i:j + 1]
                f0_run = f0_run[~np.isnan(f0_run)]
                if len(f0_run):
                    med_f0 = float(np.median(f0_run))
                    med_midi = float(np.median(midi_float[i:j + 1][
                        ~np.isnan(midi_float[i:j + 1])]))
                    midi = int(round(med_midi))
                    conf = float(np.median(voiced_prob[i:j + 1]))
                    # Merge with the previous sound if it is the same pitch
                    # and starts within 150 ms (legato / vibrato split).
                    if sounds and sounds[-1]["pitch_midi"] == midi \
                            and start_s - sounds[-1]["end"] <= 0.15:
                        prev = sounds[-1]
                        prev["end"] = round(end_s, 3)
                        prev["confidence"] = round(
                            max(prev["confidence"], min(1.0, max(0.0, conf))), 3)
                    else:
                        sounds.append({
                            "id": f"s{len(sounds) + 1}",
                            "start": round(start_s, 3),
                            "end": round(end_s, 3),
                            "pitch_midi": midi,
                            "pitch_name": midi_to_name(midi),
                            "freq": round(med_f0, 1),
                            "confidence": round(min(1.0, max(0.0, conf)), 3),
                        })
        i = j + 1
    return sounds


def detect_sounds(path: str) -> tuple[list[dict], str]:
    """Detect per-sound notes in an audio file.

    Returns (sounds, model_name). Basic Pitch first when importable,
    librosa/pyin fallback otherwise (and on any Basic Pitch failure).
    """
    if _basic_pitch_available():
        try:
            return _detect_basic_pitch(path), MODEL_BASIC_PITCH
        except Exception as exc:  # never fail detection on the BP path
            log.warning("Basic Pitch detection failed (%s); falling back "
                        "to librosa pyin", exc)
    return _detect_pyin(path), MODEL_LIBROSA


# --------------------------------------------------------------------------
# scoring features
# --------------------------------------------------------------------------

def _warm_crepe() -> bool:
    """Load the torchcrepe tiny model once (thread-safe). False on failure."""
    global _crepe_warmed
    if _crepe_warmed:
        return True
    with _crepe_lock:
        if _crepe_warmed:
            return True
        try:
            import torchcrepe
            torchcrepe.load.model("cpu", capacity="tiny")
            _crepe_warmed = True
        except Exception as exc:
            log.warning("torchcrepe tiny failed to load (%s); pyin fallback",
                        exc)
            _crepe_warmed = False
    return _crepe_warmed


def estimate_take_pitch(y_mono: np.ndarray, sr: int):
    """Median f0 (Hz) of a take + which estimator produced it.

    Returns (median_f0_or_None, periodicity, model_name). Only frames with
    periodicity >= 0.5 count as voiced; fewer than 3 voiced frames means
    the take is silent/unvoiced -> (None, 0.0, model).
    """
    if len(y_mono) < 512 or float(np.max(np.abs(y_mono))) < 1e-4:
        return None, 0.0, "none"
    if _warm_crepe():
        try:
            import torch
            import torchcrepe
            audio = _resample(np.asarray(y_mono, dtype=np.float32), sr, CREPE_SR)
            tensor = torch.from_numpy(np.ascontiguousarray(audio))[None, :]
            f0, periodicity = torchcrepe.predict(
                tensor, CREPE_SR, model="tiny", device="cpu",
                return_periodicity=True, batch_size=64, pad=True)
            f0 = f0.numpy().flatten()
            per = periodicity.numpy().flatten()
            voiced = per >= 0.5
            if int(voiced.sum()) < 3:
                return None, float(np.median(per)) if len(per) else 0.0, "torchcrepe-tiny"
            return float(np.median(f0[voiced])), float(np.median(per[voiced])), \
                "torchcrepe-tiny"
        except Exception as exc:
            log.warning("torchcrepe predict failed (%s); pyin fallback", exc)
    # Fallback: librosa pyin.
    import librosa
    f0, _flags, voiced_prob = librosa.pyin(
        np.asarray(y_mono, dtype=np.float32),
        fmin=librosa.note_to_hz("C2"), fmax=librosa.note_to_hz("C7"),
        sr=sr, frame_length=2048, hop_length=512)
    ok = ~np.isnan(f0) & (voiced_prob > 0.5)
    if int(ok.sum()) < 3:
        return None, 0.0, "librosa-pyin"
    return float(np.median(f0[ok])), float(np.median(voiced_prob[ok])), \
        "librosa-pyin"


def take_onset_ms(y_mono: np.ndarray, sr: int) -> float | None:
    """First onset time in ms, or None if no onset is found."""
    import librosa
    if len(y_mono) < 2048 or float(np.max(np.abs(y_mono))) < 1e-4:
        return None
    try:
        onsets = librosa.onset.onset_detect(y=y_mono, sr=sr, units="time",
                                            backtrack=True)
    except Exception:
        return None
    if len(onsets) == 0:
        return None
    return float(onsets[0] * 1000.0)


def trimmed_duration(y_mono: np.ndarray, sr: int) -> float:
    """Duration in seconds after trimming leading/trailing silence."""
    import librosa
    if len(y_mono) == 0 or float(np.max(np.abs(y_mono))) < 1e-4:
        return 0.0
    try:
        yt, _ = librosa.effects.trim(np.asarray(y_mono), top_db=25)
    except Exception:
        yt = y_mono
    return float(len(yt) / sr)


def mfcc_mean(y_mono: np.ndarray, sr: int) -> np.ndarray | None:
    """Mean 13-dim MFCC vector, or None for (near-)silence."""
    import librosa
    if len(y_mono) < 2048 or float(np.max(np.abs(y_mono))) < 1e-4:
        return None
    mfcc = librosa.feature.mfcc(y=np.asarray(y_mono, dtype=np.float32),
                                sr=sr, n_mfcc=13)
    return np.mean(mfcc, axis=1)


def tone_similarity(take_mfcc: np.ndarray | None,
                    target_mfcc: np.ndarray | None) -> float | None:
    """Cosine similarity of mean-MFCC vectors (coefficient 0 dropped),
    mapped to [0, 1].

    None when either side is missing. Cosine in [-1, 1] -> (cos + 1) / 2.
    Coefficient 0 (overall energy) is dropped: with it, any two pitched
    tones at the same level score ~0.94+ and the metric cannot tell a
    sine from a square wave (measured: 0.97 with c0 vs 0.81 without).
    Without c0, identical timbre scores 1.0, sine-vs-square 0.81, and a
    6 dB level change stays at ~1.0. Still a rough timbre proxy.
    """
    if take_mfcc is None or target_mfcc is None:
        return None
    a = np.asarray(take_mfcc, dtype=float)[1:]
    b = np.asarray(target_mfcc, dtype=float)[1:]
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    if na == 0.0 or nb == 0.0:
        return None
    cos = float(np.dot(a, b) / (na * nb))
    return max(0.0, min(1.0, (cos + 1.0) / 2.0))


def measure_take(take_mono: np.ndarray, take_sr: int,
                 target_pitch_midi: int, target_start: float,
                 target_end: float, take_start_offset_ms: float = 0.0,
                 target_mono: np.ndarray | None = None,
                 target_sr: int | None = None) -> dict:
    """Measure a take against its target sound -> /score response fields.

    target_mono/target_sr: the target stem segment audio, when available,
    for the tone comparison. Without it tone is neutral (None -> 0.5).
    """
    from .mimic_scoring import score_take

    target_len = max(0.0, target_end - target_start)
    med_f0, _per, pitch_model = estimate_take_pitch(take_mono, take_sr)
    cents = cents_diff(med_f0, midi_to_freq(target_pitch_midi)) \
        if med_f0 else None

    onset_ms = take_onset_ms(take_mono, take_sr)
    timing = (onset_ms - take_start_offset_ms) if onset_ms is not None else None

    take_len = trimmed_duration(take_mono, take_sr)
    ratio = (take_len / target_len) if target_len > 0 else None

    tone = None
    if target_mono is not None and target_sr is not None:
        # MFCC comparison needs a common sample rate; 22050 for both.
        take_22 = _resample(take_mono, take_sr, 22050) \
            if take_sr != 22050 else take_mono
        target_22 = _resample(target_mono, target_sr, 22050) \
            if target_sr != 22050 else target_mono
        tone = tone_similarity(mfcc_mean(take_22, 22050),
                               mfcc_mean(target_22, 22050))

    result = score_take(cents=cents, timing_ms=timing,
                        length_ratio=ratio, tone=tone)
    result["pitch_model"] = pitch_model
    return result


# --------------------------------------------------------------------------
# auto-tune
# --------------------------------------------------------------------------

def dominant_pitch_midi(y_mono: np.ndarray, sr: int) -> float | None:
    """Median MIDI note (continuous) of the take's dominant pitch."""
    import librosa
    if len(y_mono) < 2048 or float(np.max(np.abs(y_mono))) < 1e-4:
        return None
    f0, _flags, voiced_prob = librosa.pyin(
        np.asarray(y_mono, dtype=np.float32),
        fmin=librosa.note_to_hz("C2"), fmax=librosa.note_to_hz("C7"),
        sr=sr, frame_length=2048, hop_length=512)
    ok = ~np.isnan(f0) & (voiced_prob > 0.5)
    if int(ok.sum()) < 3:
        return None
    return float(np.median(69.0 + 12.0 * np.log2(f0[ok] / 440.0)))


def autotune_audio(y: np.ndarray, sr: int, target_pitch_midi: int):
    """Pitch-shift audio so its dominant pitch lands on the target note.

    Returns (shifted_audio, semitones_shifted) or (None, None) when no
    dominant pitch could be measured (silence). `y` is (channels, samples).
    """
    import librosa
    if y.shape[0] == 0:
        return None, None
    mono = y[0] if y.shape[0] == 1 else np.mean(y, axis=0)
    dom = dominant_pitch_midi(mono, sr)
    if dom is None:
        return None, None
    shift = float(target_pitch_midi) - dom
    shifted = np.stack([
        librosa.effects.pitch_shift(np.asarray(ch, dtype=np.float32),
                                    sr=sr, n_steps=shift)
        for ch in y
    ])
    # pitch_shift can change length by a sample or two; trim/pad to input.
    n = y.shape[1]
    if shifted.shape[1] > n:
        shifted = shifted[:, :n]
    elif shifted.shape[1] < n:
        shifted = np.pad(shifted, ((0, 0), (0, n - shifted.shape[1])))
    return shifted, round(shift, 2)


# --------------------------------------------------------------------------
# rebuild
# --------------------------------------------------------------------------

def render_rebuild(stem_path: str, takes: list[dict]) -> dict:
    """Render the rebuilt voice-only track.

    takes: [{"sound_id": str, "audio": (channels, samples) np array,
             "sr": int}]. Each take is placed at its detected sound's
    start time; silence elsewhere; output length = stem length.

    Returns {"wav_bytes", "duration", "sounds_placed", "skipped_ids"}.
    """
    stem_y, stem_sr = sf.read(stem_path, dtype="float32", always_2d=True)
    stem_y = stem_y.T  # (channels, samples)
    n_channels, n_samples = stem_y.shape
    duration = float(n_samples / stem_sr)

    sounds, _model = detect_sounds(stem_path)
    by_id = {s["id"]: s for s in sounds}

    out = np.zeros((n_channels, n_samples), dtype=np.float32)
    placed = 0
    skipped: list[str] = []
    for take in takes:
        sound = by_id.get(take["sound_id"])
        if sound is None:
            skipped.append(take["sound_id"])
            continue
        audio, sr = take["audio"], take["sr"]
        if sr != stem_sr:
            audio = _resample(audio, sr, stem_sr)
        if audio.shape[0] == 1 and n_channels > 1:
            audio = np.repeat(audio, n_channels, axis=0)
        elif audio.shape[0] > 1 and n_channels == 1:
            audio = np.mean(audio, axis=0, keepdims=True)
        elif audio.shape[0] != n_channels:
            audio = audio[:n_channels] if audio.shape[0] > n_channels \
                else np.pad(audio, ((0, n_channels - audio.shape[0]), (0, 0)))
        start = int(round(sound["start"] * stem_sr))
        if start >= n_samples:
            skipped.append(take["sound_id"])
            continue
        end = min(n_samples, start + audio.shape[1])
        out[:, start:end] += audio[:, : end - start]
        placed += 1

    peak = float(np.max(np.abs(out))) if out.size else 0.0
    if peak > 0.99:
        out = out * (0.99 / peak)
    return {
        "wav_bytes": encode_wav_bytes(out, stem_sr),
        "duration": duration,
        "sounds_placed": placed,
        "skipped_ids": skipped,
    }


def save_rebuild_to_library(wav_bytes: bytes, job_id: str, stem: str,
                            duration: float) -> str | None:
    """Save the rebuilt track as a server-side library recording.

    Returns the new library item id, or None on failure (rebuild still
    succeeds — the file is a bonus, not the deliverable).
    """
    try:
        import json
        import time
        from . import library
        item_id = library.new_item_id()
        d = library.item_dir(item_id)
        d.mkdir(parents=True, exist_ok=True)
        (d / "file.wav").write_bytes(wav_bytes)
        record = {
            "id": item_id,
            "name": f"Mimic — {stem} ({job_id[:6]})",
            "kind": "recording",
            "folderId": "recordings",
            "bpm": None,
            "key": None,
            "duration": round(duration, 2),
            "model": "mimic-rebuild",
            "filename": "mimic-rebuild.wav",
            "created_at": time.time(),
        }
        library.meta_path(item_id).write_text(json.dumps(record, indent=2))
        return item_id
    except Exception as exc:
        log.warning("saving mimic rebuild to library failed: %s", exc)
        return None
