import { useCallback, useEffect, useRef } from 'react';
import { stepGridTab } from '../annotation/tabOrder.js';

const PLACE = (cell) => Number(cell?.dataset?.tabOrder ?? NaN);

/**
 * Tab through the annotation grid under `gridRef` (tabOrder.js). Returns the
 * keydown handler for the element above the sentences.
 *
 * Enter and Escape finish a cell by leaving it, so the next Tab is pressed on
 * the page's body, which that element does not hear and from which the browser
 * goes on down the page: to the next row of the same word. So the place of a
 * cell left by a key is kept, and a Tab pressed on the body goes on from it.
 * Focus arriving anywhere, or a press of the mouse, drops it.
 */
export function useGridTab(gridRef) {
  const leftRef = useRef(NaN);

  useEffect(() => {
    const forget = () => {
      leftRef.current = NaN;
    };
    const onKeyDown = (event) => {
      if (event.target !== document.body || !gridRef.current) return;
      stepGridTab(event, gridRef.current, leftRef.current);
    };
    document.addEventListener('focusin', forget);
    document.addEventListener('mousedown', forget, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('focusin', forget);
      document.removeEventListener('mousedown', forget, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [gridRef]);

  return useCallback((event) => {
    // The cell's own handler has run: it may have let go of the focus.
    if (document.activeElement === document.body) leftRef.current = PLACE(event.target);
    else stepGridTab(event, event.currentTarget, PLACE(event.target));
  }, []);
}
