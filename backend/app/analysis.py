"""Key + BPM analysis with librosa.

Key estimation: chroma-based template matching (Krumhansl-Schmuckler).
We compute a mean chromagram (CQT-based, 12 pitch classes), normalise it,
and correlate it against the Krumhansl-Schmuckler major/minor key profiles
rotated through all 12 tonics. The best-matching (tonic, major/minor) pair
wins. This is a reasonable, well-known heuristic — not ground truth — and
is labelled as an estimate in the job record (see the `key` field, e.g.
"C major"). For very short or noisy clips the estimate is less reliable.

BPM: librosa.beat.beat_track on the onset envelope.
"""
import numpy as np
from typing import Optional

MAJOR_PROFILE = np.array(
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array(
    [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F",
              "F#", "G", "G#", "A", "A#", "B"]


def estimate_key(y: np.ndarray, sr: int) -> str:
    import librosa
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr)
    chroma_mean = chroma.mean(axis=1)
    if chroma_mean.sum() == 0:
        return "Unknown"
    chroma_mean = chroma_mean / chroma_mean.sum()
    best_score, best_key = -1.0, "Unknown"
    for tonic in range(12):
        major = np.roll(MAJOR_PROFILE, tonic)
        minor = np.roll(MINOR_PROFILE, tonic)
        for profile, mode in ((major, "major"), (minor, "minor")):
            score = float(np.corrcoef(chroma_mean, profile)[0, 1])
            if score > best_score:
                best_score, best_key = score, f"{NOTE_NAMES[tonic]} {mode}"
    return best_key


def estimate_bpm(y: np.ndarray, sr: int) -> Optional[float]:
    import librosa
    tempo, _ = librosa.beat.beat_track(y=y, sr=sr, units="time")
    t = float(np.atleast_1d(tempo)[0]) if np.size(tempo) else 0.0
    return round(t, 1) if t > 0 else None


def analyze(path: str) -> dict:
    """Return {'key': str, 'bpm': float|None, 'duration': float} for a file."""
    import librosa
    # Mono, native sr capped at 22050 to keep RAM down on this box.
    y, sr = librosa.load(path, sr=22050, mono=True)
    duration = float(len(y) / sr)
    key = estimate_key(y, sr)
    try:
        bpm = estimate_bpm(y, sr)
    except Exception:
        bpm = None
    return {"key": key, "bpm": bpm, "duration": round(duration, 2)}
