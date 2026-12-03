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
  // Whether a row was chosen. What a row opens (the attribute picker, an
  // editor) can appear under the pointer, and the pointer then leaves the
  // row, which Radix answers by focusing the menu: still mounted while it
  // fades, the menu took focus from what had just opened, and that closed.
  // Once a row is chosen the menu leaves focus where the action put it.
  // Cleared as the menu opens, not as it closes: the row's action closes it,
  // and the pointer leaves the row after that.
  const chosen = React.useRef(false);
  const openedAt = React.useRef(null);
  if (at && at !== openedAt.current) {
    chosen.current = false;
    outside.current = false;
  }
  openedAt.current = at;
  // Focus into the menu each time it opens. Radix does this only as its
  // content mounts, and a menu asked for again while the last one fades out
  // (a right-click on another node, the ⋯ clicked twice) keeps the content
  // it had: focus stayed on the node and the menu's keys did nothing.
  const content = React.useRef(null);
  React.useEffect(() => {
    const el = content.current;
    if (at && el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [at]);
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
        ref={content}
        align="start"
        // Seventeen rows is taller than the room under a node halfway down a
        // long sentence, and Radix places what it cannot fit rather than
        // shrinking it: with neither side big enough the menu simply ran off
        // the bottom and its last rows could not be reached. This is the
        // height it says is going spare, so the menu always fits and scrolls
        // inside itself instead.
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-96 overflow-y-auto data-[state=closed]:pointer-events-none"
        // While it fades out it takes no clicks: not modal, it would
        // otherwise catch a click meant for the page under it and run a row
        // nobody can see any more.
        // Below the pinned header and tab row, not over them.
        collisionPadding={{
          top: (at ? stickyChromeBottom() : 0) + 8,
          right: 8,
          bottom: 8,
          left: 8,
        }}
        // Where focus goes when the menu closes, which Radix would
        // otherwise decide: back to that invisible anchor, blurring whatever
        // the action just opened. An inline editor COMMITS on blur, so that
        // would write the value it had only just offered to edit. The block
        // says instead (the editor if one opened, else the node), and this
        // is the only hook that runs AFTER the menu has really gone: the
        // exit animation keeps it mounted, and focused, past the click.
        //
        // A click outside the menu has put focus where it was made (another
        // node, a field), and that is left alone. One that landed on nothing
        // leaves focus on the page, and then the block says as before.
        onPointerDownOutside={() => {
          outside.current = true;
        }}
        // Focus going elsewhere does not close it, as it did not while the
        // menu was modal: the block puts focus on its node a frame after a
        // menu closes, and that shut a menu opened again in the meantime.
        onFocusOutside={(e) => e.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const clickedAway = outside.current;
          outside.current = false;
          if (!clickedAway) return onClosed();
          requestAnimationFrame(() => {
            const el = document.activeElement;
            if (!el || el === document.body) onClosed();
          });
        }}
      >
        {ITEMS.map((group, i) => (
          <div key={i}>
            {i > 0 && <DropdownMenuSeparator />}
            {group.map(([id, label, keyId]) => (
              <DropdownMenuItem
                key={id}
                disabled={!!disabled?.[id]}
                onSelect={() => {
                  chosen.current = true;
                  onAction(id);
                }}
                onPointerLeave={(e) => {
                  if (chosen.current) e.preventDefault();
                }}
              >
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
