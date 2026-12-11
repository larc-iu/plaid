import { describe, it, expect } from 'vitest';
import { formatElapsed, overallPercent } from './useRunProgress.js';

// These are the rules that keep a working run from reading as a hung one.

describe('overallPercent', () => {
  it('leaves the bar indeterminate until a fraction is actually known', () => {
    // Null, not 0: a determinate bar pinned at zero reads as broken.
    expect(overallPercent(1, 0, null)).toBe(null);
    expect(overallPercent(1, 0, 40)).toBe(40);
  });

  it('spreads the bar across the steps of a multi-step run', () => {
    // A new step's fraction is unknown, so the bar pulses: never its start.
    expect(overallPercent(4, 1, null)).toBe(null);
    expect(overallPercent(4, 0, 50)).toBe(12.5);
    expect(overallPercent(4, 2, 50)).toBe(62.5);
  });
});

describe('formatElapsed', () => {
  it('counts m:ss, and past an hour rather than wrapping', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(7_000)).toBe('0:07');
    expect(formatElapsed(69_000)).toBe('1:09');
    expect(formatElapsed(3_671_000)).toBe('61:11');
  });
});
