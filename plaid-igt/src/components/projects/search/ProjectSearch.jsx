import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigationType, useSearchParams } from 'react-router-dom';
import { Download, FileText } from 'lucide-react';
import { cpSlice } from '@larc-iu/plaid-client';
import { Button } from '@ui/components/ui/button';
import { SearchInput, ListHint } from '@ui/components/shared/list-search';
import { DataTable } from '@ui/components/shared/data-table';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectGroup,
  SelectLabel,
} from '@ui/components/ui/select';
import { notifyError, humanizeError } from '@/utils/feedback';
import { getIgtLayerInfo } from '@/domain/layerInfo';
import { SearchPatternError, formOf, simplePattern } from '@/search/index.js';
import { MATCH_TYPES, searchDomains } from './searchQueries.js';
import { TooManyHitsError, downloadPattern, runPattern } from './patternRunner.js';
import { CSV_ROW_CAP, countCsv, toSpreadsheetCsv } from './hitsCsv.js';
import { saveBlob, sanitizeFilename } from '@ui/lib/download.js';
import { SegmentedControl } from '@ui/components/shared/SegmentedControl.jsx';
import { MarkedText } from '@ui/components/shared/MarkedText.jsx';
import { hitTo, rememberCaret } from './hitLinks.js';
import { t, tx, tc } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { NoteLine } from './NoteLine.jsx';
import { PatternBox } from './PatternBox.jsx';
import { PatternHelp } from './PatternHelp.jsx';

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

export const ProjectSearch = ({ project, projectId, client, canManage = false }) => {
  const layerInfo = useMemo(() => getIgtLayerInfo(project), [project]);
  const domains = useMemo(
    () => searchDomains(layerInfo, project.vocabs),
    [layerInfo, project.vocabs],
  );

  // The pattern that ran lives in the URL, so a search can be linked, and
  // leaving for another tab and coming back runs it again.
  const [params, setParams] = useSearchParams();
  const inUrl = params.get('q') || '';
  // The form writes a pattern into the box and runs it, so there is one
  // search. The text of one it wrote is in the URL too, and opens in the form.
  // Any other pattern opens with the form empty.
  const formInUrl = () => formOf(inUrl, params.get('text') || '', domains);
  const [opened] = useState(formInUrl);
  const [text, setText] = useState(opened?.text ?? '');
  const [matchType, setMatchType] = useState(opened?.matchType ?? 'contains');
  const [domainId, setDomainId] = useState((opened?.domain ?? domains[0])?.id ?? '');
  const [view, setView] = useState(opened?.values ? 'values' : 'hits');
  const domain = domains.find((d) => d.id === domainId) ?? domains[0];
  const written = (v = view) =>
    text.trim() && domain ? simplePattern({ text, matchType, domain, values: v === 'values' }) : '';

  const [pattern, setPattern] = useState(inUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  // What a download running says it is doing, else null.
  const [downloading, setDownloading] = useState(null);
  const ran = useRef('');
  // A run counts its turn, so one that answers late says nothing.
  const latest = useRef(0);

  // `formText` is the form's text when the form wrote `source`.
  const run = async (source, formText = null) => {
    if (!source.trim()) return;
    ran.current = source;
    latest.current += 1;
    const mine = latest.current;
    setPattern(source);
    setError(null);
    setBusy(true);
    // Replacing rather than pushing: a search is where you already are, not
    // somewhere you went, so Back leaves the tab.
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('q', source);
        for (const old of ['text', 'match', 'in', 'mode']) next.delete(old);
        if (formText) next.set('text', formText);
        return next;
      },
      { replace: true },
    );
    try {
      const found = await runPattern(client, project, layerInfo, source);
      if (latest.current === mine) setResult(found);
    } catch (err) {
      if (latest.current !== mine) return;
      // The box and the URL now say this pattern, so the last one's hits go.
      setResult(null);
      if (err instanceof SearchPatternError) setError(err);
      else {
        console.error('Search failed:', err);
        setError({ message: humanizeError(err, t('Try again or simplify the pattern.')) });
      }
    } finally {
      if (latest.current === mine) setBusy(false);
    }
  };

  // Arriving with a pattern in the URL runs it, and so does a link to another
  // while the tab is open. A run's own address, which replaces the last one,
  // can arrive after the next run has started and is no search to run.
  const arrival = useNavigationType();
  useEffect(() => {
    if (!inUrl || inUrl === ran.current || (ran.current && arrival === 'REPLACE')) return;
    const form = formInUrl();
    setText(form?.text ?? '');
    if (form) {
      setMatchType(form.matchType);
      setDomainId(form.domain.id);
      setView(form.values ? 'values' : 'hits');
    }
    run(inUrl, form?.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inUrl]);

  const edit = (value) => {
    setPattern(value);
    setError(null);
  };

  // The other view of the form's own search, unless the box has moved on.
  const switchView = (v) => {
    const current = written();
    setView(v);
    if ((result || busy) && current && current === pattern) run(written(v), text);
  };

  // Every hit of the search on screen as a spreadsheet, for a maintainer.
  const downloadHits = async () => {
    if (downloading || !result) return;
    setDownloading(t('Reading {done} of {total}…', { done: 0, total: result.totalDocs }));
    try {
      const { header, rows } = await downloadPattern(client, project, layerInfo, result.pattern, {
        onProgress: (done, total) =>
          setDownloading(t('Reading {done} of {total}…', { done, total })),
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
    saveCsv(countCsv(result.keys, result.allRows), 'frequencies', result.pattern);

  // One column a key, named only when there are several, then the count.
  // Values order by the locale rather than case-folded, since these are forms
  // in the language being documented.
  const valueColumns =
    result?.mode === 'values'
      ? [
          ...result.keys.map((k, i) => ({
            key: i ? `value${i + 1}` : 'value',
            label: result.keys.length > 1 ? k.label : t('Value'),
            sort: (r) => r.values[i],
            render: (r) => <bdi>{r.values[i]}</bdi>,
          })),
          {
            key: 'count',
            label: t('Count'),
            sort: (r) => r.count,
            align: 'right',
            className: 'tabular-nums text-muted-foreground',
            headerClassName: 'w-28',
            render: (r) => r.count.toLocaleString(),
          },
        ]
      : [];

  const grouped = useMemo(() => {
    if (!domains.length) return [];
    const word = domains.filter((d) => d.kind === 'token' || d.kind === 'morpheme');
    const fields = domains.filter((d) => d.kind === 'span');
    const lex = domains.filter((d) => d.kind === 'lexicon');
    return [
      { label: t('Forms'), items: word },
      ...(fields.length ? [{ label: t('Annotations'), items: fields }] : []),
      ...(lex.length ? [{ label: t('Lexicon'), items: lex }] : []),
    ];
  }, [domains]);

  const totals =
    result &&
    (result.totalSentences == null
      ? t(
          '{n, plural, one {# hit} other {# hits}} in {docs, plural, one {# document} other {# documents}}',
          { n: result.totalHits, docs: result.totalDocs },
        )
      : t(
          '{n, plural, one {# hit} other {# hits}} in {sentences, plural, one {# sentence} other {# sentences}} in {docs, plural, one {# document} other {# documents}}',
          { n: result.totalHits, sentences: result.totalSentences, docs: result.totalDocs },
        ));

  return (
    <div className="flex flex-col gap-4">
      {/* Controls */}
      <div className="flex flex-col gap-4 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-end gap-2">
          <SearchInput
            className="min-w-64 flex-1"
            placeholder={t('Search this project…')}
            // A pattern is a format and reads one way. A plain search is
            // whatever was typed into it.
            dir={matchType === 'regex' ? 'ltr' : 'auto'}
            value={text}
            onChange={setText}
            onKeyDown={(e) => {
              if (isEnter(e)) run(written(), text);
            }}
          />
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
          <Select value={domainId} onValueChange={setDomainId}>
            <SelectTrigger className="w-[210px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {grouped.map((g) => (
                <SelectGroup key={g.label}>
                  <SelectLabel>{g.label}</SelectLabel>
                  {g.items.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
          <SegmentedControl
            label={tc('noun', 'View')}
            value={view}
            onChange={switchView}
            options={[
              { value: 'hits', label: t('Hits') },
              { value: 'values', label: t('Frequencies') },
            ]}
          />
          <Button onClick={() => run(written(), text)} disabled={busy || !text.trim()}>
            {busy ? t('Searching…') : t('Search')}
          </Button>
        </div>
        <PatternBox
          value={pattern}
          onChange={edit}
          onRun={() => run(pattern, pattern === written() ? text : null)}
          busy={busy}
          error={error}
        />
        <PatternHelp layerInfo={layerInfo} onPick={edit} />
      </div>

      {/* Results */}
      {result?.mode === 'count' && <p className="text-sm text-muted-foreground">{totals}</p>}

      {result?.mode === 'hits' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted-foreground">{totals}</p>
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
          {result.groups.map((g) => (
            <div key={g.docId} className="rounded-lg border bg-card">
              <div className="flex items-center gap-2 border-b bg-muted/50 px-4 py-2">
                <FileText className="h-4 w-4 text-muted-foreground" />
                <span dir="auto" className="font-text text-sm font-medium">
                  {g.docName}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t('{n, plural, one {# hit} other {# hits}}', { n: g.docHits })}
                </span>
              </div>
              <div className="divide-y">
                {g.rows.map((row) => (
                  <Link
                    key={row.sentenceId}
                    to={hitTo(projectId, g.docId, row.sentenceId)}
                    onClick={(e) => rememberCaret(e, g.docId, row.sentenceId, row.hitBegin ?? null)}
                    className="block w-full px-4 py-2 text-left hover:bg-muted/50"
                    title={t('Open in Analyze')}
                  >
                    <p className="text-sm">
                      <span className="mr-2 text-xs text-muted-foreground">
                        #{row.sentenceIndex + 1}
                      </span>
                      <MarkedText text={row.text} marks={row.marks} />
                    </p>
                    {row.notes.length > 0 && (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        <NoteLine notes={row.notes} />
                      </p>
                    )}
                    {row.translation && (
                      <p
                        dir="auto"
                        className="mt-0.5 font-text text-xs italic text-muted-foreground"
                      >
                        ‘{row.translation}’
                      </p>
                    )}
                  </Link>
                ))}
                {g.capped ? (
                  <p className="px-4 py-2 text-xs text-muted-foreground">
                    {t(
                      'Too many hits in this document to show them all. Narrow the search to see the rest.',
                    )}
                  </p>
                ) : (
                  g.rows.length === 0 && (
                    <p className="px-4 py-2 text-xs text-muted-foreground">
                      {t('Hits in this document could not be located. Open it to look.')}
                    </p>
                  )
                )}
              </div>
            </div>
          ))}
          {result.remainingDocs > 0 && (
            <ListHint>
              {t(
                'Another {n, plural, one {# hit} other {# hits}} in {docs, plural, one {# more document} other {# more documents}} are not shown. Refine your search to see them.',
                { n: result.remainingHits, docs: result.remainingDocs },
              )}
            </ListHint>
          )}
          {result.totalHits === 0 && (
            <p className="break-words py-6 text-center text-sm text-muted-foreground">
              {tx('No hits for {pattern}', { pattern: searched(result.pattern) })}
            </p>
          )}
        </div>
      )}

      {result?.mode === 'values' && (
        <div className="rounded-lg border bg-card p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted-foreground">
              {t(
                '{n, plural, one {# distinct value} other {# distinct values}} · {total, plural, one {# total occurrence} other {# total occurrences}}',
                { n: result.totalValues, total: result.totalHits },
              )}
            </p>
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

      {!result && !error && !busy && (
        <p className="py-10 text-center text-sm text-muted-foreground">
          {t(
            'Search word forms, morphemes, annotations, or lexicon links across every document in this project.',
          )}
        </p>
      )}
    </div>
  );
};
