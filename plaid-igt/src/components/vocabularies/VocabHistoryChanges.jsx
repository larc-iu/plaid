import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { t } from '@ui/lib/i18n.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { documentViewSearch, historyChangesHref } from '@ui/hooks/useHistoryParam.js';
import { entryChanges, linkCounts } from '@/domain/historyChanges.js';
import { vocabularyPlacer } from '@/domain/undoPlaces.js';
import { isJobUndo } from '@/domain/undoSummary.js';
import { APP_ROUTES } from '@/appRoutes.js';
import { FROM_PARAM } from '@/domain/fromText.js';
import { EntryChangeList } from '../documents/history/EntryChangeList.jsx';
import { useChangeRows } from '../documents/history/useChangeRows.js';
import { UndoDialog } from '../documents/history/UndoDialog.jsx';
import { formatNumber } from '@ui/lib/formatNumber.js';

// How many documents the links list names, of an entry that moved links in
// more (a merge of a common entry reaches every document of a corpus).
const LINK_DOCUMENTS_SHOWN = 50;

/**
 * What a History entry of a vocabulary changed, the default view of a whole
 * entry: the vocabulary's entries it created, changed, merged or deleted,
 * before and after, by the vocabulary's own field names, and the links it
 * moved, removed or made for them, counted per document, each document a
 * link to its own History at this entry. `past` is the vocabulary as of the
 * entry's end (`{time, vocabulary}`, useVocabHistory), which names entries.
 *
 * Both reads are read whole before anything is drawn (useChangeRows): the
 * vocabulary's own rows (`?vocab-layer-id=`), its entries and itself, and the
 * whole entry's for the links, since a link is a document's row and the
 * vocabulary's read leaves links out. Past CHANGE_ROWS_CEILING rows, the
 * entries are not drawn (a link to the vocabulary as of the entry instead),
 * and the links not counted.
 *
 * `canUndo`: Undo over the changes, for the vocabulary's maintainers. It
 * undoes the entry's part in this vocabulary, its entries and every link to
 * them in any document (UndoDialog), then `onUndone` goes back to the
 * vocabulary now. A job's undo is final, and offers none.
 */
export const VocabHistoryChanges = ({
  client,
  vocabularyId,
  entry,
  past,
  canUndo: canManage = false,
  onUndone,
}) => {
  const [undoOpen, setUndoOpen] = useState(false);
  const canUndo = canManage && !isJobUndo(entry);
  const streams = useMemo(
    () => [
      { key: 'own', opts: { vocabLayerId: vocabularyId } },
      { key: 'all', opts: {} },
    ],
    [vocabularyId],
  );
  const data = useChangeRows(client, past ? entry.id : null, streams);
  const { search } = useLocation();
  const errors = Object.values(data.errors);
  const done = !data.reading && !errors.length && !data.over.own;
  const view = useMemo(() => {
    if (!past || !done) return null;
    const vocabularies = { [vocabularyId]: past.vocabulary };
    const own = data.rows.own;
    const links = data.rows.all.filter((r) => r.kind === 'vocab-link');
    const mine = [...own.filter((r) => r.kind === 'vocab-item'), ...links];
    const self = own.find((r) => r.kind === 'vocab-layer' && r.id === vocabularyId);
    const settings = [];
    if (self?.before && self?.after) {
      if ((self.before.name ?? '') !== (self.after.name ?? '')) {
        settings.push({
          label: t('Name'),
          before: self.before.name ?? '',
          after: self.after.name ?? '',
        });
      }
      if (JSON.stringify(self.before.config ?? {}) !== JSON.stringify(self.after.config ?? {})) {
        settings.push({ label: t('Settings'), before: '', after: t('Changed') });
      }
    }
    return {
      entries: entryChanges(mine, vocabularies),
      links: data.over.all ? null : linkCounts(links, vocabularyId),
      settings,
    };
  }, [past, done, data.rows, data.over.all, vocabularyId]);

  const shownDocs = useMemo(
    () => (view?.links || []).slice(0, LINK_DOCUMENTS_SHOWN).map((c) => c.documentId),
    [view],
  );
  const docs = useDocumentNames(client, shownDocs);
  // A row the undo leaves is placed at its entry, named by its form in the
  // entry's rows, or at its document, named where the links table names it.
  const place = useMemo(() => {
    const forms = new Map();
    for (const r of data.rows.own || []) {
      if (r.kind === 'vocab-item') forms.set(r.id, (r.after ?? r.before)?.form ?? '');
    }
    return vocabularyPlacer({
      vocabularyId,
      vocabularyName: past?.vocabulary?.name,
      entryName: (id) => forms.get(id),
      documentOf: (id) => docs[id] ?? null,
    });
  }, [data.rows.own, vocabularyId, past, docs]);

  if (!past) return <Loading label={t('Loading changes…')} />;
  if (data.reading) {
    return <Loading label={t('Reading changes, {n} so far', { n: formatNumber(data.read) })} />;
  }
  if (errors.length) {
    return (
      <div className="flex flex-col gap-2" data-testid="history-changes">
        {errors.map((e) => (
          <Notice key={e} tone="error">
            {e}
          </Notice>
        ))}
      </div>
    );
  }
  if (!view) {
    return (
      <div className="flex flex-col items-start gap-2" data-testid="history-changes">
        <p className="text-sm" data-testid="change-count">
          {t('Too many changes to show here.')}
        </p>
        <Button asChild variant="outline" size="sm">
          <Link to={{ search: documentViewSearch(search) }}>{t('Show vocabulary')}</Link>
        </Button>
      </div>
    );
  }
  const links = view.links || [];
  const linkTotal = links.reduce((n, c) => n + c.moved + c.removed + c.made, 0);
  const nothing = !view.entries.length && !links.length && !view.settings.length && !!view.links;

  return (
    <div className="flex flex-col gap-4" data-testid="history-changes">
      {nothing ? (
        <p className="text-sm text-muted-foreground">{t('No changes to show.')}</p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm" data-testid="change-count">
            {linkTotal > 0
              ? t(
                  '{n, plural, one {# entry} other {# entries}}, {links, plural, one {# link} other {# links}} in {docs, plural, one {# document} other {# documents}}',
                  { n: view.entries.length, links: linkTotal, docs: links.length },
                )
              : t('{n, plural, one {# entry} other {# entries}}', { n: view.entries.length })}
          </p>
          {canUndo && (
            <Button variant="outline" size="sm" onClick={() => setUndoOpen(true)}>
              {t('Undo')}
            </Button>
          )}
        </div>
      )}
      {canUndo && (
        <UndoDialog
          open={undoOpen}
          onOpenChange={setUndoOpen}
          client={client}
          entry={entry}
          scope={{ vocabLayerId: vocabularyId }}
          place={place}
          from={new URLSearchParams(search).get(FROM_PARAM)}
          onUndone={onUndone}
        />
      )}

      {view.settings.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          {view.settings.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-xs text-muted-foreground">{f.label}</dt>
              <dd dir="auto">
                {f.before && <del className="me-2 text-muted-foreground">{f.before}</del>}
                {f.after}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {view.entries.length > 0 && (
        <EntryChangeList
          entries={view.entries}
          entryId={entry.id}
          from={new URLSearchParams(search).get(FROM_PARAM)}
        />
      )}

      {!view.links && (
        <section>
          <h3 className={`${TYPE.card} mb-2`}>{t('Links')}</h3>
          <p className="text-sm text-muted-foreground" data-testid="link-counts">
            {t('Too many changes in documents to count.')}
          </p>
        </section>
      )}

      {links.length > 0 && (
        <section>
          <h3 className={`${TYPE.card} mb-2`}>{t('Links')}</h3>
          <table className="text-sm" data-testid="link-counts">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-1 pr-6 font-medium">{t('Document')}</th>
                <th className="py-1 pr-6 text-right font-medium">{t('Moved')}</th>
                <th className="py-1 pr-6 text-right font-medium">{t('Removed')}</th>
                <th className="py-1 text-right font-medium">{t('Made')}</th>
              </tr>
            </thead>
            <tbody>
              {links.slice(0, LINK_DOCUMENTS_SHOWN).map((c) => {
                const doc = docs[c.documentId];
                return (
                  <tr key={c.documentId} className="border-t" data-document={c.documentId}>
                    <td className="py-1 pr-6">
                      {doc ? (
                        <Link
                          className="font-text hover:underline"
                          dir="auto"
                          to={historyChangesHref(
                            APP_ROUTES.document(doc.project, c.documentId),
                            entry.id,
                          )}
                        >
                          {doc.name}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">{t('Document')}</span>
                      )}
                    </td>
                    <td className="py-1 pr-6 text-right tabular-nums">{c.moved || ''}</td>
                    <td className="py-1 pr-6 text-right tabular-nums">{c.removed || ''}</td>
                    <td className="py-1 text-right tabular-nums">{c.made || ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {links.length > LINK_DOCUMENTS_SHOWN && (
            <p className="mt-1 text-sm text-muted-foreground">
              {t('And {n, plural, one {# more document} other {# more documents}}.', {
                n: links.length - LINK_DOCUMENTS_SHOWN,
              })}
            </p>
          )}
        </section>
      )}
    </div>
  );
};

// The name and project of each document in `ids`, read once each (a short
// read, no body). A document that cannot be read stays unnamed.
const useDocumentNames = (client, ids) => {
  const [names, setNames] = useState({});
  const key = ids.join(',');
  useEffect(() => {
    let live = true;
    const wanted = key ? key.split(',') : [];
    Promise.all(
      wanted.map((id) =>
        client.documents.get(id).then(
          (d) => [id, { name: d?.name ?? '', project: d?.project }],
          () => [id, null],
        ),
      ),
    ).then((pairs) => {
      if (live) setNames((prev) => ({ ...prev, ...Object.fromEntries(pairs) }));
    });
    return () => {
      live = false;
    };
  }, [client, key]);
  return names;
};
