import React, { useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { plural } from '../../lib/plural.js';
import { t } from '../../lib/i18n.js';
import { collationKey } from '../../domain/collation.js';
import { Button } from '../ui/button.jsx';
import { SearchInput, ListCount, ListPager, SortHeader } from './list-search.jsx';
import { Loading } from './Loading.jsx';
import { pageKey, usePagedList } from '../../hooks/usePagedList.js';
import { listPrefKey, useStickySort } from '../../hooks/useStickyState.js';
import { sortRows } from '../../lib/sortRows.js';
import { useScrollEdges } from '../../hooks/useScrollEdges.js';
import { fadeStyle } from '../../lib/scrollEdges.js';
import { ScrollEdgeCue } from './ScrollEdgeCue.jsx';

// One browsable table, so that a list of accounts, of invites and of services
// are told apart by their rows and by nothing else.
//
// The chrome was already shared (SearchInput, ListCount, ListPager,
// SortHeader) but the TABLE was not, so every screen hand-wrote its own
// `<thead>` and decided for itself whether to sort. Sorting ended up on five
// lists and missing from the rest, and the comparator was copied verbatim
// three times. This owns all of it: search, sort, paging, and the markup.
//
// A column is `{key, label, render, sort, compare, align, className,
// headerClassName}`. `render(row)` draws the cell; `sort(row)` returns the
// value to order by, and a column WITHOUT it is simply not sortable.
// `compare(a, b)`, optional, orders two of those values in place of the
// plain compare: a document or project name column passes `compareNames`
// (`domain/collation.js`), so "(2)" comes before "(10)". Rows arrive already filtered by
// whatever the caller filters on that this cannot know about (a status
// dropdown, a time window). Text search is this component's job when a
// `search` prop is given.
//
// `search.match(row, q)` is handed the query as a COLLATION KEY (NFC, lower
// case). Compare with `textIncludes` from `domain/collation.js` rather than
// `.toLowerCase().includes(q)`: `e` plus a combining dot below and the single
// character are different strings, and which one a row carries depends on the
// keyboard, the export or the paste it came from.
//
// `countLabel` names the count beside the search box as one message, the way
// ListCount takes it, and `noMatch` the line a search that matches nothing
// shows (a string, or a function of the query). Left out, they speak of rows.
// `noun` is the older, English-only way to name a row in both: a singular, or a
// [singular, plural] pair for an irregular one ('person' alone would read
// "persons"). It is kept for the callers that still pass one.
//
// `expand(row)` makes rows openable: it returns what to draw underneath one,
// in a full-width cell, and a chevron column appears in front. Use it when a
// row summarises a set that is too long to inline, the way one service
// summarises the projects it is registered on.
//
// `above` is drawn between the toolbar and the rows, for lines that are not rows
// yet (the files on their way up, above a project's files).
//
// `more` is for rows the server holds past the ones loaded (ListPager's `more`):
// Next page on the last loaded page fetches them.
//
// `pageSize` is one of the two sizes of `usePagedList`, LIST_PAGE_SIZE by
// default and TALL_LIST_PAGE_SIZE for a table that should show fewer rows
// before its pager.

const rowCount = (v) => t('{total} {n, plural, one {row} other {rows}}', v);

// What a search that matched nothing says when the caller does not.
const defaultNoMatch = (noun, countLabel) => {
  if (noun) {
    // i18n-ignore: English only, for the callers that still pass a bare noun
    return `No ${plural(2, noun)} match.`;
  }
  return countLabel ? t('Nothing matches.') : t('No rows match.');
};

export const DataTable = ({
  rows,
  columns,
  rowKey,
  id,
  scope,
  rememberPage = false,
  pageParam,
  defaultSort,
  search,
  noun,
  countLabel,
  showCount = true,
  title,
  actions,
  empty = t('Nothing here.'),
  noMatch,
  loading = false,
  above = null,
  more,
  expand,
  className,
  pageSize,
}) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(() => new Set());

  if (import.meta.env?.DEV && !id) {
    // Without a name there is nowhere to keep the reader's choice, and two
    // unnamed tables would otherwise share one key and each other's order.
    console.error('DataTable needs an `id` to remember its sort.');
  }
  const sortable = useMemo(() => columns.filter((c) => c.sort).map((c) => c.key), [columns]);
  const [sort, onSort] = useStickySort(
    id ? listPrefKey('sort', id, scope) : null,
    defaultSort ?? { key: sortable[0], dir: 'asc' },
    sortable,
  );

  const matched = useMemo(() => {
    const q = collationKey(query.trim());
    if (!q || !search?.match) return rows;
    return rows.filter((row) => search.match(row, q));
  }, [rows, query, search]);

  const sorted = useMemo(() => {
    const column = columns.find((c) => c.key === sort.key && c.sort);
    if (!column) return matched;
    return sortRows(matched, column, sort.dir, rowKey);
  }, [matched, columns, sort, rowKey]);

  const paged = usePagedList(sorted, {
    pageSize,
    resetKey: `${query}:${sort.key}:${sort.dir}`,
    storageKey: rememberPage && id ? pageKey(id, scope) : undefined,
    // Named by the caller rather than derived from `id`: two paged tables on
    // one screen would otherwise turn each other's pages.
    urlParam: pageParam,
  });

  const toggle = (key) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // An empty bar is worse than none, so the toolbar appears only when it has
  // something in it. A count alone is not something: "0 links" above "No
  // invitation links yet." says nothing the empty state has not already said.
  // `showCount` is off where the caller states a richer count of its own, as
  // the frequency table does.
  const showToolbar = title || search || actions || (showCount && rows.length > 0);
  const span = columns.length + (expand ? 1 : 0);
  const scroller = useRef(null);
  const [edges, measureEdges] = useScrollEdges(scroller);

  return (
    <div className={cn('rounded-md border', className)}>
      {showToolbar && (
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          {title && <h3 className="min-w-0 break-words text-sm font-semibold">{title}</h3>}
          {search && (
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder={search.placeholder || t('Search…')}
              className={cn('max-w-[16rem]', title && 'ml-auto')}
            />
          )}
          {showCount && (
            <ListCount
              shown={matched.length}
              total={rows.length}
              noun={noun}
              countLabel={countLabel ?? (noun ? undefined : rowCount)}
              more={!!more}
            />
          )}
          {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
        </div>
      )}

      {above}

      <ListPager {...paged} onPage={paged.setPage} more={more} position="top" />

      {loading && rows.length === 0 ? (
        <Loading className="px-4" />
      ) : paged.pageItems.length === 0 && rows.length === 0 && typeof empty !== 'string' ? (
        // An EmptyState, or any node, drawn as it is.
        empty
      ) : paged.pageItems.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          {rows.length === 0
            ? empty
            : typeof noMatch === 'function'
              ? noMatch(query.trim())
              : noMatch || defaultNoMatch(noun, countLabel)}
        </p>
      ) : (
        // A table wider than its card scrolls inside it, never the page, and
        // says so: the hidden edge fades and carries a chevron level with the
        // header row.
        <div className="relative">
          <div
            ref={scroller}
            className="overflow-x-auto"
            style={fadeStyle(edges)}
            onScroll={measureEdges}
          >
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  {expand && <th className="w-8 px-1 py-2" />}
                  {columns.map((c) => (
                    <th
                      key={c.key}
                      className={cn(
                        'px-3 py-2 font-medium',
                        c.align === 'right' && 'text-right',
                        c.headerClassName,
                      )}
                    >
                      {c.sort ? (
                        <SortHeader field={c.key} label={c.label} sort={sort} onSort={onSort} />
                      ) : (
                        c.label
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {paged.pageItems.map((row) => {
                  const key = rowKey(row);
                  const isOpen = open.has(key);
                  return (
                    <React.Fragment key={key}>
                      <tr className={cn('border-b hover:bg-accent/40', isOpen && 'bg-accent/30')}>
                        {expand && (
                          <td className="px-1 py-2">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              aria-expanded={isOpen}
                              aria-label={isOpen ? t('Collapse') : t('Expand')}
                              onClick={() => toggle(key)}
                            >
                              {isOpen ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </Button>
                          </td>
                        )}
                        {columns.map((c) => (
                          <td
                            key={c.key}
                            // Every list in three apps comes through here, and
                            // what is in a cell is data: a document's name, a
                            // headword, a gloss, a search hit. Each decides its
                            // own direction, and a cell with no strong RTL
                            // character in it is unaffected.
                            dir="auto"
                            className={cn(
                              'px-3 py-2',
                              c.align === 'right' && 'text-right',
                              c.className,
                            )}
                          >
                            {c.render ? c.render(row) : null}
                          </td>
                        ))}
                      </tr>
                      {isOpen && (
                        <tr className="border-b bg-muted/40">
                          <td colSpan={span} className="px-3 py-2">
                            {expand(row)}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ScrollEdgeCue edges={edges} box={scroller} className="top-1.5" />
        </div>
      )}

      <ListPager {...paged} onPage={paged.setPage} more={more} position="bottom" />
    </div>
  );
};
