// "In ELAN": one file drawn as ELAN shows it, the tier names down the side
// indented by parent, the annotations of one stretch along its time, and at
// the end of each tier's row what it becomes in Plaid (import/elan/table.js).
// A row is a tier across the batch's files and speakers. The tiers left out
// when first shown fold into one line, which opens to show them.

import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { listOf, t } from '@ui/lib/i18n.js';
import { BECOMES, BY, NAMED } from '@/import/elan/table';
import { tierIdsIn } from '@/import/elan/schema';
import { SetByAssistant } from './ElanTableAssistant.jsx';
import { becomesLabel, LEFT_OUT_LABEL } from './becomesLabels.js';

const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');

/** A time as ELAN writes it: 00:00:02.140. */
const clock = (ms) => {
  const s = ms / 1000;
  return `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}.${pad(ms % 1000, 3)}`;
};

// The whole seconds along a stretch, at most five of them, where to put them.
const ticksOf = (begin, end) => {
  if (begin == null || end == null || end <= begin) return [];
  const step = Math.max(1000, Math.ceil((end - begin) / 5000) * 1000);
  const out = [];
  for (let ms = Math.ceil(begin / step) * step; ms < end; ms += step) {
    out.push({ ms, at: (ms - begin) / (end - begin) });
  }
  return out;
};

// The tier names and Becomes stay in place while the annotations between
// them scroll sideways, as ELAN's own time line does: the middle column is
// at least --track wide (trackOf).
const GRID =
  'grid grid-cols-[8.5rem_minmax(var(--track),1fr)_17rem] max-md:grid-cols-[7rem_minmax(var(--track),1fr)_15rem]';
// The side columns, over the annotations scrolled under them.
const STUCK = 'sticky z-10 bg-inherit';

// The width the smallest annotation of a stretch is given at least, in em,
// and the most the time line is ever made, so that one sliver of a
// millisecond cannot make it endless.
const UNIT_EM = 3.5;
const TRACK_MOST_EM = 600;

/** How wide the time line is at least: each annotation of `stretch` UNIT_EM wide. */
const trackOf = (stretch) => {
  const widths = Object.values(stretch?.tiers ?? {})
    .flat()
    .map((a) => a.to - a.from)
    .filter((w) => w > 0);
  if (!widths.length) return '5rem';
  return `${Math.min(TRACK_MOST_EM, Math.round((10 * UNIT_EM) / Math.min(...widths)) / 10)}em`;
};

/** One tier's row: its name, its annotations in the stretch, what it becomes. */
const TierRow = ({
  r,
  speakers,
  file,
  stretch,
  names,
  problems,
  lit,
  disabled,
  onRow,
  onPoint,
  onJump,
}) => {
  const listId = useId();
  const ids = file ? tierIdsIn(r.row, file.fileName) : [];
  const annotations = ids.flatMap((id) => stretch?.tiers[id] ?? []);
  const off = r.becomes === BECOMES.OUT;
  const named = NAMED.has(r.becomes);
  return (
    <div
      className={cn(
        GRID,
        'min-h-[1.9rem] items-stretch border-b border-[#e2e2e2] last:border-b-0',
        lit ? 'bg-[#edf1f0]' : 'bg-[#f7f7f7]',
      )}
      onMouseEnter={() => onPoint(r.key)}
      onMouseLeave={() => onPoint(null)}
      onFocus={() => onPoint(r.key)}
      onBlur={() => onPoint(null)}
    >
      <div
        className={cn(
          STUCK,
          'start-0 flex min-w-0 items-center border-e border-[#d6d6d6] py-0.5 pe-1.5',
        )}
        style={{ paddingInlineStart: `${6 + r.depth * 10}px` }}
      >
        <button
          type="button"
          className={cn(
            'min-w-0 truncate text-start font-semibold text-[#b0271f] hover:underline',
            off && 'opacity-60',
          )}
          title={t('First annotation of {tier}', { tier: r.label })}
          aria-label={t('First annotation of {tier}', { tier: r.label })}
          onClick={() => onJump(r.key)}
        >
          {r.label}
        </button>
        {speakers > 1 && (
          <span className="ms-1.5 shrink-0 text-[11px] font-normal text-muted-foreground">
            {t('{n, plural, one {# speaker} other {# speakers}}', { n: speakers })}
          </span>
        )}
      </div>
      <div className={cn('relative min-w-0 overflow-hidden', off && 'opacity-50')} aria-hidden>
        {annotations.map((a) => (
          <span
            key={a.id}
            title={a.value}
            className={cn(
              'absolute top-1 h-4 truncate border-x border-b px-0.5 font-text text-[12.5px] leading-[14px]',
              a.value ? 'border-[#333]' : 'border-[#bbb]',
            )}
            style={{
              insetInlineStart: `calc(${a.from * 100}% + 1px)`,
              width: `calc(${(a.to - a.from) * 100}% - 2px)`,
            }}
            dir="auto"
          >
            {a.value}
          </span>
        ))}
      </div>
      <div
        className={cn(
          STUCK,
          'end-0 flex min-w-0 flex-col justify-center gap-0.5 border-s border-[#d6d6d6] px-1.5 py-0.5',
        )}
      >
        <span className="flex min-w-0 items-center gap-1">
          {r.by === BY.ASSISTANT && <SetByAssistant />}
          <select
            aria-label={t('{tier} becomes', { tier: r.label })}
            className="h-7 min-w-0 max-w-[9.5rem] rounded-md border bg-background px-1 text-[12.5px]"
            disabled={disabled || r.choices.length < 2}
            value={r.becomes}
            onChange={(e) => onRow(r.key, { becomes: e.target.value })}
          >
            {r.choices.map((c) => (
              <option key={c} value={c}>
                {becomesLabel(c)}
              </option>
            ))}
          </select>
          {named && (
            <>
              <input
                aria-label={t('Field name for {tier}', { tier: r.label })}
                className="h-7 w-0 min-w-0 flex-1 rounded-md border bg-background px-1.5 text-[12.5px]"
                list={listId}
                disabled={disabled}
                value={r.name ?? ''}
                onChange={(e) => onRow(r.key, { becomes: r.becomes, name: e.target.value })}
              />
              <datalist id={listId}>
                {names.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </>
          )}
        </span>
        {r.becomes === BECOMES.ENTRY && (
          <span className="text-[11px] text-muted-foreground">
            {t('Fills the entry field of this name.')}
          </span>
        )}
        {problems.map((p) => (
          <span key={p} className="text-xs text-destructive">
            {p}
          </span>
        ))}
      </div>
    </div>
  );
};

/**
 * @param rows  the rows of the files shown (rowsOf, in tree order)
 * @param speakers  how many speakers each row has in them, by key
 * @param file  the file shown, as readEaf read it
 * @param files  the names of the files that share these tiers
 * @param sentences  the file's sentences (stretch.js sentencesOf)
 * @param index  the sentence shown
 * @param stretch  its stretch (stretchOf)
 * @param namesFor  (key) => the names a field box offers
 * @param problemsOf  (key) => the problems said beside a row, as text
 * @param pointed  the key of the row pointed at, or null
 */
export const ElanInElan = ({
  rows,
  speakers,
  file,
  files,
  sentences,
  index,
  stretch,
  namesFor,
  problemsOf,
  pointed,
  disabled,
  onFile,
  onIndex,
  onRow,
  onPoint,
  onJump,
}) => {
  const [open, setOpen] = useState(false);
  // Whether each row was left out when first shown: those fold, and stay
  // folded whatever they are set to. A row set to Leave out later stays in
  // place, dimmed, so that no row moves under the hand.
  const startedOut = useRef(new Map());
  for (const r of rows) {
    if (!startedOut.current.has(r.key)) startedOut.current.set(r.key, r.becomes === BECOMES.OUT);
  }
  const kept = rows.filter((r) => !startedOut.current.get(r.key));
  const out = rows.filter((r) => startedOut.current.get(r.key));
  const reasons = [...new Set(out.map((r) => r.why).filter(Boolean))].map((w) =>
    t(LEFT_OUT_LABEL[w]),
  );
  const ticks = ticksOf(stretch?.begin, stretch?.end);
  // Another stretch is seen from its start.
  const scroller = useRef(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = 0;
  }, [stretch]);
  const row = (r) => (
    <TierRow
      key={r.key}
      r={r}
      speakers={speakers[r.key] ?? 1}
      file={file}
      stretch={stretch}
      names={namesFor(r.key)}
      problems={problemsOf(r.key)}
      lit={pointed === r.key}
      disabled={disabled}
      onRow={onRow}
      onPoint={onPoint}
      onJump={onJump}
    />
  );
  return (
    <div className="overflow-hidden rounded-md border border-[#c9c9c9] bg-[#f7f7f7] text-[12.5px] leading-snug">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#c9c9c9] bg-[#e9e9e9] px-2 py-1 text-[#555]">
        {files.length > 1 ? (
          <select
            aria-label={t('File')}
            className="h-7 rounded-md border bg-background px-1 text-[12.5px] text-foreground"
            value={file?.fileName ?? ''}
            onChange={(e) => onFile(e.target.value)}
          >
            {files.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        ) : (
          <span>{file?.fileName}</span>
        )}
        <span className="ms-auto flex items-center gap-1.5">
          {stretch?.begin != null && (
            <span className="tabular-nums">
              {t('{begin} to {end}', { begin: clock(stretch.begin), end: clock(stretch.end) })}
            </span>
          )}
          {sentences.length > 0 && (
            <span className="tabular-nums">
              {t('Sentence {i} of {n}', { i: index + 1, n: sentences.length })}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-6 w-6"
            aria-label={t('Previous sentence')}
            disabled={index <= 0}
            onClick={() => onIndex(index - 1)}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-6 w-6"
            aria-label={t('Next sentence')}
            disabled={index >= sentences.length - 1}
            onClick={() => onIndex(index + 1)}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </span>
      </div>
      <div ref={scroller} className="overflow-x-auto" style={{ '--track': trackOf(stretch) }}>
        <div className="w-max min-w-full">
          <div
            className={cn(GRID, 'border-b border-[#d6d6d6] bg-[#f7f7f7] text-[11px] text-[#777]')}
          >
            <div className={cn(STUCK, 'start-0 px-1.5 py-0.5')}>{t('Tier')}</div>
            <div className="relative overflow-hidden" aria-hidden>
              {ticks.map((tick) => (
                <span
                  key={tick.ms}
                  className="absolute top-0.5 border-s border-[#bbb] ps-0.5 tabular-nums"
                  style={{ insetInlineStart: `${tick.at * 100}%` }}
                >
                  {clock(tick.ms).slice(0, 8)}
                </span>
              ))}
            </div>
            <div className={cn(STUCK, 'end-0 px-1.5 py-0.5')}>{t('Becomes')}</div>
          </div>
          {kept.map(row)}
          {out.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              className="sticky start-0 flex items-center gap-1.5 px-2 py-1.5 text-start text-[#555] hover:underline"
              onClick={() => setOpen((o) => !o)}
            >
              {open ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
              <span>
                {t('{n, plural, one {# tier left out} other {# tiers left out}}', {
                  n: out.length,
                })}
                {reasons.length > 0 && (
                  <span className="text-muted-foreground"> · {reasons.join(', ')}</span>
                )}
              </span>
            </button>
          )}
          {open && out.map(row)}
        </div>
      </div>
    </div>
  );
};

/** The line under the table: the tiers one field name joins. */
export const SharedNames = ({ shared }) =>
  shared.map((x) => (
    <p key={`${x.scope}:${x.name}`} className="text-xs text-muted-foreground">
      {t('{tiers} are one field, “{name}”.', { tiers: listOf(x.tiers), name: x.name })}
    </p>
  ));
