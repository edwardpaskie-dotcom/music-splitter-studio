"""Mimic scoring math — pure functions, no audio I/O, no ML imports.

Everything here is unit-testable without librosa/torch. The audio feature
extraction (f0, onsets, MFCC) lives in mimic.py; this module turns the
measured quantities into a 0-100 score.

Weights (reasoned, not magic):
  pitch   40 — the point of Mimic is singing the right note.
  timing  25 — starting on the beat matters, but a good note sung slightly
               late is still a good take.
  length  15 — holding the note for about the right duration; least
               important because a singer may legitimately cut a note short.
  tone    20 — timbre similarity to the target; capped weight because MFCC
               cosine is a rough proxy (mic, room and voice all differ from
               the studio stem), so it must never dominate the score.

Component curves (each maps a measurement to 0-100):
  pitch:  100 within +/-10 cents, linear falloff to 0 at +/-100 cents
          (a semitone off = 0 — you sang a different note).
  timing: 100 within +/-20 ms, linear falloff to 0 at +/-250 ms.
  length: 100 at ratio 1.0, linear falloff to 0 at ratio 0.5 or 1.5
          (half/double length = 0; uses |ratio-1| / 0.5).
  tone:   tone similarity t in [0, 1] maps linearly to 0-100.

Unmeasurable inputs (silent/empty take): the API contract types
`cents`/`timing_ms` as numbers, so the endpoint returns 0.0 for those
fields when nothing could be measured, with the component score 0 and
`pitch_measurable`/`timing_measurable` false in the extra response
fields. A caller must not read 0.0 cents as "in tune" — the breakdown
says pitch 0. See score_take().
"""
import math

WEIGHTS = {"pitch": 40, "timing": 25, "length": 15, "tone": 20}

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F",
              "F#", "G", "G#", "A", "A#", "B"]

# Component-curve parameters.
PITCH_PERFECT_CENTS = 10.0    # <= this: full marks
PITCH_ZERO_CENTS = 100.0      # >= this: zero
TIMING_PERFECT_MS = 20.0
TIMING_ZERO_MS = 250.0
LENGTH_ZERO_DEVIATION = 0.5   # |ratio - 1| >= this: zero


def clamp(x: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, x))


def midi_to_freq(midi: float) -> float:
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def freq_to_midi(freq: float) -> float:
    return 69.0 + 12.0 * math.log2(freq / 440.0)


def midi_to_name(midi: int) -> str:
    """MIDI note number -> name, e.g. 69 -> 'A4' (middle C is C4 = 60)."""
    return f"{NOTE_NAMES[midi % 12]}{midi // 12 - 1}"


def cents_diff(freq_take: float, freq_target: float) -> float | None:
    """Signed pitch difference in cents (+ = sharp). None if unmeasurable."""
    if not freq_take or not freq_target or freq_take <= 0 or freq_target <= 0:
        return None
    return 1200.0 * math.log2(freq_take / freq_target)


def pitch_score(cents: float | None) -> float:
    if cents is None:
        return 0.0
    a = abs(cents)
    if a <= PITCH_PERFECT_CENTS:
        return 100.0
    if a >= PITCH_ZERO_CENTS:
        return 0.0
    return clamp(100.0 * (1.0 - (a - PITCH_PERFECT_CENTS)
                          / (PITCH_ZERO_CENTS - PITCH_PERFECT_CENTS)))


def timing_score(offset_ms: float | None) -> float:
    if offset_ms is None:
        return 0.0
    a = abs(offset_ms)
    if a <= TIMING_PERFECT_MS:
        return 100.0
    if a >= TIMING_ZERO_MS:
        return 0.0
    return clamp(100.0 * (1.0 - (a - TIMING_PERFECT_MS)
                          / (TIMING_ZERO_MS - TIMING_PERFECT_MS)))


def length_score(ratio: float | None) -> float:
    if ratio is None or ratio <= 0:
        return 0.0
    dev = abs(ratio - 1.0)
    if dev >= LENGTH_ZERO_DEVIATION:
        return 0.0
    return clamp(100.0 * (1.0 - dev / LENGTH_ZERO_DEVIATION))


def tone_score(similarity: float | None) -> float:
    """MFCC-cosine-style similarity in [0, 1] -> 0-100. None = unknown."""
    if similarity is None:
        return 50.0  # neutral: no target audio to compare against
    return clamp(100.0 * max(0.0, min(1.0, similarity)))


def compose(breakdown: dict) -> float:
    """Weighted 0-100 total from a {pitch, timing, length, tone} breakdown."""
    total = sum(WEIGHTS[k] * clamp(breakdown.get(k, 0.0)) for k in WEIGHTS)
    return round(clamp(total / 100.0), 1)


def score_take(*, cents: float | None, timing_ms: float | None,
               length_ratio: float | None,
               tone: float | None) -> dict:
    """Build the exact /api/mimic/score response body from measurements.

    tone=None means no target audio was available for comparison (neutral).
    cents/timing_ms=None means nothing measurable (silence): the response
    carries 0.0 in those numeric fields (the frontend types them as
    number) with the component at 0 — see module docstring.
    """
    breakdown = {
        "pitch": round(pitch_score(cents), 1),
        "timing": round(timing_score(timing_ms), 1),
        "length": round(length_score(length_ratio), 1),
        "tone": round(tone_score(tone), 1),
    }
    total = compose(breakdown)
    if cents is None:
        # No measurable pitch at all (silent / unvoiced take): the take
        # scores 0 overall. Without this, the neutral tone component
        # (50 when no target audio is available) would gift a silent
        # take 10 points.
        total = 0.0
    return {
        "score": total,
        "cents": 0.0 if cents is None else round(cents, 1),
        "timing_ms": 0.0 if timing_ms is None else round(timing_ms, 1),
        "length_ratio": 0.0 if length_ratio is None else round(length_ratio, 3),
        "tone": 0.5 if tone is None else round(max(0.0, min(1.0, tone)), 3),
        "breakdown": breakdown,
        "pitch_measurable": cents is not None,
        "timing_measurable": timing_ms is not None,
        "tone_available": tone is not None,
    }
