import { startTransition, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { SeekBar } from './MediaPlayer.jsx';
import { createPlaybackClock } from './playbackClock.js';

// The seek bar's arrow keys step from the value the slider holds. Paused, that
// is the exact time, so on an hour-long recording every press moves a second.

const press = (el, key) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

describe('SeekBar', () => {
  it('steps a second at a time with the arrows on an hour-long recording, paused', async () => {
    const clock = createPlaybackClock();
    const r = await renderComponent(
      <SeekBar clock={clock} max={3600} onSeek={(v) => clock.set(v)} playing={false} />,
    );
    const thumb = r.container.querySelector('[role="slider"]');
    const seen = [];
    for (let i = 0; i < 6; i++) {
      await r.step(() => press(thumb, 'ArrowRight'));
      seen.push(clock.get());
      expect(thumb.getAttribute('aria-valuenow')).toBe(String(clock.get()));
    }
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
    for (let i = 0; i < 2; i++) await r.step(() => press(thumb, 'ArrowLeft'));
    expect(clock.get()).toBe(4);
    expect(thumb.getAttribute('aria-valuenow')).toBe('4');
    await r.unmount();
  });

  it('holds the true time while paused, and a rounded one while playing', async () => {
    const clock = createPlaybackClock();
    clock.set(12);
    const r = await renderComponent(<SeekBar clock={clock} max={3600} onSeek={() => {}} />);
    const thumb = () => r.container.querySelector('[role="slider"]');
    expect(thumb().getAttribute('aria-valuenow')).toBe('12');
    await r.rerender(<SeekBar clock={clock} max={3600} onSeek={() => {}} playing />);
    // A 2000th of an hour is 1.8 s: 12 s shows as 12.6.
    expect(Number(thumb().getAttribute('aria-valuenow'))).toBeCloseTo(12.6, 5);
    await r.unmount();
  });

  it('steps a second at a time with the arrows while playing, once it has the focus', async () => {
    const clock = createPlaybackClock();
    clock.set(15);
    const r = await renderComponent(
      <SeekBar clock={clock} max={3600} onSeek={(v) => clock.set(v)} playing />,
    );
    const thumb = r.container.querySelector('[role="slider"]');
    await r.step(() => thumb.focus());
    expect(thumb.getAttribute('aria-valuenow')).toBe('15');
    const seen = [];
    for (let i = 0; i < 4; i++) {
      await r.step(() => press(thumb, 'ArrowRight'));
      seen.push(clock.get());
    }
    expect(seen).toEqual([16, 17, 18, 19]);
    for (let i = 0; i < 6; i++) await r.step(() => press(thumb, 'ArrowLeft'));
    expect(clock.get()).toBe(13);
    await r.step(() => thumb.blur());
    await r.step(() => clock.set(12));
    expect(Number(thumb.getAttribute('aria-valuenow'))).toBeCloseTo(12.6, 5);
    await r.unmount();
  });
});

// The router draws another tab at a low priority, a piece at a time. The seek
// bar moving in between must not make it start over.
describe('SeekBar while another tab is being drawn', () => {
  it('lets the drawing go on, where every move of the thumb started it over', async () => {
    const acting = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    const clock = createPlaybackClock();
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    let starts = 0;
    const Piece = ({ n }) => {
      if (n === 0) starts += 1;
      const until = performance.now() + 3;
      while (performance.now() < until);
      return <i />;
    };
    let leave;
    const Page = () => {
      const [left, setLeft] = useState(false);
      leave = () => startTransition(() => setLeft(true));
      return left ? (
        <p>
          {Array.from({ length: 80 }, (_, n) => (
            <Piece key={n} n={n} />
          ))}
        </p>
      ) : (
        <SeekBar clock={clock} max={30} onSeek={() => {}} playing />
      );
    };
    root.render(<Page />);
    let ticks = null;
    try {
      await expect.poll(() => container.querySelector('[role="slider"]')).toBeTruthy();
      ticks = setInterval(() => clock.set(clock.get() + 0.016), 16);
      leave();
      await expect.poll(() => container.querySelector('p'), { timeout: 10000 }).toBeTruthy();
      expect(starts).toBeLessThan(4);
    } finally {
      clearInterval(ticks);
      root.unmount();
      container.remove();
      globalThis.IS_REACT_ACT_ENVIRONMENT = acting;
    }
  }, 15000);
});
