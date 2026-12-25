import { useEffect, useMemo, useRef } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { cn } from '@ui/lib/utils.js';
import { scrollThroughLock } from '@ui/lib/scrollThroughLock.js';
import { t } from '@ui/lib/i18n.js';
import { EntryName } from './EntryName.jsx';
import { formatNumber } from '@ui/lib/formatNumber.js';

/** The height of a full list, in px. */
const TALLEST = 250;

/**
 * The options for what is typed in a box (useCompletionList), under the place
 * `placeOf(box)`, a DOMRect, gives. `box` is a ref to it, and focus stays in
 * it. The list is a layer of its own over any dialog, so Escape closes it
 * alone. With `fitBox` it is no wider than the box, so that it covers nothing
 * beside or beyond it. With `above` it stands over the place, so that what comes
 * next on the page stays in reach, unless the top of the window is too near.
 */
export const CompletionList = ({
  list,
  box,
  placeOf,
  onAccept,
  onClose,
  fitBox = false,
  above = false,
}) => {
  const { open, listId, shown, more, active, loading, failed } = list;
  const rows = useRef(null);
  const anchor = useMemo(
    () => ({ current: { getBoundingClientRect: () => placeOf(box.current) } }),
    [box, placeOf],
  );
  useEffect(() => {
    if (open) rows.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [open, active, shown]);

  if (!open) return null;
  const over = above && placeOf(box.current).top >= TALLEST;
  return (
    <PopoverPrimitive.Root open onOpenChange={(next) => !next && onClose()}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          side={over ? 'top' : 'bottom'}
          sideOffset={4}
          // A pattern reads left to right in any project. A value has its own
          // direction.
          dir="ltr"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          // The Escape that ends an input method's composition is not the list's.
          onEscapeKeyDown={(e) => {
            if (e.isComposing) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (box.current?.contains(e.target)) e.preventDefault();
          }}
          // The box keeps the focus through a click here.
          onMouseDown={(e) => e.preventDefault()}
          style={fitBox ? { maxWidth: `min(28rem, ${box.current?.offsetWidth}px)` } : undefined}
          className="z-50 min-w-40 max-w-md rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
          data-completion
          {...scrollThroughLock()}
        >
          {(loading || failed) && (
            <p className="px-2 py-1 text-xs text-muted-foreground" role="status">
              {loading ? t('Loading…') : t('Failed to load the values.')}
            </p>
          )}
          <div
            ref={rows}
            id={listId}
            role="listbox"
            aria-label={t('Completions')}
            className="max-h-52 overflow-y-auto overscroll-contain"
          >
            {shown.map((option, i) => (
              <div
                key={option.insert}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                data-active={i === active || undefined}
                className={cn(
                  'flex cursor-pointer items-baseline gap-4 rounded-sm px-2 py-1',
                  i === active
                    ? 'bg-accent text-accent-foreground ring-1 ring-inset ring-ring'
                    : 'hover:bg-accent/50',
                )}
                onClick={() => onAccept(option)}
              >
                {option.count === undefined ? (
                  <span className="font-mono text-xs">{option.insert}</span>
                ) : (
                  <>
                    <span dir="auto" className="min-w-0 flex-1 truncate text-left font-text">
                      {option.entry ? <EntryName entry={option.entry} /> : option.text}
                    </span>
                    <span className="tabular-nums text-xs text-muted-foreground">
                      {formatNumber(option.count)}
                    </span>
                  </>
                )}
              </div>
            ))}
          </div>
          {more > 0 && (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              {t('{n, plural, one {# more value} other {# more values}}', { n: more })}
            </p>
          )}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
};
