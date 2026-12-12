import { describe, it, expect } from 'vitest';
import { ribbonPlace } from './ribbonPlace.js';

// A view 1000 px wide and a ribbon 150 px wide throughout.
const place = (from, to, head = null) => ribbonPlace(from, to, 1000, 150, head);

describe('ribbonPlace', () => {
  it('stands at the left end of a block in view, its stem at its own left end', () => {
    expect(place(200, 600)).toEqual({ x: 200, stem: 0 });
  });

  it('stands at the left end of the view over a block that starts out of it, the stem with it', () => {
    expect(place(-300, 400)).toEqual({ x: 0, stem: 0 });
    expect(place(-300, 2)).toEqual({ x: 0, stem: 0 });
  });

  it('stays inside the view over a block near its right end, its stem on the block', () => {
    expect(place(950, 1400)).toEqual({ x: 850, stem: 100 });
    expect(place(990, 991)).toEqual({ x: 850, stem: 140 });
  });

  it('is whole over a block narrower than itself', () => {
    // 0.2 s at 4 px/s: under a pixel, drawn as one.
    expect(place(400, 400.8)).toEqual({ x: 400, stem: 0 });
  });

  it('is gone with a block wholly out of view', () => {
    expect(place(-500, -10)).toBeNull();
    expect(place(-500, 0)).toBeNull();
    expect(place(1000, 1200)).toBeNull();
    expect(place(1300, 1500)).toBeNull();
    expect(place(1300, 1500, 1400)).toBeNull();
  });

  describe('with the playhead in the block', () => {
    it('is centred on the playhead, its stem coming down from its middle', () => {
      expect(place(200, 600, 400)).toEqual({ x: 325, stem: 75 });
    });

    it('is centred on the playhead at the block start and at its end', () => {
      expect(place(200, 600, 200)).toEqual({ x: 125, stem: 75 });
      expect(place(200, 600, 600)).toEqual({ x: 525, stem: 75 });
    });

    it('is kept inside the view at the left edge, its stem still on the playhead', () => {
      expect(place(-300, 400, 30)).toEqual({ x: 0, stem: 30 });
    });

    it('is kept inside the view at the right edge, its stem still on the playhead', () => {
      expect(place(800, 1400, 980)).toEqual({ x: 850, stem: 130 });
    });

    it('with the playhead scrolled out of view, stands at that edge of the view', () => {
      expect(place(-300, 400, -100)).toEqual({ x: 0, stem: 0 });
      expect(place(800, 1400, 1200)).toEqual({ x: 850, stem: 150 });
    });
  });
});
