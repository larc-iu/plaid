import { useCallback, useEffect, useRef } from 'react';

// What the drag of an edge is made of, for the timeline and the Align view.

// How far a press may move and still be a click.
export const CLICK_SLOP_PX = 3;

// The caret out of whatever box held it, as a press on a part of the page that
// takes no focus moves it.
export const leaveTextBox = () => {
  const el = document.activeElement;
  if (el && el !== document.body) el.blur?.();
};

// The page's mouse while an edge is held (`active`): `onMove(event)`,
// `onEnd(event)` at the release, and `onCancel()` for Esc, which is caught
// before the tab's own Esc, or that would clear the selection too.
export function useDragListeners(active, { onMove, onEnd, onCancel }) {
  useEffect(() => {
    if (!active) return undefined;
    const handleEscape = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onEnd);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onEnd);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [active, onMove, onEnd, onCancel]);
}

// A state setter that sets at the next animation frame, the last value asked
// for before it, and a cancel for a value that must not land (the drag or
// resize has ended and cleared it).
export function usePerFrame(set) {
  const frame = useRef(0);
  const latest = useRef(null);
  const cancel = useCallback(() => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
  }, []);
  const schedule = useCallback(
    (value) => {
      latest.current = value;
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        set(latest.current);
      });
    },
    [set],
  );
  useEffect(() => cancel, [cancel]);
  return [schedule, cancel];
}
