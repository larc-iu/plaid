import { describe, it, expect } from 'vitest';
import { act } from 'react';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { createPlaybackClock, useClockTime } from './playbackClock.js';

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
