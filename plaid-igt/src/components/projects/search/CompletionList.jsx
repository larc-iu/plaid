import { useEffect, useMemo, useRef } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { cn } from '@ui/lib/utils.js';
import { scrollThroughLock } from '@ui/lib/scrollThroughLock.js';
import { t } from '@ui/lib/i18n.js';

// Where the character at `offset` of the box is drawn. CodeEditor paints the
// same text, glyph for glyph, in the <pre> before the textarea.
const placeOf = (textarea, offset) => {
  const painted = textarea.previousElementSibling;
  const box = painted.getBoundingClientRect();
  const { paddingLeft, paddingTop, lineHeight } = getComputedStyle(painted);
  const [x, y, height] = [paddingLeft, paddingTop, lineHeight].map((v) => parseFloat(v) || 0);
  const nodes = document.createTreeWalker(painted, NodeFilter.SHOW_TEXT);
  let left = offset;
  let node = nodes.nextNode();
  while (node && left > node.length) {
    left -= node.length;
    node = nodes.nextNode();
  }
  if (node) {
    const range = document.createRange();
    range.setStart(node, left);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.height) return rect;
    // An empty line has no place of its own. It is the one under the line
    // break before it.
    if (left > 0) {
      range.setStart(node, left - 1);
      range.setEnd(node, left);
      return new DOMRect(box.left + x, range.getBoundingClientRect().top + height, 0, height);
    }
  }
  // The start of the first line, which is empty.
  return new DOMRect(box.left + x, box.top + y, 0, height);
};

/**
 * The options under the caret of the pattern box (usePatternCompletion). Focus
 * stays in the box. The list is a layer of its own over any dialog, so Escape
 * closes it alone.
 */
export const CompletionList = ({ list, textarea, onAccept, onClose }) => {
  const { open, listId, shown, more, active, loading, failed, start } = list;
  const rows = useRef(null);
  const anchor = useMemo(
    () => ({ current: { getBoundingClientRect: () => placeOf(textarea.current, start) } }),
    [textarea, start],
  );
  useEffect(() => {
    if (open) rows.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [open, active, shown]);

  if (!open) return null;
  return (
    <PopoverPrimitive.Root open onOpenChange={(next) => !next && onClose()}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          side="bottom"
          sideOffset={4}
          // A pattern reads left to right in any project. A value has its own
          // direction.
          dir="ltr"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (textarea.current?.contains(e.target)) e.preventDefault();
          }}
          // The box keeps the focus through a click here.
          onMouseDown={(e) => e.preventDefault()}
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
                      {option.text}
                    </span>
                    <span className="tabular-nums text-xs text-muted-foreground">
                      {option.count.toLocaleString()}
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
