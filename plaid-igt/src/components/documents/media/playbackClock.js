import { useEffect, useState, useSyncExternalStore } from 'react';

// Where the recording is, every frame, outside React.
//
// The position used to be React state set from a requestAnimationFrame loop,
// so the whole Media tab re-rendered sixty times a second while it played: the
// player, the timeline and every transcript row (over a thousand on a recording
// with speech detection run). Frames took a quarter of a second and the needle
// stuttered. Now the few things that move every frame (the needle, the seek
// bar) read this clock, and the tab's React state takes the position only a few
// times a second, which is all the rest of it shows.
// How often a running clock shown as text, and what reads it to place a row,
// takes a new time while the recording plays.
export const RUNNING_TIME_MS = 200;

export function createPlaybackClock() {
  let time = 0;
  const listeners = new Set();
  return {
    get: () => time,
    set(t) {
      if (!Number.isFinite(t) || t === time) return;
      time = t;
      for (const fn of listeners) fn(t);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * The clock's time, re-rendering the caller on every change, or with `step`
 * only when the time rounded to a multiple of `step` changes. The snapshot is
 * that rounded time, so a frame that leaves it as it was renders nothing.
 */
export const useClockTime = (clock, step = 0) =>
  useSyncExternalStore(clock.subscribe, () =>
    step > 0 ? Math.round(clock.get() / step) * step : clock.get(),
  );

/**
 * The clock's time for what shows it as text or reads it to place a row: while
 * `playing`, a new value at most once per RUNNING_TIME_MS (the moving
 * milliseconds were distracting), with the latest one always arriving once
 * that has passed, and exact otherwise. Only the caller re-renders with it,
 * not the whole tab. A write reads the media element's own clock instead.
 */
export function useRunningTime(clock, playing) {
  const [shown, setShown] = useState(clock.get);
  useEffect(() => {
    let timer = null;
    let shownAt = 0;
    const show = () => {
      timer = null;
      shownAt = Date.now();
      setShown(clock.get());
    };
    show();
    const unsubscribe = clock.subscribe(() => {
      if (!playing) {
        clearTimeout(timer);
        show();
        return;
      }
      const wait = shownAt + RUNNING_TIME_MS - Date.now();
      if (wait <= 0) show();
      else if (timer === null) timer = setTimeout(show, wait);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [clock, playing]);
  return playing ? shown : clock.get();
}
