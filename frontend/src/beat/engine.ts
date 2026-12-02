// Tone.js beat engine — independent of React.
// One Tone.Player per pattern track, scheduled on the Transport with a
// 16th-note repeat. Per-track chain: Player -> Gain -> Panner -> Filter
// (lowpass) -> master, plus reverb/delay sends into shared effect buses.
// Master: Gain -> Filter (lowpass) -> Compressor -> Destination.
// (Tone v15: the Transport singleton is reached via Tone.getTransport(),
// which is the same object as the deprecated Tone.Transport alias.)
import * as Tone from 'tone';
import type { BeatPattern, KitSample } from '../shared/stage2';
import { pitchRate, sampleBaseMidi } from './samples';

export interface TrackFx {
  /** 0..1 — level sent to the shared reverb bus. */
  reverb: number;
  /** 0..1 — level sent to the shared delay bus. */
  delay: number;
  /** Lowpass cutoff in Hz (200..20000). */
  filterCutoff: number;
}

export interface TrackMix {
  volume: number; // 0..1
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
}

export interface MasterFx {
  reverb: number;
  delay: number;
  filterCutoff: number;
}

const DEFAULT_FX: TrackFx = { reverb: 0, delay: 0, filterCutoff: 20000 };
const DEFAULT_MASTER_FX: MasterFx = { reverb: 0, delay: 0, filterCutoff: 20000 };

interface TrackNodes {
  player: Tone.Player | null;
  gain: Tone.Gain;
  pan: Tone.Panner;
  filter: Tone.Filter;
  reverbSend: Tone.Gain;
  delaySend: Tone.Gain;
  fx: TrackFx;
  mix: TrackMix;
}

export class BeatEngine {
  private buffers = new Map<string, AudioBuffer>();
  private sampleUrls = new Map<string, string>();
  private pattern: BeatPattern | null = null;
  private tracks = new Map<string, TrackNodes>();
  private masterGain: Tone.Gain;
  private masterFilter: Tone.Filter;
  private compressor: Tone.Compressor;
  private reverb: Tone.Reverb;
  private delay: Tone.FeedbackDelay;
  private masterReverbSend: Tone.Gain;
  private masterDelaySend: Tone.Gain;
  private masterFx: MasterFx = { ...DEFAULT_MASTER_FX };
  private repeatId: number | null = null;
  private step = 0;
  private _playing = false;

  /** Called on the animation frame of each scheduled 16th step. */
  onStep: ((step: number) => void) | null = null;

  constructor() {
    this.masterGain = new Tone.Gain(0.9);
    this.masterFilter = new Tone.Filter(20000, 'lowpass');
    this.compressor = new Tone.Compressor(-12, 3);
    this.reverb = new Tone.Reverb({ decay: 2.5, wet: 1 });
    this.delay = new Tone.FeedbackDelay({ delayTime: '8n', feedback: 0.35, wet: 1 });
    this.masterReverbSend = new Tone.Gain(0);
    this.masterDelaySend = new Tone.Gain(0);
    this.masterGain.connect(this.masterFilter);
    this.masterFilter.connect(this.compressor);
    this.compressor.toDestination();
    // Shared effect buses feed the master (post-filter, pre-compressor).
    this.reverb.connect(this.masterFilter);
    this.delay.connect(this.masterFilter);
    this.masterGain.connect(this.masterReverbSend);
    this.masterReverbSend.connect(this.reverb);
    this.masterGain.connect(this.masterDelaySend);
    this.masterDelaySend.connect(this.delay);
  }

  get playing(): boolean {
    return this._playing;
  }

  get currentStep(): number {
    return this.step;
  }

  /** Raw decoded buffers, for renderPatternToWav. */
  getBuffers(): Map<string, AudioBuffer> {
    return this.buffers;
  }

  getPattern(): BeatPattern | null {
    return this.pattern;
  }

  // ---- loading -------------------------------------------------------------

  async loadSamples(samples: KitSample[]): Promise<void> {
    await Tone.start();
    const ctx = Tone.getContext().rawContext as AudioContext;
    for (const s of samples) {
      this.sampleUrls.set(s.id, s.url);
      if (this.buffers.has(s.id)) continue;
      try {
        const res = await fetch(s.url);
        if (!res.ok) continue;
        const ab = await res.arrayBuffer();
        const buf = await ctx.decodeAudioData(ab);
        this.buffers.set(s.id, buf);
      } catch {
        // A missing/undecodable sample just stays unavailable; the track
        // that uses it is skipped at schedule time.
      }
    }
    // Rebuild players now that buffers may exist.
    if (this.pattern) this.rebuildPlayers();
  }

  // ---- pattern -------------------------------------------------------------

  setPattern(pattern: BeatPattern): void {
    this.pattern = pattern;
    this.step = 0;
    this.rebuildPlayers();
    this.applyTransportSettings();
  }

  private applyTransportSettings(): void {
    if (!this.pattern) return;
    const t = Tone.getTransport();
    t.bpm.value = this.pattern.bpm;
    t.swing = this.pattern.swing;
    t.swingSubdivision = '16n';
  }

  private totalSteps(): number {
    return this.pattern ? this.pattern.bars * 16 : 32;
  }

  private rebuildPlayers(): void {
    for (const nodes of this.tracks.values()) this.disposeTrackNodes(nodes);
    this.tracks.clear();
    if (!this.pattern) return;
    const all = [...this.pattern.drumTracks, ...this.pattern.melodyTracks];
    for (const track of all) {
      const gain = new Tone.Gain(track.volume);
      const pan = new Tone.Panner(track.pan);
      const filter = new Tone.Filter(20000, 'lowpass');
      const reverbSend = new Tone.Gain(0);
      const delaySend = new Tone.Gain(0);
      gain.connect(pan);
      pan.connect(filter);
      filter.connect(this.masterGain);
      gain.connect(reverbSend);
      reverbSend.connect(this.reverb);
      gain.connect(delaySend);
      delaySend.connect(this.delay);
      const buf = track.sampleId ? this.buffers.get(track.sampleId) : undefined;
      const player = buf ? new Tone.Player(buf) : null;
      if (player) player.connect(gain);
      const nodes: TrackNodes = {
        player,
        gain,
        pan,
        filter,
        reverbSend,
        delaySend,
        fx: { ...DEFAULT_FX },
        mix: { volume: track.volume, pan: track.pan, muted: track.muted, solo: track.solo },
      };
      this.tracks.set(track.id, nodes);
    }
    this.applySoloMute();
  }

  private disposeTrackNodes(nodes: TrackNodes): void {
    try {
      nodes.player?.dispose();
    } catch {
      /* already disposed */
    }
    nodes.gain.dispose();
    nodes.pan.dispose();
    nodes.filter.dispose();
    nodes.reverbSend.dispose();
    nodes.delaySend.dispose();
  }

  // ---- transport -----------------------------------------------------------

  async play(): Promise<void> {
    await Tone.start();
    this.applyTransportSettings();
    const t = Tone.getTransport();
    if (this.repeatId === null) {
      this.repeatId = t.scheduleRepeat((time) => this.scheduleStep(time), '16n');
    }
    t.start();
    this._playing = true;
  }

  pause(): void {
    Tone.getTransport().pause();
    this._playing = false;
  }

  stop(): void {
    Tone.getTransport().stop();
    this.step = 0;
    this._playing = false;
    this.onStep?.(0);
  }

  setBpm(bpm: number): void {
    Tone.getTransport().bpm.value = bpm;
    if (this.pattern) this.pattern = { ...this.pattern, bpm };
  }

  setSwing(v: number): void {
    const t = Tone.getTransport();
    t.swing = Math.max(0, Math.min(0.75, v));
    t.swingSubdivision = '16n';
    if (this.pattern) this.pattern = { ...this.pattern, swing: v };
  }

  private scheduleStep(time: number): void {
    const pattern = this.pattern;
    if (!pattern) return;
    const step = this.step;
    const total = this.totalSteps();
    const stepDur = 60 / pattern.bpm / 4;
    for (const track of pattern.drumTracks) {
      if (!track.steps[step]) continue;
      const nodes = this.tracks.get(track.id);
      if (nodes?.player && this.isAudible(nodes)) {
        try {
          nodes.player.start(time);
        } catch {
          /* player busy — skip this hit */
        }
      }
    }
    for (const track of pattern.melodyTracks) {
      const nodes = this.tracks.get(track.id);
      if (!nodes?.player || !this.isAudible(nodes)) continue;
      for (const note of track.notes) {
        if (note.start !== step) continue;
        const rate = pitchRate(track.sampleId, note.pitch);
        const dur = Math.max(0.05, note.length * stepDur);
        nodes.player.playbackRate = rate;
        try {
          nodes.player.start(time, 0, dur);
        } catch {
          /* skip */
        }
      }
    }
    const drawnStep = step;
    Tone.getDraw().schedule(() => this.onStep?.(drawnStep), time);
    this.step = (step + 1) % total;
  }

  private isAudible(nodes: TrackNodes): boolean {
    return nodes.gain.gain.value > 0;
  }

  /** Immediate one-shot for drum pads / keyboard triggers. */
  async triggerPad(sampleId: string): Promise<void> {
    await Tone.start();
    let buf = this.buffers.get(sampleId);
    if (!buf) {
      const url = this.sampleUrls.get(sampleId);
      if (!url) return;
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const ab = await res.arrayBuffer();
        buf = await (Tone.getContext().rawContext as AudioContext).decodeAudioData(ab);
        this.buffers.set(sampleId, buf);
      } catch {
        return;
      }
    }
    const player = new Tone.Player(buf);
    player.connect(this.masterGain);
    player.start();
    const ms = Math.ceil(buf.duration * 1000) + 100;
    window.setTimeout(() => {
      try {
        player.dispose();
      } catch {
        /* already disposed */
      }
    }, ms);
  }

  // ---- mix / fx ------------------------------------------------------------

  setTrackMix(trackId: string, mix: Partial<TrackMix>): void {
    const nodes = this.tracks.get(trackId);
    if (!nodes) return;
    nodes.mix = { ...nodes.mix, ...mix };
    if (mix.pan !== undefined) nodes.pan.pan.value = mix.pan;
    this.applySoloMute();
  }

  private applySoloMute(): void {
    const all = [...this.tracks.values()];
    const anySolo = all.some((n) => n.mix.solo);
    for (const nodes of all) {
      const audible = !nodes.mix.muted && (!anySolo || nodes.mix.solo);
      nodes.gain.gain.value = audible ? nodes.mix.volume : 0;
    }
  }

  setTrackFx(trackId: string, fx: Partial<TrackFx>): void {
    const nodes = this.tracks.get(trackId);
    if (!nodes) return;
    nodes.fx = { ...nodes.fx, ...fx };
    nodes.reverbSend.gain.value = nodes.fx.reverb;
    nodes.delaySend.gain.value = nodes.fx.delay;
    nodes.filter.frequency.value = nodes.fx.filterCutoff;
  }

  setMasterFx(fx: Partial<MasterFx>): void {
    this.masterFx = { ...this.masterFx, ...fx };
    this.masterReverbSend.gain.value = this.masterFx.reverb;
    this.masterDelaySend.gain.value = this.masterFx.delay;
    this.masterFilter.frequency.value = this.masterFx.filterCutoff;
  }

  /** Base MIDI pitch of a melodic sample (for piano-roll display). */
  baseMidi(sampleId: string): number {
    return sampleBaseMidi(sampleId);
  }

  // ---- teardown ------------------------------------------------------------

  dispose(): void {
    const t = Tone.getTransport();
    if (this.repeatId !== null) {
      t.clear(this.repeatId);
      this.repeatId = null;
    }
    try {
      t.stop();
    } catch {
      /* already stopped */
    }
    this._playing = false;
    for (const nodes of this.tracks.values()) this.disposeTrackNodes(nodes);
    this.tracks.clear();
    this.masterReverbSend.dispose();
    this.masterDelaySend.dispose();
    this.reverb.dispose();
    this.delay.dispose();
    this.masterGain.dispose();
    this.masterFilter.dispose();
    this.compressor.dispose();
  }
}
