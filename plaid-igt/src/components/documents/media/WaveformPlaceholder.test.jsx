import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { WaveformPlaceholder } from './WaveformPlaceholder.jsx';

// The waveform's place until it is there. What matters: it says how far the
// read has come only when it knows, it draws nothing that looks like sound
// before there is sound, it covers only what is still to come, it takes no
// pointer but Try again, and it is gone once the waveform is.

// A read whose state the test sets, as recordingRead.js's reading is read.
const readingAt = (state) => {
  const listeners = new Set();
  let now = state;
  return {
    key: 'k',
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    get: () => now,
    set(next) {
      now = { ...now, ...next };
      listeners.forEach((l) => l());
    },
  };
};

const base = { duration: 100, timelineWidth: 2000, pixelsPerSecond: 20, from: 0, to: 60 };
const mount = (waveform, props = {}) =>
  renderComponent(<WaveformPlaceholder waveform={waveform} {...base} {...props} />);
const holder = (view) => view.container.querySelector('[data-waveform]');
const bar = (view) => view.container.querySelector('[role="progressbar"]');

describe('the waveform placeholder', () => {
  it('shows nothing once the waveform is there, or with no length to lay out', async () => {
    const drawn = await mount({ loading: false, reading: null });
    expect(drawn.container.innerHTML).toBe('');
    await drawn.unmount();
    const noLength = await mount({ loading: true, reading: null }, { duration: 0 });
    expect(noLength.container.innerHTML).toBe('');
    await noLength.unmount();
  });

  it('before the read starts: a pulsing band, and a bar that says nothing it does not know', async () => {
    const view = await mount({ loading: true, reading: null });
    expect(holder(view).dataset.waveform).toBe('loading');
    expect(bar(view).getAttribute('aria-valuenow')).toBeNull();
    expect(bar(view).dataset.waveformProgress).toBe('unknown');
    expect(view.container.textContent).toContain('Loading waveform…');
    expect(view.container.textContent).not.toMatch(/ of /);
    // One band, the same height all along: no bars that could pass for sound.
    const bands = holder(view).querySelectorAll('.rounded-full');
    expect(bands).toHaveLength(1);
    expect(bands[0].className).toContain('animate-pulse');
    expect(bands[0].className).toContain('motion-reduce:animate-none');
    // On the compositor: restyling the timeline every frame was a long task.
    expect(bands[0].style.willChange).toBe('opacity');
    expect(view.container.querySelector('canvas')).toBeNull();
    await view.unmount();
  });

  it('says how far the read has come in bytes of the whole, as it moves', async () => {
    const reading = readingAt({ loaded: 0, total: 115_200_044, done: false, partial: null });
    const view = await mount({ loading: true, reading });
    expect(bar(view).getAttribute('aria-valuenow')).toBe('0');
    await view.step(() => reading.set({ loaded: 46_080_018 }));
    expect(bar(view).getAttribute('aria-valuenow')).toBe('40');
    expect(bar(view).dataset.waveformProgress).toBe('40');
    expect(view.container.textContent).toContain('46 MB of 115 MB');
    // All of it here and the waveform still being made from it.
    await view.step(() => reading.set({ loaded: 115_200_044, done: true }));
    expect(bar(view).getAttribute('aria-valuenow')).toBeNull();
    expect(view.container.textContent).not.toMatch(/ of /);
    await view.unmount();
  });

  it('draws a WAV as far as it has come, and the band only over the rest', async () => {
    const peaks = new Float32Array(100_000);
    peaks.fill(0.5, 0, 40_000);
    const reading = readingAt({
      loaded: 40,
      total: 100,
      done: false,
      partial: { envelope: { peaks, level: 0.5, filled: 40_000 }, envelopes: null },
    });
    const view = await mount({ loading: true, reading });
    expect(holder(view).dataset.waveform).toBe('partial');
    const canvas = view.container.querySelector('canvas[data-waveform-partial]');
    expect(canvas).not.toBeNull();
    // 40 of 100 seconds drawn, from the drawn stretch's start.
    expect(canvas.style.left).toBe('0%');
    expect(canvas.style.width).toBe('40%');
    const band = holder(view).querySelector('.rounded-full');
    expect(band.style.left).toBe('40%');
    // Not the lanes' own canvas, which the timeline draws once it is done.
    expect(view.container.querySelector('canvas[data-waveform-lane]')).toBeNull();
    await view.unmount();
  });

  it('gives each speaker lane its band, and its stretch so far in its colour', async () => {
    const lane = (v) => ({ peaks: new Float32Array(1000).fill(v), level: 1, filled: 500 });
    const reading = readingAt({
      loaded: 1,
      total: 2,
      done: false,
      partial: { envelope: lane(0.5), envelopes: [lane(1), lane(0)] },
    });
    const view = await mount(
      { loading: true, reading },
      { laneColors: ['hsla(10, 60%, 45%, 0.45)', 'hsla(200, 60%, 45%, 0.45)'] },
    );
    expect(holder(view).querySelectorAll('.rounded-full')).toHaveLength(2);
    const canvases = view.container.querySelectorAll('canvas[data-waveform-partial]');
    expect(canvases).toHaveLength(2);
    expect(canvases[1].style.top).toBe('50%');
    expect(canvases[1].style.height).toBe('50%');
    await view.unmount();
  });

  it('takes no pointer: a press on it is a press on the track', async () => {
    const view = await mount({ loading: true, reading: null });
    const layers = view.container.querySelectorAll(':scope > div');
    expect(layers.length).toBeGreaterThan(0);
    for (const layer of layers) expect(layer.style.pointerEvents).toBe('none');
    expect(view.container.querySelector('button')).toBeNull();
    await view.unmount();
  });

  it('says a read that failed, with Try again, and stops pulsing', async () => {
    const reading = readingAt({ loaded: 10, total: 100, done: false, failed: false });
    const onRetry = vi.fn();
    const view = await mount({ loading: true, reading }, { onRetry });
    await view.step(() => reading.set({ failed: true }));
    expect(holder(view).dataset.waveform).toBe('failed');
    expect(view.container.textContent).toContain('Waveform unavailable');
    expect(holder(view).querySelector('.animate-pulse')).toBeNull();
    expect(bar(view)).toBeNull();
    const retry = view.container.querySelector('button');
    expect(retry.textContent).toBe('Try again');
    expect(retry.className).toContain('pointer-events-auto');
    await view.step(() => retry.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
