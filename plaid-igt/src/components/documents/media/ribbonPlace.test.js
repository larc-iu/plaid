import { describe, it, expect } from 'vitest';
import { ribbonPlace } from './ribbonPlace.js';

// A view 1000 px wide and a ribbon 150 px wide throughout.
const place = (from, to) => ribbonPlace(from, to, 1000, 150);

describe('ribbonPlace', () => {
  it('stands at the left end of a block in view', () => {
    expect(place(200, 600)).toBe(200);
  });

  it('stands at the left end of the view over a block that starts out of it', () => {
    expect(place(-300, 400)).toBe(0);
    expect(place(-300, 2)).toBe(0);
  });

  it('stays inside the view over a block near its right end, still over the block', () => {
    expect(place(950, 1400)).toBe(850);
    expect(place(990, 991)).toBe(850);
  });

  it('is whole over a block narrower than itself', () => {
    // 0.2 s at 4 px/s: under a pixel, drawn as one.
    expect(place(400, 400.8)).toBe(400);
  });

  it('is gone with a block wholly out of view', () => {
    expect(place(-500, -10)).toBeNull();
    expect(place(-500, 0)).toBeNull();
    expect(place(1000, 1200)).toBeNull();
    expect(place(1300, 1500)).toBeNull();
  });
});
