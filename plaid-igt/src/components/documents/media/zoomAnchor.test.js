import { describe, it, expect } from 'vitest';
import { anchorScroll, anchorTime } from './zoomAnchor.js';

// A view `width` wide on `duration` seconds, as a browser keeps it: the scroll
// on a whole pixel, and never past the recording's end.
const view = (duration, width, pixelsPerSecond, scrollLeft) => {
  let now = { pixelsPerSecond, scrollLeft };
  let last = null;
  return {
    now: () => now,
    timeAt: (x) => (now.scrollLeft + x) / now.pixelsPerSecond,
    zoom(factor, x) {
      const time = anchorTime(now, x, last);
      const pps = now.pixelsPerSecond * factor;
      const wanted = anchorScroll(time, x, pps);
      const max = Math.max(0, Math.round(duration * pps - width));
      now = { pixelsPerSecond: pps, scrollLeft: Math.min(max, Math.round(wanted)) };
      last = Math.abs(now.scrollLeft - wanted) < 1 ? { ...now, x, time } : null;
    },
  };
};

describe('zoomAnchor', () => {
  for (const [name, duration, pps, scroll] of [
    ['a minute', 62, 100, 2603],
    ['an hour', 3600, 100, 180003],
    ['two seconds', 2, 700, 203],
  ]) {
    for (const x of [0, 499, 998]) {
      it(`${name}, pointer at ${x}: no drift in ten steps in, and out to where it began`, () => {
        const v = view(duration, 999, pps, scroll);
        const time = v.timeAt(x);
        for (let i = 0; i < 10; i++) {
          v.zoom(1.1, x);
          expect(Math.abs(v.timeAt(x) - time) * v.now().pixelsPerSecond).toBeLessThan(0.51);
        }
        for (let i = 0; i < 10; i++) v.zoom(1 / 1.1, x);
        expect(v.now().pixelsPerSecond).toBeCloseTo(pps, 6);
        expect(v.now().scrollLeft).toBe(scroll);
      });
    }
  }

  it('stops at the start of the recording', () => {
    expect(anchorScroll(1, 500, 100)).toBe(0);
    const v = view(62, 1000, 100, 50);
    v.zoom(1 / 1.1, 500);
    expect(v.now().scrollLeft).toBe(0);
    // The time there now is the one the next step holds.
    const time = v.timeAt(500);
    v.zoom(1.1, 500);
    expect(Math.abs(v.timeAt(500) - time) * v.now().pixelsPerSecond).toBeLessThan(0.51);
  });

  it('takes the time off the view again once the view or the pointer has moved', () => {
    const last = { x: 10, scrollLeft: 90, pixelsPerSecond: 10, time: 10.04 };
    const at = { scrollLeft: 90, pixelsPerSecond: 10 };
    expect(anchorTime(at, 10, last)).toBe(10.04);
    expect(anchorTime(at, 20, last)).toBe(11);
    expect(anchorTime({ ...at, scrollLeft: 190 }, 10, last)).toBe(20);
    expect(anchorTime({ ...at, pixelsPerSecond: 20 }, 10, last)).toBe(5);
  });
});
