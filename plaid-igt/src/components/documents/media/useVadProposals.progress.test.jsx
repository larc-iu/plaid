import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { settle } from '@/domain/test-helpers.js';

// The model reports its progress many times a second. The hook passes it on a
// few times a second and at its end, to the banner, and never into its own
// state: a change there would draw the whole tab, the transcript and the
// timeline with it.

vi.mock('../../../domain/media/mediaFingerprint.js', () => ({
  mediaFingerprint: async (blob) => (blob ? `print:${blob.id}` : null),
}));
let report = null;
let finish = null;
vi.mock('../../../domain/vad/speechProbabilities.js', () => ({
  speechProbabilities: (_blob, { onProgress, onReady }) =>
    new Promise((resolve) => {
      onReady?.();
      report = onProgress;
      finish = () => resolve(null);
    }),
}));

const { useVadProposals } = await import('./useVadProposals.js');

const BLOB = { id: 'take-1', size: 10 };
const PARAMS = {};
const TOKENS = [];
const objects = new Set();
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
  objects.add(vad);
  return null;
}

describe('useVadProposals progress', () => {
  it('passes on a report at most every quarter second, and the last one, drawing nothing', async () => {
    let now = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const r = await renderComponent(<Probe />);
    const seen = [];
    await r.step(async () => {
      api.detect({ onProgress: (f) => seen.push(f) });
      await settle();
    });
    const running = api;
    expect(running.status).toBe('running');
    objects.clear();
    // A report every 10 ms for a second, each drawn on its own.
    for (let i = 1; i <= 100; i++) {
      now += 10;
      await r.step(() => report(i / 100));
    }
    expect(seen).toEqual([0.01, 0.26, 0.51, 0.76, 1]);
    // Not one new object for the tab to draw.
    expect([...objects].every((o) => o === running)).toBe(true);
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
