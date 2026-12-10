import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import {
  createPlaybackClock,
  RUNNING_TIME_MS,
  useClockTime,
  useRunningTime,
} from './playbackClock.js';

// The seek bar reads the clock with a step, so a frame that moves the time by
// less than the step draws nothing.

const Probe = ({ clock, step, seen }) => {
  const time = useClockTime(clock, step);
  seen.push(time);
  return null;
};

describe('useClockTime', () => {
  it('renders on every change without a step', async () => {
    const clock = createPlaybackClock();
    const seen = [];
    await renderComponent(<Probe clock={clock} seen={seen} />);
    await act(async () => clock.set(0.01));
    await act(async () => clock.set(0.02));
    expect(seen).toEqual([0, 0.01, 0.02]);
  });

  it('renders only when the time rounded to the step changes', async () => {
    const clock = createPlaybackClock();
    const seen = [];
    await renderComponent(<Probe clock={clock} step={1} seen={seen} />);
    await act(async () => clock.set(0.2));
    await act(async () => clock.set(0.4));
    expect(seen).toEqual([0]);
    await act(async () => clock.set(0.6));
    await act(async () => clock.set(1.4));
    await act(async () => clock.set(2.7));
    expect(seen).toEqual([0, 1, 3]);
  });
});

const Running = ({ clock, playing }) => {
  const time = useRunningTime(clock, playing);
  return <output>{time}</output>;
};
const shown = (r) => r.container.querySelector('output').textContent;

describe('useRunningTime', () => {
  afterEach(() => vi.useRealTimers());

  it('while playing, takes a new time at most once per interval and always ends on the latest', async () => {
    vi.useFakeTimers();
    const clock = createPlaybackClock();
    const r = await renderComponent(<Running clock={clock} playing />);
    expect(shown(r)).toBe('0');
    await r.step(() => vi.advanceTimersByTime(RUNNING_TIME_MS));
    await r.step(() => clock.set(1));
    expect(shown(r)).toBe('1');
    // A burst inside one interval: the display holds, then flushes the last.
    for (const v of [2, 3, 4]) {
      await r.step(() => clock.set(v));
      expect(shown(r)).toBe('1');
    }
    await r.step(() => vi.advanceTimersByTime(RUNNING_TIME_MS));
    expect(shown(r)).toBe('4');
  });

  it('is exact while paused, and the moment playback stops', async () => {
    vi.useFakeTimers();
    const clock = createPlaybackClock();
    const r = await renderComponent(<Running clock={clock} playing={false} />);
    await r.step(() => clock.set(7));
    expect(shown(r)).toBe('7');
    await r.step(() => clock.set(8));
    expect(shown(r)).toBe('8');
    await r.rerender(<Running clock={clock} playing />);
    await r.step(() => clock.set(8.1));
    await r.step(() => clock.set(8.2));
    await r.rerender(<Running clock={clock} playing={false} />);
    expect(shown(r)).toBe('8.2');
  });
});
