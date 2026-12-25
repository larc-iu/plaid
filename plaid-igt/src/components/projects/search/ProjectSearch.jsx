import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { useAddressParams } from '@ui/hooks/useAddressParams.js';
import { Download } from 'lucide-react';
import { cpSlice } from '@larc-iu/plaid-client';
import { Button } from '@ui/components/ui/button';
import { ListHint } from '@ui/components/shared/list-search';
import { DataTable } from '@ui/components/shared/data-table';
import { notifyError, humanizeError } from '@/utils/feedback';
import { interlinearFields } from '@/domain/interlinearFields.js';
import { getIgtLayerInfo } from '@/domain/layerInfo';
import {
  ROWS_MAX,
  SearchPatternError,
  countedPlaces,
  formElements,
  patternMarks,
  refinePattern,
} from '@/search/index.js';
import { searchDomains } from './searchQueries.js';
import { EntryName } from './EntryName.jsx';
import {
  TooManyHitsError,
  TooManyToCountError,
  downloadPattern,
  runPattern,
} from './patternRunner.js';
import { CSV_ROW_CAP, countCsv, toSpreadsheetCsv } from './hitsCsv.js';
import { saveBlob, sanitizeFilename } from '@ui/lib/download.js';
import { SaveStatus } from '@ui/components/shared/SaveStatus.jsx';
import { SegmentedControl } from '@ui/components/shared/SegmentedControl.jsx';
import { useStickyState } from '@ui/hooks/useStickyState.js';
import { appPrefix } from '@ui/lib/uiConfig.js';
import { hitTo } from './hitLinks.js';
import { HitList } from './HitList.jsx';
import { markingOf } from '@/components/shared/marking.js';
import { t, tx, tc } from '@ui/lib/i18n.js';
import { hitsLine, valuesLine } from './searchTotals.js';
import { PatternBox, PatternError } from './PatternBox.jsx';
import { PatternHelp } from './PatternHelp.jsx';
import { SearchForm } from './SearchForm.jsx';
import { atMostRows, formFrom, keptRows, putRows, rowsIn, useSearchForm } from './useSearchForm.js';
import { SaveSearch } from './SaveSearch.jsx';
import { AddToNote } from '../notes/AddToNote.jsx';
import { SavedSearchList } from './SavedSearchList.jsx';
import { useSavedSearches } from './useSavedSearches.js';
import { formatNumber } from '@ui/lib/formatNumber.js';

const isBoolean = (v) => typeof v === 'boolean';

// A pattern as it was run: its spaces kept and shown, left to right in a line
// in the page's direction.
const searched = (pattern) => (
  <bdi dir="ltr" className="whitespace-pre-wrap font-mono text-xs">
    {pattern}
  </bdi>
);

// The absolute address that opens a sentence in Analyze, for a downloaded
// row: off location.origin and pathname, since the packaged app is served
// under /igt/ and the routes live in the hash (as the grid's Copy link).
const sentenceHref = (projectId) => (docId, sentenceId) => {
  const { origin, pathname } = window.location;
  return `${`${origin}${pathname}`.replace(/\/$/, '')}/#${hitTo(projectId, docId, sentenceId)}`;
};

// A spreadsheet saved as a download, named by what it holds and the pattern,
// cut short where a file name would run too long.
const saveCsv = (text, kind, pattern) =>
  saveBlob(
    new Blob([text], { type: 'text/csv;charset=utf-8' }),
    `${sanitizeFilename(`${kind} ${cpSlice(pattern, 0, 80)}`)}.csv`,
  );

// What `ran` holds once a search was put away: no pattern, and not the '' of a
// tab that has run nothing.
const CLEARED = ' ';

// `Download CSV` on a view's count line. Disabled with `refusal` as its title,
// which a disabled button cannot show itself.
const DownloadButton = ({ busyText, refusal, onClick }) => (
  <span className="ml-auto" title={refusal || undefined}>
    <Button variant="outline" size="sm" disabled={!!busyText || !!refusal} onClick={onClick}>
      <Download className="h-3.5 w-3.5" />
      {busyText || t('Download CSV')}
    </Button>
  </span>
);

// Whether nothing of a text can be seen.
const isBlank = (text) => /^[\p{C}\p{Z}\p{M}]+$/u.test(text);

/** A text that cannot be seen, by its characters: U+200D. */
const CodePoints = ({ text }) => (
  <span className="font-mono text-xs text-muted-foreground">
    {[...text]
      .map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`)
      .join(' ')}
  </span>
);

// A value of a count table, a button that narrows the search to its row. No
// pattern asks for an empty value, nor for one of the copies of a repeated
// unit, so a row with one has none.
const CountedValue = ({ value, entry, onNarrow }) => {
  const read = entry ? <EntryName entry={entry} /> : <bdi>{value}</bdi>;
  const shown = isBlank(value) ? <CodePoints text={value} /> : read;
  return onNarrow ? (
    <button
      type="button"
      className="text-start hover:underline"
      title={t('Narrow the search to this value')}
      onClick={onNarrow}
    >
      {shown}
    </button>
  ) : (
    shown
  );
};

export const ProjectSearch = ({ project, projectId, client, userId, canManage = false }) => {
  const layerInfo = useMemo(() => getIgtLayerInfo(project), [project]);
  const fields = useMemo(() => interlinearFields(layerInfo), [layerInfo]);
  const domains = useMemo(
    () => searchDomains(layerInfo, project.vocabs),
    [layerInfo, project.vocabs],
  );

  // The pattern that ran lives in the URL, so a search can be linked, and
  // leaving for another tab and coming back runs it again.
  const [params, setParams] = useAddressParams();
  const inUrl = params.get('q') || '';
  // The form writes a pattern into the box and runs it, so there is one
  // search. The rows that wrote one are in the URL too, and open in the form.
  // Any other pattern opens with the form empty.
  const [opened] = useState(() => formFrom(inUrl, rowsIn(params), domains));
  const form = useSearchForm(domains, opened?.rows);
  const [view, setView] = useState(opened?.values ? 'values' : 'hits');
  const written = (v = view) => form.written(v === 'values');

  const [pattern, setPattern] = useState(inUrl);
  // The pattern the form stood for when the box was last edited.
  const [formThen, setFormThen] = useState(null);
  // Simple search is the form and advanced search the box. The choice is this
  // browser's, for every project. A pattern the form did not write opens in
  // advanced search whatever the choice, which it leaves as it is.
  const [chosen, setChosen] = useStickyState(`${appPrefix()}_search_advanced`, false, isBoolean);
  const [ownArrived, setOwnArrived] = useState(!!inUrl && !opened);
  const advanced = chosen || ownArrived;
  const [busy, setBusy] = useState(false);
  // What is wrong with a pattern that ran, `of`: PatternError's error.
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  // What a download running says it is doing, else null.
  const [downloading, setDownloading] = useState(null);
  const card = useRef(null);
  const ran = useRef('');
  // The form's rows when the form wrote the pattern that ran.
  const ranRows = useRef(null);
  // A run counts its turn, so one that answers late says nothing.
  const latest = useRef(0);

  // `rows` is the form's rows when the form wrote `source`.
  const run = async (source, rows = null) => {
    if (!source.trim()) return;
    // Another pattern's hits never stand under this one while it runs.
    if (ran.current !== source) setResult(null);
    ran.current = source;
    ranRows.current = rows;
    latest.current += 1;
    const mine = latest.current;
    setPattern(source);
    if (rows) setFormThen(null);
    setError(null);
    setBusy(true);
    // Replacing rather than pushing: a search is where you already are, not
    // somewhere you went, so Back leaves the tab.
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        // Another search opens on its first page, and a replacement a link filled
        // in for Bulk Edit was of the pattern before.
        if (prev.get('q') !== source) ['page', 'find', 'repl'].forEach((k) => next.delete(k));
        next.set('q', source);
        next.delete('mode');
        putRows(next, keptRows(rows));
        return next;
      },
      { replace: true },
    );
    try {
      const found = await runPattern(client, project, layerInfo, source);
      if (latest.current !== mine) return;
      setResult({
        ...found,
        // The form's rows for each column of the frequencies, and for each
        // element of the pattern.
        places: rows && countedPlaces(rows),
        elementRows: rows && formElements(rows),
      });
    } catch (err) {
      if (latest.current !== mine) return;
      // The box and the URL now say this pattern, so the last one's hits go.
      setResult(null);
      if (err instanceof SearchPatternError) {
        const { message, line, col, sourceLine } = err;
        setError({ of: source, message, line, col, sourceLine });
      } else if (err instanceof TooManyToCountError) {
        setError({ of: source, message: err.message });
      } else {
        console.error('Search failed:', err);
        const message = humanizeError(err, t('Try again or simplify the pattern.'));
        setError({ of: source, message });
      }
    } finally {
      if (latest.current === mine) setBusy(false);
    }
  };

  // Open a pattern from elsewhere, in the form when it wrote it from `rows`
  // (keptRows).
  const show = (source, rows) => {
    const arrived = formFrom(source, rows, domains);
    form.show(arrived?.rows);
    setOwnArrived(!arrived);
    if (arrived) setView(arrived.values ? 'values' : 'hits');
    run(source, arrived?.rows);
  };

  // The results on screen go, and an answer still to come.
  const putAway = () => {
    ran.current = CLEARED;
    latest.current += 1;
    setBusy(false);
    setError(null);
    setResult(null);
  };

  // Arriving with a pattern in the URL runs it, and so does a link to another
  // while the tab is open. A run's own address, which replaces the last one,
  // can arrive after the next run has started and is no search to run.
  // Back to the address without one, from a link to one, puts the search away.
  const arrival = useNavigationType();
  const { key: visit, state: linked } = useLocation();
  useEffect(() => {
    if (!inUrl) {
      if (arrival !== 'POP' || !ran.current.trim()) return;
      putAway();
      setPattern('');
      setOwnArrived(false);
      form.show(null);
      return;
    }
    // A link opens its search again, though the box was changed since.
    if (!linked?.open && (inUrl === ran.current || (ran.current && arrival === 'REPLACE'))) return;
    show(inUrl, rowsIn(params));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inUrl, visit]);

  const { saved, retryLoad } = useSavedSearches(client, userId, projectId);
  // One saved from the form of a single row may have its text alone.
  const keptOf = ({ rows, text }) => rows ?? (text ? [{ text }] : null);
  const savedTo = (search) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    next.set('q', search.pattern);
    putRows(next, keptOf(search));
    return { search: `?${next}` };
  };
  // What is being put in a grammar note, AddToNote's `what`, else null.
  const [noting, setNoting] = useState(null);
  // On the line that counts the results, whichever kind they are.
  const saveSearch = result && (
    <>
      <SaveSearch
        key={result.pattern}
        saved={saved}
        pattern={result.pattern}
        onSave={(name) =>
          saved.save({ name, pattern: result.pattern, rows: keptRows(ranRows.current) })
        }
      />
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          const { pattern: ofResult } = result;
          const label = saved.list.find((s) => s.pattern === ofResult)?.name;
          setNoting({ search: { pattern: ofResult, label } });
        }}
      >
        {t('Add to note')}
      </Button>
    </>
  );
  const noteHit = (doc, docName, row) =>
    setNoting({
      example: { doc, sentence: row.sentenceId, pattern: result.pattern },
      shown: (
        <>
          <bdi className="font-text">
            {(row.sentence.tokens ?? []).map((w) => w.content).join(' ')}
          </bdi>
          <span className="block text-xs text-muted-foreground">
            <bdi className="font-text">{docName}</bdi> #{row.sentenceIndex + 1}
          </span>
        </>
      ),
    });

  const edit = (value) => {
    setPattern(value);
    setFormThen(form.written());
    setError(null);
  };

  // The other view of the form's own search, unless the form has moved on.
  const switchView = (v) => {
    const current = written();
    setView(v);
    if ((result || busy) && current && current === ran.current) run(written(v), form.rows);
  };

  // Finds the hits of one row of a count table: the pattern narrowed to its
  // values, which the form cannot show. Null for a row that cannot be asked for.
  const narrow = (row) => {
    const narrowed = refinePattern(result.pattern, row.wanted);
    return (
      narrowed &&
      (() => {
        setOwnArrived(true);
        run(narrowed);
      })
    );
  };

  const switchMode = (mode) => {
    const toAdvanced = mode === 'advanced';
    if (toAdvanced === advanced) return;
    setChosen(toAdvanced);
    setOwnArrived(false);
    if (toAdvanced) {
      // The box shows the form's search, unless it was edited since the form.
      if (form.filled && form.written() !== formThen) setPattern(written());
    } else if (ran.current && !ranRows.current) {
      // The results of a pattern the form cannot show go, and so does its
      // address, which would open advanced search again.
      putAway();
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('q');
          next.delete('page');
          return next;
        },
        { replace: true },
      );
    }
  };

  // Every hit of the search on screen as a spreadsheet, for a maintainer.
  const downloadHits = async () => {
    if (downloading || !result) return;
    setDownloading(
      t('Reading {done, number} of {total, number}…', { done: 0, total: result.totalDocs }),
    );
    try {
      const { header, rows } = await downloadPattern(client, project, layerInfo, result.pattern, {
        onProgress: (done, total) =>
          setDownloading(t('Reading {done, number} of {total, number}…', { done, total })),
        linkOf: sentenceHref(projectId),
      });
      saveCsv(toSpreadsheetCsv(header, rows), 'hits', result.pattern);
    } catch (err) {
      if (!(err instanceof TooManyHitsError)) console.error('Download failed:', err);
      notifyError(
        err instanceof TooManyHitsError
          ? t('Over 20,000 hits. Narrow the search.')
          : humanizeError(err, t('Try again or simplify the pattern.')),
        t('Failed to download'),
      );
    } finally {
      setDownloading(null);
    }
  };

  // The table as a spreadsheet: every row the search counted.
  const downloadValues = () =>
    saveCsv(countCsv(result.keys, result.allRows, result.places), 'frequencies', result.pattern);

  // One column a key, named only when there are several, then the count. The
  // form names its places, and a pattern the keys as it has them.
  // Values order by the locale rather than case-folded, since these are forms
  // in the language being documented.
  const valueColumns =
    result?.mode === 'values'
      ? [
          ...result.keys.map((k, i) => ({
            key: i ? `value${i + 1}` : 'value',
            label: result.keys.length > 1 ? (result.places?.[i].label ?? k.label) : t('Value'),
            sort: (r) => r.values[i],
            render: (r) => (
              <CountedValue value={r.values[i]} entry={r.entries?.[i]} onNarrow={narrow(r)} />
            ),
          })),
          {
            key: 'count',
            label: t('Count'),
            sort: (r) => r.count,
            align: 'right',
            className: 'tabular-nums text-muted-foreground',
            headerClassName: 'w-28',
            render: (r) => formatNumber(r.count),
          },
        ]
      : [];

  // The hits on screen are in the colours of the pattern that ran. The box and
  // the form say which is which, and nothing while they hold another one.
  const ofHits = result?.mode === 'hits' ? result : null;
  const rowMarks = [];
  if (!advanced && ofHits?.pattern === written()) {
    const marks = patternMarks(ofHits.pattern);
    if (marks.length)
      formElements(form.rows).forEach((rows, i) => {
        for (const row of rows) rowMarks[row] = marks[i].mark ?? rowMarks[row];
      });
  }
  const marking = useMemo(() => {
    if (!ofHits) return null;
    const rows = advanced ? null : ofHits.elementRows;
    const nameOf = rows && ((i) => rows[i].map((n) => t('Row {n}', { n: n + 1 })).join(', '));
    return markingOf(ofHits.elements, nameOf ?? undefined);
  }, [ofHits, advanced]);

  const totals =
    result &&
    hitsLine({
      hits: result.totalHits,
      sentences: result.totalSentences,
      documents: result.totalDocs,
    });

  return (
    <div className="overflow-hidden rounded-lg border bg-card" data-search-card ref={card}>
      <div className="flex flex-col gap-3 p-4">
        <PatternHelp
          layerInfo={layerInfo}
          lexicon={(project.vocabs || []).length > 0}
          onPick={edit}
          shown={advanced}
          status={<SaveStatus doc={saved} />}
          saved={
            (saved.list.length > 0 || retryLoad) &&
            ((close) => (
              <SavedSearchList
                saved={saved}
                hrefOf={savedTo}
                onOpen={(search) => {
                  close();
                  show(search.pattern, keptOf(search));
                }}
                onRetryLoad={retryLoad}
                project={project}
                client={client}
                onEmpty={() => {
                  close();
                  card.current?.querySelector('input, textarea')?.focus();
                }}
              />
            ))
          }
        >
          <SegmentedControl
            label={t('Search mode')}
            value={advanced ? 'advanced' : 'simple'}
            onChange={switchMode}
            options={[
              { value: 'simple', label: t('Simple') },
              { value: 'advanced', label: t('Advanced') },
            ]}
          />
        </PatternHelp>
        {advanced ? (
          <PatternBox
            value={pattern}
            onChange={edit}
            onRun={() => run(pattern, pattern === written() ? form.rows : null)}
            busy={busy}
            since={result}
            client={client}
            project={project}
            layerInfo={layerInfo}
            hitsOf={ofHits?.pattern}
          />
        ) : (
          <SearchForm
            form={form}
            onSubmit={() => run(written(), form.rows)}
            busy={busy}
            since={result}
            client={client}
            project={project}
            layerInfo={layerInfo}
            max={ROWS_MAX[view]}
            marks={rowMarks}
          >
            <SegmentedControl
              label={tc('noun', 'View')}
              value={view}
              onChange={switchView}
              options={[
                { value: 'hits', label: t('Hits') },
                {
                  value: 'values',
                  label: t('Frequencies'),
                  refusal: form.rows.length > ROWS_MAX.values ? atMostRows(ROWS_MAX.values) : null,
                },
              ]}
            />
          </SearchForm>
        )}
        {/* The form shows no pattern, so an error there says no place in one. It
            goes once the box or the form says another. */}
        {error?.of === (advanced ? pattern : written()) && (
          <PatternError error={advanced ? error : { message: error.message }} />
        )}
      </div>

      {/* Results */}
      {result?.mode === 'count' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-3">
          <p className="text-sm text-muted-foreground">{totals}</p>
          {saveSearch}
        </div>
      )}

      {result?.mode === 'hits' && (
        <div className="border-t">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
            <p className="text-sm text-muted-foreground">{totals}</p>
            {saveSearch}
            {canManage && result.totalHits > 0 && result.level && (
              <DownloadButton
                busyText={downloading}
                refusal={
                  result.totalHits > CSV_ROW_CAP ? t('Over 20,000 hits. Narrow the search.') : null
                }
                onClick={downloadHits}
              />
            )}
          </div>
          <HitList
            groups={result.groups}
            projectId={projectId}
            fields={fields}
            marking={marking}
            onNote={noteHit}
          />
          {result.remainingDocs > 0 && (
            <ListHint className="border-t px-4 py-3">
              {t(
                'Another {n, plural, one {# hit} other {# hits}} in {docs, plural, one {# more document} other {# more documents}} are not shown. Refine your search to see them.',
                { n: result.remainingHits, docs: result.remainingDocs },
              )}
            </ListHint>
          )}
          {result.totalHits === 0 && (
            <p className="break-words px-4 py-6 text-center text-sm text-muted-foreground">
              {tx('No hits for {pattern}', { pattern: searched(result.pattern) })}
            </p>
          )}
        </div>
      )}

      {result?.mode === 'values' && (
        <div className="border-t p-4">
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="text-sm text-muted-foreground">
              {valuesLine({ values: result.totalValues, hits: result.totalHits })}
            </p>
            {saveSearch}
            {canManage && result.rows.length > 0 && <DownloadButton onClick={downloadValues} />}
          </div>
          {result.rows.length === 0 ? (
            <p className="break-words py-6 text-center text-sm text-muted-foreground">
              {tx('No matches for {pattern}', { pattern: searched(result.pattern) })}
            </p>
          ) : (
            <DataTable
              rows={result.rows}
              columns={valueColumns}
              rowKey={(r) => r.id}
              id="search-freq"
              defaultSort={{ key: 'count', dir: 'desc' }}
              countLabel={(v) => t('{total} {n, plural, one {value} other {values}}', v)}
              noMatch={t('No values match.')}
              // The line above already says how many distinct values there
              // are, how many occurrences, and that the list is capped.
              showCount={false}
            />
          )}
          {/* Under the table, where the pager is. The pager counts the rows it
              was handed ("1-100 of 200"), which read as the corpus having 200
              distinct forms when the line above said 11,130. */}
          {result.totalValues > result.rows.length && (
            <ListHint>
              {t(
                'Another {n, plural, one {# value} other {# values}} are not shown. Refine your search to see them.',
                { n: result.totalValues - result.rows.length },
              )}
            </ListHint>
          )}
        </div>
      )}

      {noting && (
        <AddToNote
          client={client}
          userId={userId}
          projectId={projectId}
          what={noting}
          onClose={() => setNoting(null)}
        />
      )}

      {!result && busy && (
        <p className="border-t px-4 py-10 text-center text-sm text-muted-foreground">
          {t('Searching…')}
        </p>
      )}

      {!result && !error && !busy && (
        <p className="border-t px-4 py-10 text-center text-sm text-muted-foreground">
          {t(
            'Search word forms, morphemes, annotations, or lexicon links across every document in this project.',
          )}
        </p>
      )}
    </div>
  );
};
