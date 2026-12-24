import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';

/** For a menu whose items open something to be written. `later(fn)` is an item's
 * onSelect, `menu` the props of the menu and `content` those of its content. The
 * menu is closed first, since while it is open it takes the keyboard back, and
 * `fn` is called in the same press, so that no key typed next goes nowhere. It
 * closes at once, not fading, or it would still be there. */
export const useAfterMenu = () => {
  const [open, setOpen] = useState(false);
  const chosen = useRef(false);
  return {
    later: (fn) => () => {
      chosen.current = true;
      flushSync(() => setOpen(false));
      fn();
    },
    menu: { open, onOpenChange: setOpen },
    content: {
      className: 'data-[state=closed]:!animate-none',
      // The keyboard is where `fn` put it by now.
      onCloseAutoFocus: (e) => {
        if (chosen.current) e.preventDefault();
        chosen.current = false;
      },
    },
  };
};
