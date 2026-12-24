import { useState } from 'react';
import { flushSync } from 'react-dom';

/** For a menu whose items open something to be written. `later(fn)` is an item's
 * onSelect, `menu` the props of the menu and `content` those of its content. The
 * menu is closed first, since while it is open it takes the keyboard back, and
 * `fn` is called in the same press, so that no key typed next goes nowhere. It
 * closes at once, not fading, or it would still be there. */
export const useAfterMenu = () => {
  const [open, setOpen] = useState(false);
  return {
    later: (fn) => () => {
      flushSync(() => setOpen(false));
      fn();
    },
    menu: { open, onOpenChange: setOpen },
    content: {
      className: 'data-[state=closed]:!animate-none',
      // Called some moments later. What has the keyboard by then keeps it, and it
      // goes back to the menu's button when nothing has.
      onCloseAutoFocus: (e) => {
        if (document.activeElement !== document.body) e.preventDefault();
      },
    },
  };
};
