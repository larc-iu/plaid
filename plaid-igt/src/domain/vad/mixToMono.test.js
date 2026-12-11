import { describe, it, expect, vi } from 'vitest';
import { mixToMono } from './decodeTo16kMono.js';

// The channels' mean, worked out a slice at a time with the page handed back
// between slices, so an hour of stereo does not hold the tab in one task.

describe('mixToMono', () => {
  it('is the mean of the channels, the same in slices as in one go', async () => {
    const left = Float32Array.from({ length: 10 }, (_, i) => i / 10);
    const right = Float32Array.from({ length: 10 }, (_, i) => -i / 20);
    const pause = vi.fn(async () => {});
    const mono = await mixToMono([left, right], { pause, slice: 3 });
    expect(Array.from(mono)).toEqual(
      Array.from(left).map((v, i) => Math.fround((Math.fround(v) + right[i]) / 2)),
    );
    // Four slices of at most three samples, and a pause between each two.
    expect(pause).toHaveBeenCalledTimes(3);
  });

  it('hands back a single channel as it is, with no pause', async () => {
    const only = new Float32Array([0.5, -0.5]);
    const pause = vi.fn(async () => {});
    expect(await mixToMono([only], { pause })).toBe(only);
    expect(pause).not.toHaveBeenCalled();
  });
});
