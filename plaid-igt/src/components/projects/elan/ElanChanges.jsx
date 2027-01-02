// "Changes on import": what an ELAN import drops or alters, one line for
// each kind (import/elan/changes.js), folded under one line until opened.
// Each line opens to its tiers, counts and files.

import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { listOf, t, tm } from '@ui/lib/i18n.js';
import { CHANGE } from '@/import/elan/changes';
import { fromWordsSentence, notImportedSentence } from './importSentences.js';
import { useHostWords } from './hostWords.js';
import { formatNumber } from '@ui/lib/formatNumber.js';

// One line for each kind, its count first. The kinds of a value not inside
// a unit come with the unit's level (screenState.js useImportChanges).
const LINE = {
  [CHANGE.LEFT_OUT]: (n) =>
    t('{n, plural, one {# value left out} other {# values left out}}', { n }),
  [CHANGE.TEXT_FROM_WORDS]: (n) => fromWordsSentence(n),
  [CHANGE.NO_SENTENCES]: (n) =>
    t('{n, plural, one {# file without sentences} other {# files without sentences}}', { n }),
  [CHANGE.NO_UNIT]: (n, level) => notImportedSentence('noUnit', n, level),
  [CHANGE.OVER]: (n, level) => notImportedSentence('over', n, level),
  [CHANGE.OTHER_SPEAKER]: (n, level) => notImportedSentence('otherSpeaker', n, level),
  [CHANGE.TOO_LONG]: (n) => notImportedSentence('tooLong', n),
  [CHANGE.NOT_A_TYPE]: (n) => notImportedSentence('notAType', n),
  [CHANGE.OVERLAPPING_TIMES]: (n) =>
    t(
      '{n, plural, one {# overlapping sentence time not kept} other {# overlapping sentence times not kept}}',
      { n },
    ),
  [CHANGE.SHARED_TIMES]: (n) =>
    t(
      '{n, plural, one {# sentence without a time of its own} other {# sentences without times of their own}}',
      { n },
    ),
  [CHANGE.WORD_TIMES_REVERSED]: (n) =>
    t(
      '{n, plural, one {# reversed or empty word time not kept} other {# reversed or empty word times not kept}}',
      { n },
    ),
  [CHANGE.WORD_TIMES_UNTIMED]: (n) =>
    t(
      '{n, plural, one {# word time in a sentence without a time not kept} other {# word times in sentences without times not kept}}',
      { n },
    ),
  [CHANGE.WORD_TIMES_OUTSIDE]: (n) =>
    t(
      "{n, plural, one {# word time outside its sentence's time not kept} other {# word times outside their sentences' times not kept}}",
      { n },
    ),
  [CHANGE.WORD_TIMES_OVERLAP]: (n) =>
    t(
      '{n, plural, one {# overlapping word time not kept} other {# overlapping word times not kept}}',
      { n },
    ),
  [CHANGE.WORD_TIMES_NO_WORD]: (n) =>
    t(
      '{n, plural, one {# word time without an imported word not kept} other {# word times without an imported word not kept}}',
      { n },
    ),
  [CHANGE.WORD_TIMES]: (n) =>
    t('{n, plural, one {# word time kept} other {# word times kept}}', { n }),
  [CHANGE.MORPHEME_TIMES]: (n) =>
    t('{n, plural, one {# morpheme time not kept} other {# morpheme times not kept}}', { n }),
  [CHANGE.BAD_TIMES]: (n) =>
    t('{n, plural, one {# invalid time not kept} other {# invalid times not kept}}', { n }),
  [CHANGE.PLACEHOLDER_TIMES]: (n) =>
    t(
      '{n, plural, one {Placeholder times not kept in # file} other {Placeholder times not kept in # files}}',
      { n },
    ),
  [CHANGE.ANNOTATORS]: () => t('Annotator names not kept'),
  [CHANGE.DOCUMENT_JOINED]: (n) =>
    t(
      '{n, plural, one {# value in a document field} other {# values in document fields, one per line}}',
      { n },
    ),
  [CHANGE.NO_RECORDING]: (n) =>
    t('{n, plural, one {# file without its recording} other {# files without their recordings}}', {
      n,
    }),
  [CHANGE.RECORDINGS_NOT_CHOSEN]: (n) =>
    t('{n, plural, one {# recording not added} other {# recordings not added}}', { n }),
  [CHANGE.RECORDING_NOT_USED]: (n) =>
    t('{n, plural, one {# recording not used} other {# recordings not used}}', { n }),
};

/** A kind's line: its words, or a warning with no kind as it is. */
const changeLine = (c) => (c.kind ? LINE[c.kind](c.n ?? 0, c.level) : tm(c.text));

const Triangle = ({ open }) =>
  open ? (
    <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden />
  ) : (
    <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
  );

// A kind's line, which opens to its tiers, counts and files, each named.
const FILES_NAMED = 3;
const filesText = (files) =>
  files.length <= FILES_NAMED + 1
    ? listOf(files)
    : t('{files} and {n} more', {
        files: files.slice(0, FILES_NAMED).join(', '),
        n: files.length - FILES_NAMED,
      });

const Kind = ({ c }) => {
  const [open, setOpen] = useState(false);
  const line = changeLine(c);
  const detail = c.items.filter((x) => x.names.length || x.files.length);
  if (!detail.length)
    return <li className={cn('ps-5', c.note && 'text-muted-foreground')}>{line}</li>;
  return (
    <li className={cn(c.note && 'text-muted-foreground')}>
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1.5 text-start hover:underline"
        onClick={() => setOpen((o) => !o)}
      >
        <Triangle open={open} />
        {line}
      </button>
      {open && (
        // A long file name wraps inside the card.
        <ul className="ms-5 mt-0.5 flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {detail.map((x) => (
            <li key={`${x.names.join('\u0000')}|${x.files.join('\u0000')}`}>
              {[
                x.names.join(', '),
                // Every line that names tiers its count, one tier or several.
                c.n != null && x.n != null && (x.names.length || c.items.length > 1)
                  ? formatNumber(x.n)
                  : null,
                // A few files by name, the rest counted: the card stays short.
                x.files.length ? filesText(x.files) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
};

// The other kinds, under one line that opens to them.
const Folded = ({ changes, open, setOpen }) => {
  const words = useHostWords();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1.5 text-start font-medium hover:underline"
        onClick={() => setOpen((o) => !o)}
      >
        <Triangle open={open} />
        {t(words.changes, { n: changes.length })}
      </button>
      {open && (
        <ul className="mt-1 flex flex-col gap-1">
          {changes.map((c) => (
            <Kind key={c.kind ? `${c.kind}:${c.level ?? ''}` : JSON.stringify(c.text)} c={c} />
          ))}
        </ul>
      )}
    </div>
  );
};

// Said outside the fold: a file without sentences imports as an empty
// document, nothing a person expects.
const OUTSIDE = new Set([CHANGE.NO_SENTENCES]);

/**
 * @param changes  changesOf's entries, one for each kind
 */
export const ChangesOnImport = ({ changes, className = '' }) => {
  const [open, setOpen] = useState(false);
  if (!changes.length) return null;
  const outside = changes.filter((c) => OUTSIDE.has(c.kind));
  const folded = changes.filter((c) => !OUTSIDE.has(c.kind));
  return (
    <div className={cn('flex flex-col gap-1 text-sm', className)}>
      {outside.length > 0 && (
        <ul className="flex flex-col gap-1">
          {outside.map((c) => (
            <Kind key={c.kind} c={c} />
          ))}
        </ul>
      )}
      {folded.length > 0 && <Folded changes={folded} open={open} setOpen={setOpen} />}
    </div>
  );
};
