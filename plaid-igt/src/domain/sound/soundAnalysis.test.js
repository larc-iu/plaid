import { describe, expect, it, vi } from 'vitest';
import { createSoundAnalysis } from './soundAnalysis.js';

const RANGE = { floor: 75, ceiling: 500 };
const tile = (index, more = {}) => ({
  index,
  channel: null,
  level: 0.3,
  spectrogram: true,
  ranges: [RANGE],
  ...more,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// An analysis whose worker answers when told to.
let recordings = 0;
const setup = (options = {}) => {
  const posted = [];
  const worker = {
    postMessage: (data) => posted.push(data),
    terminate: vi.fn(),
  };
  const analysis = createSoundAnalysis(`recording-${(recordings += 1)}`, {
    startWorker: () => worker,
    ...options,
  });
  const cut = vi.fn(async () => ({ samples: new Float32Array(4), rate: 16000, start: 0 }));
  const answer = async (more = {}) => {
    const { id, index, spectrogram, ranges } = posted.at(-1);
    worker.onmessage({
      data: {
        id,
        image: spectrogram ? { tile: index } : null,
        pitches: ranges.map((r) => Float32Array.of(index, r.floor)),
        ...more,
      },
    });
    await settle();
  };
  return { analysis, posted, worker, cut, answer };
};

describe('createSoundAnalysis', () => {
  it('works through the tiles asked for, one at a time, and keeps them', async () => {
    const { analysis, posted, cut, answer } = setup();
    const heard = vi.fn();
    analysis.subscribe(heard);
    analysis.want([tile(1), tile(0)]);
    await settle();
    expect(cut).not.toHaveBeenCalled();
    analysis.setSource({ cut });
    await settle();
    expect(posted.map((p) => p.index)).toEqual([1]);
    await answer();
    expect(posted.map((p) => p.index)).toEqual([1, 0]);
    await answer();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(analysis.image(null, 1)).toEqual({ tile: 1 });
    expect([...analysis.pitch(null, 0, RANGE)]).toEqual([0, 75]);
    analysis.want([tile(0), tile(1)]);
    await settle();
    expect(posted).toHaveLength(2);
  });

  it('drops what a newer ask leaves out, and never has two under way', async () => {
    const { analysis, posted, cut, answer } = setup();
    analysis.setSource({ cut });
    analysis.want(Array.from({ length: 20 }, (_, i) => tile(i)));
    await settle();
    for (let i = 20; i < 40; i += 1) analysis.want([tile(i)]);
    await settle();
    expect(posted.map((p) => p.index)).toEqual([0]);
    await answer();
    expect(posted.map((p) => p.index)).toEqual([0, 39]);
    // Left while its sound was being read: never sent to the worker.
    await answer();
    analysis.want([tile(50)]);
    analysis.want([]);
    await settle();
    expect(posted).toHaveLength(2);
  });

  it('asks the worker only for what of a tile is missing', async () => {
    const { analysis, posted, cut, answer } = setup();
    analysis.setSource({ cut });
    analysis.want([tile(3, { ranges: [] })]);
    await settle();
    await answer();
    const other = { floor: 100, ceiling: 300 };
    analysis.want([tile(3, { ranges: [RANGE, other] })]);
    await settle();
    expect(posted.at(-1)).toMatchObject({ index: 3, spectrogram: false, ranges: [RANGE, other] });
  });

  it('goes on past a tile that fails, and tries it again when it is asked for again', async () => {
    const onFail = vi.fn();
    const { analysis, posted, cut, answer } = setup({ onFail });
    analysis.setSource({ cut });
    cut.mockRejectedValueOnce(new Error('no connection'));
    analysis.want([tile(0), tile(1)]);
    await settle();
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(posted.map((p) => p.index)).toEqual([1]);
    await answer({ error: 'broken' });
    expect(onFail).toHaveBeenCalledTimes(2);
    analysis.want([tile(0)]);
    await settle();
    expect(posted.map((p) => p.index)).toEqual([1, 0]);
  });

  it('ends its worker when stopped', async () => {
    const { analysis, worker, cut } = setup();
    analysis.setSource({ cut });
    analysis.want([tile(0), tile(1)]);
    await settle();
    analysis.stop();
    expect(worker.terminate).toHaveBeenCalled();
  });

  it("lets its recording's spectrogram go when stopped, and no other's", async () => {
    const close = vi.fn();
    const one = setup();
    const two = setup();
    for (const { analysis, cut, answer } of [one, two]) {
      analysis.setSource({ cut });
      analysis.want([tile(0)]);
      await settle();
      await answer({ image: { close } });
    }
    one.analysis.stop();
    expect(close).toHaveBeenCalledTimes(1);
    expect(one.analysis.image(null, 0)).toBe(null);
    expect(one.analysis.pitch(null, 0, RANGE)).not.toBe(null);
    expect(two.analysis.image(null, 0)).not.toBe(null);
  });
});
