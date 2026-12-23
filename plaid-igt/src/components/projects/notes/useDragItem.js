import { useCallback, useEffect, useRef, useState } from 'react';

// How near the edge of the window a drag scrolls the page, under the header at
// its top, and by how much a frame.
const EDGE = { top: 130, bottom: 70 };
const STEP = 12;

/** The place in `items`, from the top, that a drop at `y` puts a piece before:
 * 0 to items.length, by the middle of each. */
export const placeAt = (items, y) => {
  const at = items.findIndex(({ top, height }) => y < top + height / 2);
  return at < 0 ? items.length : at;
};

/**
 * Dragging the pieces of a note by their handles, with a mouse or a finger.
 * `itemsOf()` answers the elements of the pieces in order. `onDrop(id, place)`
 * is called once, as the piece is let go, with the place it goes before.
 * Escape drops nothing. Answers `drag`, { id, place } while one is dragged, and
 * `grab(id)`, the onPointerDown of a handle.
 */
export const useDragItem = (itemsOf, onDrop) => {
  const [drag, setDrag] = useState(null);
  const latest = useRef(null);
  latest.current = { itemsOf, onDrop };
  const stop = useRef(null);
  useEffect(() => () => stop.current?.(), []);
  const grab = useCallback(
    (id) => (e) => {
      if (e.button !== 0 || stop.current) return;
      // No text is selected on the way, and the keyboard stays where it is.
      e.preventDefault();
      const { pointerId } = e;
      const start = e.clientY;
      let y = start;
      let place = null;
      let frame = 0;
      const show = () => {
        const next = placeAt(
          latest.current.itemsOf().map((el) => el.getBoundingClientRect()),
          y,
        );
        if (next === place) return;
        place = next;
        setDrag({ id, place });
      };
      const scroll = () => {
        const by = y < EDGE.top ? -STEP : y > window.innerHeight - EDGE.bottom ? STEP : 0;
        if (by) window.scrollBy(0, by);
        if (by) show();
        frame = requestAnimationFrame(scroll);
      };
      const move = (ev) => {
        if (ev.pointerId !== pointerId) return;
        y = ev.clientY;
        if (place === null && Math.abs(y - start) < 4) return;
        if (!frame) frame = requestAnimationFrame(scroll);
        show();
      };
      const end = () => {
        cancelAnimationFrame(frame);
        for (const [name, fn] of Object.entries(events)) window.removeEventListener(name, fn, true);
        stop.current = null;
        setDrag(null);
      };
      const events = {
        pointermove: move,
        pointerup: (ev) => {
          if (ev.pointerId !== pointerId) return;
          end();
          if (place !== null) latest.current.onDrop(id, place);
        },
        pointercancel: (ev) => ev.pointerId === pointerId && end(),
        keydown: (ev) => {
          if (ev.key !== 'Escape') return;
          ev.preventDefault();
          ev.stopPropagation();
          end();
        },
      };
      for (const [name, fn] of Object.entries(events)) window.addEventListener(name, fn, true);
      stop.current = end;
    },
    [],
  );
  return { drag, grab };
};
