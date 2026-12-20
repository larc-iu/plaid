// The ELAN import's table: one row per tier name for every file at once,
// with an example, the files that have it, what it becomes (every row's
// menu lists every setting) and, from the import's own outcomes, what that
// setting imports and leaves out, with Show one. Rows the presets leave out
// fold into one line with their reasons.

import { useId, useState } from 'react';
import { ChevronDown, ChevronRight, CircleDashed } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { listOf, msg, t } from '@ui/lib/i18n.js';
import { BECOMES, KIND, NAMED } from '@/import/elan/settings';
import { BY } from '@/import/elan/tableTurn';
import { namedFiles, rowLine } from '@/import/elan/counts';
import { SetByAssistant } from './ElanAssistant.jsx';
import { ALL_BECOMES, becomesLabel } from './becomesLabels.js';

// A value not imported, by its reason and the level it needed.
const NOT_IMPORTED = {
  noUnit: {
    sentence: msg('{n} not imported: in no sentence'),
    word: msg('{n} not imported: in no word'),
    morpheme: msg('{n} not imported: in no morpheme'),
  },
  over: {
    sentence: msg('{n} not imported: over two or more sentences'),
    word: msg('{n} not imported: over two or more words'),
    morpheme: msg('{n} not imported: over two or more morphemes'),
  },
  otherSpeaker: {
    sentence: msg('{n} not imported: only in another speaker’s sentence'),
    word: msg('{n} not imported: only in another speaker’s word'),
    morpheme: msg('{n} not imported: only in another speaker’s morpheme'),
  },
};
const notImportedText = (why, level, n) => {
  if (why === 'tooLong') return t('{n} not imported: too long for a field', { n });
  if (why === 'sameAsWord')
    return t(
      '{n, plural, one {# is its word again, not imported as a morpheme} other {# are their word again, not imported as morphemes}}',
      { n },
    );
  return t(NOT_IMPORTED[why][level ?? 'sentence'], { n });
};

/**
 * What a row's setting does, from its tally (counts.js): how many imported,
 * how many not and why, each with its files where only some have it, and a
 * Show one for the first of each.
 */
const RowLine = ({ setting, c, total, busy, onShow }) => {
  if (!c || !c.annotations) return null;
  const level = setting ? KIND[setting.becomes]?.needs : null;
  const filesOf = (list) =>
    total > 1 && list?.length && list.length < c.files.length ? namedFiles(list) : null;
  const line = rowLine(c, setting);
  const parts = [];
  if (!setting) {
    parts.push({ text: t('{n, plural, one {# value} other {# values}}', { n: line.values }) });
  } else if (setting.becomes === BECOMES.OUT) {
    parts.push({ text: t('{n} left out', { n: c.why.leftOut ?? 0 }) });
  } else {
    parts.push({ text: t('{n} imported', { n: line.imported }) });
    if (c.fromWords) {
      parts.push({
        text: t('{n} made from their words, the line kept as a field', { n: c.fromWords }),
        show: c.firstFromWords,
      });
    }
    if (c.joined) {
      parts.push({
        text: t('{n} joined into {m, plural, one {# field} other {# fields}}', {
          n: c.joined,
          m: c.joinedInto.size,
        }),
        show: c.firstJoined,
      });
    }
    for (const { why, n, files: whyFiles, first } of line.notImported) {
      const files = filesOf(whyFiles);
      parts.push({
        text: files
          ? t('{line}, in {files}', { line: notImportedText(why, level, n), files })
          : notImportedText(why, level, n),
        show: first,
        why,
      });
    }
  }
  return (
    <p
      className={cn('text-[11px] leading-snug text-muted-foreground', busy && 'opacity-50')}
      data-row-line
      aria-busy={busy || undefined}
    >
      {parts.map((p, i) => (
        <span key={i} data-why={p.why}>
          {i > 0 && ' '}
          {t('{part}.', { part: p.text })}
          {p.show && (
            <>
              {' '}
              <button
                type="button"
                className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                onClick={() => onShow(p.show)}
              >
                {t('Show one')}
              </button>
            </>
          )}
        </span>
      ))}
    </p>
  );
};

const Row = ({ n, setting, by, c, total, fields, disabled, busy, onSet, onShow }) => {
  const listId = useId();
  const open = !setting;
  const named = setting && NAMED.has(setting.becomes);
  return (
    <div
      data-elan-row
      data-row-key={n.name}
      data-unchosen={open || undefined}
      className="grid grid-cols-[minmax(6rem,10rem)_minmax(0,1fr)_5.5rem_minmax(14rem,17rem)] items-start gap-x-2 border-b border-[#e2e2e2] px-2 py-1 last:border-b-0 max-md:grid-cols-[minmax(5rem,8rem)_minmax(0,1fr)_minmax(12rem,15rem)]"
    >
      <div className="flex min-w-0 flex-col">
        <span className="truncate font-semibold text-[#b0271f]" title={n.name}>
          {n.name}
        </span>
        {/* Its speakers: the one by name, more by how many, all on hover. */}
        {n.speakers.length > 0 && (
          <span
            className="truncate text-[11px] text-muted-foreground"
            dir="auto"
            title={listOf(n.speakers)}
          >
            {n.speakers.length === 1
              ? n.speakers[0]
              : t('{n, plural, one {# speaker} other {# speakers}}', { n: n.speakers.length })}
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-text" dir="auto" title={n.examples.join(' · ')}>
          {(n.examples.length ? n.examples.slice(0, 2).join(' · ') : null) ?? (
            <span className="text-[11px] text-muted-foreground">
              {n.annotations ? t('Empty annotations') : t('No annotations')}
            </span>
          )}
        </span>
        <RowLine setting={setting} c={c} total={total} busy={busy} onShow={onShow} />
      </div>
      <div className="text-[11px] tabular-nums text-muted-foreground max-md:hidden">
        {total > 1 && (
          <span title={listOf(n.files)}>
            {n.files.length < total
              ? t('{k} of {n, plural, one {# file} other {# files}}', {
                  k: n.files.length,
                  n: total,
                })
              : t('all {n}', { n: total })}
          </span>
        )}
      </div>
      <span className="flex min-w-0 flex-wrap items-center gap-1">
        <select
          data-becomes
          aria-label={t('{tier} becomes', { tier: n.name })}
          className={cn(
            'h-7 min-w-0 max-w-[calc(100%-1.25rem)] rounded-md border bg-background px-1 text-[12.5px]',
            open && 'border-dashed border-muted-foreground/60 text-muted-foreground',
          )}
          disabled={disabled}
          value={setting?.becomes ?? ''}
          onChange={(e) => onSet(n.name, { becomes: e.target.value })}
        >
          {open && (
            <option value="" disabled>
              {t('Choose')}
            </option>
          )}
          {ALL_BECOMES.map((b) => (
            <option key={b} value={b}>
              {becomesLabel(b)}
            </option>
          ))}
        </select>
        {/* The assistant's mark at the row's far end, in a slot every row
            keeps, so the controls line up whether or not a row has it. */}
        <span className="ms-auto flex w-3.5 shrink-0 justify-center">
          {by === BY.ASSISTANT && <SetByAssistant />}
          {open && (
            <CircleDashed
              className="h-3.5 w-3.5 text-muted-foreground"
              role="img"
              aria-label={t('Not chosen')}
            >
              <title>{t('Not chosen')}</title>
            </CircleDashed>
          )}
        </span>
        {named && (
          <>
            <input
              aria-label={t('Field name for {tier}', { tier: n.name })}
              className="h-7 w-0 min-w-[10rem] flex-1 rounded-md border bg-background px-1.5 text-[12.5px]"
              title={setting.field ?? ''}
              list={listId}
              disabled={disabled}
              value={setting.field ?? ''}
              onChange={(e) => onSet(n.name, { becomes: setting.becomes, field: e.target.value })}
            />
            <datalist id={listId}>
              {fields.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </>
        )}
      </span>
    </div>
  );
};

// The project's field names a field box offers, by the level it fills.
const SCOPE_OF = {
  [BECOMES.ON_SENTENCE]: 'Sentence',
  [BECOMES.ON_WORD]: 'Word',
  [BECOMES.ON_MORPHEME]: 'Morpheme',
};

/**
 * @param summary  tierSummary's names
 * @param settings  the settings in effect, by name
 * @param chosen  the settings someone set, by name: a row the presets left
 *   out and nobody set folds
 * @param by  who set each name (BY)
 * @param counts  countsOf(outcomes).byName, or null while nothing is built
 * @param total  how many files the batch has
 * @param options  the project's `fields` by scope and `entryFields`
 * @param busy  whether the counts are behind the settings, worked out anew
 */
export const ElanTiers = ({
  summary,
  settings,
  chosen,
  by,
  counts,
  total,
  options,
  disabled,
  busy = false,
  onSet,
  onShow,
}) => {
  const [open, setOpen] = useState(false);
  // A row the presets leave out folds: empty, or under a tier left out.
  const folded = summary.filter(
    (n) => !chosen.has(n.name) && settings.get(n.name)?.becomes === BECOMES.OUT,
  );
  const shown = summary.filter((n) => !folded.includes(n));
  const reasons = [
    folded.some((n) => !n.filled) ? t('empty') : null,
    folded.some((n) => n.filled) ? t('under a tier left out') : null,
  ].filter(Boolean);
  const row = (n) => {
    const s = settings.get(n.name) ?? null;
    return (
      <Row
        key={n.name}
        n={n}
        setting={s}
        by={by.get(n.name)}
        c={counts?.get(n.name) ?? null}
        total={total}
        fields={
          s?.becomes === BECOMES.ENTRY
            ? (options.entryFields ?? [])
            : (options.fields?.[SCOPE_OF[s?.becomes]] ?? [])
        }
        disabled={disabled}
        busy={busy}
        onSet={onSet}
        onShow={onShow}
      />
    );
  };
  return (
    <div className="overflow-hidden rounded-md border border-[#c9c9c9] bg-[#f7f7f7] text-[12.5px] leading-snug">
      <div className="grid grid-cols-[minmax(6rem,10rem)_minmax(0,1fr)_5.5rem_minmax(14rem,17rem)] gap-x-2 border-b border-[#d6d6d6] px-2 py-0.5 text-[11px] text-[#777] max-md:grid-cols-[minmax(5rem,8rem)_minmax(0,1fr)_minmax(12rem,15rem)]">
        <span>{t('Tier')}</span>
        <span>{t('Example')}</span>
        <span className="max-md:hidden">{t('Files')}</span>
        <span>{t('Becomes')}</span>
      </div>
      {shown.map(row)}
      {folded.length > 0 && (
        <button
          type="button"
          aria-expanded={open}
          className="flex items-center gap-1.5 px-2 py-1.5 text-start text-[#555] hover:underline"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
          <span>
            {t('{n, plural, one {# tier left out} other {# tiers left out}}', { n: folded.length })}
            {reasons.length > 0 && (
              <span className="text-muted-foreground"> · {reasons.join(', ')}</span>
            )}
          </span>
        </button>
      )}
      {open && folded.map(row)}
    </div>
  );
};
