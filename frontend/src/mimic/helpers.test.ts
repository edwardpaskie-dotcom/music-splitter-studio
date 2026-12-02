// Unit tests for the pure Mimic helpers (vitest).
import { describe, expect, it } from 'vitest';
import {
  assignLanes,
  formatCents,
  formatLengthRatio,
  formatTimingMs,
  midiToName,
  nextUnfinishedId,
  passesThreshold,
  progressCounts,
  soundStatus,
} from './helpers';
import { emptyMimicState, type DetectedSound } from './types';

const sound = (id: string, start: number, end: number, midi = 69): DetectedSound => ({
  id,
  start,
  end,
  pitch_midi: midi,
  pitch_name: midiToName(midi),
  freq: 440,
  confidence: 0.9,
});

describe('midiToName', () => {
  it('maps 69 to A4, 60 to C4, 72 to C5', () => {
    expect(midiToName(69)).toBe('A4');
    expect(midiToName(60)).toBe('C4');
    expect(midiToName(72)).toBe('C5');
    expect(midiToName(61)).toBe('C#4');
    expect(midiToName(0)).toBe('C-1');
  });
});

describe('formatCents', () => {
  it('says in tune within ±5 cents', () => {
    expect(formatCents(0)).toBe('in tune');
    expect(formatCents(5)).toBe('in tune');
    expect(formatCents(-5)).toBe('in tune');
  });
  it('labels sharp and flat with a sign', () => {
    expect(formatCents(23)).toBe('+23¢ sharp');
    expect(formatCents(-12)).toBe('−12¢ flat');
  });
});

describe('formatTimingMs', () => {
  it('says on time within ±5 ms', () => {
    expect(formatTimingMs(3)).toBe('on time');
  });
  it('labels late and early', () => {
    expect(formatTimingMs(12)).toBe('12 ms late');
    expect(formatTimingMs(-8)).toBe('8 ms early');
  });
});

describe('formatLengthRatio', () => {
  it('renders a percent', () => {
    expect(formatLengthRatio(0.98)).toBe('98% of target length');
    expect(formatLengthRatio(1.05)).toBe('105% of target length');
  });
});

describe('passesThreshold', () => {
  it('passes at exactly the threshold', () => {
    expect(passesThreshold(70, 70)).toBe(true);
    expect(passesThreshold(69, 70)).toBe(false);
  });
});

describe('progressCounts / soundStatus', () => {
  it('counts accepted + skipped as done', () => {
    const st = emptyMimicState('j', 'vocals');
    st.sounds = [sound('s1', 0, 0.3), sound('s2', 0.3, 0.6), sound('s3', 0.6, 1), sound('s4', 1, 1.4)];
    st.takes.s1 = { soundId: 's1', blobId: 'b1', tuned: false, accepted: true, score: null, createdAt: 1 };
    st.takes.s2 = { soundId: 's2', blobId: 'b2', tuned: false, accepted: false, score: null, createdAt: 2 };
    st.skipped = ['s3'];
    expect(soundStatus(st, 's1')).toBe('accepted');
    expect(soundStatus(st, 's2')).toBe('has-take');
    expect(soundStatus(st, 's3')).toBe('skipped');
    expect(soundStatus(st, 's4')).toBe('todo');
    expect(progressCounts(st)).toEqual({ total: 4, accepted: 1, skipped: 1, done: 2, remaining: 2 });
  });
});

describe('assignLanes', () => {
  it('stacks overlapping chord notes and reuses lanes after a gap', () => {
    const sounds = [
      sound('a', 0, 0.5, 60),
      sound('b', 0.1, 0.6, 64), // overlaps a -> lane 1
      sound('c', 0.2, 0.7, 67), // overlaps both -> lane 2
      sound('d', 1.0, 1.5, 69), // after all ended -> lane 0 again
    ];
    const { lanes, laneCount } = assignLanes(sounds);
    expect(laneCount).toBe(3);
    expect(lanes.get('a')).toBe(0);
    expect(lanes.get('b')).toBe(1);
    expect(lanes.get('c')).toBe(2);
    expect(lanes.get('d')).toBe(0);
  });
  it('puts sequential notes on one lane', () => {
    const { laneCount } = assignLanes([sound('a', 0, 0.5), sound('b', 0.5, 1)]);
    expect(laneCount).toBe(1);
  });
});

describe('nextUnfinishedId', () => {
  it('skips accepted and skipped sounds and wraps around', () => {
    const st = emptyMimicState('j', 'vocals');
    st.sounds = [sound('s1', 0, 0.3), sound('s2', 0.3, 0.6), sound('s3', 0.6, 1)];
    st.takes.s1 = { soundId: 's1', blobId: 'b1', tuned: false, accepted: true, score: null, createdAt: 1 };
    st.skipped = ['s3'];
    expect(nextUnfinishedId(st, 's1')).toBe('s2');
    expect(nextUnfinishedId(st, 's2')).toBe('s2'); // wraps: s2 is the only unfinished one
    expect(nextUnfinishedId(st, null)).toBe('s2');
  });
  it('returns null when everything is done', () => {
    const st = emptyMimicState('j', 'vocals');
    st.sounds = [sound('s1', 0, 0.3)];
    st.skipped = ['s1'];
    expect(nextUnfinishedId(st, null)).toBeNull();
  });
});
