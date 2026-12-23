import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, Loader2, Pencil, Search, Trash2 } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { humanizeError } from '@/utils/feedback';
import { SearchPatternError } from '@/search/index.js';
import { PatternEntries } from '@/components/projects/search/PatternEntries.jsx';
import { PatternText } from '@/components/projects/search/PatternText.jsx';
import { searchPath } from '@/components/projects/search/searchTotals.js';
import { editId } from './noteFocus.js';
import { MachineMark } from './MachineMark.jsx';
import { machineMade } from './noteMarks.js';
import { hasUnexpectedHits } from './noteModel.js';
import { SearchResults } from './SearchResults.jsx';
import { WarningMark } from './WarningMark.jsx';

const COUNTED = {
  s: (n) => t('{n, plural, one {# sentence} other {# sentences}}', { n }),
  w: (n) => t('{n, plural, one {# word} other {# words}}', { n }),
  m: (n) => t('{n, plural, one {# morpheme} other {# morphemes}}', { n }),
};
const UNEXPECTED = {
  s: (n) => t('{n, plural, one {# sentence} other {# sentences}}, expected none', { n }),
  w: (n) => t('{n, plural, one {# word} other {# words}}, expected none', { n }),
  m: (n) => t('{n, plural, one {# morpheme} other {# morphemes}}, expected none', { n }),
};
const countText = ({ total, unit }) =>
  COUNTED[unit]?.(total) ?? t('{n, plural, one {# hit} other {# hits}}', { n: total });

/** A count, and whether it is as expected where the search expects none. */
const CountText = ({ search, count }) => {
  if (hasUnexpectedHits(search, count)) {
    const { total: n, unit } = count;
    return (
      <WarningMark>
        {UNEXPECTED[unit]?.(n) ??
          t('{n, plural, one {# hit} other {# hits}}, expected none', { n })}
      </WarningMark>
    );
  }
  return search.expectNone ? (
    <span className="font-normal text-muted-foreground">{t('No hits, as expected')}</span>
  ) : (
    countText(count)
  );
};

export const IconButton = ({ icon: Icon, label, className, ...props }) => (
  <Button
    variant="ghost"
    size="icon"
    title={label}
    aria-label={label}
    className={cn('h-7 w-7 text-muted-foreground', className)}
    {...props}
  >
    <Icon className="h-3.5 w-3.5" />
  </Button>
);

export const MoveButton = ({ onClick }) => (
  <Button
    variant="ghost"
    size="sm"
    className="h-7 px-2 text-xs text-muted-foreground"
    onClick={onClick}
  >
    {t('Move to claim')}
  </Button>
);

// The row's buttons show while the pointer or the keyboard is on the row, or
// always where nothing can hover. They keep their place while out of sight.
const ROW_ACTIONS =
  'flex items-center opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100';

/** One search of a note: its handle, label and pattern, its live count,
 * which opens the results in place, and a link to them in the Search tab. With
 * `hasExamples`, sentences it found are pinned below. */
export const NoteSearch = ({
  search,
  count,
  hasExamples,
  onRetry,
  onAccept,
  onEdit,
  onDelete,
  onMove,
  ...results
}) => {
  const [open, setOpen] = useState(false);
  const { projectId } = results;
  const known = count.state === 'ok';
  const unreadable = count.error instanceof SearchPatternError;
  return (
    <li className="flex flex-col gap-1.5 py-2" data-search={search.handle}>
      <div className="group/row flex items-start gap-3" data-search-row>
        <span className="w-7 shrink-0 pt-1 font-mono text-xs text-muted-foreground">
          {search.handle}
        </span>
        <div className={cn('min-w-0 flex-1', search.label ? 'pt-0.5' : 'pt-1')}>
          {search.label && (
            <p dir="auto" className="text-sm">
              {search.label}
            </p>
          )}
          <PatternText pattern={search.pattern} marked={known && (open || hasExamples)} />
          <PatternEntries
            pattern={search.pattern}
            projectId={projectId}
            client={results.client}
            since={count.plan}
          />
          {machineMade(search) && <MachineMark onAccept={onAccept} />}
          {count.state === 'error' && search.expectNone && (
            <p className="mt-1 text-xs text-muted-foreground">{t('Expect no hits')}</p>
          )}
          {count.state === 'error' && (
            <p className="mt-1 break-words text-xs text-destructive" role="alert">
              {unreadable ? count.error.message : humanizeError(count.error, t('Failed to search'))}
              {!unreadable && (
                <Button variant="link" size="sm" className="h-auto px-2 py-0" onClick={onRetry}>
                  {t('Try again')}
                </Button>
              )}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center">
          {count.state !== 'error' && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-sm tabular-nums disabled:opacity-100"
              aria-expanded={open && known}
              aria-label={known ? undefined : t('Counting…')}
              disabled={!known || count.total === 0}
              onClick={() => setOpen((o) => !o)}
              data-count
            >
              {known ? (
                <CountText search={search} count={count} />
              ) : (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              {known && count.total > 0 && (
                <ChevronDown
                  className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')}
                />
              )}
            </Button>
          )}
          <div className={ROW_ACTIONS} data-row-actions>
            <Button asChild variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground">
              <Link
                to={searchPath(projectId, search.pattern)}
                title={t('Open in Search')}
                aria-label={t('Open in Search')}
              >
                <Search className="h-3.5 w-3.5" />
              </Link>
            </Button>
            {onMove && <MoveButton onClick={onMove} />}
            <IconButton id={editId(search.id)} icon={Pencil} label={t('Edit')} onClick={onEdit} />
            <IconButton
              icon={Trash2}
              label={t('Delete')}
              className="hover:text-destructive"
              onClick={onDelete}
            />
          </div>
        </div>
      </div>
      {open && known && <SearchResults {...results} count={count} />}
    </li>
  );
};
