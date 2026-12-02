// Playback engine: Tone.js graph per track.
// Player -> PitchShift (preview only) -> EQ3 -> Panner -> Gain -> Destination.
// Speed (playbackRate) and pitch are independent: Tone.Player.playbackRate
// changes speed, Tone.PitchShift changes pitch without changing speed.
import * as Tone from 'tone';
import type { TrackSettings } from './api';

interface Chain {
  player: Tone.Player;
  pitch: Tone.PitchShift;
  eq: Tone.EQ3;
  pan: Tone.Panner;
  gain: Tone.Gain;
}

export class Engine {
  private chains = new Map<string, Chain>();
  private buffers = new Map<string, AudioBuffer>();
  private position = 0; // seconds, timeline position when paused
  private startedAtCtx = 0; // Tone context time when play started
  private startedAtPos = 0;
  playing = false;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  onTime: ((t: number) => void) | null = null;
  private raf = 0;

  async ensureStarted(): Promise<void> {
    await Tone.start();
  }

  async loadTrack(t: TrackSettings): Promise<void> {
    if (this.chains.has(t.id)) return;
    const buf = await this.getBuffer(t.url);
    const player = new Tone.Player(buf).toDestination();
    // Rebuild chain: disconnect from destination, insert nodes.
    player.disconnect();
    const pitch = new Tone.PitchShift(0);
    const eq = new Tone.EQ3(0, 0, 0);
    const pan = new Tone.Panner(0);
    const gain = new Tone.Gain(0.9);
    player.chain(pitch, eq, pan, gain, Tone.getDestination());
    this.chains.set(t.id, { player, pitch, eq, pan, gain });
    this.applySettings(t);
  }

  private async getBuffer(url: string): Promise<AudioBuffer> {
    const cached = this.buffers.get(url);
    if (cached) return cached;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not load audio (${res.status})`);
    const ab = await res.arrayBuffer();
    const ctx = Tone.getContext().rawContext as AudioContext;
    const buf = await ctx.decodeAudioData(ab);
    this.buffers.set(url, buf);
    return buf;
  }

  applySettings(t: TrackSettings): void {
    const c = this.chains.get(t.id);
    if (!c) return;
    const anySolo = false; // solo handled by caller via effective mute
    void anySolo;
    c.player.playbackRate = t.speed;
    c.pitch.pitch = t.pitchSemitones + t.pitchCents / 100;
    c.eq.low.value = t.eqLow;
    c.eq.mid.value = t.eqMid;
    c.eq.high.value = t.eqHigh;
    c.pan.pan.value = t.pan;
    c.gain.gain.value = t.muted ? 0 : t.volume;
  }

  /** Recompute effective mute: muted, or another track is soloed and this isn't. */
  applySoloMute(tracks: TrackSettings[]): void {
    const anySolo = tracks.some((t) => t.solo);
    for (const t of tracks) {
      const c = this.chains.get(t.id);
      if (!c) continue;
      const audible = !t.muted && (!anySolo || t.solo);
      c.gain.gain.value = audible ? t.volume : 0;
    }
  }

  async play(tracks: TrackSettings[], fromSec: number): Promise<void> {
    await this.ensureStarted();
    this.stopAllPlayers();
    for (const t of tracks) {
      await this.loadTrack(t);
      const c = this.chains.get(t.id);
      if (!c) continue;
      // Play each clip region: for simplicity play the whole buffer offset by
      // fromSec; clip edits are honoured at export and via gain automation
      // is out of scope for live preview (documented limit).
      const buf = this.buffers.get(t.url);
      const dur = buf ? buf.duration : 0;
      if (fromSec >= dur) continue;
      c.player.start(undefined, fromSec);
    }
    this.startedAtCtx = Tone.getContext().currentTime;
    this.startedAtPos = fromSec;
    this.position = fromSec;
    this.playing = true;
    const tick = () => {
      if (!this.playing) return;
      const now = this.currentTime();
      if (this.loop && this.loopEnd > this.loopStart && now >= this.loopEnd) {
        void this.play(tracks, this.loopStart);
        return;
      }
      this.onTime?.(now);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  currentTime(): number {
    if (!this.playing) return this.position;
    return this.startedAtPos + (Tone.getContext().currentTime - this.startedAtCtx);
  }

  pause(): void {
    this.position = this.currentTime();
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.stopAllPlayers();
  }

  stop(): void {
    this.position = 0;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.stopAllPlayers();
    this.onTime?.(0);
  }

  private stopAllPlayers(): void {
    for (const c of this.chains.values()) {
      try {
        c.player.stop();
      } catch {
        /* already stopped */
      }
    }
  }

  seekTo(t: number): void {
    this.position = t;
    if (this.playing) {
      // Caller re-invokes play() with the current track list after seek.
      this.onTime?.(t);
    } else {
      this.onTime?.(t);
    }
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.stopAllPlayers();
    for (const c of this.chains.values()) {
      c.player.dispose();
      c.pitch.dispose();
      c.eq.dispose();
      c.pan.dispose();
      c.gain.dispose();
    }
    this.chains.clear();
  }
}

// ---- Client-side WAV export (OfflineAudioContext) -------------------------
// Applies clips, gain envelopes (fades), volume, pan, 3-band EQ and speed
// (via playbackRate). Pitch shift is NOT applied in export — Tone.PitchShift
// has no offline equivalent in this simple render; the export dialog says so.

export function encodeWav(buffers: Float32Array[], sampleRate: number): Blob {
  const numCh = buffers.length;
  const len = buffers[0].length;
  const bytes = 44 + len * numCh * 2;
  const ab = new ArrayBuffer(bytes);
  const v = new DataView(ab);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  v.setUint32(4, bytes - 8, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, numCh, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * numCh * 2, true);
  v.setUint16(32, numCh * 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, 'data');
  v.setUint32(40, len * numCh * 2, true);
  let off = 44;
  for (let i = 0; i < len; i++) {
    for (let ch = 0; ch < numCh; ch++) {
      const s = Math.max(-1, Math.min(1, buffers[ch][i]));
      v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}

export interface ExportTrackInput {
  buffer: AudioBuffer;
  track: TrackSettings;
}

export async function renderMix(inputs: ExportTrackInput[]): Promise<Blob> {
  const sampleRate = 44100;
  // Mix length: longest clip end (speed-adjusted) across tracks.
  let maxEnd = 0;
  for (const { track } of inputs) {
    for (const c of track.clips) maxEnd = Math.max(maxEnd, c.end / track.speed);
  }
  if (maxEnd <= 0) maxEnd = 1;
  const offline = new OfflineAudioContext(2, Math.ceil(maxEnd * sampleRate), sampleRate);
  for (const { buffer, track } of inputs) {
    const anySolo = inputs.some((i) => i.track.solo);
    if (track.muted || (anySolo && !track.solo)) continue;
    for (const clip of track.clips) {
      const src = offline.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = track.speed;
      const clipDur = (clip.end - clip.start) / track.speed;
      const when = clip.start / track.speed;
      const low = offline.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 200;
      low.gain.value = track.eqLow;
      const mid = offline.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1000;
      mid.gain.value = track.eqMid;
      const high = offline.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 4000;
      high.gain.value = track.eqHigh;
      const pan = offline.createStereoPanner();
      pan.pan.value = track.pan;
      const gain = offline.createGain();
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(track.volume * clip.gain, when + Math.max(0.001, clip.fadeIn));
      gain.gain.setValueAtTime(track.volume * clip.gain, when + clipDur - Math.max(0.001, clip.fadeOut));
      gain.gain.linearRampToValueAtTime(0, when + clipDur);
      src.connect(low).connect(mid).connect(high).connect(pan).connect(gain).connect(offline.destination);
      src.start(when, clip.offset, clipDur);
    }
  }
  const rendered = await offline.startRendering();
  const chans: Float32Array[] = [];
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) chans.push(rendered.getChannelData(ch));
  return encodeWav(chans, sampleRate);
}

export async function fetchAudioBuffer(url: string): Promise<AudioBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download stem (${res.status})`);
  const ab = await res.arrayBuffer();
  const ctx = new AudioContext();
  const buf = await ctx.decodeAudioData(ab);
  await ctx.close();
  return buf;
}
