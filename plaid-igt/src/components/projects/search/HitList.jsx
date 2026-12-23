import { useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Pin } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { ListPager } from '@ui/components/shared/list-search';
import { TALL_LIST_PAGE_SIZE, usePagedList } from '@ui/hooks/usePagedList.js';
import { t } from '@ui/lib/i18n.js';
import { InterlinearSentence } from '@/components/shared/InterlinearSentence.jsx';
import { copyInterlinear } from '@/components/shared/interlinearCopy.js';
import { hitTo, rememberCaret } from './hitLinks.js';

// The button is over the line and not in it: a link holds no button.
const Hit = ({ row, docId, projectId, fields, marking, onNote }) => (
  <div dir={row.dir} className="relative">
    <Link
      to={hitTo(projectId, docId, row.sentenceId)}
      onClick={(e) => rememberCaret(e, docId, row.sentenceId, row.hitBegin ?? null)}
      dir={row.dir}
      className="flex min-h-[4.25rem] w-full gap-2 px-4 py-2.5 -outline-offset-2 hover:bg-muted/50"
      title={t('Open in Analyze')}
    >
      <bdi className="relative top-0.5 min-w-[2rem] shrink-0 text-xs leading-5 text-muted-foreground">
        #{row.sentenceIndex + 1}
      </bdi>
      <InterlinearSentence
        sentence={row.sentence}
        fields={fields}
        dir={row.dir}
        matched={row.matched}
        marking={marking}
        lexicons={row.lexicons}
      />
    </Link>
    <Button
      variant="ghost"
      size="icon"
      className="absolute start-2.5 top-8 h-7 w-7 text-muted-foreground"
      title={t('Add to note')}
      aria-label={t('Add to note')}
      onClick={onNote}
    >
      <Pin className="h-3.5 w-3.5" />
    </Button>
  </div>
);

/**
 * The sentences a search found (patternRunner.js runHits), as interlinear text
 * under the documents they are in, a page at a time. `fields` is
 * interlinearFields()'s and `marking` markingOf()'s. The page is in the URL
 * (`?page=`), so Back from a hit returns to it, and another search drops it
 * (ProjectSearch). `onNote(docId, docName, row)` puts a hit in a grammar note.
 */
export const HitList = ({ groups, projectId, fields, marking = null, onNote }) => {
  // A document whose hits could not be located has its place in the list too.
  const items = useMemo(
    () => groups.flatMap((g) => (g.rows.length ? g.rows.map((row) => ({ g, row })) : [{ g }])),
    [groups],
  );
  const { setPage, ...paged } = usePagedList(items, {
    pageSize: TALL_LIST_PAGE_SIZE,
    urlParam: 'page',
  });
  // The pager under the hits is a page of sentences below the next one's first.
  const top = useRef(null);
  const turnFromFoot = (page) => {
    setPage(page);
    top.current?.scrollIntoView?.({ block: 'start' });
  };
  const shown = new Map();
  for (const { g, row } of paged.pageItems) {
    if (!shown.has(g)) shown.set(g, []);
    if (row) shown.get(g).push(row);
  }
  return (
    <div ref={top} onCopy={copyInterlinear}>
      <ListPager {...paged} onPage={setPage} position="top" className="border-b-0 border-t" />
      {[...shown].map(([g, rows]) => (
        <div key={g.docId} className="border-t" data-hits-of={g.docId}>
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
            {rows.map((row) => (
              <Hit
                key={row.sentenceId}
                row={row}
                docId={g.docId}
                projectId={projectId}
                fields={fields}
                marking={marking}
                onNote={() => onNote(g.docId, g.docName, row)}
              />
            ))}
            {g.capped
              ? rows.at(-1) === g.rows.at(-1) && (
                  <p className="px-4 py-2 text-xs text-muted-foreground">
                    {t(
                      'Too many hits in this document to show them all. Narrow the search to see the rest.',
                    )}
                  </p>
                )
              : g.rows.length === 0 && (
                  <p className="px-4 py-2 text-xs text-muted-foreground">
                    {t('Hits in this document could not be located. Open it to look.')}
                  </p>
                )}
          </div>
        </div>
      ))}
      <ListPager {...paged} onPage={turnFromFoot} />
    </div>
  );
};
