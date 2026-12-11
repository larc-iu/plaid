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
