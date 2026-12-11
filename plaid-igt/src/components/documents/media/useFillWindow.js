import { useCallback, useEffect, useRef } from 'react';

// The room left under the box at the window's bottom edge.
export const FILL_BOTTOM_GAP = 8;

// Sizes a box to run from where it starts on the page to the window's bottom
// edge, and never under `floor` pixels, where the page scrolls again. Its
// height is set on the element itself, never through React, so a resize of
// the window or a banner coming or going above the box draws nothing but the
// box's own layout.
//
// Measured, not a constant for the bands above: the app header, the document
// bar and its banners differ by page and come and go. A banner shown above
// the box makes the page taller, which the observer on the page's body sees,
// and the box is measured again. Its own height is part of the page's, so the
// second measure gives the same answer and the loop ends there.
//
// Answers the ref callback for the box.
export function useFillWindow(floor) {
  const nodeRef = useRef(null);
  const measure = useCallback(() => {
    const el = nodeRef.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY;
    const height = Math.max(floor, Math.floor(window.innerHeight - top - FILL_BOTTOM_GAP));
    const next = `${height}px`;
    if (el.style.height !== next) el.style.height = next;
  }, [floor]);

  const observerRef = useRef(null);
  const attach = useCallback(
    (el) => {
      nodeRef.current = el;
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (!el) return;
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(document.body);
      observerRef.current = observer;
    },
    [measure],
  );

  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      observerRef.current?.disconnect();
    };
  }, [measure]);

  return attach;
}
