import { useRef } from 'react';

/** For a menu whose items open something to be written. `later(fn)` is an item's
 * onSelect, and `onCloseAutoFocus` the menu's: `fn` is called once the menu is
 * gone, since while it closes it takes the keyboard back. */
export const useAfterMenu = () => {
  const chosen = useRef(null);
  return {
    later: (fn) => () => {
      chosen.current = fn;
    },
    onCloseAutoFocus: (e) => {
      const fn = chosen.current;
      chosen.current = null;
      if (!fn) return;
      e.preventDefault();
      fn();
    },
  };
};
