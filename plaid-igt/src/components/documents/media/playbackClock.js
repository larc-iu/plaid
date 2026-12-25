import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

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
 * What `read` makes of the clock's time, re-rendering the caller only when that
 * changes. `read` is stable while what it reads by is.
 *
 * State, not useSyncExternalStore: React draws a store's change at once and
 * throws away any low-priority drawing under way, which the router's drawing
 * of another tab is. With a change every frame, leaving the tab while the
 * recording played started over at each one, until React's limit of 5 s.
 */
export function useClockValue(clock, read) {
  const [value, setValue] = useState(() => read(clock.get()));
  const shown = useRef(value);
  // A layout effect, so a new `read` (the seek bar taking the focus) shows its
  // value before a key can be pressed on the old one.
  useLayoutEffect(() => {
    // Compared here: set to the value it has, React may still call the caller
    // once more.
    const show = () => {
      const next = read(clock.get());
      if (Object.is(next, shown.current)) return;
      shown.current = next;
      setValue(next);
    };
    show();
    return clock.subscribe(show);
  }, [clock, read]);
  return value;
}

/**
 * The clock's time, re-rendering the caller on every change, or with `step`
 * only when the time rounded to a multiple of `step` changes.
 */
export const useClockTime = (clock, step = 0) =>
  useClockValue(
    clock,
    useCallback((time) => (step > 0 ? Math.round(time / step) * step : time), [step]),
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
