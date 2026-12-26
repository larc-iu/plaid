import { useId, useMemo, useState } from 'react';
import { Input } from '@ui/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@ui/components/ui/popover';
import { cn } from '@ui/lib/utils';
import { ListHint } from '@ui/components/shared/list-search';
import { collationKey } from '@ui/domain/collation';
import { FormLabel } from './FormLabel';
import { isEnter, isImeKey } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';

// Find one entry of a vocabulary by typing part of its form or gloss, and
// pick it. Used wherever an entry is chosen as a value: a reference field,
// the parent of a sense. Every entry is already in memory, so the list is a
// local filter; nothing is fetched.
//
// The entries are shown form first with the dotted number, then the
// gloss, so two entries with one form can be told apart before picking.

const LIMIT = 30;

/**
 * @param {object[]} items every entry of the vocabulary, in creation order
 * @param {Map} numbers id -> its dotted number (buildItemNumbers)
 * @param {Set<string>} [exclude] ids never offered (the entry itself, say)
 * @param {(id: string) => void} onPick
 * @param {object[]} [suggested] entries offered while nothing is typed
 * @param {boolean} [inline] the list stands under the box, always open, in
 *   place of a popover and of one height: for a dialog, where Escape is the
 *   dialog's
 * @param {string} [noneSuggested] said in the list while nothing is typed and
 *   there is nothing to suggest (`inline` only)
 * @param {object} [usageCounts] id -> its uses, shown on each row when given
 */
export const ItemPicker = ({
  items,
  numbers,
  exclude,
  suggested,
  inline = false,
  noneSuggested = null,
  usageCounts = null,
  onPick,
  placeholder = t('Type a form or gloss…'),
  autoFocus = false,
  disabled = false,
  id,
  className,
}) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const found = useMemo(() => {
    const q = collationKey(query.trim());
    if (!q) return (suggested || []).filter((it) => !exclude?.has(it.id));
    // The entries spelled as typed, then those that start with it, then those
    // that hold it in the form or the gloss.
    const exact = [];
    const starts = [];
    const rest = [];
    for (const it of items || []) {
      if (exclude?.has(it.id)) continue;
      const form = collationKey(it.form);
      const gloss = collationKey(it.metadata?.gloss);
      if (form === q) exact.push(it);
      else if (form.startsWith(q)) starts.push(it);
      else if (form.includes(q) || gloss.includes(q)) rest.push(it);
    }
    return [...exact, ...starts, ...rest];
  }, [items, exclude, suggested, query]);
  const matches = found.slice(0, LIMIT);
  const listed = (inline || open) && matches.length > 0;
  const listId = useId();
  // The arrow keys can go past the rows in view.
  const moveTo = (i) => {
    setActive(i);
    document.getElementById(`${listId}-${i}`)?.scrollIntoView?.({ block: 'nearest' });
  };

  const pick = (it) => {
    onPick(it.id);
    setQuery('');
    setOpen(false);
    setActive(0);
  };

  const onKeyDown = (e) => {
    // A key pressed while an input method composes is the input method's.
    if (isImeKey(e)) return;
    if (!listed) {
      if (e.key === 'Escape') setOpen(false);
      // Text that names no entry yet is not a value, so Enter on it does not
      // save the form around the box.
      if (isEnter(e) && !e.ctrlKey && !e.metaKey && query.trim()) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveTo(Math.min(active + 1, matches.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveTo(Math.max(active - 1, 0));
    } else if (isEnter(e)) {
      e.preventDefault();
      // A key held down picks one entry, not the next ones too.
      if (!matches[active] || e.repeat) return;
      pick(matches[active]);
      moveTo(0);
    } else if (e.key === 'Escape' && !inline) {
      e.preventDefault();
      setOpen(false);
    }
  };

  const noMatches = !!query.trim() && !matches.length && (
    <p role="status" className="text-xs text-muted-foreground">
      {t('No matches')}
    </p>
  );
  const box = (
    <Input
      compose
      id={id}
      role="combobox"
      aria-expanded={listed}
      aria-autocomplete="list"
      aria-controls={listed ? listId : undefined}
      aria-activedescendant={listed && matches[active] ? `${listId}-${active}` : undefined}
      className={cn('h-8', className)}
      placeholder={placeholder}
      spellCheck={false}
      autoFocus={autoFocus}
      disabled={disabled}
      value={query}
      onChange={(e) => {
        setQuery(e.target.value);
        setActive(0);
        setOpen(true);
      }}
      onFocus={() => setOpen(true)}
      onKeyDown={onKeyDown}
    />
  );
  const list = (
    <ul role="listbox" id={listId} aria-label={t('Entries')}>
      {matches.map((it, i) => (
        <li
          key={it.id}
          id={`${listId}-${i}`}
          role="option"
          aria-selected={i === active}
          // Not on enter: rows that scroll or change under a resting pointer
          // would take the choice from the arrow keys.
          onMouseMove={() => setActive(i)}
          onMouseDown={(e) => {
            e.preventDefault(); // keep focus in the input
            // The second press of a double click falls on the entry that moved
            // up into the place of the one picked.
            if (!disabled && !(inline && e.detail > 1)) pick(it);
          }}
          className={cn(
            'flex cursor-pointer items-baseline gap-2 rounded-sm px-2 py-1 text-sm',
            i === active && 'bg-accent',
          )}
        >
          <FormLabel form={it.form} index={numbers?.get(it.id)} className="font-medium" />
          {it.metadata?.gloss && (
            <span className="truncate text-xs text-muted-foreground">
              {String(it.metadata.gloss)}
            </span>
          )}
          {usageCounts && (
            <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
              {t('{n, plural, one {# use} other {# uses}}', { n: usageCounts[it.id] ?? 0 })}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
  if (inline) {
    return (
      <>
        {box}
        {/* One height whatever it holds, so nothing below moves while typing.
            Keyed by what is typed, so each search is seen from its first row. */}
        <div key={query} className="h-32 overflow-y-auto rounded-md border p-1">
          {listed && list}
          {found.length > LIMIT && (
            <ListHint className="px-2 py-1">
              {t('Showing the first {n} matches. Keep typing to narrow the list.', { n: LIMIT })}
            </ListHint>
          )}
          {!listed && (
            <div className="px-2 py-1">
              {noMatches || <p className="text-xs text-muted-foreground">{noneSuggested}</p>}
            </div>
          )}
        </div>
      </>
    );
  }
  return (
    <>
      <Popover open={listed} onOpenChange={setOpen}>
        <PopoverAnchor asChild>{box}</PopoverAnchor>
        <PopoverContent
          align="start"
          className="max-h-72 w-[var(--radix-popover-trigger-width)] min-w-64 overflow-y-auto p-1"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            // Clicking back into the input is not leaving.
            if (e.target?.id && e.target.id === id) e.preventDefault();
          }}
        >
          {list}
        </PopoverContent>
      </Popover>
      {noMatches}
    </>
  );
};
