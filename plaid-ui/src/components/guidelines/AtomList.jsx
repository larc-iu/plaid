import { useEffect, useMemo, useRef } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { cn } from '../../lib/utils.js';
import { scrollThroughLock } from '../../lib/scrollThroughLock.js';
import { t } from '../../lib/i18n.js';

/** What "{" offers, at the caret of the editor, which keeps the keyboard and
 * moves the choice (`active`) in it. `options` are { text, label, hint }. */
export const AtomList = ({ id, editor, from, options, active, onPick, onClose }) => {
  const rows = useRef(null);
  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () => {
          const { left, top, bottom } = editor.view.coordsAtPos(from);
          return new DOMRect(left, top, 0, bottom - top);
        },
      },
    }),
    [editor, from],
  );
  useEffect(() => {
    rows.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, options]);
  return (
    <PopoverPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (editor.view.dom.contains(e.target)) e.preventDefault();
          }}
          // The editor keeps the focus through a click here.
          onMouseDown={(e) => e.preventDefault()}
          className="z-50 w-80 max-w-[calc(100vw-1rem)] rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
          data-atom-list
          {...scrollThroughLock()}
        >
          <div
            ref={rows}
            id={id}
            role="listbox"
            aria-label={t('Suggestions')}
            className="max-h-56 overflow-y-auto overscroll-contain"
          >
            {options.map((option, i) => (
              <div
                key={option.text}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                className={cn(
                  'flex cursor-pointer items-baseline gap-2 rounded-sm px-2 py-1',
                  i === active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
                )}
                onClick={() => onPick(option)}
              >
                <code className="shrink-0 text-xs text-muted-foreground">{option.text}</code>
                <bdi className="min-w-0 flex-1 truncate">{option.label}</bdi>
                {option.hint && (
                  <bdi className="shrink-0 text-xs text-muted-foreground">{option.hint}</bdi>
                )}
              </div>
            ))}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
};
