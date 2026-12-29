import { useMemo, useState } from 'react';
import { readRole } from '@larc-iu/plaid-client';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { SegmentedControl } from '@ui/components/shared/SegmentedControl.jsx';
import { t, tx } from '@ui/lib/i18n.js';
import { canManageProject } from '@ui/domain/permissions.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { documentViewSearch } from '@ui/hooks/useHistoryParam.js';
import { useKeptPlace } from '@ui/hooks/useKeptPlace.js';
import { documentPlacer } from '@/domain/undoPlaces.js';
import { fromTextValue } from '@/domain/fromText.js';
import { isJobUndo } from '@/domain/undoSummary.js';
import { dropPrecedent } from '@/domain/precedentCache';
import { SentenceChange } from './SentenceChange.jsx';
import { EntryChangeList } from './EntryChangeList.jsx';
import { ChangeValue } from './ChangeValue.jsx';
import { countLine } from './changeMarks.js';
import { UndoDialog } from './UndoDialog.jsx';

const NONE = [];

/**
 * What a History entry changed in this document, the default view of a whole
 * entry (the shell's `historyChanges`): each sentence it changed, in reading
 * order, before and after; then the document's name and metadata, the
 * lexicon entries it created, changed, merged or deleted, and what it changed
 * outside the sentences. A line over it says what it changed, by kind, and
 * how many of those replaced a person's value, which a switch shows alone.
 *
 * Read whole from core before anything is drawn (`changes`, useEntryChanges,
 * the read the marks in the grid share): this document's rows, and each of its
 * vocabularies' entry rows, since a page of them can hold a text edit's
 * shifted tokens without its text. The sentences are placed in the document as
 * of the entry's end (`historySnapshot`), which the shell reads for the entry
 * anyway, and drawn a number at a time. It opens at the sentence the reader
 * was at (`place`), or the nearest of those drawn. An entry with a row beyond
 * CHANGE_ROWS_CEILING is not drawn: it says so, with a link to the document as
 * of it.
 *
 * Over the changes, Undo for those who may restore (`user` a maintainer of
 * the project, and no service run writing): it undoes this entry's rows in
 * this document (UndoDialog), then the page goes back to the document now
 * (`backToNow`). A job's undo is final, and offers none.
 */
export const DocumentHistoryChanges = ({ context, user = null }) => {
  const {
    client,
    projectId,
    documentId,
    pastEntry,
    historySnapshot: after,
    liveDoc,
    backToNow,
    changes,
    place: keeper,
  } = context;
  const canUndo =
    canManageProject(context.project, user) && !context.writeLockHeld && !isJobUndo(pastEntry);
  const [undoOpen, setUndoOpen] = useState(false);
  const { data, docRows, entryRows, view, only, setOnly, shown, showMore } = changes;
  const { search } = useLocation();
  const errors = Object.values(data.errors);

  // What the Undo dialog needs of the rows: the role of each token row, and
  // the vocabularies whose entries the entry changed.
  const undoRows = useMemo(() => {
    if (!docRows || !after) return null;
    const roles = new Map();
    for (const tl of after.raw?.textLayers || []) {
      for (const tkl of tl.tokenLayers || []) roles.set(tkl.id, readRole(tkl.config));
    }
    const tokenRows = docRows
      .filter((r) => r.kind === 'token')
      .map((r) => ({ id: r.id, role: roles.get(r.layer) }));
    const vocabIds = [
      ...new Set(entryRows.filter((r) => r.kind === 'vocab-item').map((r) => r.vocabLayer)),
    ];
    const vocabularies = vocabIds.map((id) => ({
      id,
      name: after.vocabularies?.[id]?.name ?? '',
    }));
    return { tokenRows, vocabularies };
  }, [docRows, entryRows, after]);
  const place = useMemo(
    () => documentPlacer(liveDoc, { projectId, documentId, rows: docRows || [] }),
    [liveDoc, projectId, documentId, docRows],
  );

  const persons = only === 'persons';
  const picked = useMemo(() => {
    const all = view?.sentences ?? NONE;
    return persons ? all.filter((s) => s.replaced > 0) : all;
  }, [view, persons]);
  const sentences = useMemo(() => picked.slice(0, shown), [picked, shown]);
  const spots = useMemo(
    () => sentences.map((s) => ({ id: s.id, at: s.place?.at ?? 0 })),
    [sentences],
  );
  useKeptPlace(keeper, { items: spots, view: 'changes', ready: !!after && !!view });

  if (!after) return <Loading label={t('Loading changes…')} />;
  if (data.reading) {
    return (
      <Loading
        label={t('Reading changes, {n, number} so far', { n: data.read })}
        className="pt-2"
      />
    );
  }
  if (errors.length) {
    return (
      <div className="flex flex-col gap-2 pt-2" data-testid="history-changes">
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
      <div className="flex flex-col items-start gap-2 pt-2" data-testid="history-changes">
        <p className="text-sm" data-testid="change-count">
          {t('Too many changes to show here.')}
        </p>
        <Button asChild variant="outline" size="sm">
          <Link to={{ search: documentViewSearch(search) }}>{t('Show document')}</Link>
        </Button>
      </div>
    );
  }
  const { elsewhere } = view;
  const dir = after.textDirection;

  return (
    <div className="flex flex-col gap-4 pt-2" data-testid="history-changes">
      {view.changes === 0 ? (
        <p className="text-sm text-muted-foreground">{t('No changes to show.')}</p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm" data-testid="change-count">
            {countLine(view.kinds, view.replaced)}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              label={t('Filter')}
              value={only}
              onChange={setOnly}
              options={[
                { value: 'all', label: t('All changes') },
                {
                  value: 'persons',
                  label: t('A person’s value replaced'),
                  count: view.replaced,
                },
              ]}
            />
            {canUndo && (
              <Button variant="outline" size="sm" onClick={() => setUndoOpen(true)}>
                {t('Undo')}
              </Button>
            )}
          </div>
        </div>
      )}
      {canUndo && (
        <UndoDialog
          open={undoOpen}
          onOpenChange={setUndoOpen}
          client={client}
          entry={pastEntry}
          scope={{ documentId }}
          place={place}
          tokenRows={undoRows?.tokenRows}
          vocabularies={undoRows?.vocabularies}
          from={fromTextValue({ projectId, documentId })}
          onUndone={async () => {
            // Links may have moved, and with them what the grid proposes.
            dropPrecedent();
            await backToNow?.();
          }}
        />
      )}
      {view.changes > 0 && <Legend />}

      {sentences.map((s) => (
        <SentenceChange key={s.id} s={s} dir={dir} projectId={projectId} documentId={documentId} />
      ))}
      {picked.length > shown && (
        <div>
          <Button variant="outline" size="sm" onClick={showMore}>
            {t('Show more sentences')}
          </Button>
        </div>
      )}

      {!persons && view.documentFields.length > 0 && (
        <section>
          <h3 className={`${TYPE.card} mb-2`}>{t('Document')}</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            {view.documentFields.map((f, i) => (
              <div key={i} className="contents">
                <dt className="text-xs text-muted-foreground">{f.label}</dt>
                <dd className="font-text" dir="auto">
                  <ChangeValue c={{ ...f, changed: true, replaced: false }} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {!persons && view.entries.length > 0 && (
        <section>
          <h3 className={`${TYPE.card} mb-2`}>{t('Lexicon')}</h3>
          <EntryChangeList
            entries={view.entries}
            entryId={pastEntry.id}
            from={fromTextValue({ projectId, documentId })}
          />
        </section>
      )}

      {!persons && (elsewhere.transcript > 0 || elsewhere.other > 0 || elsewhere.deleted > 0) && (
        <ul className="text-sm text-muted-foreground" data-testid="changes-elsewhere">
          {elsewhere.transcript > 0 && (
            <li>
              {t('{n, plural, one {# change} other {# changes}} to transcript segments', {
                n: elsewhere.transcript,
              })}
            </li>
          )}
          {elsewhere.other > 0 && (
            <li>
              {t('{n, plural, one {# change} other {# changes}} to other annotations', {
                n: elsewhere.other,
              })}
            </li>
          )}
          {elsewhere.deleted > 0 && (
            <li>
              {t('{n, plural, one {# change} other {# changes}} to annotations deleted later', {
                n: elsewhere.deleted,
              })}
            </li>
          )}
        </ul>
      )}
    </div>
  );
};

// The marks of the old and new values, in the grid legend's words.
const Legend = () => (
  <p className="text-xs text-muted-foreground">
    {tx(
      'New over old. Marks: <machine>machine-made</machine> · <contributed>contributed</contributed> · <confirmed>confirmed</confirmed> · plain: a person’s · <del>red</del>: a person’s value replaced',
      {
        machine: (c) => <span className="plaid-prov--machine">{c}</span>,
        contributed: (c) => <span className="plaid-prov--contributed">{c}</span>,
        confirmed: (c) => (
          <span className="underline decoration-[var(--plaid-machine-soft)] underline-offset-[3px]">
            {c}
          </span>
        ),
        del: (c) => <del className="text-destructive-strong">{c}</del>,
      },
    )}
  </p>
);
