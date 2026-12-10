import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { settle } from '@/domain/test-helpers.js';

// The model reports its progress many times a second. The hook shows it a few
// times a second and at its end, since each change draws the whole tab.

vi.mock('../../../domain/media/mediaFingerprint.js', () => ({
  mediaFingerprint: async (blob) => (blob ? `print:${blob.id}` : null),
}));
let report = null;
let finish = null;
vi.mock('../../../domain/vad/speechProbabilities.js', () => ({
  speechProbabilities: (_blob, { onProgress }) =>
    new Promise((resolve) => {
      report = onProgress;
      finish = () => resolve(null);
    }),
}));

const { useVadProposals } = await import('./useVadProposals.js');

const BLOB = { id: 'take-1', size: 10 };
const PARAMS = {};
const TOKENS = [];
const seen = [];
let api = null;
function Probe() {
  const vad = useVadProposals({
    mediaBlob: BLOB,
    mediaKey: 'blob:take-1',
    alignmentTokens: TOKENS,
    params: PARAMS,
    methodKey: 'builtin',
    saved: null,
  });
  api = vad;
  if (seen.at(-1) !== vad.progress) seen.push(vad.progress);
  return null;
}

describe('useVadProposals progress', () => {
  it('shows a report at most every quarter second, and the last one', async () => {
    let now = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const r = await renderComponent(<Probe />);
    await r.step(async () => {
      api.detect();
      await settle();
    });
    // A report every 10 ms for a second, each drawn on its own.
    for (let i = 1; i <= 100; i++) {
      now += 10;
      await r.step(() => report(i / 100));
    }
    expect(seen).toEqual([0, 0.01, 0.26, 0.51, 0.76, 1]);
    await r.step(async () => {
      finish();
      await settle();
    });
    clock.mockRestore();
    await r.unmount();
  });

  it('keeps one object across renders that change nothing in it', async () => {
    const r = await renderComponent(<Probe />);
    const first = api;
    await r.rerender(<Probe />);
    expect(api).toBe(first);
    await r.unmount();
  });
});
