import { Fragment, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { FileText, ArrowRight } from 'lucide-react';
import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import { Button } from '@ui/components/ui/button';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@ui/components/ui/select';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
} from '@ui/components/ui/alert-dialog';
import { ListPager } from '@ui/components/shared/list-search';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { TALL_LIST_PAGE_SIZE, usePagedList } from '@ui/hooks/usePagedList';
import { cn } from '@ui/lib/utils';
import { formatElapsed } from '@ui/hooks/useRunProgress.js';
import { isOnline, onOnlineChange, retryingText } from '@ui/lib/retrying.js';
import { MATCH_TYPES } from '../search/searchQueries.js';
import { MarkedText } from '@ui/components/shared/MarkedText.jsx';
import { hitTo, rememberCaret } from '../search/hitLinks.js';
import { groupByDoc } from './bulkPlan.js';
import { t, tx } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';

// The chrome every Bulk Edit panel is built from: the tick box, the grouped
// match list, the selection summary, the apply bar, the find/replace fields,
// the progress line, and the before/after grid.
const strong = (c) => <strong>{c}</strong>;

export const Checkbox = ({ checked, onChange, indeterminate = false, ...rest }) => (
  <input
    type="checkbox"
    checked={checked}
    ref={(el) => {
      if (el) el.indeterminate = indeterminate && !checked;
    }}
    onChange={(e) => onChange(e.target.checked)}
    className="h-4 w-4 cursor-pointer accent-primary"
    {...rest}
  />
);

export const Change = ({ from, to }) => (
  <span className="inline-flex items-center gap-1 font-mono text-sm">
    <span className="rounded-sm bg-destructive/10 px-1 text-destructive-strong line-through decoration-destructive/50">
      {from === '' ? '∅' : from}
    </span>
    <ArrowRight className="h-3 w-3 text-muted-foreground" />
    <span className="rounded-sm bg-success/10 px-1 text-success-foreground">
      {to === '' ? '∅' : to}
    </span>
  </span>
);

// The document-grouped match list. `renderRow(row)` fills the cell after the
// checkbox; the sentence context is the same for every operation.
//
// PAGED, because a sweep over a corpus previews thousands of matches and every
// row carries a change grid, a sentence with its marks and a link into Analyze:
// drawing them all is what made the tab stop answering. A page is a fixed
// number of ROWS, so a document with two matches and one with two thousand cost
// the same to draw, and a document heading appears wherever its rows begin on
// the page. The heading's tick and count still speak for the WHOLE document,
// not for the part of it on screen: selection is what gets applied, and it must
// not depend on where the reader happened to be standing. A row that
// `selectable` refuses (one that would never be written) cannot be ticked.
// `marksOf(row)`, if given, is what its sentence is marked with in place of the
// row's own `marks`.
export const MatchGroups = ({
  projectId,
  rows,
  selected,
  toggle,
  toggleMany,
  renderRow,
  dim,
  selectable = () => true,
  marksOf,
}) => {
  const groups = useMemo(() => groupByDoc(rows), [rows]);
  // A row's tick is named by the row's own text (the change and the sentence).
  const hitId = useId();
  const flat = useMemo(() => groups.flatMap((g) => g.rows.map((r) => ({ g, r }))), [groups]);
  const paged = usePagedList(flat, {
    pageSize: TALL_LIST_PAGE_SIZE,
    // A fresh preview is a different list, so it opens at the first page. Two
    // previews with the same matches in the same order are the same list (a
    // changed replacement over the same hits), and the reader keeps their place.
    resetKey: `${flat.length}|${flat[0]?.r.id ?? ''}|${flat[flat.length - 1]?.r.id ?? ''}`,
  });
  if (!flat.length) return null;
  return (
    <div className="rounded-lg border bg-card">
      <ListPager {...paged} onPage={paged.setPage} position="top" />
      <div className="divide-y">
        {paged.pageItems.map(({ g, r }, i) => {
          // A document heading opens the page it continues onto, so a reader
          // who turns the page mid-document still sees which one they are in.
          const head = i === 0 || paged.pageItems[i - 1].g !== g;
          const ids = head ? g.rows.filter(selectable).map((x) => x.id) : null;
          const on = ids ? ids.filter((id) => selected.has(id)).length : 0;
          return (
            <Fragment key={r.id}>
              {head && (
                <div className="flex items-center gap-2 bg-muted/50 px-3 py-2">
                  <Checkbox
                    checked={on === ids.length && ids.length > 0}
                    indeterminate={on > 0 && on < ids.length}
                    onChange={(v) => toggleMany(ids, v)}
                    disabled={ids.length === 0}
                    aria-label={t('Select all in {name}', { name: g.docName })}
                  />
                  <FileText className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm font-medium">{g.docName}</span>
                  <span className="text-xs text-muted-foreground">
                    {t('{on} of {n, plural, one {# match} other {# matches}} selected', {
                      on,
                      n: g.rows.length,
                    })}
                  </span>
                </div>
              )}
              <div className={cn('flex items-start gap-3 px-3 py-2', dim?.(r) && 'opacity-60')}>
                <div className="pt-0.5">
                  <Checkbox
                    checked={selectable(r) && selected.has(r.id)}
                    onChange={(v) => toggle(r.id, v)}
                    disabled={!selectable(r)}
                    aria-labelledby={`${hitId}-${i}`}
                  />
                </div>
                <div className="min-w-0 flex-1" id={`${hitId}-${i}`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{renderRow(r)}</div>
                  {r.sentenceId && (
                    <Link
                      to={hitTo(projectId, r.docId, r.sentenceId)}
                      onClick={(e) => rememberCaret(e, r.docId, r.sentenceId, r.hitBegin ?? null)}
                      className="mt-0.5 block text-sm text-muted-foreground hover:text-foreground"
                      title={t('Open in Analyze')}
                    >
                      <span className="mr-2 text-xs">#{r.sentenceIndex + 1}</span>
                      <MarkedText text={r.text} marks={marksOf ? marksOf(r) : r.marks} />
                    </Link>
                  )}
                </div>
              </div>
            </Fragment>
          );
        })}
      </div>
      <ListPager {...paged} onPage={paged.setPage} />
    </div>
  );
};

// `selectable` as MatchGroups': select all ticks only the rows that can be
// written, and the count is of those.
export const SelectionSummary = ({
  rows,
  selected,
  setSelected,
  extra,
  selectable = () => true,
}) => {
  const ids = rows.filter(selectable).map((r) => r.id);
  const on = ids.filter((id) => selected.has(id)).length;
  const docs = new Set(rows.map((r) => r.docId).filter(Boolean)).size;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span>
        {docs > 0
          ? tx(
              '<strong>{n, plural, one {# match} other {# matches}}</strong> in {docs, plural, one {# document} other {# documents}}, <strong>{on}</strong> selected',
              { n: rows.length, docs, on, strong },
            )
          : tx(
              '<strong>{n, plural, one {# match} other {# matches}}</strong>, <strong>{on}</strong> selected',
              { n: rows.length, on, strong },
            )}
        {extra}
      </span>
      <button
        type="button"
        className="text-xs text-primary underline-offset-2 hover:underline"
        onClick={() => setSelected(new Set(ids))}
      >
        {t('select all')}
      </button>
      <button
        type="button"
        className="text-xs text-primary underline-offset-2 hover:underline"
        onClick={() => setSelected(new Set())}
      >
        {t('select none')}
      </button>
    </div>
  );
};

// Apply button + the confirm step. `summary` is the sentence in the dialog.
export const ApplyBar = ({ count, busy, summary, onApply, focusRef, children }) => {
  const [open, setOpen] = useState(false);
  return (
    <div
      ref={focusRef}
      tabIndex={-1}
      role="group"
      aria-label={t('Preview')}
      className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
      <div className="ml-auto flex items-center gap-2">
        <Button onClick={() => setOpen(true)} disabled={busy || count === 0}>
          {busy
            ? t('Applying…')
            : t('Apply {n, plural, one {# change} other {# changes}}', { n: count })}
        </Button>
      </div>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('Apply {n, plural, one {# change} other {# changes}}?', { n: count })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {summary} {t('It lands as one entry in each document’s History.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setOpen(false);
                onApply();
              }}
            >
              {t('Apply')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

// find / match type / replacement — the shared "describe the substitution"
// row for respell and field.
export const SubstitutionFields = ({
  find,
  setFind,
  matchType,
  setMatchType,
  repl,
  setRepl,
  onEnter,
}) => (
  <div className="flex flex-wrap items-end gap-2">
    <div className="flex min-w-48 flex-1 flex-col gap-1">
      <Label htmlFor="bulk-find">{t('Find')}</Label>
      <Input
        id="bulk-find"
        compose={matchType !== 'regex'}
        dir={matchType === 'regex' ? 'ltr' : 'auto'}
        value={find}
        onChange={(e) => setFind(e.target.value)}
        onKeyDown={(e) => isEnter(e) && onEnter()}
        placeholder={matchType === 'regex' ? t('pattern, e.g. ([aeiou])h') : t('text')}
        spellCheck={false}
      />
    </div>
    <div className="flex flex-col gap-1">
      <Label>{t('Match')}</Label>
      <Select value={matchType} onValueChange={setMatchType}>
        <SelectTrigger className="w-[240px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {MATCH_TYPES.map((m) => (
            <SelectItem key={m.id} value={m.id}>
              {t(m.label)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
    <div className="flex min-w-48 flex-1 flex-col gap-1">
      <Label htmlFor="bulk-repl">{t('Replace with')}</Label>
      <Input
        id="bulk-repl"
        compose={matchType !== 'regex'}
        dir={matchType === 'regex' ? 'ltr' : 'auto'}
        value={repl}
        onChange={(e) => setRepl(e.target.value)}
        onKeyDown={(e) => isEnter(e) && onEnter()}
        placeholder={matchType === 'regex' ? t('replacement, $1 for groups') : t('replacement')}
        spellCheck={false}
      />
    </div>
  </div>
);

// An edit of the form took the preview off the screen. `children` say so where
// the preview's button is not named Preview.
export const PreviewDropped = ({ children }) => (
  <p className="text-sm text-muted-foreground">
    {children ?? t('The form changed after the preview. Preview again.')}
  </p>
);

// The run's line: what it is doing, a clock that ticks whether or not
// anything is said, and the retrying text while the browser has no network
// (the client sends a write again until it is answered). `dropped` puts
// PreviewDropped in its place between runs, with `droppedText` if given.
export const Progress = ({ text, startedAt, dropped = false, droppedText }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [startedAt]);
  const online = useSyncExternalStore(onOnlineChange, isOnline);
  if (!text) return dropped ? <PreviewDropped>{droppedText}</PreviewDropped> : null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Loading label={text} className="p-0" />
      {!online && (
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
          {retryingText()}
        </span>
      )}
      {startedAt && (
        <span className="text-xs tabular-nums text-muted-foreground">
          {formatElapsed(now - startedAt)}
        </span>
      )}
    </div>
  );
};

// ---- respell -------------------------------------------------------------------

export const ChangeGrid = ({ lines }) => {
  const cell = (v) => <span className="font-mono text-sm">{v === '' ? '∅' : v}</span>;
  return (
    <div className="inline-grid grid-cols-[5.5rem_auto_auto_auto] items-center gap-x-2 gap-y-0.5">
      {lines.map((l) => (
        <Fragment key={l.label}>
          <span className={cn('text-xs', l.cls)}>{l.label}</span>
          {cell(l.from)}
          {l.to != null ? <ArrowRight className="h-3 w-3 text-muted-foreground" /> : <span />}
          {l.to != null ? cell(l.to) : <span />}
        </Fragment>
      ))}
    </div>
  );
};
