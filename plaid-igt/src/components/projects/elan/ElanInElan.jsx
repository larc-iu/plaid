// "In ELAN": one file drawn as ELAN shows it, the tier names down the side
// indented by parent, the annotations of one stretch along its time, and at
// the end of each tier's row what it becomes in Plaid (import/elan/table.js).
// A row is a tier across the batch's files and speakers. The tiers the fixed
// rules leave out fold into one line, which opens to show them.
//
// Every tier of a batch is drawn the same way, in one table, each row with
// its own first annotation (import/elan/samples.js) in place of a stretch of
// one file.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, CircleDashed } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { listOf, msg, t } from '@ui/lib/i18n.js';
import { BECOMES, BY, NAMED } from '@/import/elan/table';
import { TEXT_FROM } from '@/import/elan/session';
import { CHANGE, METADATA_STRING_LENGTH } from '@/import/elan/changes';
import { tierIdsIn } from '@/import/elan/schema';
import { foldedOut, openAtFirst, overviewSections } from '@/import/elan/samples';
import { SetByAssistant } from './ElanTableAssistant.jsx';
import { becomesLabel, LEFT_OUT_LABEL } from './becomesLabels.js';
import { startsRightToLeft, timeLayout } from './timeLayout.js';

const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');

/** A time as ELAN writes it: 00:00:02.140. */
const clock = (ms) => {
  const s = ms / 1000;
  return `${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}.${pad(ms % 1000, 3)}`;
};

// The tier names and Becomes stay in place while the annotations between
// them scroll sideways, as ELAN's own time line does: the middle column is
// at least --track wide (timeLayout's width), the names' column --names
// (namesWidth).
const GRID =
  'grid grid-cols-[var(--names)_minmax(var(--track),1fr)_17rem] max-md:grid-cols-[var(--names)_minmax(var(--track),1fr)_15rem]';
// For every tier of a batch, a narrow column for the count of files between
// the example and Becomes.
const SAMPLE_GRID =
  'grid grid-cols-[var(--names)_minmax(var(--track),1fr)_5.5rem_17rem] max-md:grid-cols-[var(--names)_minmax(var(--track),1fr)_5.5rem_15rem]';
// The side columns, over the annotations scrolled under them.
const STUCK = 'sticky z-10 bg-inherit';

// The boxes' em in px (text-[12.5px]), and their text's width in px in
// the type `font` (a box's computed font), an estimate where the page
// cannot measure (a test's page) or before a box is drawn.
const BOX_EM_PX = 12.5;
const measurer = (font) => {
  const ctx =
    font && typeof navigator !== 'undefined' && !/jsdom/i.test(navigator.userAgent)
      ? document.createElement('canvas').getContext('2d')
      : null;
  if (!ctx) return (text) => [...text].length * 0.6 * BOX_EM_PX;
  ctx.font = font;
  return (text) => ctx.measureText(text).width;
};

// The names' column, in the width of the name's characters (ch): at least
// NAMES_LEAST, at most NAMES_MOST, a name longer than that cut. A letter
// of a name, set bold, is at most LETTER_CH, each level of indent INDENT_CH,
// the cell's own room PAD_CH, and the count of speakers after a name
// SPEAKERS_CH, shown only where the column has room for it beside the name,
// else in the name's title.
const NAMES_LEAST = 9;
const NAMES_MOST = 28;
const LETTER_CH = 1.3;
const INDENT_CH = 1.6;
const PAD_CH = 2.5;
const SPEAKERS_CH = 10;
const nameCh = (r) => [...r.label].length * LETTER_CH + r.depth * INDENT_CH + PAD_CH;

/** The names' column in ch, to fit every name, and each count where it fits. */
const namesWidth = (rows, speakers) =>
  Math.min(
    NAMES_MOST,
    Math.max(
      NAMES_LEAST,
      ...rows.map((r) => nameCh(r) + ((speakers[r.key] ?? 1) > 1 ? SPEAKERS_CH : 0)),
    ),
  );

// The middle column of every tier of a batch, where each row shows its own
// example in its own width.
const SAMPLE_TRACK = '16rem';

/**
 * A row's example in the table of every tier: its annotations in its
 * stretch (samples.js rowSamples), one after another as ELAN boxes them, cut at
 * the end of its cell.
 */
const Sample = ({ sample, off, annotations: count }) => {
  const annotations = sample.tiers
    .flatMap((id) => sample.stretch?.tiers[id] ?? [])
    .filter((a) => a.value.trim())
    .sort((a, b) => a.from - b.from);
  const where =
    sample.stretch?.begin != null
      ? t('{file}, {begin} to {end}', {
          file: sample.file,
          begin: clock(sample.stretch.begin),
          end: clock(sample.stretch.end),
        })
      : sample.file;
  return (
    <div className="flex min-w-0 items-center overflow-hidden px-1">
      {/* One line of boxes: a box that does not fit goes to a second line,
          out of sight, so none is cut through, and a box wider than the
          whole cell ends with an ellipsis. */}
      <div
        className={cn(
          'flex h-[15px] min-w-0 flex-wrap gap-px overflow-hidden',
          off && 'opacity-50',
        )}
        title={where}
      >
        {annotations.length ? (
          annotations.map((a) => (
            <span
              key={a.id}
              className="max-w-full shrink-0 truncate border-x border-b border-[#333] px-1 font-text text-[12.5px] leading-[14px]"
              title={a.value}
              dir="auto"
            >
              {a.value}
            </span>
          ))
        ) : (
          // "No annotations" only for a tier with none in any file: one
          // whose annotations hold no text says so (samples.js shows any
          // annotation with text).
          <span className="text-[11px] text-muted-foreground">
            {count ? t('Empty annotations') : t('No annotations')}
          </span>
        )}
      </div>
      {/* Its file named where the section above it shows another file's. */}
      {sample.elsewhere && (
        // A long name gives way to the examples, cut with an ellipsis.
        <span
          className="ms-1 min-w-0 max-w-[40%] shrink truncate text-[11px] text-muted-foreground"
          title={sample.file}
        >
          {sample.file}
        </span>
      )}
    </div>
  );
};

/** The count of the files that have a row, where not every file does. */
const FileCount = ({ sample }) => (
  <div className="flex items-center px-1 text-[11px] leading-tight tabular-nums text-muted-foreground">
    {sample.files.length < sample.total && (
      <span title={listOf(sample.files)}>
        {t('{k} of {n, plural, one {# file} other {# files}}', {
          k: sample.files.length,
          n: sample.total,
        })}
      </span>
    )}
  </div>
);

/** One tier's row: its name, its annotations in the stretch, what it becomes. */
// The line under a row set by its times naming the row's tiers that setting
// leaves out (table.js timesLeftOut), each tier with its files where the
// batch has more than one, and their values.
const OUTSIDE = {
  [BECOMES.SENTENCES]: msg(
    'Not inside any sentence, so left out: {tiers}, {n, plural, one {# value} other {# values}}.',
  ),
  [BECOMES.WORDS]: msg(
    'Not inside any word, so left out: {tiers}, {n, plural, one {# value} other {# values}}.',
  ),
  [BECOMES.MORPHEMES]: msg(
    'Not inside any morpheme, so left out: {tiers}, {n, plural, one {# value} other {# values}}.',
  ),
};
const HOLDER = {
  [BECOMES.WORDS]: BECOMES.SENTENCES,
  [BECOMES.ON_SENTENCE]: BECOMES.SENTENCES,
  [BECOMES.MORPHEMES]: BECOMES.WORDS,
  [BECOMES.ON_WORD]: BECOMES.WORDS,
  [BECOMES.SPELLING]: BECOMES.WORDS,
  [BECOMES.GLOSSES]: BECOMES.MORPHEMES,
  [BECOMES.ENTRY]: BECOMES.MORPHEMES,
  [BECOMES.ON_MORPHEME]: BECOMES.MORPHEMES,
  [BECOMES.MORPH_TYPE]: BECOMES.MORPHEMES,
};
// A row's values in no annotation of the tier it hangs in, not imported
// (the owner's ruling of 2026-12-19: by midpoint, per annotation).
const STRAY = {
  [BECOMES.SENTENCES]: msg(
    '{n, plural, one {# value not within one sentence, not imported} other {# values not within one sentence, not imported}}{where}.',
  ),
  [BECOMES.WORDS]: msg(
    '{n, plural, one {# value not within one word, not imported} other {# values not within one word, not imported}}{where}.',
  ),
  [BECOMES.MORPHEMES]: msg(
    '{n, plural, one {# value not within one morpheme, not imported} other {# values not within one morpheme, not imported}}{where}.',
  ),
};
const StrayLine = ({ r, stray, files, onShowValue }) => {
  const holder = HOLDER[r.becomes];
  if (!stray?.length || !holder) return null;
  const shown = stray.find((x) => x.first) ?? null;
  const n = stray.reduce((k, x) => k + x.values, 0);
  const inFiles = [...new Set(stray.map((x) => x.file))];
  const where =
    files > 1
      ? inFiles.length === 1
        ? t(' ({file})', { file: inFiles[0] })
        : t(' ({n} files)', { n: inFiles.length })
      : '';
  return (
    <span className="text-[11px] text-muted-foreground" data-stray>
      {t(STRAY[holder], { n, where })}
      {shown && (
        <>
          {' '}
          <button
            type="button"
            className="underline decoration-dotted underline-offset-2 hover:text-foreground"
            onClick={() => onShowValue(shown)}
          >
            {t('Show one')}
          </button>
        </>
      )}
    </span>
  );
};

// A field tier with several values in one sentence, word or morpheme:
// joined with a space there (RP20 H1).
const JOINED = {
  [BECOMES.ON_SENTENCE]: msg(
    '{n, plural, one {# sentence has more than one value, joined with a space.} other {# sentences have more than one value, joined with a space.}}',
  ),
  [BECOMES.ON_WORD]: msg(
    '{n, plural, one {# word has more than one value, joined with a space.} other {# words have more than one value, joined with a space.}}',
  ),
  [BECOMES.ON_MORPHEME]: msg(
    '{n, plural, one {# morpheme has more than one value, joined with a space.} other {# morphemes have more than one value, joined with a space.}}',
  ),
};
// A tier On the document: how many of its values the one field holds, a
// line each (the owner's rule O), where more than one.
const DocumentLine = ({ r, at }) =>
  at?.n > 1 && r.becomes === BECOMES.ON_DOCUMENT ? (
    <span className="text-[11px] text-muted-foreground" data-on-document>
      {at.documents > 1
        ? t(
            '{n, plural, one {# value} other {# values}} in one field of each of {documents, plural, one {# document} other {# documents}}, each on a line of its own.',
            { n: at.n, documents: at.documents },
          )
        : t(
            '{n, plural, one {# value in one field.} other {# values in one field, each on a line of its own.}}',
            { n: at.n },
          )}
    </span>
  ) : null;
// A kept tier's values the build does not import, with Changes on import's
// counts (RP32 M1).
const LostLine = ({ at }) =>
  at ? (
    <>
      {at[CHANGE.UNDER_NOT_IMPORTED] > 0 && (
        <span className="text-[11px] text-muted-foreground" data-lost>
          {t(
            '{n, plural, one {# value under a value not imported, not imported.} other {# values under values not imported, not imported.}}',
            { n: at[CHANGE.UNDER_NOT_IMPORTED] },
          )}
        </span>
      )}
      {at[CHANGE.TOO_LONG] > 0 && (
        <span className="text-[11px] text-muted-foreground" data-lost>
          {t(
            '{n, plural, one {# value longer than {max, number} characters, too long to keep, not imported ({files}).} other {# values longer than {max, number} characters, too long to keep, not imported ({files}).}}',
            {
              n: at[CHANGE.TOO_LONG],
              max: METADATA_STRING_LENGTH,
              files: listOf(at.longIn ?? []),
            },
          )}
        </span>
      )}
      {at[CHANGE.MARKS_BESIDE] > 0 && (
        <span className="text-[11px] text-muted-foreground" data-lost>
          {t(
            '{n, plural, one {# mark, such as a pause, beside a value, not imported.} other {# marks, such as a pause, beside a value, not imported.}}',
            { n: at[CHANGE.MARKS_BESIDE] },
          )}
        </span>
      )}
    </>
  ) : null;
const JoinedLine = ({ r, n }) =>
  n && JOINED[r.becomes] ? (
    <span className="text-[11px] text-muted-foreground" data-joined>
      {t(JOINED[r.becomes], { n })}
    </span>
  ) : null;

// Why a tier under another offers no level of its own yet: the tier above
// is not chosen, left out, or a value.
const VALUES = new Set([
  BECOMES.ON_SENTENCE,
  BECOMES.ON_WORD,
  BECOMES.ON_MORPHEME,
  BECOMES.GLOSSES,
  BECOMES.ENTRY,
  BECOMES.SPELLING,
  BECOMES.MORPH_TYPE,
]);
const waitsLineOf = (r, parent) => {
  if (!parent || r.becomes === BECOMES.SENTENCES) return null;
  if (r.choices.some((c) => c !== BECOMES.SENTENCES && c !== BECOMES.OUT)) return null;
  const sentences = r.choices.includes(BECOMES.SENTENCES);
  return parent.becomes == null
    ? t('More choices once {tier} is set.', { tier: parent.label })
    : parent.becomes === BECOMES.OUT
      ? sentences
        ? // Still a choice: the sentences, or left out with it (RP21 M5).
          t('{tier} is left out. This tier may be the sentences, or be left out too.', {
            tier: parent.label,
          })
        : t('{tier} is left out, so nothing under it can be imported.', { tier: parent.label })
      : VALUES.has(parent.becomes)
        ? sentences
          ? // The menu still offers Sentences (RP28 M5): the line says so.
            t('{tier} is a value. This tier may be the sentences, or be left out.', {
              tier: parent.label,
            })
          : t('{tier} is a value, so this tier can only be left out.', { tier: parent.label })
        : null;
};
const WaitsLine = ({ r, parent }) => {
  const line = waitsLineOf(r, parent);
  return line ? (
    <span className="text-[11px] text-muted-foreground" data-waits>
      {line}
    </span>
  ) : null;
};

const OutsideLine = ({ r, out, files }) => {
  const holder = HOLDER[r.becomes];
  if (!out?.length || !holder) return null;
  const byTier = new Map();
  for (const x of out) byTier.set(x.id, [...(byTier.get(x.id) ?? []), x.file]);
  const tiers = [...byTier]
    .map(([id, in_]) =>
      files > 1
        ? in_.length === 1
          ? t('{tier} in {file}', { tier: id, file: in_[0] })
          : t('{tier} in {n} files', { tier: id, n: in_.length })
        : id,
    )
    .join(', ');
  const n = out.reduce((k, x) => k + x.values, 0);
  return (
    <span className="text-[11px] text-muted-foreground" data-outside>
      {t(OUTSIDE[holder], { tiers, n })}
    </span>
  );
};

const TierRow = ({
  r,
  parent = null,
  out = null,
  stray = null,
  joined = 0,
  lost = null,
  onDocument = null,
  batchFiles = 1,
  speakers,
  namesCh,
  file,
  stretch,
  layout,
  rtl,
  sample,
  names,
  problems,
  lit,
  disabled,
  textFrom,
  onRow,
  onTextFrom,
  onShowSentence,
  onShowValue,
  onPoint,
  onJump,
}) => {
  const listId = useId();
  // The count of speakers after the name where it fits, else in its title.
  const countShown = speakers > 1 && nameCh(r) + SPEAKERS_CH <= namesCh;
  const name =
    speakers > 1 && !countShown
      ? t('First annotation of {tier}, {n, plural, one {# speaker} other {# speakers}}', {
          tier: r.label,
          n: speakers,
        })
      : t('First annotation of {tier}', { tier: r.label });
  const ids = file ? tierIdsIn(r.row, file.fileName) : [];
  // Each speaker's tier with annotations here on a line of its own, so two
  // speakers who talk at once are never drawn over each other.
  const lanes = ids.filter((id) => (stretch?.tiers[id] ?? []).length);
  const annotations = lanes.flatMap((id, lane) =>
    (stretch?.tiers[id] ?? []).map((a) => ({ ...a, lane })),
  );
  const off = r.becomes === BECOMES.OUT;
  const named = NAMED.has(r.becomes);
  // Not chosen yet: an empty menu that says so, and Import waits for it.
  const open = r.becomes == null;
  return (
    <div
      data-elan-row
      data-row-key={r.key}
      data-unchosen={open || undefined}
      className={cn(
        sample ? SAMPLE_GRID : GRID,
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
        style={{ paddingInlineStart: `calc(6px + ${r.depth * INDENT_CH}ch)` }}
      >
        <button
          type="button"
          className={cn(
            'min-w-0 truncate text-start font-semibold text-[#b0271f] hover:underline',
            off && 'opacity-60',
          )}
          title={name}
          aria-label={name}
          onClick={() => onJump(r.key)}
        >
          {r.label}
        </button>
        {countShown && (
          <span className="ms-1.5 shrink-0 text-[11px] font-normal text-muted-foreground">
            {t('{n, plural, one {# speaker} other {# speakers}}', { n: speakers })}
          </span>
        )}
      </div>
      {sample ? (
        <>
          <Sample sample={sample} off={off} annotations={r.row.annotationCount} />
          <FileCount sample={sample} />
        </>
      ) : (
        <div
          className={cn('relative min-w-0 overflow-hidden', off && 'opacity-50')}
          style={lanes.length > 1 ? { minHeight: `${lanes.length * 18 + 6}px` } : undefined}
          dir={rtl ? 'rtl' : undefined}
          aria-hidden
        >
          {annotations.map((a) => {
            const [from, to] = layout?.at.get(a.id) ?? [a.from, a.to];
            return (
              <span
                key={a.id}
                title={a.marked ? t('{value}: not imported', { value: a.value }) : a.value}
                data-annotation
                data-marked={a.marked || undefined}
                data-clipped={layout?.clipped.has(a.id) || undefined}
                className={cn(
                  'absolute top-1 h-4 truncate border-x border-b px-0.5 font-text text-[12.5px] leading-[14px]',
                  a.value ? 'border-[#333]' : 'border-[#bbb]',
                  // The value Show one points at, not imported (RP29 M1).
                  a.marked &&
                    'bg-muted outline-dashed outline-2 outline-offset-1 outline-foreground',
                )}
                // Placed by the line's direction, never the annotation's
                // own: a logical inset follows the box's own dir="auto", and
                // a Latin gloss would start from the other side.
                style={{
                  top: `${4 + a.lane * 18}px`,
                  [rtl ? 'right' : 'left']: `calc(${from * 100}% + 1px)`,
                  width: `calc(${(to - from) * 100}% - 2px)`,
                }}
                dir="auto"
              >
                {a.value}
              </span>
            );
          })}
        </div>
      )}
      <div
        className={cn(
          STUCK,
          'end-0 flex min-w-0 flex-col justify-center gap-0.5 border-s border-[#d6d6d6] px-1.5 py-0.5',
        )}
      >
        {/* The menu shows its whole choice, and a field's name its whole name:
            the name box goes under the menu when both do not fit. */}
        <span className="flex min-w-0 flex-wrap items-center gap-1">
          <select
            data-becomes
            aria-label={t('{tier} becomes', { tier: r.label })}
            className={cn(
              'h-7 min-w-0 max-w-[calc(100%-1.25rem)] rounded-md border bg-background px-1 text-[12.5px]',
              open && 'border-dashed border-muted-foreground/60 text-muted-foreground',
            )}
            disabled={disabled || (!open && r.choices.length < 2)}
            value={r.becomes ?? ''}
            onChange={(e) => onRow(r.key, { becomes: e.target.value })}
          >
            {open && (
              <option value="" disabled>
                {t('Choose')}
              </option>
            )}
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
                className="h-7 w-0 min-w-[10rem] flex-1 rounded-md border bg-background px-1.5 text-[12.5px]"
                title={r.name ?? ''}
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
          {/* The assistant's mark sits at the row's far end, in a slot every row
              keeps, so the controls line up whether or not a row has it. */}
          <span className="ms-auto flex w-3.5 shrink-0 justify-center">
            {r.by === BY.ASSISTANT && <SetByAssistant />}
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
        </span>
        {/* The sentences' text is the tier's own, from the words only where
            its annotations are blank, unless chosen here. */}
        {r.becomes === BECOMES.SENTENCES && textFrom && (
          <select
            aria-label={t('Text of the sentences of {tier}', { tier: r.label })}
            className="h-6 min-w-0 self-start rounded-md border bg-background px-1 text-[11px]"
            disabled={disabled}
            value={textFrom.value}
            onChange={(e) => onTextFrom(r.key, e.target.value)}
          >
            <option value={TEXT_FROM.TIER}>{t('Text from this tier if it holds the words')}</option>
            <option value={TEXT_FROM.WORDS}>{t('Text from the words')}</option>
          </select>
        )}
        {/* Sentences whose text does not hold their words take their text
            from the words all the same: said, and one shown on asking. */}
        {r.becomes === BECOMES.SENTENCES &&
          textFrom?.value === TEXT_FROM.TIER &&
          textFrom.differs > 0 && (
            <span className="text-[11px] text-muted-foreground" data-text-differs>
              {t(
                '{n, plural, one {# sentence takes its text from the words, as its own text does not hold them. Its own text is kept as a field.} other {# sentences take their text from the words, as their own text does not hold them. Their own text is kept as a field.}}',
                { n: textFrom.differs },
              )}{' '}
              {textFrom.first && (
                <button
                  type="button"
                  className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                  onClick={() => onShowSentence(textFrom.first)}
                >
                  {t('Show one')}
                </button>
              )}
            </span>
          )}
        {r.becomes === BECOMES.ENTRY && (
          <span className="text-[11px] text-muted-foreground">
            {t('Fills the entry field of this name.')}
          </span>
        )}
        <OutsideLine r={r} out={out} files={batchFiles} />
        <StrayLine r={r} stray={stray} files={batchFiles} onShowValue={onShowValue} />
        <JoinedLine r={r} n={joined} />
        {r.becomes !== BECOMES.OUT && <LostLine at={lost} />}
        <DocumentLine r={r} at={onDocument} />
        {r.oneWord && (
          <span className="text-[11px] text-muted-foreground" data-one-word>
            {t('Each sentence has one word, the whole annotation of this tier.')}
          </span>
        )}
        {r.noMorphemes && (
          <span className="text-[11px] text-muted-foreground" data-no-morphemes>
            {t('Morphemes need a tier of words above them.')}
          </span>
        )}
        {r.swapped && r.becomes === BECOMES.SENTENCES && (
          <span className="text-[11px] text-muted-foreground" data-swapped>
            {t('{tier} is now on every sentence.', { tier: r.swapped })}
          </span>
        )}
        {r.swapLost > 0 && r.swapped && r.becomes === BECOMES.SENTENCES && (
          <span className="text-[11px] text-muted-foreground" data-swap-lost>
            {t(
              '{n, plural, one {# value of {tier} has} other {# values of {tier} have}} no annotation of this tier under {n, plural, one {it} other {them}}, not imported.',
              { n: r.swapLost, tier: r.swapped },
            )}
          </span>
        )}
        {/* A row that can only be left out says why. */}
        {/* A tier offered only Sentences or Leave out under a tier that
            decides more says which, in one line (RP18 H4). */}
        <WaitsLine r={r} parent={parent} />
        {r.choices.length < 2 && r.why && LEFT_OUT_LABEL[r.why] && !waitsLineOf(r, parent) && (
          <span className="text-[11px] text-muted-foreground">
            {t('Left out: {why}.', { why: t(LEFT_OUT_LABEL[r.why]) })}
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
 * @param samples  for every tier of a batch, each row's example by key
 *   (samples.js rowSamples), drawn in place of a stretch of `file`: no file
 *   is chosen and no sentence is stepped through. Null for a set of files.
 *   The rows are then drawn in one section for each top tier
 *   (samples.js overviewSections), each folding under its header line.
 * @param sectionsOpen  for every tier of a batch, which sections the person
 *   opened (true) or folded (false), by the top tier's key. A section not in
 *   it is as openAtFirst says, and one with a problem on a row is open.
 * @param onSection  (key, open) => the person opened or folded a section
 * @param firstToChoose  for every tier of a batch, the keys of the rows not
 *   chosen when the screen opened: first in their sections (overviewSections)
 * @param textFrom  where each Sentences row's text comes from, by key
 *   (sessionBuild's textFrom), and `onTextFrom(key, from)` to choose
 * @param timesOut  the tiers each row set by its times leaves out, by key
 *   (table.js timesLeftOut), and `batchFiles` how many files the batch has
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
  samples = null,
  firstToChoose = null,
  sectionsOpen = {},
  onSection = () => {},
  disabled,
  textFrom = {},
  timesOut = {},
  timesStray = {},
  joined = {},
  lost = {},
  onDocument = {},
  batchFiles = 1,
  onFile,
  onIndex,
  onRow,
  onTextFrom = () => {},
  onShowSentence = () => {},
  onShowValue = () => {},
  onPoint,
  onJump,
}) => {
  const [open, setOpen] = useState(false);
  // The rows the fixed rules leave out fold, whatever they are set to. A row
  // set to Leave out by a person or the assistant stays in place, dimmed,
  // so that no row moves under the hand.
  // A row set to something, or with a problem, is never in the closed fold.
  const out = rows.filter((r) => foldedOut(r, problemsOf(r.key)));
  const kept = rows.filter((r) => !out.includes(r));
  const reasons = [...new Set(out.map((r) => r.why).filter(Boolean))].map((w) =>
    t(LEFT_OUT_LABEL[w]),
  );
  const namesCh = namesWidth(rows, speakers);
  // The time line by timeLayout's rule, its text measured in the boxes' own
  // type once a box is on the page (an estimate before).
  const [font, setFont] = useState(null);
  const probe = useRef(null);
  useEffect(() => {
    if (probe.current) setFont(getComputedStyle(probe.current).font);
  }, []);
  const layout = useMemo(
    () => (samples ? null : timeLayout(stretch, measurer(font), BOX_EM_PX)),
    [samples, stretch, font],
  );
  // Another stretch is seen from its start.
  const scroller = useRef(null);
  // At the first or the last sentence the button pressed is disabled, and
  // the focus goes to the other one once it is enabled, never to the page.
  const prevButton = useRef(null);
  const nextButton = useRef(null);
  const focusAfter = useRef(null);
  useEffect(() => {
    focusAfter.current?.current?.focus();
    focusAfter.current = null;
  }, [index]);
  // A sentence whose first letter is of a right-to-left script is drawn
  // from the right, every tier alike, as In Plaid shows it.
  const rtl = startsRightToLeft(sentences?.[index]?.value);
  // Another stretch is seen from its start: the right end of one drawn from
  // the right.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = rtl ? el.scrollWidth : 0;
  }, [stretch, rtl]);
  const byKey = new Map(rows.map((x) => [x.key, x]));
  const row = (r) => (
    <TierRow
      key={r.key}
      r={r}
      parent={byKey.get(r.parentKey) ?? null}
      out={timesOut[r.key] ?? null}
      stray={timesStray[r.key] ?? null}
      joined={joined[r.label] ?? 0}
      lost={lost[r.label] ?? null}
      onDocument={onDocument[r.label] ?? null}
      batchFiles={batchFiles}
      rtl={rtl}
      speakers={speakers[r.key] ?? 1}
      namesCh={namesCh}
      file={file}
      stretch={stretch}
      layout={layout}
      sample={samples?.[r.key] ?? null}
      names={namesFor(r.key)}
      problems={problemsOf(r.key)}
      lit={pointed === r.key}
      disabled={disabled}
      textFrom={textFrom[r.key] ?? null}
      onRow={onRow}
      onTextFrom={onTextFrom}
      onShowSentence={onShowSentence}
      onShowValue={onShowValue}
      onPoint={onPoint}
      onJump={onJump}
    />
  );
  return (
    <div className="overflow-hidden rounded-md border border-[#c9c9c9] bg-[#f7f7f7] text-[12.5px] leading-snug">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#c9c9c9] bg-[#e9e9e9] px-2 py-1 text-[#555]">
        {samples ? (
          <span>{t('An example of each tier')}</span>
        ) : files.length > 1 ? (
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
        {!samples && (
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
              ref={prevButton}
              onClick={() => {
                if (index - 1 <= 0) focusAfter.current = nextButton;
                onIndex(index - 1);
              }}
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
              ref={nextButton}
              onClick={() => {
                if (index + 1 >= sentences.length - 1) focusAfter.current = prevButton;
                onIndex(index + 1);
              }}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </span>
        )}
      </div>
      <div
        ref={scroller}
        className="overflow-x-auto"
        style={{
          '--track': samples ? SAMPLE_TRACK : `${Math.max(80, Math.ceil(layout?.width ?? 0))}px`,
          '--names': `${namesCh}ch`,
        }}
      >
        {/* For every tier of a batch the examples never widen the table,
            each is cut in its cell, so the table is as wide as the card. */}
        <div className={cn('min-w-full', samples ? 'w-fit' : 'w-max')}>
          {/* The header's tracks are the rows': its type is set small on
              each cell, never on the grid, as the tracks are in ch and em
              of the grid's own type. Each label sits where its column's
              content does, the side cells with the rows' borders. */}
          <div
            data-elan-header
            className={cn(
              samples ? SAMPLE_GRID : GRID,
              'border-b border-[#d6d6d6] bg-[#f7f7f7] text-[#777]',
            )}
          >
            <div
              className={cn(STUCK, 'start-0 border-e border-transparent px-1.5 py-0.5 text-[11px]')}
            >
              {t('Tier')}
            </div>
            <div className="relative overflow-hidden text-[11px]" aria-hidden={!samples}>
              {samples && <span className="block px-1 py-0.5">{t('Example')}</span>}
              {/* The boxes' type, measured for the time line. */}
              <span
                ref={probe}
                aria-hidden
                className="invisible absolute font-text text-[12.5px] leading-[14px]"
              />
            </div>
            {samples && <div className="px-1 py-0.5 text-[11px]">{t('Files')}</div>}
            <div
              className={cn(STUCK, 'end-0 border-s border-transparent px-1.5 py-0.5 text-[11px]')}
            >
              {t('Becomes')}
            </div>
          </div>
          {samples ? (
            <Sections
              rows={rows}
              samples={samples}
              problemsOf={problemsOf}
              firstToChoose={firstToChoose}
              sectionsOpen={sectionsOpen}
              onSection={onSection}
              row={row}
            />
          ) : (
            kept.map(row)
          )}
          {out.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              className="sticky start-0 flex items-center gap-1.5 px-2 py-1.5 text-start text-[#555] hover:underline"
              onClick={() => setOpen((o) => !o)}
            >
              {/* Right when closed, down when open, as a section's. */}
              {open ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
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

/**
 * For every tier of a batch, a section for each top tier: a header line with
 * the top tier's name, how many tiers it holds, how many files have it where
 * not every file does, and the assistant's mark where it set a row in it.
 * The header's triangle folds and opens the rows. A section with a problem
 * on a row stays open, its triangle off.
 */
const Sections = ({ rows, samples, problemsOf, firstToChoose, sectionsOpen, onSection, row }) => {
  const sections = overviewSections(rows, problemsOf, firstToChoose);
  const first = openAtFirst(sections, (key) => samples[key]?.files.length ?? 0);
  // A section once shown open stays open till the person folds it, so the
  // row just set stays in view (RP25 M8, RP28 M4).
  const shown = useRef(new Set());
  return sections.map((s) => {
    const forced = s.rows.some((r) => problemsOf(r.key).length > 0);
    // A section with a row not chosen opens at first.
    const toChoose = s.rows.some((r) => r.becomes == null);
    const open =
      forced || (sectionsOpen[s.key] ?? (toChoose || first.has(s.key) || shown.current.has(s.key)));
    if (open) shown.current.add(s.key);
    else shown.current.delete(s.key);
    const sample = samples[s.key];
    const some = sample && sample.files.length < sample.total;
    const tiers = t('{n, plural, one {# tier} other {# tiers}}', { n: s.rows.length });
    const files = some
      ? t('{k} of {n, plural, one {# file} other {# files}}', {
          k: sample.files.length,
          n: sample.total,
        })
      : null;
    const marked = s.rows.some((r) => r.by === BY.ASSISTANT);
    const type = s.type ? t('tier type {type}', { type: s.type }) : null;
    const label = [s.label, type, tiers, files, marked ? t('Set by assistant') : null]
      .filter(Boolean)
      .join(', ');
    return (
      <div key={s.key} className="border-b border-[#d6d6d6] last:border-b-0">
        <button
          type="button"
          aria-expanded={open}
          aria-label={label}
          disabled={forced}
          className="sticky start-0 flex w-full items-center gap-2 bg-[#ececec] px-2 py-1 text-start text-[12px] text-[#444] enabled:hover:underline disabled:cursor-default"
          onClick={() => onSection(s.key, !open)}
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
          )}
          <span className="font-semibold text-[#b0271f]">{s.label}</span>
          {type && <span className="text-[#444]">{type}</span>}
          <span className="text-muted-foreground">{tiers}</span>
          {files && (
            <span className="tabular-nums text-muted-foreground" title={listOf(sample.files)}>
              {files}
            </span>
          )}
          {/* The header's label says it: the mark is only seen. */}
          {marked && (
            <span aria-hidden className="inline-flex">
              <SetByAssistant />
            </span>
          )}
        </button>
        {open && s.rows.map(row)}
      </div>
    );
  });
};

/** The line under the table: the tiers one field name joins. */
export const SharedNames = ({ shared }) =>
  shared.map((x) => (
    <p key={`${x.scope}:${x.name}`} className="text-xs text-muted-foreground">
      {t('{tiers} are one field, “{name}”.', { tiers: listOf(x.tiers), name: x.name })}
    </p>
  ));
