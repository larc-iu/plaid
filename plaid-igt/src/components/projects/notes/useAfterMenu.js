import { useRef } from 'react';

/** For a menu whose items open something to be written. `later(fn)` is an item's
 * onSelect, and `content` the props of the menu's content: `fn` is called once
 * the menu is gone, since while it closes it takes the keyboard back. It goes at
 * once, not fading, since what is typed while it fades goes nowhere. */
export const useAfterMenu = () => {
  const chosen = useRef(null);
  return {
    later: (fn) => () => {
      chosen.current = fn;
    },
    content: {
      className: 'data-[state=closed]:!animate-none',
      onCloseAutoFocus: (e) => {
        const fn = chosen.current;
        chosen.current = null;
        if (!fn) return;
        e.preventDefault();
        fn();
      },
    },
  };
};
