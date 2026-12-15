import { useState } from 'react';
import { FileText, Quote } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { ContextRow } from './DictionaryPanels';
import { sentenceTo } from './vocabConcordance';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { t } from '@ui/lib/i18n.js';

// The Concordance tab: the open entry's uses, grouped by document, each row
// a link into the sentence, with "Use as example" for a maintainer. `conc` is
// a useItemConcordance.
//
// "Show segmentation" (GH #68) sets each match's segmentation under its word
// in every row, where a row otherwise shows it only for a word whose morpheme
// forms do not spell it. Remembered in this browser.
const SEGMENTED_STORAGE_KEY = 'plaid_igt_concordance_segmentation';
const readSegmented = () => {
  try {
    return localStorage.getItem(SEGMENTED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
};

export const ConcordancePanel = ({ conc, selectedItem, canEdit, onAddExample }) => {
  const {
    concPlan,
    concGroups,
    concLoaded,
    concLoading,
    concLoadingMore,
    concError,
    concHasMore,
    loadMore,
    sentinelRef,
  } = conc;
  const [segmented, setSegmented] = useState(readSegmented);
  const toggleSegmented = (on) => {
    setSegmented(on);
    try {
      localStorage.setItem(SEGMENTED_STORAGE_KEY, on ? '1' : '0');
    } catch {
      /* ignore */
    }
  };
  return (
    <div className="rounded-lg border bg-card">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <span className="text-sm font-medium">{t('Concordance')}</span>
        <span className="flex items-center gap-4">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={segmented}
              onChange={(e) => toggleSegmented(e.target.checked)}
            />
            {t('Show segmentation')}
          </label>
          {concPlan && (
            <span className="text-xs text-muted-foreground">
              {concPlan.truncated
                ? t(
                    '{hits, plural, one {# use} other {# uses}} in {docs, plural, one {# document} other {# documents}} (capped)',
                    { hits: concPlan.totalHits, docs: concPlan.totalDocs },
                  )
                : t(
                    '{hits, plural, one {# use} other {# uses}} in {docs, plural, one {# document} other {# documents}}',
                    { hits: concPlan.totalHits, docs: concPlan.totalDocs },
                  )}
            </span>
          )}
        </span>
      </div>

      {concLoading ? (
        <Loading label={t('Loading usage examples…')} className="py-10 text-center" />
      ) : concError ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">{concError}</p>
      ) : !concPlan || concPlan.totalHits === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground">
          {t('Not linked to any words or morphemes yet.')}
        </p>
      ) : (
        <div className="flex flex-col gap-3 p-3">
          {concGroups.map((g) => (
            <div key={g.docId} className="overflow-hidden rounded-md border">
              <div className="flex items-center gap-2 border-b bg-muted/50 px-3 py-1.5">
                <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-sm font-medium">{g.docName}</span>
                <span className="text-xs text-muted-foreground">
                  {t('{n, plural, one {# use} other {# uses}}', { n: g.docHits })}
                </span>
              </div>
              <div className="divide-y">
                {g.rows.map((row) => {
                  // Deep-link the target sentence via query params, so the row
                  // is an ordinary link: a new tab lands on the same sentence.
                  const tokenId = row.tokenIds?.[0];
                  const chosen =
                    !!tokenId &&
                    (selectedItem?.metadata?.examples || []).some(
                      (ex) => ex?.document === g.docId && ex?.token === tokenId,
                    );
                  return (
                    // The whole row shades under the pointer, the button's
                    // end of it too, so the link's own shade is not drawn
                    // over it.
                    <div
                      key={row.sentenceId}
                      className="group flex items-start hover:bg-muted/50 [&>a:hover]:bg-transparent"
                    >
                      <ContextRow
                        row={row}
                        to={sentenceTo(g.projectId, g.docId, row.sentenceId)}
                        segmented={segmented}
                      />
                      {canEdit && tokenId && (
                        <button
                          type="button"
                          disabled={chosen}
                          onClick={() => onAddExample(g.docId, tokenId)}
                          className={cn(
                            'mr-2 mt-1.5 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:opacity-100',
                            chosen
                              ? 'opacity-60'
                              : 'opacity-0 group-hover:opacity-100 disabled:opacity-30',
                          )}
                        >
                          <Quote className="h-3 w-3" />
                          {chosen ? t('Example') : t('Use as example')}
                        </button>
                      )}
                    </div>
                  );
                })}
                {g.rows.length === 0 && (
                  <p className="px-3 py-2 text-xs text-muted-foreground">
                    {t('Uses in this document could not be located. Open it to look.')}
                  </p>
                )}
              </div>
            </div>
          ))}

          {concHasMore && (
            <div ref={sentinelRef} className="flex justify-center py-2">
              <Button variant="outline" size="sm" onClick={loadMore} disabled={concLoadingMore}>
                {concLoadingMore
                  ? t('Loading…')
                  : t('Load more ({n, plural, one {# document} other {# documents}} left)', {
                      n: concPlan.totalDocs - concLoaded,
                    })}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
