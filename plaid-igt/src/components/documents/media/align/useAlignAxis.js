import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MAX_ZOOM, wheelScale, wheelZoom } from '../useTimelineOperations.js';
import { anchorScroll, anchorTime } from '../zoomAnchor.js';

// The sound shown either side of a segment, in seconds.
const MARGIN = 0.25;

/**
 * The time axis of the Align view: a segment with a little of the recording
 * either side of it, across the whole width at first, and wider than the view
 * once it is zoomed in, when the view scrolls. Another segment is across the
 * whole width again.
 *
 * `attach` is the ref of the scrolling box. `drawn` is the stretch worth
 * drawing: what is in view and half a view either side, in steps of half a
 * view, so that a scroll draws nothing most of the time.
 */
export function useAlignAxis({ id, timeBegin, timeEnd, duration, clock, playing }) {
  const from = Math.max(0, timeBegin - MARGIN);
  const to = Math.max(timeEnd, duration > 0 ? Math.min(duration, timeEnd + MARGIN) : timeEnd);
  const [box, setBox] = useState(null);
  const [width, setWidth] = useState(0);
  const [zoomed, setZoomed] = useState({ id, pixelsPerSecond: null });
  const [step, setStep] = useState(0);
  const length = to - from;
  const fit = length > 0 ? width / length : 0;
  const asked = zoomed.id === id ? zoomed.pixelsPerSecond : null;
  const pixelsPerSecond = asked ? Math.max(fit, asked) : fit;
  const isFit = pixelsPerSecond <= fit;

  useLayoutEffect(() => {
    if (!box) return undefined;
    const measure = () => setWidth(box.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);

  // Read by handlers that outlive a render.
  const now = useRef({});
  now.current = { from, pixelsPerSecond, fit, id, width };
  const half = width / 2;
  const readStep = useCallback(() => {
    if (box) setStep(Math.floor(box.scrollLeft / Math.max(1, box.clientWidth / 2)));
  }, [box]);

  // The time that stays where it is through a zoom, and its place in the view.
  const anchorRef = useRef(null);
  const zoomTo = useCallback(
    (next, at = null) => {
      if (!box) return;
      const { pixelsPerSecond: pps, fit: least, id: shown } = now.current;
      const px = at ?? box.clientWidth / 2;
      anchorRef.current = {
        time: anchorTime({ scrollLeft: box.scrollLeft, pixelsPerSecond: pps }, px),
        px,
      };
      const clamped = Math.min(Math.max(MAX_ZOOM, least), next);
      setZoomed({ id: shown, pixelsPerSecond: clamped <= least ? null : clamped });
    },
    [box],
  );
  const fitWidth = useCallback(() => setZoomed({ id: now.current.id, pixelsPerSecond: null }), []);
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (!box) return;
    if (anchor) box.scrollLeft = anchorScroll(anchor.time, anchor.px, pixelsPerSecond);
    readStep();
  }, [box, pixelsPerSecond, readStep]);
  useLayoutEffect(() => {
    if (box) box.scrollLeft = 0;
  }, [box, id]);

  useEffect(() => {
    if (!box) return undefined;
    const onWheel = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (!e.deltaY) return;
      zoomTo(
        now.current.pixelsPerSecond * wheelZoom(e.deltaY * wheelScale(e, box)),
        e.clientX - box.getBoundingClientRect().left,
      );
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    box.addEventListener('scroll', readStep);
    return () => {
      box.removeEventListener('wheel', onWheel);
      box.removeEventListener('scroll', readStep);
    };
  }, [box, zoomTo, readStep]);

  /** Scroll so that `begin` to `end` is in view, if it is not. */
  const reveal = useCallback(
    (begin, end) => {
      if (!box) return;
      const { from: start, pixelsPerSecond: pps } = now.current;
      const left = (begin - start) * pps;
      const right = (end - start) * pps;
      if (left < box.scrollLeft) box.scrollLeft = left - box.clientWidth / 10;
      else if (right > box.scrollLeft + box.clientWidth) {
        box.scrollLeft = Math.min(left, right - box.clientWidth) + box.clientWidth / 10;
      }
    },
    [box],
  );

  // The playhead, moved by the clock and never by a render (as the
  // timeline's). Zoomed in, the view goes along while the recording plays.
  const needleRef = useRef(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  useLayoutEffect(() => {
    const place = (time) => {
      const needle = needleRef.current;
      if (!needle) return;
      const inside = time >= from && time <= to;
      needle.style.visibility = inside ? 'visible' : 'hidden';
      if (!inside) return;
      const dpr = window.devicePixelRatio || 1;
      const x = Math.round((time - from) * pixelsPerSecond * dpr) / dpr;
      needle.style.transform = `translateX(${x}px)`;
      if (!playingRef.current || !box || isFit) return;
      if (x < box.scrollLeft || x > box.scrollLeft + box.clientWidth) {
        box.scrollLeft = x - box.clientWidth / 10;
      }
    };
    place(clock.get());
    return clock.subscribe(place);
  }, [clock, from, to, pixelsPerSecond, box, isFit]);

  const drawn =
    isFit || !half
      ? { from, to }
      : {
          from: Math.max(from, from + ((step - 1) * half) / pixelsPerSecond),
          to: Math.min(to, from + ((step + 4) * half) / pixelsPerSecond),
        };
  return {
    attach: setBox,
    needleRef,
    from,
    to,
    pixelsPerSecond,
    isFit,
    isClosest: pixelsPerSecond >= MAX_ZOOM,
    width: Math.max(width, length * pixelsPerSecond),
    drawn,
    zoomTo,
    fitWidth,
    reveal,
  };
}
