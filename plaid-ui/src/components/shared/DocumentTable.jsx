import { useState, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { DataTable } from './data-table';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { cn } from '../../lib/utils.js';
import { formatNumber } from '../../lib/formatNumber.js';
import { timeAgo, fullTimestamp } from '../../lib/formatTime.js';
import { notifyWarning } from '../../lib/notify.js';
import { compareNames, compareText, textIncludes } from '../../domain/collation.js';
import { documentFieldValues } from '../../domain/documentFieldValues.js';
import { wordCountsByDocument } from '../../domain/layerCounts.js';
import { PendingCell } from './PendingCell.jsx';
import { EmptyState } from './EmptyState.jsx';
import { t } from '../../lib/i18n.js';

// What the document list reads for columns of the app's choosing: `read()`'s
// answer by document id, read again when `key` or `documents` changes. `values`
// is null when the read failed, and the columns then show a dash: a failure
// costs them, not the list. With no `key` there is nothing to read.
const useColumnValues = (key, read, documents, failed) => {
  const [values, setValues] = useState({});
  const [loading, setLoading] = useState(true);
  const readFor = useRef(null);
  const latest = useRef(null);
  latest.current = { read, failed };
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    (async () => {
      if (readFor.current !== key) setLoading(true);
      readFor.current = key;
      try {
        const found = await latest.current.read();
        if (!cancelled) setValues(found);
      } catch (err) {
        console.error('Document-list column query failed:', err);
        if (!cancelled) {
          setValues(null);
          notifyWarning(latest.current.failed(), t('Columns unavailable'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key, documents]);
  return [values, loading];
};

// The order of a progress column: by the share filled, then by the total. A
// document with nothing to fill in has neither, and orders as the smallest.
const compareProgress = (a, b) => a.filled * b.total - b.filled * a.total || a.total - b.total;

/**
 * A project's documents, with what both apps show about one: how many words it
 * holds, when it last changed, and when this reader last wrote to it.
 *
 * `wordLayerId` is the app's, because the two count different layers: plaid-igt
 * counts its primary (word) token layer, and plaid-ud its morpheme layer, whose
 * tokens are UD's syntactic words. Undefined means the project has no such
 * layer, and the column reads as a dash rather than as zero.
 *
 * `seedLayerId` is plaid-ud's token layer. A document with no words yet counts
 * its tokens instead, because every reader shows each token as a word until a
 * write makes it. Without it, a document whose words another app made after
 * the project was set up for UD would read zero words. A document that already has words
 * and gained tokens elsewhere since is not caught: asking for the tokens with
 * no word of their extent is an anti-join that took two seconds on a 250,000
 * token treebank, against 50ms for the plain counts.
 *
 * `wordValue`, optional, is a query value spec a word's surface matches:
 * plaid-igt's ignored-tokens rule, so punctuation ud's Tokenize made is no word.
 *
 * `href(documentId, {wordCount, hasWordLayer, wordsLoading})` is the app's too.
 * It takes the counts because plaid-ud sends a document with nothing in it to
 * the text editor instead of the annotation grid.
 *
 * `actions`, optional, are drawn at the end of the row that holds the search
 * box and the count.
 *
 * `fields`, optional, are names of metadata keys, each shown as a column after
 * the others, in the order given: the document's value, or an empty cell. The
 * search box matches what they show too. Which ones is the app's choice.
 *
 * `progress`, optional, is `{columns, read}`: columns of counts, each shown as
 * "412 / 530". `columns` are `{id, label, title}`, `title` saying what is
 * counted, and `read()` answers `{documentId: [{filled, total}, ...]}` in their
 * order, a document left out having nothing to count. Nothing is read with no
 * columns.
 *
 * These columns are read again when `documents` is (a new array), and the cells
 * keep what they show meanwhile, so a caller passes the same array until then.
 *
 * `nameMark(document)`, optional, is the app's: a small mark drawn after a
 * document's name, or nothing.
 */
export const DocumentTable = ({
  documents,
  client,
  projectId,
  project,
  wordLayerId,
  seedLayerId,
  wordValue,
  href,
  defaultSort,
  actions = null,
  nameMark,
  fields,
  progress,
}) => {
  // documentId -> word count. A document with a word layer but no tokens is
  // absent (rendered 0); `hasWordLayer` false means there is no layer to count.
  const [wordCounts, setWordCounts] = useState({});
  const [hasWordLayer, setHasWordLayer] = useState(true);
  const [wordsLoading, setWordsLoading] = useState(true);
  // documentId -> when THIS reader last wrote to it. Absent means never, which
  // is a fact about them and not a gap in the data, so the cell reads as a dash
  // rather than a spinner once the read has landed.
  const [myLastEdits, setMyLastEdits] = useState({});
  const [mineLoading, setMineLoading] = useState(true);

  // What the shown counts and edits were read for. The same again is a reread.
  const wordsFor = useRef(null);
  const mineFor = useRef(null);

  // By value: the app may build the spec anew each render.
  const wordValueKey = JSON.stringify(wordValue ?? null);
  const fieldsKey = JSON.stringify(fields ?? []);
  const fieldNames = useMemo(() => JSON.parse(fieldsKey), [fieldsKey]);

  // Per-document word counts (wordCountsByDocument): the layer's tokens
  // grouped by document, and the seed layer's for a document with no words.
  // Sub-word units are on another layer and would inflate the count, which is
  // why the caller names the layer rather than this counting everything.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const key = `${projectId} ${wordLayerId} ${seedLayerId} ${wordValueKey}`;
      if (wordsFor.current !== key) setWordsLoading(true);
      wordsFor.current = key;
      if (!wordLayerId || !client) {
        if (!cancelled) {
          setHasWordLayer(false);
          setWordCounts({});
          setWordsLoading(false);
        }
        return;
      }
      try {
        const byDoc = await wordCountsByDocument(
          client,
          wordLayerId,
          seedLayerId,
          JSON.parse(wordValueKey),
        );
        if (!cancelled) {
          setHasWordLayer(true);
          setWordCounts(byDoc);
        }
      } catch (err) {
        console.error('Word-count query failed:', err);
        if (!cancelled) {
          setHasWordLayer(false);
          setWordCounts({});
          notifyWarning(
            t('Failed to load word counts for the document list.'),
            t('Word counts unavailable'),
          );
        }
      } finally {
        if (!cancelled) setWordsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, wordLayerId, seedLayerId, wordValueKey, client, documents]);

  // When this reader last touched each document, from the audit log in one
  // request. A failure here costs a column, not the list, so it warns and
  // leaves every cell empty. The response is a UUID-keyed map, which the client
  // already fetches with `skipResponseTransform` so the keys survive.
  useEffect(() => {
    if (!client || !projectId) return;
    let cancelled = false;
    (async () => {
      if (mineFor.current !== projectId) setMineLoading(true);
      mineFor.current = projectId;
      try {
        const edits = await client.projects.myLastEdits(projectId);
        if (!cancelled) setMyLastEdits(edits || {});
      } catch (err) {
        console.error('Last-edited query failed:', err);
        if (!cancelled) {
          setMyLastEdits({});
          notifyWarning(
            t('Failed to load your last edits for the document list.'),
            t('Column unavailable'),
          );
        }
      } finally {
        if (!cancelled) setMineLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, client, documents]);

  const readable = !!client && !!projectId;
  // documentId -> its value in each of `fields`, in order, in one request.
  const [fieldValues, fieldsLoading] = useColumnValues(
    readable && fieldNames.length ? `${projectId} ${fieldsKey}` : null,
    () => documentFieldValues(client, projectId, fieldNames),
    documents,
    () => t('Failed to load the document fields for the document list.'),
  );
  // documentId -> its counts in each of the progress columns, in order.
  const counted = progress?.columns ?? [];
  const [progressValues, progressLoading] = useColumnValues(
    readable && counted.length ? JSON.stringify([projectId, counted.map((c) => c.id)]) : null,
    () => progress.read(),
    documents,
    () => t('Failed to load the progress of the fields for the document list.'),
  );

  const fieldValue = (documentId, i) => fieldValues?.[documentId]?.[i] ?? '';

  const renderWords = (documentId) => {
    if (wordsLoading) return <PendingCell />;
    if (!hasWordLayer) return '—';
    return formatNumber(wordCounts[documentId] ?? 0);
  };

  const renderMine = (documentId) => {
    if (mineLoading) return <PendingCell />;
    const at = myLastEdits[documentId];
    if (!at) return '—';
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span>{timeAgo(at) || '—'}</span>
        </TooltipTrigger>
        <TooltipContent>{fullTimestamp(at)}</TooltipContent>
      </Tooltip>
    );
  };

  // Each cell holds a real anchor rather than the row holding an onClick, so
  // middle-click and cmd-click open the document the way they do on any link.
  // The cell keeps no padding of its own, so the link fills it.
  const linked = (d, className, children, props) => (
    <Link
      to={href(d.id, { wordCount: wordCounts[d.id], hasWordLayer, wordsLoading })}
      className={className}
      {...props}
    >
      {children}
    </Link>
  );

  const columns = [
    {
      key: 'name',
      label: t('Document'),
      sort: (d) => d.name ?? '',
      compare: compareNames,
      className: 'p-0',
      render: (d) =>
        linked(
          d,
          'block px-4 py-3',
          <div className="min-w-0">
            {/* Wrap rather than truncate: a long title is the only thing
                distinguishing two recordings, so hiding its tail is worse
                than a taller row. It wraps between words, and inside a word
                only past a capped width: break-word leaves a table cell's
                min-content at the whole word, and the cap bounds it, so one
                long unbroken name cannot force the column wider (H16-2,
                REV-HFT-8). Beside the app's columns it also has a least
                width: they do not wrap, so they would squeeze the name to a
                word a line before the table scrolled. */}
            <div
              className={cn(
                'max-w-[min(32rem,60vw)] break-words font-text font-medium',
                fieldNames.length + counted.length > 0 && 'min-w-[min(16rem,50vw)]',
              )}
            >
              {d.name}
              {nameMark?.(d)}
            </div>
          </div>,
        ),
    },
    {
      key: 'words',
      label: t('Words'),
      sort: (d) => (hasWordLayer ? (wordCounts[d.id] ?? 0) : null),
      align: 'right',
      className: 'p-0',
      headerClassName: 'w-[88px]',
      render: (d) =>
        linked(
          d,
          'block px-4 py-3 text-right tabular-nums text-muted-foreground',
          renderWords(d.id),
        ),
    },
    {
      key: 'updated',
      label: t('Updated'),
      sort: (d) => (d.timeModified ? new Date(d.timeModified).getTime() : null),
      align: 'right',
      className: 'p-0',
      headerClassName: 'w-[160px]',
      render: (d) =>
        linked(
          d,
          'block whitespace-nowrap px-4 py-3 text-right text-muted-foreground',
          d.timeModified ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span>{timeAgo(d.timeModified) || '—'}</span>
              </TooltipTrigger>
              <TooltipContent>{fullTimestamp(d.timeModified)}</TooltipContent>
            </Tooltip>
          ) : (
            '—'
          ),
        ),
    },
    {
      key: 'mine',
      label: t('Your last edit'),
      // Never touched is null, which orders as the smallest, so descending
      // puts the documents this reader has actually worked on at the top.
      sort: (d) => (myLastEdits[d.id] ? new Date(myLastEdits[d.id]).getTime() : null),
      align: 'right',
      className: 'p-0',
      headerClassName: 'w-[150px]',
      render: (d) =>
        linked(
          d,
          'block whitespace-nowrap px-4 py-3 text-right text-muted-foreground',
          renderMine(d.id),
        ),
    },
    ...counted.map(({ id, label, title }, i) => ({
      key: `progress:${id}`,
      label: (
        <span
          dir="auto"
          className="block max-w-[16rem] truncate"
          title={title ? `${label}: ${title}` : label}
        >
          {label}
        </span>
      ),
      sort: (d) => {
        const counts = progressValues?.[d.id]?.[i];
        return counts?.total > 0 ? counts : null;
      },
      compare: compareProgress,
      align: 'right',
      className: 'p-0',
      render: (d) => {
        const counts = progressValues?.[d.id]?.[i];
        return linked(
          d,
          // As wide as "12,345 / 12,345" from the start, so that the columns
          // stay put when the numbers arrive.
          'block min-w-[calc(15ch+2rem)] whitespace-nowrap px-4 py-3 text-right tabular-nums text-muted-foreground',
          progressLoading ? (
            <PendingCell />
          ) : counts?.total > 0 ? (
            // Read left to right on a right-to-left page too: filled, then total.
            <span dir="ltr">{`${formatNumber(counts.filled)} / ${formatNumber(counts.total)}`}</span>
          ) : (
            '—'
          ),
        );
      },
    })),
    ...fieldNames.map((name, i) => ({
      key: `field:${name}`,
      label: (
        // Its own direction, or a right-to-left name is cut at its beginning.
        <span dir="auto" className="block max-w-[16rem] truncate" title={name}>
          {name}
        </span>
      ),
      sort: (d) => fieldValue(d.id, i) || null,
      compare: compareText,
      className: 'p-0',
      render: (d) => {
        const value = fieldValue(d.id, i);
        // One line, the whole of a long value in its tooltip. A cell with no
        // value is still the link the rest of its row is, so it is named.
        return linked(
          d,
          'block max-w-[16rem] truncate px-4 py-3 text-muted-foreground',
          fieldsLoading ? <PendingCell /> : fieldValues === null ? '—' : value || '\u00a0',
          value ? { title: value } : { 'aria-label': d.name },
        );
      },
    })),
  ];

  return (
    <TooltipProvider>
      <DataTable
        rows={documents}
        columns={columns}
        rowKey={(d) => d.id}
        id="documents"
        scope={projectId}
        rememberPage
        pageParam="page"
        defaultSort={defaultSort}
        search={{
          placeholder: t('Search documents…'),
          match: (d, q) =>
            textIncludes(d.name || '', q) ||
            fieldNames.some((_, i) => textIncludes(fieldValue(d.id, i), q)),
        }}
        countLabel={(v) => t('{total} {n, plural, one {document} other {documents}}', v)}
        actions={actions}
        empty={<EmptyState project={project} title={t('No documents yet.')} />}
        noMatch={(q) => t('No documents match “{query}”.', { query: q })}
      />
    </TooltipProvider>
  );
};
