#!/usr/bin/env python3
"""Synthesize the Music Splitter Studio starter-kit drum/melodic samples.

Every sample is generated here from scratch with numpy + stdlib ``wave`` —
no third-party audio, no recordings, no licensing ambiguity. The script is
deterministic (fixed RNG seed) and re-runnable: running it again overwrites
the same files with identical bytes.

Output: frontend/public/samples/*.wav — 44.1 kHz, mono, 16-bit PCM.

Usage:
    python3 scripts/synth_samples.py [--out DIR]
"""
from __future__ import annotations

import argparse
import math
import os
import sys
import wave

import numpy as np

SR = 44100
OUT_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "frontend",
    "public",
    "samples",
)

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def write_wav(path: str, samples: np.ndarray) -> None:
    """Write float samples in [-1, 1] as 16-bit PCM mono WAV at 44.1 kHz."""
    clipped = np.clip(samples, -1.0, 1.0)
    pcm = (clipped * 32767).astype("<i2")
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def rms(samples: np.ndarray) -> float:
    return float(np.sqrt(np.mean(samples ** 2)))


def exp_decay(n: int, tau_seconds: float) -> np.ndarray:
    t = np.arange(n) / SR
    return np.exp(-t / tau_seconds)


def highpass(x: np.ndarray) -> np.ndarray:
    """Cheap first-difference high-pass (removes DC / low rumble)."""
    y = np.empty_like(x)
    y[0] = x[0]
    y[1:] = x[1:] - x[0:-1]
    return y


def sine_sweep(n: int, f0: float, f1: float) -> np.ndarray:
    """Sine whose frequency slides exponentially from f0 to f1."""
    t = np.arange(n) / SR
    phase = 2 * np.pi * f0 * (np.exp(np.log(f1 / f0) * t / (n / SR)) - 1) / (
        np.log(f1 / f0) / (n / SR)
    ) if f1 != f0 else 2 * np.pi * f0 * t
    return np.sin(phase)


# ---------------------------------------------------------------------------
# drum one-shots
# ---------------------------------------------------------------------------


def make_kick(rng: np.random.Generator) -> np.ndarray:
    """Sine pitch-drop 150 -> 50 Hz + a short click transient."""
    n = int(0.40 * SR)
    body = sine_sweep(n, 150.0, 50.0) * exp_decay(n, 0.09)
    # click: 4 ms of noise, loud at the very start
    click_len = int(0.004 * SR)
    click = rng.standard_normal(click_len) * np.exp(-np.arange(click_len) / (click_len / 3))
    body[:click_len] += click * 0.6
    return body * 0.95


def make_snare(rng: np.random.Generator) -> np.ndarray:
    """Noise burst + 180 Hz body tone."""
    n = int(0.25 * SR)
    noise = rng.standard_normal(n) * exp_decay(n, 0.055)
    tone = np.sin(2 * np.pi * 180.0 * np.arange(n) / SR) * exp_decay(n, 0.07)
    return (noise * 0.7 + tone * 0.6) * 0.9


def make_clap(rng: np.random.Generator) -> np.ndarray:
    """Three quick noise bursts (0 / 12 / 24 ms) + a short tail."""
    n = int(0.30 * SR)
    out = np.zeros(n)
    for start_ms in (0, 12, 24):
        start = int(start_ms / 1000 * SR)
        burst_len = int(0.012 * SR)
        burst = rng.standard_normal(burst_len)
        out[start : start + burst_len] += burst
    out *= exp_decay(n, 0.045)
    return out * 0.9


def make_hat(rng: np.random.Generator, seconds: float, tau: float) -> np.ndarray:
    """High-passed noise. Short tau = closed hat, longer = open hat."""
    n = int(seconds * SR)
    noise = highpass(rng.standard_normal(n)) * exp_decay(n, tau)
    return noise * 0.55


# ---------------------------------------------------------------------------
# melodic one-shots (clean sine/triangle plucks)
# ---------------------------------------------------------------------------


def midi_freq(midi: int) -> float:
    return 440.0 * 2 ** ((midi - 69) / 12)


def make_pluck(midi: int, seconds: float, bright: float = 0.25) -> np.ndarray:
    """Triangle-ish pluck: fundamental + a little 2nd harmonic, exp decay."""
    n = int(seconds * SR)
    t = np.arange(n) / SR
    f = midi_freq(midi)
    fundamental = np.sin(2 * np.pi * f * t)
    harmonic = np.sin(2 * np.pi * 2 * f * t) * bright
    # slight attack ramp (2 ms) so the onset is click-free
    attack = min(int(0.002 * SR), n)
    env = exp_decay(n, seconds / 3.0)
    env[:attack] *= np.linspace(0, 1, attack)
    return (fundamental + harmonic) * env * 0.8


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------

SAMPLES = {
    # name: (builder, kwargs)
    "kick.wav": (make_kick, {}),
    "snare.wav": (make_snare, {}),
    "clap.wav": (make_clap, {}),
    "closed_hat.wav": (make_hat, {"seconds": 0.08, "tau": 0.018}),
    "open_hat.wav": (make_hat, {"seconds": 0.25, "tau": 0.07}),
    # MIDI: C2=36, C4=60, E4=64, G4=67
    "bass_c2.wav": (make_pluck, {"midi": 36, "seconds": 1.2, "bright": 0.15}),
    "pluck_c4.wav": (make_pluck, {"midi": 60, "seconds": 1.0}),
    "pluck_e4.wav": (make_pluck, {"midi": 64, "seconds": 1.0}),
    "pluck_g4.wav": (make_pluck, {"midi": 67, "seconds": 1.0}),
}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", default=OUT_DIR, help="output directory")
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    rng = np.random.default_rng(42)  # fixed seed -> deterministic output

    failed = []
    for name, (builder, kwargs) in SAMPLES.items():
        # noise-based builders take the shared rng; plucks ignore it
        try:
            if builder in (make_kick, make_snare, make_clap, make_hat):
                data = builder(rng, **kwargs)
            else:
                data = builder(**kwargs)
        except TypeError:
            data = builder(**kwargs)
        path = os.path.join(args.out, name)
        # Normalize so nothing clips at the 16-bit stage (noise bursts sum
        # above 1.0); keep the peak at 0.95 for headroom.
        peak = float(np.max(np.abs(data))) if len(data) else 0.0
        if peak > 0.95:
            data = data * (0.95 / peak)
        write_wav(path, data)
        level = rms(data)
        status = "OK " if level > 0.01 else "SILENT!"
        if level <= 0.01:
            failed.append(name)
        print(f"{status} {name:16s} {len(data)/SR:5.2f}s rms={level:.4f} peak={np.max(np.abs(data)):.3f}")

    if failed:
        print(f"ERROR: silent samples: {failed}", file=sys.stderr)
        return 1
    print(f"Wrote {len(SAMPLES)} samples to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
