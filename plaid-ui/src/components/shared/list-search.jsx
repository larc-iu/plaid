import * as React from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Search as SearchIcon,
  X,
} from 'lucide-react';
import { Button } from '../ui/button.jsx';
import { Input } from '../ui/input.jsx';
import { cn } from '../../lib/utils.js';
import { plural } from '../../lib/plural.js';
import { formatNumber } from '../../lib/formatNumber.js';
import { t } from '../../lib/i18n.js';

// The chrome every browsable list in the app wears: one search box, one count,
// one pager. Kept together so that a list of documents, of lexicon entries and
// of tagset values are told apart by their rows and by nothing else.

// A search box with its magnifier and a clear button. `onChange` takes the
// string, not the event, because no call site wanted the event.
export const SearchInput = React.forwardRef(
  ({ value, onChange, placeholder = t('Search…'), className, inputClassName, ...props }, ref) => (
    <div className={cn('relative', className)}>
      <SearchIcon className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={ref}
        // A search box is not prose, and half of what is typed into these is a
        // form in the language being documented.
        spellCheck={false}
        // The box `/` reaches (plaid-igt's shell listens for it): the first
        // one on the screen.
        data-search-box=""
        placeholder={placeholder}
        aria-label={placeholder.replace(/…$/, '')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn('pl-7 pr-7', inputClassName)}
        {...props}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t('Clear search')}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  ),
);
SearchInput.displayName = 'SearchInput';

// A count and its bare noun, the older English-only way.
const nounCount = (written, total, noun) =>
  // i18n-ignore: English only, for the callers that still pass a bare noun
  `${written} ${plural(total, noun)}`;

// How much of the list a search is hiding. Sits beside the search box.
// `countLabel({ n, total })` names the whole count as one message, `n` the
// number for the plural and `total` the number as written ("200+"):
// `{total} {n, plural, one {entry} other {entries}}`, given those two values.
// `noun`, a singular or a [singular, plural] pair (see lib/plural.js), is the
// older way, English only, kept for the callers that still pass one.
// `more` is set while the server holds rows past the `total` loaded, and the
// total then reads "200+", as ListPager's range does.
export const ListCount = ({ shown, total, noun, countLabel, more = false, className }) => {
  const written = `${formatNumber(total)}${more ? '+' : ''}`;
  const all = countLabel
    ? countLabel({ n: total, total: written })
    : noun
      ? nounCount(written, total, noun)
      : t('{total} {n, plural, one {item} other {items}}', { n: total, total: written });
  return (
    <span className={cn('whitespace-nowrap text-xs text-muted-foreground', className)}>
      {shown === total ? all : t('{shown} of {all}', { shown: formatNumber(shown), all })}
    </span>
  );
};

// A note under a list: what a capped search left out, and how to see it.
export const ListHint = ({ children, className }) => (
  <p className={cn('text-xs text-muted-foreground', className)}>{children}</p>
);

// A column heading that sorts the list: click to sort by it, click again to
// flip. `sort` is `{key, dir}` and the active column wears an arrow. Both come
// from `useStickySort`, which owns the toggle and remembers the order.
export const SortHeader = ({ field, label, sort, onSort, className }) => {
  const active = sort.key === field;
  const Arrow = sort.dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort(field)}
      className={cn(
        'inline-flex items-center gap-1 font-medium text-muted-foreground transition-colors hover:text-foreground',
        active && 'text-foreground',
        className,
      )}
    >
      {label}
      {active && <Arrow className="h-3 w-3" />}
    </button>
  );
};

const PagerButton = ({ icon, label, ...props }) => {
  // Uppercase local, the way SortHeader does it: this config drops
  // eslint-plugin-react, so a component used only in JSX has to look like a
  // component to no-unused-vars.
  const Icon = icon;
  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-6 w-6"
      aria-label={label}
      title={label}
      {...props}
    >
      <Icon className="h-3.5 w-3.5" />
    </Button>
  );
};

// The pager strip, which belongs inside the list's own border. A paged list
// carries one above the rows and one below, so that turning the page never
// means scrolling to the end to find the control. Takes the shape
// `pageSlice`/`usePagedList` return, so a call site spreads it:
//   <ListPager {...paged} onPage={paged.setPage} position="top" />
// Renders nothing when everything already fits on one page.
//
// `more` is for a list the server holds more of than is loaded:
// `{ load, loading }`, where `load()` fetches the next chunk and resolves once
// it is in. Next page on the last loaded page loads it and then turns, and the
// total reads "200+".
export const ListPager = ({
  page,
  pageCount,
  rangeStart,
  rangeEnd,
  total,
  onPage,
  more,
  position = 'bottom',
  className,
}) => {
  if (pageCount <= 1 && !more) return null;
  const atStart = page === 0;
  const atEnd = page >= pageCount - 1;
  const next = async () => {
    if (atEnd && more) {
      if (!(await more.load())) return;
    }
    onPage(page + 1);
  };
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-1 px-2 py-1.5 text-xs text-muted-foreground',
        position === 'top' ? 'border-b' : 'border-t',
        className,
      )}
    >
      <div className="flex items-center">
        <PagerButton
          icon={ChevronFirst}
          label={t('First page')}
          disabled={atStart}
          onClick={() => onPage(0)}
        />
        <PagerButton
          icon={ChevronLeft}
          label={t('Previous page')}
          disabled={atStart}
          onClick={() => onPage(page - 1)}
        />
      </div>
      <span className="tabular-nums">
        {t('{start}–{end} of {total}', {
          start: formatNumber(rangeStart),
          end: formatNumber(rangeEnd),
          total: `${formatNumber(total)}${more ? '+' : ''}`,
        })}
      </span>
      <div className="flex items-center">
        <PagerButton
          icon={ChevronRight}
          label={t('Next page')}
          disabled={more ? more.loading : atEnd}
          onClick={next}
        />
        <PagerButton
          icon={ChevronLast}
          label={t('Last page')}
          disabled={atEnd}
          onClick={() => onPage(pageCount - 1)}
        />
      </div>
    </div>
  );
};
