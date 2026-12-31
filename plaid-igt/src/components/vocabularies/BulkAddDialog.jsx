// Bulk add: paste or upload a table of entries, say what its columns hold, and
// review how it merges with what the vocabulary already has before committing.
//
// Three steps, because the realistic import is a few thousand rows from a
// dictionary kept in another tool against a vocabulary already built from
// texts. Nobody can eyeball that, so the merge has to be planned, summarized,
// and reviewable (see import/vocabBulk.js for the merge rules) before a single
// write goes out.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload,
  FileText,
  X,
  ArrowLeft,
  Download,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { Textarea } from '@ui/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@ui/components/ui/dialog';
import { cn } from '@ui/lib/utils';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { readVocabulary } from '@/domain/vocabCache';
import { statusOf } from '@ui/lib/errors.js';
import { followIds, settledId } from '@ui/domain/pendingIds.js';
import { notifySuccess, notifyError, humanizeError } from '@/utils/feedback';
import { humanizeFieldName } from '@/domain/vocabFields';
import { fieldDisplayName, fieldDisplayDescription } from '@/domain/vocabFieldLabels';
import { saveBlob, sanitizeFilename } from '@ui/lib/download.js';
import { NotUtf8FileError, readTextFile } from '@ui/lib/textFile.js';
import {
  FORM,
  IGNORE,
  EXAMPLE,
  EXAMPLE_TRANSLATION,
  DEFAULT_STRATEGIES,
  OVERRIDE_VALUES,
  TARGETED_POLICY,
  targetedAnswer,
  parseTable,
  delimiterName,
  bodyStart,
  columnsAt,
  countRejected,
  rejectedFields,
  serializeImportReport,
  SPREADSHEET_FILE,
  withColumn,
} from '@/import/vocabBulk';
import {
  BULK_ADD_GROUP,
  bulkAddDefaults,
  bulkAddFieldNames,
  bulkAddLabel,
  bulkAddMessage,
  bulkAddParts,
  planVocabAddition,
  sameTargets,
  tableEntries,
} from '@/import/vocabBulkWrite';
import { ingestLimitsFor, ingestStructure } from '@/import/ingest';
import { msg, t, tx, tc, tm } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { holdReload } from '@ui/lib/holdReload.js';
import { formatNumber as n } from '@ui/lib/formatNumber.js';

// What a plan writes, as the server gets it: pending ids named by the ids the
// server gave them. Two plans that write the same are the same import.
const planWrites = (plan) => {
  const [vocab] = plan.project.vocabs;
  return JSON.stringify({
    creates: vocab.items.map((c) => ({ form: c.form, metadata: followIds(c.metadata ?? {}) })),
    updates: vocab.setItemMetadata.map((u) => ({
      id: settledId(u.id),
      patch: followIds(u.metadata),
    })),
  });
};

// Import found the vocabulary changed since the review.
class ChangedSinceReview extends Error {
  constructor() {
    super('The vocabulary changed since this review.');
  }
}

// Import found the vocabulary's fields or tagsets other than the ones this
// review read with (someone changed them, or a change to them on this screen
// is not saved yet). Refused, not merged: the person opens it again.
class FieldsChanged extends Error {
  constructor() {
    super(
      t(
        "This vocabulary's fields changed since this page read them, or a change to them is not saved yet. Open the vocabulary again, then add the table.",
      ),
    );
  }
}

// A stable "no field is governed", so the default does not remake the
// normalizer (and with it every entry and the whole plan) on each render.
const NO_TAGSETS = () => null;

// The three steps a person walks. `running` is an outcome, not a step, so it
// carries its own title and no counter.
const STEPS = {
  source: { title: msg('Bulk Add entries'), n: 1 },
  columns: { title: msg('Map columns'), n: 2 },
  review: { title: msg('Review changes'), n: 3 },
};
const WIZARD_STEPS = Object.keys(STEPS).length;

const PAGE_ROWS = 50;
// Entries sharing a form, beyond which the list just says how many more.
const MAX_MATCHES = 4;
const SAMPLE_VALUES = 3;

// How each outcome reads in the row list. A replace is called out separately
// from a fill: one adds to an entry, the other overwrites what somebody put
// there by hand, and the warning colour says which. Whether the entry being changed is
// stored or one this import is about to insert makes no difference here, and
// saying it differently for the two only invites the question why.
const actionLabel = (d) => {
  if (d.action === 'create') return t('will be added');
  if (d.action === 'update') {
    return d.kind === 'conflict' ? t('will be replaced') : t('will be expanded');
  }
  return t('skipped');
};
const actionTone = (d) => {
  if (d.action === 'skip') return 'text-muted-foreground';
  if (d.action === 'update' && d.kind === 'conflict') return 'text-warning-foreground';
  return 'text-success-foreground';
};

// Short labels for the per-row choice, said when shown. The bucket dropdowns
// say the same thing at length, since there the subject is a whole pile of
// rows. "Expand" here adds to an entry, a word of its own in another
// language (tc).
const ROW_CHOICES = {
  fill: () => tc('entry', 'Expand'),
  skip: () => t('Skip'),
  new: () => t('Add'),
  overwrite: () => t('Replace existing'),
};
// The same, numbered after one of the entries that share the form.
const NUMBERED_CHOICES = {
  fill: msg('Expand {n}'),
  skip: msg('Skip {n}'),
  new: msg('Add {n}'),
  overwrite: msg('Replace existing {n}'),
};

// How the source step names the separator it found.
const delimiterShown = (d) => {
  const name = delimiterName(d);
  if (name === 'tab-separated') return t('tab-separated');
  if (name === 'semicolon-separated') return t('semicolon-separated');
  return t('comma-separated');
};

/**
 * The answers offered on one row. When several entries share the form there is
 * no single "the entry", so the targeting policy splits into one numbered
 * option per entry, matching the numbers on the comparison below it.
 */
const rowChoices = (d, answer) => {
  const base = OVERRIDE_VALUES[d.kind] ?? [];
  const targeted = TARGETED_POLICY[d.kind];
  // Counted over what can actually take the row, not over every match shown:
  // a row with one candidate it does not contradict has nothing to choose
  // between, and a numbered option there would only restate the default.
  const targetable = d.matches.filter((m) => m.canTarget !== false).length;
  if (!targeted || targetable < 2) {
    return base.map((v) => ({ value: v, label: ROW_CHOICES[v]() }));
  }
  // The unnumbered answer stays where it is what the row gets: always for a
  // row that expands an entry, whose default names none, and where "Set all"
  // gave it. The box has to be able to show the answer in force.
  const out = base
    .filter((v) => v !== targeted || d.kind === 'enrich' || v === answer)
    .map((v) => ({ value: v, label: ROW_CHOICES[v]() }));
  // Only the entries the comparison shows can be picked: a number past the
  // table would name an entry the reviewer has not seen.
  d.matches.slice(0, MAX_MATCHES).forEach((m, i) => {
    if (m.canTarget === false) return;
    out.push({
      value: targetedAnswer(targeted, i),
      label: t(NUMBERED_CHOICES[targeted], { n: i + 1 }),
    });
  });
  return out;
};

// Views over the plan. "Needs a decision" is first and is the default whenever
// it has anything in it: those are the rows the tool cannot judge on its own,
// and they are precisely what a person is here to look at.
const FILTERS = {
  decide: {
    label: msg('Needs a decision'),
    match: (d) => d.kind === 'conflict' || d.kind === 'ambiguous',
  },
  changes: { label: msg('Will change something'), match: (d) => d.action !== 'skip' },
  all: { label: msg('Every row'), match: () => true },
  new: { label: msg('New entries'), match: (d) => d.kind === 'new' },
  enrich: { label: msg('Expand an entry'), match: (d) => d.kind === 'enrich' },
  conflict: { label: msg('Disagree with an entry'), match: (d) => d.kind === 'conflict' },
  ambiguous: { label: msg('Could belong to several'), match: (d) => d.kind === 'ambiguous' },
  identical: { label: msg('Already present'), match: (d) => d.kind === 'identical' },
  blank: { label: msg('No form'), match: (d) => d.kind === 'blank' },
};

// The summary, in order. Counts only: every control lives with the rows it acts
// on, in the list above, so nothing is offered in two places.
const SUMMARY = [
  { kind: 'new', tone: 'good', label: msg('new entries will be added') },
  { kind: 'enrich', tone: 'good', label: msg('rows expand existing entries') },
  {
    kind: 'conflict',
    tone: 'warn',
    label: msg('rows disagree with an entry that has the same form'),
  },
  {
    kind: 'ambiguous',
    tone: 'warn',
    label: msg('rows could belong to more than one entry sharing that form'),
  },
  {
    kind: 'identical',
    tone: 'muted',
    label: msg('rows are already in the vocabulary, so nothing to do'),
  },
  { kind: 'blank', tone: 'muted', label: msg('rows have no form, so they are skipped') },
];

const selectClass =
  'h-8 rounded-md border border-input bg-background px-2 text-sm disabled:cursor-not-allowed disabled:opacity-60';

// Whether two values are the same as far as the merge is concerned. Mirrors the
// planner's comparison so the highlighting agrees with the decision.
const sameValue = (a, b) =>
  String(a ?? '')
    .trim()
    .normalize('NFC') ===
  String(b ?? '')
    .trim()
    .normalize('NFC');

// One entry's value for one field, tinted by how it relates to the other side:
// the warning colour where the two disagree, green where this side alone supplies it.
const ValueCell = ({ value, clash, add }) => (
  <td className="break-words px-1 align-top">
    <span
      className={cn(
        clash && 'font-semibold text-warning-foreground',
        add && 'font-semibold text-success-foreground',
      )}
    >
      {value || ''}
    </span>
  </td>
);

// The example a row brings, or the one an entry already has of the same text,
// with its translation under it. Green where the row adds it.
const ExampleCell = ({ example, add }) => (
  <td className="break-words px-1 align-top">
    {example && (
      <span dir="auto" className={cn(add && 'font-semibold text-success-foreground')}>
        {example.text}
      </span>
    )}
    {example?.translation && (
      <span dir="auto" className="block italic text-muted-foreground">
        ‘{example.translation}’
      </span>
    )}
  </td>
);

// One decision, laid out so the judgement is possible: what the file says, what
// is already in the vocabulary that it collided with, and the choice. The two
// sides share a column per field so they can be read down rather than
// re-scanned across. Showing the matched entries at all is the whole point.
// "differs on gloss" is not something you can act on without seeing the entry
// it differs from.
const DecisionRow = ({ d, columns, withExamples, override, fallback, onChoose }) => {
  const has = (values, f) => String(values?.[f] ?? '').trim() !== '';
  // A field the file supplies that no matched entry has: new information.
  const added = new Set(
    columns.filter((f) => has(d.values, f) && d.matches.every((m) => !has(m.values, f))),
  );
  const clashWith = (m) =>
    new Set(
      columns.filter(
        (f) => has(m.values, f) && has(d.values, f) && !sameValue(m.values[f], d.values[f]),
      ),
    );
  // Against the row, every disagreement across the matches it was weighed on.
  const rowClash = new Set(d.matches.flatMap((m) => [...clashWith(m)]));
  const shownMatches = d.matches.slice(0, MAX_MATCHES);
  const addsExample = d.changes.some((c) => c.field === EXAMPLE);

  return (
    <div className="border-b px-2 py-2 last:border-b-0">
      <div className="flex items-start gap-2">
        <span className="w-8 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {d.line}
        </span>
        <div className="min-w-0 flex-1 text-xs">
          <span className="font-medium">{d.form || <em>{t('(no form)')}</em>}</span>{' '}
          <span className={actionTone(d)}>{actionLabel(d)}</span>
          <span className="text-muted-foreground"> ({tm(d.detail)})</span>
        </div>
        <div className="w-40 shrink-0">
          {OVERRIDE_VALUES[d.kind] && (
            <select
              className={cn(
                selectClass,
                'h-7 w-full text-xs',
                override && 'border-foreground/40 font-medium',
              )}
              value={override ?? fallback}
              onChange={(e) => onChoose(e.target.value)}
            >
              {rowChoices(d, override ?? fallback).map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {(columns.length > 0 || withExamples) && (
        <table className="mt-1 w-full table-fixed rounded-md bg-muted/40 text-xs">
          <thead>
            <tr>
              <th className="w-28" />
              {columns.map((f) => (
                <th key={f} className="px-1 pt-1 text-left font-normal text-muted-foreground">
                  {fieldDisplayName(f)}
                </th>
              ))}
              {withExamples && (
                <th className="px-1 pt-1 text-left font-normal text-muted-foreground">
                  {t('Example')}
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="px-2 py-0.5 align-top text-muted-foreground">{t('This row')}</td>
              {columns.map((f) => (
                <ValueCell key={f} value={d.values[f]} clash={rowClash.has(f)} add={added.has(f)} />
              ))}
              {withExamples && <ExampleCell example={d.example} add={addsExample} />}
            </tr>
            {shownMatches.map((m, i) => {
              const clash = clashWith(m);
              return (
                <tr key={i}>
                  <td
                    className={cn(
                      'px-2 py-0.5 align-top text-muted-foreground',
                      m.target && 'font-medium text-foreground',
                    )}
                  >
                    {d.matches.length > 1 && `${i + 1}. `}
                    {m.pending ? t('Earlier in file') : t('Already here')}
                    {/* Every sense of an entry answers to the same form, and
                        the number is what tells them apart. */}
                    {m.number ? <span className="ml-1 tabular-nums">{m.number}</span> : null}
                    {/* The form only earns space when it isn't the row's own,
                        which happens under case-insensitive matching. */}
                    {m.form !== d.form && <div className="text-foreground">{m.form}</div>}
                  </td>
                  {columns.map((f) => (
                    <ValueCell key={f} value={m.values[f]} clash={clash.has(f)} />
                  ))}
                  {withExamples && <ExampleCell example={m.example} />}
                </tr>
              );
            })}
            {d.matches.length > shownMatches.length && (
              <tr>
                <td
                  className="px-2 py-0.5 text-muted-foreground"
                  colSpan={columns.length + 1 + (withExamples ? 1 : 0)}
                >
                  {t('and {n} more with this form', {
                    n: d.matches.length - shownMatches.length,
                  })}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
};
// "Gloss (optional): The short meaning ...", the term a whole message.
const LegendEntry = ({ term, children }) => (
  <div>
    <dt className="inline font-medium">{term}</dt>{' '}
    <dd className="inline text-muted-foreground">{children}</dd>
  </div>
);

const TEXT_INPUT_TYPES = new Set(['text', 'number', 'search', '']);
const isTextField = (el) =>
  el?.tagName === 'TEXTAREA' ||
  (el?.tagName === 'INPUT' && TEXT_INPUT_TYPES.has(el.getAttribute('type') ?? ''));

// A row's first few non-blank cells, as the columns step names a row it leaves out.
const cellsPreview = (row) =>
  (row?.cells ?? [])
    .filter((c) => String(c).trim() !== '')
    .slice(0, 4)
    .join(' · ');

export const BulkAddDialog = ({
  open,
  onOpenChange,
  vocabularyId,
  vocabularyName,
  // The vocabulary's record as the screen read it (its home project, config
  // and time modified), which the plan's snapshot holds with the entries.
  vocabulary = null,
  fields,
  // field name -> the tagset governing it, or null. A value a closed tagset
  // refuses is left out of the row, the way an unknown morph type is.
  tagsetFor = NO_TAGSETS,
  existingItems,
  client,
  // `send(label, write, { plan, recheck, kind, ref })` runs the import's writes
  // in their turn behind the entry saves, planned once (see useVocabEntries'
  // sendPlanned).
  send,
  onImported,
}) => {
  // An Entry field holds a reference to another entry, which no spreadsheet
  // column can supply, so those are not offered as columns.
  const fieldNames = useMemo(() => bulkAddFieldNames(fields), [fields]);
  // The fields and their tagsets as this screen holds them, which may be
  // ahead of the vocabulary's record (an edit not yet read back).
  const targets = useMemo(
    () => ({
      fields,
      tagsets: Object.fromEntries(fields.map((f) => [f.name, tagsetFor(f.name)])),
    }),
    [fields, tagsetFor],
  );
  const fileInputRef = useRef(null);

  const [step, setStep] = useState('source');
  const [pasted, setPasted] = useState('');
  const [file, setFile] = useState(null); // { name, text }
  // Rows above the table (a title, a second header line), left out.
  const [skip, setSkip] = useState(0);
  const [hasHeader, setHasHeader] = useState(false);
  // A second header line under the header (machine keys) is found when the
  // columns are read, and left out unless the user keeps it.
  const [subHeaderFound, setSubHeaderFound] = useState(false);
  const [subHeader, setSubHeader] = useState(false);
  const [mapping, setMapping] = useState([]);
  // field -> the value every row gets for it.
  const [constants, setConstants] = useState({});
  const [caseInsensitive, setCaseInsensitive] = useState(false);
  const [strategies, setStrategies] = useState(DEFAULT_STRATEGIES);
  // One row's own answer, keyed by source line, overriding its bucket's.
  const [overrides, setOverrides] = useState({});
  // null until the user picks a view, so the default can follow the plan.
  const [filterChoice, setFilterChoice] = useState(null);
  const [page, setPage] = useState(0);
  const [progress, setProgress] = useState(null); // { done, total, phase }
  const [failure, setFailure] = useState(null); // { message }
  // The new-version dialog waits while the entries go in (a failed run stays
  // on the running step to say why, and holds nothing).
  const inFlight = step === 'running' && !failure;
  useEffect(() => (inFlight ? holdReload() : undefined), [inFlight]);
  // Set when Import found the entries changed since the review, which then
  // shows the plan made against them.
  const [replanned, setReplanned] = useState(false);

  const raw = file ? file.text : pasted;
  const fileName = file?.name;
  const { delimiter, rows } = useMemo(() => parseTable(raw, fileName), [raw, fileName]);

  // Re-guess the shape whenever the source text changes. The user's manual
  // edits to the mapping live on until then.
  useEffect(() => {
    const guess = bulkAddDefaults(rows, fieldNames);
    setSkip(guess.skip);
    setHasHeader(guess.hasHeader);
    setSubHeaderFound(guess.subHeader);
    setSubHeader(guess.subHeader);
    setMapping(guess.mapping);
  }, [raw, rows, fieldNames]);

  // An answer is kept by its row's line, so it goes with the rows it was given
  // for: another text, or another column of forms, has other rows there.
  const formColumn = mapping.indexOf(FORM);
  useEffect(() => setOverrides({}), [raw, formColumn]);

  // The start row is numbered as the spreadsheet and the review number it,
  // blank lines included (parseDelimited's `line`).
  const lineOf = (i) => rows[i]?.line ?? 1;
  const lastLine = rows.length ? rows[rows.length - 1].line : 1;
  // What is typed in the start-row box, applied on Enter or when it loses
  // focus. Applied on every keystroke, "12" went through row 1 on the way.
  const [startDraft, setStartDraft] = useState('1');
  const [startError, setStartError] = useState(null);
  // Set by Escape, so the blur that follows puts the row back.
  const startCancelled = useRef(false);
  useEffect(() => setStartDraft(String(rows[skip]?.line ?? 1)), [rows, skip]);

  const readColumns = (at) => {
    setHasHeader(at.hasHeader);
    setSubHeaderFound(at.subHeader);
    setSubHeader(at.subHeader);
    setMapping(at.mapping);
  };

  // Another first row is another header, so the columns are read again, by
  // the bar for a first row since the user picked it.
  const startAt = (index) => {
    setSkip(index);
    setStartDraft(String(lineOf(index)));
    readColumns(columnsAt(rows, index, fieldNames, humanizeFieldName, { picked: true }));
  };

  const applyStart = () => {
    const typed = startDraft.trim();
    const keep = () => setStartDraft(String(lineOf(skip)));
    if (startCancelled.current) {
      startCancelled.current = false;
      setStartError(null);
      return keep();
    }
    if (!/^\d+$/.test(typed)) return keep();
    const line = Number(typed);
    if (line > lastLine) {
      setStartError(t('The last row is row {n}.', { n: n(lastLine) }));
      return keep();
    }
    setStartError(null);
    // A blank line starts the table at the next row that has something.
    const index = Math.max(
      0,
      rows.findIndex((r) => r.line >= line),
    );
    if (index !== skip) startAt(index);
    else keep();
  };

  const entries = useMemo(
    () => tableEntries(rows, { skip, hasHeader, subHeader, mapping, constants }, targets),
    [rows, mapping, skip, hasHeader, subHeader, constants, targets],
  );
  // What the import writes, and the review of it row by row: one answer, so
  // what is shown is what is sent.
  const plan = useMemo(
    () =>
      planVocabAddition(
        { rows, entries },
        { caseInsensitive, strategies, overrides },
        {
          ...targets,
          vocabulary: { ...(vocabulary || {}), id: vocabularyId, items: existingItems },
        },
      ),
    [
      rows,
      entries,
      caseInsensitive,
      strategies,
      overrides,
      targets,
      vocabulary,
      vocabularyId,
      existingItems,
    ],
  );
  const overrideCount = Object.keys(overrides).length;
  // Open on the rows that need a person. When there are none, the useful first
  // view is what the import will actually do.
  const needsDecision = plan.review.decisions.filter(FILTERS.decide.match).length;
  const filter = filterChoice ?? (needsDecision ? 'decide' : 'changes');
  const setFilter = (key) => {
    setFilterChoice(key);
    setPage(0);
  };

  // A value is refused as a row is read (by the row's own morph type) or as
  // the plan lands it (by the morph type of the entry it lands on).
  const rejectedRows = useMemo(
    () => countRejected([...entries, ...plan.review.decisions]),
    [entries, plan],
  );
  const rejectedIn = useMemo(
    () =>
      rejectedFields([...entries, ...plan.review.decisions])
        .map(fieldDisplayName)
        .join(', '),
    [entries, plan],
  );
  const formColumns = mapping.filter((m) => m === FORM).length;
  const ignoredColumns = mapping.filter((m) => m === IGNORE).length;
  const columnCount = mapping.length;
  const totalWrites = plan.results.created + plan.results.updated;

  const reset = () => {
    setStep('source');
    setPasted('');
    setFile(null);
    setCaseInsensitive(false);
    setConstants({});
    setStrategies(DEFAULT_STRATEGIES);
    setOverrides({});
    setFilterChoice(null);
    setPage(0);
    setProgress(null);
    setFailure(null);
    setReplanned(false);
    setStartError(null);
  };

  const close = () => {
    onOpenChange(false);
    reset();
  };

  const handleFile = async (picked) => {
    if (!picked) return;
    // A spreadsheet's own file is not text. The picker leaves these out, a drop does not.
    if (SPREADSHEET_FILE.test(picked.name || '')) {
      notifyError(
        t('{name} is a spreadsheet file. Save it as CSV or TSV and import it again.', {
          name: picked.name,
        }),
        t('Failed to read the file'),
      );
      return;
    }
    try {
      setFile({ name: picked.name, text: await readTextFile(picked) });
      setPasted('');
    } catch (err) {
      console.error('Could not read the file:', err);
      notifyError(
        err instanceof NotUtf8FileError ? tm(err) : t('That file could not be read.'),
        t('Failed to read the file'),
      );
    }
  };

  const setColumn = (index, target) => setMapping((prev) => withColumn(prev, index, target));

  const downloadReport = () => {
    saveBlob(
      new Blob([serializeImportReport(plan.review.decisions, tm)], {
        type: 'text/tab-separated-values;charset=utf-8',
      }),
      `${sanitizeFilename(vocabularyName || 'vocabulary')}-import-plan.tsv`,
    );
  };

  // ---- commit ------------------------------------------------------------
  // The plan is sent whole, one transaction: what it writes all lands or
  // none of it does. In its turn behind the entry saves, the vocabulary is
  // read again and planned again. When that plan would write something other
  // than the one reviewed, nothing is sent and the review shows the new one.
  // Otherwise the new plan is sent, carrying the time of that read, and core
  // refuses it whole (409) if the vocabulary changed after it: the review is
  // shown again then too. A resend after a lost answer is the same request
  // under the same key.
  const runImport = async () => {
    setStep('running');
    setFailure(null);
    setReplanned(false);
    const total = plan.results.created + plan.results.updated;
    setProgress({ done: 0, total, phase: plan.results.created ? 'adding' : 'updating' });
    let done = null;
    const operation = { label: bulkAddLabel(vocabularyName), ...BULK_ADD_GROUP };
    // The import's request size, as core publishes it (the client caches it).
    const requestLimits = ingestLimitsFor(await client.server?.limits?.().catch(() => null));
    // One request, or none: a plan past it is refused before it is queued.
    try {
      bulkAddParts(plan, requestLimits);
    } catch (error) {
      setFailure({ message: humanizeError(error, t('The server rejected the import.')) });
      return;
    }
    const { landed, error } = await send(
      operation.label,
      async (setMessage, planned) => {
        await ingestStructure(client, planned, {
          operation,
          parts: bulkAddParts(planned, requestLimits),
        });
        done = planned.results;
        setProgress({ done: total, total, phase: 'updating' });
        setMessage(bulkAddMessage(done.created, done.updated));
      },
      {
        // The plan sent is made from the vocabulary as read now, its fields
        // and tagsets included, and only when those are the ones this review
        // read with.
        plan: async () => {
          const fresh = await readVocabulary(client, vocabularyId);
          const read = { ...(vocabulary || {}), ...fresh, id: vocabularyId };
          if (!sameTargets(targets, read, entries)) throw new FieldsChanged();
          const now = planVocabAddition(
            { rows, entries },
            { caseInsensitive, strategies, overrides },
            { vocabulary: read },
          );
          if (planWrites(now) !== planWrites(plan)) throw new ChangedSinceReview();
          bulkAddParts(now, requestLimits);
          return now;
        },
        ...BULK_ADD_GROUP,
      },
    );
    if (landed) {
      const { created, updated } = done ?? plan.results;
      await onImported();
      notifySuccess(
        created && updated
          ? t('Added {n, plural, one {# entry} other {# entries}}, filled in {updated, number}', {
              n: created,
              updated,
            })
          : created
            ? t('Added {n, plural, one {# entry} other {# entries}}', { n: created })
            : updated
              ? t('filled in {updated, number}', { updated })
              : t('Nothing to change'),
        t('Bulk Add complete'),
      );
      close();
      return;
    }
    if (error instanceof ChangedSinceReview || statusOf(error) === 409) {
      setReplanned(true);
      setStep('review');
      return;
    }
    console.error('Bulk add failed:', error);
    // One import: a failure wrote nothing.
    setFailure({ message: humanizeError(error, t('The server rejected the import.')) });
  };

  // ---- steps -------------------------------------------------------------

  const renderSource = () => (
    <div className="flex flex-col gap-3">
      {file ? (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm">{file.name}</span>
          <span className="text-xs text-muted-foreground">
            {t('{n, plural, one {# row} other {# rows}} · {separator}', {
              n: rows.length,
              separator: delimiterShown(delimiter),
            })}
          </span>
          <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setFile(null)}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ) : (
        <div
          className="flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border-2 border-dashed p-6 text-center hover:bg-muted/50"
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFile(e.dataTransfer.files?.[0]);
          }}
        >
          <Upload className="h-6 w-6 text-muted-foreground" />
          <p className="text-sm font-medium">
            {t('Drop a .tsv or .csv file here, or click to choose')}
          </p>
          <p className="text-xs text-muted-foreground">
            {t('Anything a spreadsheet exports: tab-, comma-, or semicolon-separated.')}
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".tsv,.csv,.txt,text/plain,text/csv,text/tab-separated-values"
            className="hidden"
            onChange={(e) => {
              handleFile(e.target.files?.[0]);
              // The same file can be picked again, once it is mended.
              e.target.value = '';
            }}
          />
        </div>
      )}

      {!file && (
        <>
          <div className="flex items-center gap-2">
            <span className="h-px flex-1 bg-border" />
            <span className="text-xs text-muted-foreground">{t('or paste')}</span>
            <span className="h-px flex-1 bg-border" />
          </div>
          <Textarea
            compose
            // Tab-separated columns. A format, so it reads one way: an Arabic
            // form in the first column would otherwise flip the line and put
            // the columns in visually reversed order.
            dir="ltr"
            rows={8}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder={`form\t${fieldNames.join('\t')}`} // i18n-ignore: a sample header, the stored field names
            spellCheck={false}
            className="font-mono text-xs"
          />
          <p className="text-xs text-muted-foreground">
            {t(
              'One entry per line, columns separated by tabs, commas or semicolons. The first row may be a header naming the columns, which you confirm next.',
            )}
            {rows.length > 0 && (
              <>
                {' '}
                <span className="text-foreground">
                  {t('{n, plural, one {# row} other {# rows}} read.', { n: rows.length })}
                </span>
              </>
            )}
          </p>
        </>
      )}
    </div>
  );

  const renderColumns = () => {
    const top = bodyStart({ skip, hasHeader, subHeader });
    const sampleRows = rows.slice(top, top + SAMPLE_VALUES);
    const usedFields = mapping.filter((m) => m !== FORM && m !== IGNORE);
    // A field no column supplies can still be given one value for every row.
    const unmapped = fieldNames.filter((f) => !usedFields.includes(f));
    const constantFields = Object.keys(constants).filter((f) => unmapped.includes(f));
    const addable = unmapped.filter((f) => !(f in constants));
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            {t('The table starts at row')}
            <Input
              type="number"
              min={1}
              max={lastLine}
              value={startDraft}
              onChange={(e) => {
                setStartDraft(e.target.value);
                setStartError(null);
              }}
              onBlur={applyStart}
              onKeyDown={(e) => {
                if (isEnter(e)) e.currentTarget.blur();
                if (e.key === 'Escape') {
                  startCancelled.current = true;
                  e.currentTarget.blur();
                }
              }}
              className="h-7 w-20"
            />
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={hasHeader}
              onChange={(e) =>
                readColumns(
                  columnsAt(rows, skip, fieldNames, humanizeFieldName, {
                    header: e.target.checked,
                  }),
                )
              }
            />
            {t("That row names the columns (don't import it)")}
          </label>
        </div>
        {startError && (
          <p className="flex items-start gap-1.5 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {startError}
          </p>
        )}
        {skip > 0 && (
          <p className="text-xs text-muted-foreground">
            {tx(
              '{n, plural, one {# row above it is} other {# rows above it are}} left out: <mono>{cells}</mono>',
              {
                n: skip,
                cells: `${rows
                  .slice(0, Math.min(skip, 2))
                  .map(cellsPreview)
                  .join(' / ')}${skip > 2 ? ' / …' : ''}`,
                mono: (c) => (
                  <span dir="auto" className="font-mono">
                    {c}
                  </span>
                ),
              },
            )}
          </p>
        )}
        {hasHeader && subHeaderFound && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={subHeader}
              onChange={(e) => setSubHeader(e.target.checked)}
            />
            <span>
              {tx("The row under it names them too (don't import it): <mono>{cells}</mono>", {
                cells: cellsPreview(rows[skip + 1]),
                mono: (c) => (
                  <span dir="auto" className="font-mono text-xs">
                    {c}
                  </span>
                ),
              })}
            </span>
          </label>
        )}

        <div className="max-h-64 overflow-y-auto rounded-md border">
          <table className="w-full text-sm">
            {/* Sticky goes on the cells, not the row: a translucent thead lets
                the first data row show through it as the table scrolls. */}
            <thead className="text-xs text-muted-foreground">
              <tr>
                {[t('Column'), t('First values'), t('Import as')].map((h) => (
                  <th
                    key={h}
                    className="sticky top-0 z-10 border-b bg-background px-2 py-1.5 text-left font-medium"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {mapping.map((target, i) => (
                <tr key={i} className="border-t align-top">
                  <td className="px-2 py-1.5">
                    <span className="text-xs text-muted-foreground">{i + 1}.</span>{' '}
                    {hasHeader ? (
                      <span className="font-medium">{rows[skip]?.cells?.[i] || t('(blank)')}</span>
                    ) : (
                      <span className="text-muted-foreground">{t('(no header)')}</span>
                    )}
                  </td>
                  <td className="px-2 py-1.5 text-xs text-muted-foreground">
                    {sampleRows
                      .map((r) => r.cells[i])
                      .filter((c) => String(c ?? '').trim() !== '')
                      .join(' · ') || <span className="italic">{t('empty')}</span>}
                  </td>
                  <td className="px-2 py-1.5">
                    <select
                      className={selectClass}
                      value={target}
                      onChange={(e) => setColumn(i, e.target.value)}
                    >
                      <option value={FORM}>{t('Form (required)')}</option>
                      {fieldNames.map((f) => (
                        <option key={f} value={f} disabled={target !== f && usedFields.includes(f)}>
                          {fieldDisplayName(f)}
                        </option>
                      ))}
                      {[
                        [EXAMPLE, t('Example')],
                        [EXAMPLE_TRANSLATION, t('Example translation')],
                      ].map(([value, label]) => (
                        <option
                          key={value}
                          value={value}
                          disabled={target !== value && usedFields.includes(value)}
                        >
                          {label}
                        </option>
                      ))}
                      <option value={IGNORE}>{t("Don't import")}</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {formColumns !== 1 && (
          <p className="flex items-start gap-1.5 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {formColumns === 0
              ? t('Pick the column holding the entry form before going on.')
              : t('Only one column can be the form.')}
          </p>
        )}

        {(constantFields.length > 0 || addable.length > 0) && (
          <div className="flex flex-col gap-1.5">
            <p className="text-sm">{t('The same value on every row')}</p>
            {constantFields.map((f) => (
              <div key={f} className="flex items-center gap-2">
                <span className="w-40 shrink-0 truncate text-sm">{fieldDisplayName(f)}</span>
                <Input
                  dir="auto"
                  value={constants[f]}
                  onChange={(e) => setConstants((prev) => ({ ...prev, [f]: e.target.value }))}
                  className="h-7 flex-1"
                  aria-label={t('{field} on every row', { field: fieldDisplayName(f) })}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  title={t('Remove')}
                  onClick={() =>
                    setConstants((prev) => {
                      const next = { ...prev };
                      delete next[f];
                      return next;
                    })
                  }
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
            {addable.length > 0 && (
              <select
                className={cn(selectClass, 'w-fit')}
                value=""
                onChange={(e) => {
                  const f = e.target.value;
                  if (f) setConstants((prev) => ({ ...prev, [f]: '' }));
                }}
              >
                <option value="">{t('Add a field…')}</option>
                {addable.map((f) => (
                  <option key={f} value={f}>
                    {fieldDisplayName(f)}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={caseInsensitive}
            onChange={(e) => setCaseInsensitive(e.target.checked)}
          />
          {t('Match forms ignoring capitalization')}
        </label>

        <div className="rounded-md border bg-muted/30 p-3">
          <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t('Legend')}
          </p>
          <dl className="flex flex-col gap-1.5 text-xs">
            <LegendEntry term={t('Form (required):')}>
              {t(
                'The entry as it appears in the text. A form may repeat: each homonym is its own entry.',
              )}
            </LegendEntry>
            {fieldNames.map((f) => (
              <LegendEntry key={f} term={t('{field} (optional):', { field: fieldDisplayName(f) })}>
                {fieldDisplayDescription(f)}
              </LegendEntry>
            ))}
            <LegendEntry term={t('{field} (optional):', { field: t('Example') })}>
              {t('A sentence showing the entry in use, added to its examples as text.')}
            </LegendEntry>
            <LegendEntry term={t('{field} (optional):', { field: t('Example translation') })}>
              {t(
                'The translation of the example in the same row. Left out of a row with no example.',
              )}
            </LegendEntry>
            {/* A field no column supplies may be the one a left-out column
                holds, so the way to keep it is to pick that field, and adding
                a field is said only when every field has its column. */}
            {ignoredColumns > 0 && (
              <LegendEntry term={t("Don't import (left out):")}>
                {unmapped.length > 0
                  ? t('To keep one of these, choose its field above.')
                  : t(
                      'To keep one of these, add a field to this vocabulary in its Settings first.',
                    )}
              </LegendEntry>
            )}
          </dl>
        </div>
      </div>
    );
  };

  const renderReview = () => {
    const rows = plan.review.decisions.filter(FILTERS[filter].match);
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_ROWS));
    const at = Math.min(page, pages - 1);
    const visible = rows.slice(at * PAGE_ROWS, (at + 1) * PAGE_ROWS);
    // Columns are shared by every row on screen, so the same field sits in the
    // same place all the way down. Fields nobody on screen uses are left out.
    const has = (values, f) => String(values?.[f] ?? '').trim() !== '';
    const columns = fieldNames.filter((f) =>
      visible.some((d) => has(d.values, f) || d.matches.some((m) => has(m.values, f))),
    );
    const withExamples = visible.some((d) => d.example);
    // One answer for everything the filter has selected. Offered only where it
    // means the same thing for every row: the answers common to the classes on
    // screen, which for a mixed view is their overlap and for new or already
    // present rows is nothing at all.
    const kinds = [...new Set(rows.map((d) => d.kind))];
    const bulk = kinds.length
      ? kinds.map((k) => OVERRIDE_VALUES[k] ?? []).reduce((a, b) => a.filter((v) => b.includes(v)))
      : [];

    return (
      <div className="flex flex-col gap-3">
        {replanned && (
          <p className="flex items-start gap-1.5 text-sm text-warning-foreground">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            {t('The vocabulary changed since this review. Check the changes again.')}
          </p>
        )}
        <div className="rounded-md border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-2 py-1.5">
            <div className="flex items-center gap-2">
              <select
                className={selectClass}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                {Object.entries(FILTERS).map(([key, f]) => (
                  <option key={key} value={key}>
                    {t('{label} ({n})', {
                      label: t(f.label),
                      n: n(plan.review.decisions.filter(f.match).length),
                    })}
                  </option>
                ))}
              </select>
              {bulk.length > 0 && rows.length > 1 && (
                <select
                  className={selectClass}
                  value=""
                  onChange={(e) => {
                    const value = e.target.value;
                    if (!value) return;
                    setOverrides((prev) => {
                      const next = { ...prev };
                      for (const d of rows) next[d.line] = value;
                      return next;
                    });
                  }}
                >
                  <option value="">{t('Set all {n} to…', { n: n(rows.length) })}</option>
                  {bulk.map((v) => (
                    <option key={v} value={v}>
                      {ROW_CHOICES[v]()}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="flex items-center gap-1">
              {overrideCount > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 text-xs"
                  onClick={() => setOverrides({})}
                >
                  {t('Reset {n, plural, one {# choice} other {# choices}}', { n: overrideCount })}
                </Button>
              )}
              <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={downloadReport}>
                <Download className="h-3 w-3" /> {t('Full plan (.tsv)')}
              </Button>
            </div>
          </div>

          {visible.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {t('No rows here.')}
            </p>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              {visible.map((d) => (
                <DecisionRow
                  key={d.line}
                  d={d}
                  columns={columns}
                  withExamples={withExamples}
                  override={overrides[d.line]}
                  fallback={strategies[d.kind]}
                  onChoose={(value) =>
                    setOverrides((prev) => {
                      const next = { ...prev };
                      // Falling back to the default is the same as having no
                      // answer of your own.
                      if (value === strategies[d.kind]) delete next[d.line];
                      else next[d.line] = value;
                      return next;
                    })
                  }
                />
              ))}
            </div>
          )}

          {pages > 1 && (
            <div className="flex items-center justify-between border-t px-2 py-1 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t('Rows {from}–{to} of {total}', {
                  from: n(at * PAGE_ROWS + 1),
                  to: n(at * PAGE_ROWS + visible.length),
                  total: n(rows.length),
                })}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 text-xs"
                  disabled={at === 0}
                  onClick={() => setPage(at - 1)}
                >
                  <ChevronLeft className="h-3 w-3" /> {t('Previous')}
                </Button>
                <span className="tabular-nums">
                  {t('Page {page} of {pages}', { page: n(at + 1), pages: n(pages) })}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 text-xs"
                  disabled={at >= pages - 1}
                  onClick={() => setPage(at + 1)}
                >
                  {t('Next')} <ChevronRight className="h-3 w-3" />
                </Button>
              </div>
            </div>
          )}
        </div>

        {rejectedRows > 0 && (
          <p className="flex items-start gap-1.5 text-xs text-warning-foreground">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {t(
              '{n, plural, one {# row has} other {# rows have}} a value that {fields} does not accept. That value is left out and the rest of the row still imports.',
              { n: rejectedRows, fields: rejectedIn },
            )}
          </p>
        )}

        {/* Counts, and a way to get to the rows behind them. No controls: the
            answers live on the rows, and offering them twice invites the
            question of which one wins. */}
        <div className="rounded-md border px-3 py-1">
          {SUMMARY.map(({ kind, tone, label }) =>
            plan.review.counts[kind] === 0 ? null : (
              <button
                key={kind}
                type="button"
                onClick={() => setFilter(kind)}
                className={cn(
                  'flex w-full items-center gap-3 border-b py-1.5 text-left last:border-b-0 hover:bg-muted/50',
                  filter === kind && 'font-medium',
                )}
              >
                <span
                  className={cn(
                    'min-w-[4.5rem] text-right text-sm font-semibold tabular-nums',
                    tone === 'good' && 'text-success-foreground',
                    tone === 'warn' && 'text-warning-foreground',
                    tone === 'muted' && 'text-muted-foreground',
                  )}
                >
                  {n(plan.review.counts[kind])}
                </span>
                <span className="min-w-0 flex-1 text-sm">{t(label)}</span>
              </button>
            ),
          )}
        </div>
      </div>
    );
  };

  const renderRunning = () =>
    failure ? (
      <div className="flex flex-col gap-2">
        <p className="flex items-start gap-1.5 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {failure.message}
        </p>
        <p className="text-sm text-muted-foreground">{t('Nothing was added or changed.')}</p>
      </div>
    ) : (
      <div className="py-8 text-center">
        <Loading
          className="p-0"
          label={
            progress?.phase === 'updating'
              ? t('Filling in entries: {done} of {total}', {
                  done: n(progress?.done ?? 0),
                  total: n(progress?.total ?? 0),
                })
              : t('Adding entries: {done} of {total}', {
                  done: n(progress?.done ?? 0),
                  total: n(progress?.total ?? 0),
                })
          }
        />
      </div>
    );

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && !inFlight) close();
      }}
    >
      {/* The review step carries a column per field and earns the extra width. */}
      <DialogContent
        className={step === 'review' ? 'max-w-4xl' : 'max-w-2xl'}
        // A stopped import has a Close in its footer too.
        closeLabel={t('Close import')}
        // Escape in a text field leaves the field, never the wizard. The
        // start row puts itself back on its own Escape.
        onEscapeKeyDown={(e) => {
          if (isTextField(e.target)) e.preventDefault();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && isTextField(e.target)) e.target.blur();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {step === 'running'
              ? failure
                ? t('Import stopped')
                : t('Importing')
              : t(STEPS[step].title)}
            {STEPS[step] && (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {t('Step {n} of {total}', { n: STEPS[step].n, total: WIZARD_STEPS })}
              </span>
            )}
          </DialogTitle>
        </DialogHeader>

        {step === 'source' && renderSource()}
        {step === 'columns' && renderColumns()}
        {step === 'review' && renderReview()}
        {step === 'running' && renderRunning()}

        <DialogFooter>
          {step === 'source' && (
            <>
              <Button variant="outline" onClick={close}>
                {t('Cancel')}
              </Button>
              <Button disabled={!rows.length} onClick={() => setStep('columns')}>
                {t('Next: columns')}
              </Button>
            </>
          )}
          {step === 'columns' && (
            <>
              <Button variant="outline" onClick={() => setStep('source')}>
                <ArrowLeft className="h-3.5 w-3.5" /> {t('Back')}
              </Button>
              <Button
                disabled={formColumns !== 1 || !columnCount}
                onClick={() => setStep('review')}
              >
                {t('Next: review')}
              </Button>
            </>
          )}
          {step === 'review' && (
            <>
              <Button variant="outline" onClick={() => setStep('columns')}>
                <ArrowLeft className="h-3.5 w-3.5" /> {t('Back')}
              </Button>
              <Button disabled={!totalWrites} onClick={runImport}>
                {!totalWrites
                  ? t('Nothing to import')
                  : plan.results.created && plan.results.updated
                    ? t('Add {creates} · update {updates}', {
                        creates: n(plan.results.created),
                        updates: n(plan.results.updated),
                      })
                    : plan.results.created
                      ? t('Add {n}', { n: n(plan.results.created) })
                      : t('update {n}', { n: n(plan.results.updated) })}
              </Button>
            </>
          )}
          {step === 'running' && failure && (
            <>
              <Button variant="outline" onClick={close}>
                {t('Close')}
              </Button>
              <Button
                onClick={() => {
                  setFailure(null);
                  setStep('review');
                }}
              >
                <ArrowLeft className="h-3.5 w-3.5" /> {t('Back to review')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
