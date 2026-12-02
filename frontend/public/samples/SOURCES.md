# Starter-kit sample sources

Every `.wav` file in this directory is **synthesized from scratch** by
`scripts/synth_samples.py` (numpy + Python's stdlib `wave` module). No
third-party audio, no recordings, no downloaded sounds — so there is no
licensing ambiguity at all. The script is deterministic (fixed RNG seed)
and re-runnable: running it again regenerates byte-identical files.

| File | Sound | How it's made |
| --- | --- | --- |
| `kick.wav` | Kick drum | Sine pitch-drop 150 → 50 Hz + a 4 ms click transient |
| `snare.wav` | Snare drum | White-noise burst + 180 Hz body tone |
| `clap.wav` | Hand clap | Three quick noise bursts (0 / 12 / 24 ms) + short tail |
| `closed_hat.wav` | Closed hi-hat | Short high-passed noise (0.08 s) |
| `open_hat.wav` | Open hi-hat | Longer high-passed noise (0.25 s) |
| `bass_c2.wav` | Bass pluck, C2 | Sine + 2nd harmonic, exponential decay (1.2 s) |
| `pluck_c4.wav` | Pluck, C4 | Sine + 2nd harmonic, exponential decay (1.0 s) |
| `pluck_e4.wav` | Pluck, E4 | Sine + 2nd harmonic, exponential decay (1.0 s) |
| `pluck_g4.wav` | Pluck, G4 | Sine + 2nd harmonic, exponential decay (1.0 s) |

Format: 44.1 kHz, mono, 16-bit PCM WAV. To regenerate:

```sh
python3 scripts/synth_samples.py
```
