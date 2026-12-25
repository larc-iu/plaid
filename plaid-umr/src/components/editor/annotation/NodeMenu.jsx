import React from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@ui/components/ui/dropdown-menu';
import { stickyChromeBottom } from '@ui/lib/stickyChrome.js';
import { keys } from '../../../lib/keymap.js';
import { ITEMS } from './nodeMenuItems.js';
import { wordsInDirection } from '../../../lib/siblingMoves.js';
import { t } from '@ui/lib/i18n.js';

// One menu per BLOCK, not per node: a document has hundreds of nodes and a
// menu each would be hundreds of Radix subscriptions. It hangs off an
// invisible trigger the block moves to wherever the menu was asked for (the
// pointer for a right-click, the button for a click on it). What it offers
// is `nodeMenuItems.js`. The key beside a move is the one that makes it in
// this sentence's `direction` (siblingMoves.js). `labels` replaces a row's
// label for this node, as the take-all row names its count.
//
// Memoized: the block draws again for every hover and focus, and a closed
// menu has nothing new to show then.
export const NodeMenu = React.memo(function NodeMenu({
  at,
  direction,
  disabled,
  labels,
  onAction,
  onClose,
  onClosed,
}) {
  // Whether the menu is closing because of a click outside it.
  const outside = React.useRef(false);
  const openedAt = React.useRef(null);
  if (at && at !== openedAt.current) outside.current = false;
  openedAt.current = at;
  // Focus into the menu each time it opens. Radix does this only as its
  // content mounts, and a menu asked for again for another node while it is
  // open keeps the content it had: focus stayed on the node and the menu's
  // keys did nothing.
  const content = React.useRef(null);
  React.useEffect(() => {
    const el = content.current;
    if (at && el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [at]);
  // Where focus goes when the menu closes, which Radix would otherwise
  // decide: back to that invisible anchor, blurring whatever the action just
  // opened. An inline editor COMMITS on blur, so that would write the value
  // it had only just offered to edit. The block says instead (the editor if
  // one opened, else the node), as the menu leaves the page and in the same
  // task: Radix says it closed from a timer, and a key typed right after
  // Escape came first and did nothing.
  //
  // A click outside the menu has put focus where it was made (another node, a
  // field), and that is left alone. One that landed on nothing leaves focus on
  // the page, and then the block says as before.
  const closed = React.useRef(null);
  closed.current = () => {
    const clickedAway = outside.current;
    outside.current = false;
    if (!clickedAway) return onClosed();
    requestAnimationFrame(() => {
      const el = document.activeElement;
      if (!el || el === document.body) onClosed();
    });
  };
  const contentRef = React.useCallback((el) => {
    const left = content.current;
    content.current = el;
    if (el || !left) return;
    queueMicrotask(() => {
      if (!left.isConnected && !content.current) closed.current();
    });
  }, []);
  return (
    // Not modal: a modal menu locks the page's scrolling by a style on the
    // body, which made the browser work out the style of every element of a
    // long document again on each open. So the page scrolls under the open
    // menu, and a click outside it closes it and lands where it was made.
    <DropdownMenu modal={false} open={!!at} onOpenChange={(open) => !open && onClose()}>
      <DropdownMenuTrigger asChild>
        {/* Nothing to see: the node the menu is about is the node under it.
            Placed where the menu was asked for, so Radix flips and shifts it
            against the viewport from there. */}
        <span
          aria-hidden="true"
          className="umr-menu-anchor"
          style={{ left: `${at?.x ?? 0}px`, top: `${at?.y ?? 0}px` }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        ref={contentRef}
        align="start"
        // Seventeen rows is taller than the room under a node halfway down a
        // long sentence, and Radix places what it cannot fit rather than
        // shrinking it: with neither side big enough the menu simply ran off
        // the bottom and its last rows could not be reached. This is the
        // height it says is going spare, so the menu always fits and scrolls
        // inside itself instead.
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-96 overflow-y-auto"
        // Below the pinned header and tab row, not over them.
        collisionPadding={{
          top: (at ? stickyChromeBottom() : 0) + 8,
          right: 8,
          bottom: 8,
          left: 8,
        }}
        onPointerDownOutside={() => {
          outside.current = true;
        }}
        // Focus going elsewhere does not close it, as it did not while the
        // menu was modal: the block puts focus on its node a frame after a
        // menu closes, and that shut a menu opened again in the meantime.
        onFocusOutside={(e) => e.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {ITEMS.map((group, i) => (
          <div key={i}>
            {i > 0 && <DropdownMenuSeparator />}
            {group.map(([id, label, keyId]) => (
              <DropdownMenuItem key={id} disabled={!!disabled?.[id]} onSelect={() => onAction(id)}>
                <span className="whitespace-nowrap">{labels?.[id] || t(label)}</span>
                <span className="ml-auto pl-6 font-mono text-[0.7rem] whitespace-nowrap text-muted-foreground">
                  {wordsInDirection(keys, keyId || id, direction)}
                </span>
              </DropdownMenuItem>
            ))}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
