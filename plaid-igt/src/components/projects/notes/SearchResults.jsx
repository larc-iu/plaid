import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pin } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { ListPager } from '@ui/components/shared/list-search';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { TALL_LIST_PAGE_SIZE, pageSlice } from '@ui/hooks/usePagedList.js';
import { copyInterlinear } from '@/components/shared/interlinearCopy.js';
import { markingOf } from '@/components/shared/marking.js';
import { t } from '@ui/lib/i18n.js';
import { hitSentences } from './noteSearches.js';
import { LinkMenu } from './LinkMenu.jsx';
import { SentenceLine } from './SentenceLine.jsx';

/** The sentences a search finds, a page at a time, each with the menu that links it or a piece
 * of it in the note's prose, and a Pin button.
 * While a text is `writing`, a word or morpheme clicked is linked too.
 * `count` is the search's, `held(sentenceId)` whether it is pinned already. */
export const SearchResults = ({
  client,
  projectId,
  documents,
  fields,
  count,
  held,
  onPin,
  onLink,
  writing,
}) => {
  const source = useMemo(() => hitSentences(client, documents, count), [client, documents, count]);
  const marking = useMemo(() => markingOf(count.plan.elements), [count]);
  const [rows, setRows] = useState([]);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const current = useRef(null);
  const top = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const more = await source.more();
      if (current.current !== source) return false;
      setRows((r) => [...r, ...more]);
      setDone(source.done);
      return more.length > 0;
    } catch (err) {
      console.error('Reading the results failed:', err);
      if (current.current === source) setFailed(true);
      return false;
    } finally {
      if (current.current === source) setLoading(false);
    }
  }, [source]);

  useEffect(() => {
    if (current.current === source) return;
    current.current = source;
    setRows([]);
    setPage(0);
    load();
  }, [source, load]);

  const slice = pageSlice(rows, page, TALL_LIST_PAGE_SIZE);
  const turn = (to) => {
    setPage(to);
    top.current?.scrollTo?.({ top: 0 });
  };
  return (
    <div className="overflow-hidden rounded-md border bg-background" data-results>
      <div ref={top} className="max-h-[30rem] divide-y overflow-y-auto" onCopy={copyInterlinear}>
        {slice.pageItems.map((row) => (
          <div key={row.sentence.id} className="flex items-start gap-3 px-3 py-2">
            <SentenceLine
              projectId={projectId}
              row={row}
              fields={fields}
              matched={row.matched}
              marking={marking}
              entries={count.plan.entries}
              onLink={writing ? onLink : null}
            />
            <LinkMenu row={row} fields={fields} onLink={onLink} />
            <Button
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 px-2 text-muted-foreground"
              disabled={held(row.sentence.id)}
              onClick={() => onPin({ doc: row.doc.document.id, sentence: row.sentence.id })}
            >
              <Pin className="h-3.5 w-3.5" />
              {held(row.sentence.id) ? t('Pinned') : t('Pin')}
            </Button>
          </div>
        ))}
        {loading && !rows.length && <Loading className="px-3" />}
        {failed && <LoadError onRetry={load}>{t('Failed to load the results.')}</LoadError>}
        {done && !rows.length && (
          <p className="px-3 py-3 text-sm text-muted-foreground">{t('No sentences.')}</p>
        )}
      </div>
      <ListPager
        {...slice}
        onPage={turn}
        more={done || !rows.length ? undefined : { load, loading }}
      />
    </div>
  );
};
