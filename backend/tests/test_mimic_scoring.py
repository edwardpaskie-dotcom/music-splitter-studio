"""Unit tests for the pure Mimic scoring math (app/mimic_scoring.py).

Run:  cd backend && .venv/bin/python -m pytest tests/ -q
No audio I/O, no ML imports — these run in milliseconds.
"""
import math

import pytest

from app.mimic_scoring import (
    cents_diff, compose, freq_to_midi, length_score, midi_to_freq,
    midi_to_name, pitch_score, score_take, timing_score, tone_score,
)


def test_midi_freq_roundtrip():
    assert midi_to_freq(69) == pytest.approx(440.0)
    assert midi_to_freq(60) == pytest.approx(261.63, abs=0.01)
    assert freq_to_midi(440.0) == pytest.approx(69.0)
    assert freq_to_midi(880.0) == pytest.approx(81.0)


def test_midi_to_name():
    assert midi_to_name(69) == "A4"
    assert midi_to_name(60) == "C4"
    assert midi_to_name(61) == "C#4"
    assert midi_to_name(72) == "C5"
    assert midi_to_name(57) == "A3"


def test_cents_diff():
    assert cents_diff(440.0, 440.0) == pytest.approx(0.0)
    assert cents_diff(880.0, 440.0) == pytest.approx(1200.0)
    assert cents_diff(466.16, 440.0) == pytest.approx(100.0, abs=0.5)
    assert cents_diff(415.30, 440.0) == pytest.approx(-100.0, abs=0.5)
    assert cents_diff(0.0, 440.0) is None
    assert cents_diff(440.0, 0.0) is None
    assert cents_diff(-5.0, 440.0) is None


def test_pitch_score_curve():
    assert pitch_score(0.0) == 100.0
    assert pitch_score(10.0) == 100.0
    assert pitch_score(-10.0) == 100.0
    assert pitch_score(55.0) == pytest.approx(50.0)
    assert pitch_score(-55.0) == pytest.approx(50.0)
    assert pitch_score(100.0) == 0.0
    assert pitch_score(200.0) == 0.0
    assert pitch_score(-150.0) == 0.0
    assert pitch_score(None) == 0.0


def test_timing_score_curve():
    assert timing_score(0.0) == 100.0
    assert timing_score(20.0) == 100.0
    assert timing_score(-20.0) == 100.0
    assert timing_score(135.0) == pytest.approx(50.0)
    assert timing_score(250.0) == 0.0
    assert timing_score(500.0) == 0.0
    assert timing_score(None) == 0.0


def test_length_score_curve():
    assert length_score(1.0) == 100.0
    assert length_score(1.25) == pytest.approx(50.0)
    assert length_score(0.75) == pytest.approx(50.0)
    assert length_score(0.5) == 0.0
    assert length_score(1.5) == 0.0
    assert length_score(2.0) == 0.0
    assert length_score(0.0) == 0.0
    assert length_score(None) == 0.0


def test_tone_score():
    assert tone_score(1.0) == 100.0
    assert tone_score(0.0) == 0.0
    assert tone_score(0.5) == 50.0
    assert tone_score(None) == 50.0  # neutral when no target audio
    assert tone_score(2.0) == 100.0  # clamped
    assert tone_score(-1.0) == 0.0


def test_compose_weights():
    assert compose({"pitch": 100, "timing": 100, "length": 100, "tone": 100}) == 100.0
    assert compose({"pitch": 0, "timing": 0, "length": 0, "tone": 0}) == 0.0
    # pitch alone at 100 is worth its 40% weight.
    assert compose({"pitch": 100, "timing": 0, "length": 0, "tone": 0}) == 40.0
    assert compose({"pitch": 0, "timing": 100, "length": 0, "tone": 0}) == 25.0
    assert compose({"pitch": 0, "timing": 0, "length": 100, "tone": 0}) == 15.0
    assert compose({"pitch": 0, "timing": 0, "length": 0, "tone": 100}) == 20.0


def test_score_take_perfect():
    r = score_take(cents=0.0, timing_ms=0.0, length_ratio=1.0, tone=1.0)
    assert r["score"] == 100.0
    assert r["cents"] == 0.0
    assert r["timing_ms"] == 0.0
    assert r["length_ratio"] == 1.0
    assert r["tone"] == 1.0
    assert r["breakdown"] == {"pitch": 100.0, "timing": 100.0,
                              "length": 100.0, "tone": 100.0}
    assert r["pitch_measurable"] is True
    assert r["tone_available"] is True


def test_score_take_sharp_and_late():
    # +50 cents -> pitch 50ish; +135 ms -> timing 50; ratio 1.25 -> length 50;
    # tone 0.8 -> 80. Weighted: .4*55.6 + .25*50 + .15*50 + .2*80.
    r = score_take(cents=50.0, timing_ms=135.0, length_ratio=1.25, tone=0.8)
    assert r["breakdown"]["pitch"] == pytest.approx(55.6, abs=0.1)
    assert r["breakdown"]["timing"] == pytest.approx(50.0)
    assert r["breakdown"]["length"] == pytest.approx(50.0)
    assert r["breakdown"]["tone"] == pytest.approx(80.0)
    assert r["score"] == pytest.approx(58.2, abs=0.2)
    assert r["cents"] == 50.0


def test_score_take_silence():
    # Empty / silent take: nothing measurable. Score 0, numeric fields
    # stay numbers per the API contract (0.0), flags say unmeasurable.
    r = score_take(cents=None, timing_ms=None, length_ratio=None, tone=None)
    assert r["score"] == 0.0
    assert r["cents"] == 0.0
    assert r["timing_ms"] == 0.0
    assert r["length_ratio"] == 0.0
    assert r["tone"] == 0.5  # neutral, no target audio
    assert r["breakdown"] == {"pitch": 0.0, "timing": 0.0,
                              "length": 0.0, "tone": 50.0}
    assert r["pitch_measurable"] is False
    assert r["timing_measurable"] is False
    assert r["tone_available"] is False


def test_score_take_no_target_audio_but_good_pitch():
    # Tone neutral (50) when the target stem segment was not supplied.
    r = score_take(cents=5.0, timing_ms=10.0, length_ratio=1.0, tone=None)
    assert r["breakdown"]["tone"] == 50.0
    assert r["tone_available"] is False
    # 40 + 25 + 15 + 20*0.5 = 90
    assert r["score"] == pytest.approx(90.0)


def test_score_bounds():
    # Extreme inputs can never leave 0-100.
    r = score_take(cents=1200.0, timing_ms=5000.0, length_ratio=9.9, tone=0.0)
    assert 0.0 <= r["score"] <= 100.0
    assert all(0.0 <= v <= 100.0 for v in r["breakdown"].values())
