import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PITCH_RANGE,
  isPitchRange,
  pitchScale,
  placeOnScale,
  rangePieces,
  scaleMarks,
  soundLanes,
} from './pitchRange.js';

const LOW = { floor: 60, ceiling: 250 };
const HIGH = { floor: 120, ceiling: 400 };
const BASE = DEFAULT_PITCH_RANGE;

describe('a pitch range', () => {
  it('has a floor under its ceiling, both within the limits', () => {
    expect(isPitchRange(LOW)).toBe(true);
    expect(isPitchRange({ floor: 250, ceiling: 250 })).toBe(false);
    expect(isPitchRange({ floor: 10, ceiling: 250 })).toBe(false);
    expect(isPitchRange({ floor: 75, ceiling: 2000 })).toBe(false);
    expect(isPitchRange({ floor: 75 })).toBe(false);
  });
});

describe('rangePieces', () => {
  it('gives each segment its own range and the rest the base one', () => {
    const spans = [
      { from: 4, to: 6, range: HIGH },
      { from: 1, to: 2, range: LOW },
    ];
    expect(rangePieces(spans, BASE, 0, 5)).toEqual([
      { from: 0, to: 1, range: BASE },
      { from: 1, to: 2, range: LOW },
      { from: 2, to: 4, range: BASE },
      { from: 4, to: 5, range: HIGH },
    ]);
  });

  it('gives a moment two segments share to the one that starts first', () => {
    const spans = [
      { from: 2, to: 5, range: HIGH },
      { from: 1, to: 3, range: LOW },
    ];
    expect(rangePieces(spans, BASE, 1, 5)).toEqual([
      { from: 1, to: 3, range: LOW },
      { from: 3, to: 5, range: HIGH },
    ]);
  });
});

describe('the scale', () => {
  it('is even in semitones and at least an octave tall', () => {
    const scale = pitchScale([LOW, HIGH]);
    expect(scale).toEqual({ low: 60, high: 400 });
    expect(placeOnScale({ low: 100, high: 400 }, 200)).toBeCloseTo(0.5);
    const narrow = pitchScale([{ floor: 190, ceiling: 210 }]);
    expect(narrow.high / narrow.low).toBeCloseTo(2);
  });

  it('marks the closest set of pitches there is room for', () => {
    expect(scaleMarks({ low: 75, high: 500 }, 100)).toEqual([100, 200, 400]);
    expect(scaleMarks({ low: 80, high: 250 }, 100)).toEqual([100, 150, 200]);
    expect(scaleMarks({ low: 75, high: 500 }, 25)).toEqual([200]);
  });
});

describe('soundLanes', () => {
  const ranges = { '': BASE, Ana: HIGH, Ben: LOW };
  const rangeFor = (speaker) => ranges[speaker];
  const levelOf = (channel) => (channel === null ? 1 : channel + 10);
  const segments = [{ from: 1, to: 2, speaker: 'Ana' }];

  it('has a lane for each channel, in its speaker’s range', () => {
    const lanes = soundLanes({ channelSpeakers: ['Ana', 'Ben'], segments, rangeFor, levelOf });
    expect(lanes.map((l) => [l.channel, l.level, l.base, l.spans])).toEqual([
      [0, 10, HIGH, []],
      [1, 11, LOW, []],
    ]);
    expect(lanes[1].scale).toEqual({ low: 60, high: 250 });
  });

  it('has one lane without them, scaled over the speakers in the document', () => {
    const [lane, ...rest] = soundLanes({ channelSpeakers: null, segments, rangeFor, levelOf });
    expect(rest).toEqual([]);
    expect(lane).toMatchObject({
      channel: null,
      level: 1,
      base: BASE,
      spans: [{ from: 1, to: 2, range: HIGH }],
      scale: { low: 120, high: 400 },
    });
    const empty = soundLanes({ channelSpeakers: null, segments: [], rangeFor, levelOf });
    expect(empty[0].scale).toEqual({ low: 75, high: 500 });
  });
});
