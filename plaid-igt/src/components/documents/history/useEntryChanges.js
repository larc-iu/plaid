import { useCallback, useMemo, useRef, useState } from 'react';
import { documentRowChanges, entryChanges, sentenceChanges } from '@/domain/historyChanges.js';
import { historyMarks } from '@/domain/historyMarks.js';
import { useChangeRows } from './useChangeRows.js';

// How many sentences are drawn at once. Every row is read before any is
// drawn, and drawing is what a long entry pages.
const SENTENCES_SHOWN = 50;
const FIRST = { only: 'all', shown: SENTENCES_SHOWN };

/**
 * What the History entry open changed in this document, for the two views of
 * it: the view of the changes (DocumentHistoryChanges) and the marks in the
 * Analyze grid (historyMarks). One read and one account of it for both, held
 * by the document's shell, so going from one view to the other reads nothing.
 *
 * Read whole from core (useChangeRows) the first time either view asks for it
 * (`wanted`), once the document as of the entry (`historySnapshot`) is there:
 * this document's rows, and each of its vocabularies' entry rows.
 *
 * Returns `{data, streams, docRows, entryRows, view, only, setOnly, shown,
 * showMore, marks, reading}`. `view` is null until everything is read, and for
 * an entry too large or not readable. `marks` (`{keys, ids, steps}`) goes with
 * it. The filter (`only`) and how many sentences are shown are each entry's
 * own, kept while the document is open.
 */
export function useEntryChanges({ client, documentId, pastEntry, historySnapshot: after, wanted }) {
  const entryId = pastEntry?.id ?? null;
  // Asked for once, the changes of an entry stay read while it is open.
  const asked = useRef(null);
  if (wanted) asked.current = entryId;
  const vocabIds = Object.keys(after?.vocabularies || {}).sort();
  const vocabKey = vocabIds.join(',');
  const streams = useMemo(
    () => [
      { key: 'document', opts: { documentId } },
      ...(vocabKey ? vocabKey.split(',') : []).map((id) => ({
        key: `vocab:${id}`,
        opts: { vocabLayerId: id },
      })),
    ],
    [documentId, vocabKey],
  );
  const data = useChangeRows(client, after && asked.current === entryId ? entryId : null, streams);

  const [views, setViews] = useState({});
  const { only, shown } = views[entryId] ?? FIRST;
  const change = useCallback(
    (fn) => setViews((prev) => ({ ...prev, [entryId]: fn(prev[entryId] ?? FIRST) })),
    [entryId],
  );
  const setOnly = (next) => change(() => ({ ...FIRST, only: next }));
  const showMore = () => change((v) => ({ ...v, shown: v.shown + SENTENCES_SHOWN }));

  const errors = Object.values(data.errors);
  const whole = !data.reading && !errors.length && !Object.keys(data.over).length;

  const docRows = whole ? data.rows.document : null;
  const entryRows = useMemo(
    () => (whole ? streams.slice(1).flatMap((s) => data.rows[s.key] || []) : null),
    [whole, streams, data.rows],
  );
  const view = useMemo(() => {
    if (!after || !docRows) return null;
    const { sentences, elsewhere } = sentenceChanges(
      { raw: after.raw, vocabularies: after.vocabularies },
      docRows,
    );
    const entries = entryChanges(
      [...entryRows, ...docRows.filter((r) => r.kind === 'vocab-link')],
      after.vocabularies,
    );
    const documentFields = documentRowChanges(
      docRows,
      after.alignmentTokens,
      after.layerInfo?.alignmentTokenLayer?.id,
    );
    const changes =
      sentences.reduce((n, s) => n + s.changes, 0) +
      entries.length +
      documentFields.length +
      elsewhere.transcript +
      elsewhere.other +
      elsewhere.deleted;
    const replaced = sentences.reduce((n, s) => n + s.replaced, 0);
    // What the count is made of, by kind (RP-3).
    const kinds = {};
    const add = (k, n) => n > 0 && (kinds[k] = (kinds[k] ?? 0) + n);
    sentences.forEach((s) => Object.entries(s.kinds || {}).forEach(([k, n]) => add(k, n)));
    add('entries', entries.length);
    add('details', documentFields.length);
    add('other', elsewhere.transcript + elsewhere.other + elsewhere.deleted);
    return { sentences, entries, documentFields, elsewhere, changes, replaced, kinds };
  }, [after, docRows, entryRows]);

  const marks = useMemo(() => view && historyMarks(view.sentences), [view]);

  return {
    data,
    streams,
    docRows,
    entryRows,
    view,
    only,
    setOnly,
    shown,
    showMore,
    marks,
    reading: !!entryId && !view && !errors.length && !Object.keys(data.over).length,
  };
}
