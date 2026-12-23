import { memo } from 'react';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { t } from '@ui/lib/i18n.js';
import { copyInterlinear } from '@/components/shared/interlinearCopy.js';
import {
  LOOSE,
  acceptExample,
  acceptSearch,
  addSearch,
  changeSearch,
  holds,
  moveExampleBy,
  pin,
  removeSearch,
  unpin,
} from './noteModel.js';
import { NoteExample } from './NoteExample.jsx';
import { NoteSearch } from './NoteSearch.jsx';
import { SearchEditor } from './SearchEditor.jsx';

export const PartHeading = ({ children }) => (
  <h4 className="text-xs font-semibold text-muted-foreground">{children}</h4>
);

/**
 * The searches and the pinned examples of one place of a note, a claim or the
 * those outside claims (`at`, `place`). `page` is what NotePage hands all of them.
 */
export const Evidence = memo(({ at, place, page }) => {
  const { change, editing, setEditing, counts, setMoving } = page;
  const confirm = useConfirm();
  const writing = !!editing?.argument;
  const canMove = at === LOOSE && page.hasClaims;

  // The sentences pinned from a search, which are in its colours.
  const hasExamples = (search) => place.examples.some((e) => e.search === search.id);
  const isCounted = (search) => counts.countFor(search.pattern).state === 'ok';

  const editor = (search) => (
    <SearchEditor
      key={search?.id ?? 'new'}
      search={search}
      client={page.client}
      project={page.project}
      layerInfo={page.layerInfo}
      check={page.check}
      hitsOf={search && hasExamples(search) && isCounted(search) ? search.pattern : null}
      onCancel={() => setEditing(null)}
      onSave={(typed) => {
        change((n) => (search ? changeSearch(n, at, search.id, typed) : addSearch(n, at, typed)));
        counts.ask(typed.pattern);
        setEditing(null);
      }}
    />
  );
  const isEditing = (id) => editing?.at === at && editing.id === id;

  const remove = async (search) => {
    const ok = await confirm({
      title: t('Delete search {handle}?', { handle: search.handle }),
      description: search.label || search.pattern,
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (ok) change((n) => removeSearch(n, at, search.id));
  };

  return (
    <>
      {place.searches.length > 0 && (
        <ul className="divide-y">
          {place.searches.map((search) =>
            isEditing(search.id) ? (
              <li key={search.id} className="py-2">
                {editor(search)}
              </li>
            ) : (
              <NoteSearch
                key={search.id}
                search={search}
                count={counts.countFor(search.pattern)}
                hasExamples={hasExamples(search)}
                client={page.client}
                projectId={page.projectId}
                documents={page.documents}
                fields={page.fields}
                held={(sentence) => holds(place, sentence)}
                onLink={page.link}
                writing={writing}
                onPin={(hit) => change((n) => pin(n, at, { ...hit, search: search.id }))}
                onRetry={() => counts.ask(search.pattern)}
                onAccept={() => change((n) => acceptSearch(n, at, search.id))}
                onEdit={() => setEditing({ at, id: search.id })}
                onDelete={() => remove(search)}
                onMove={canMove ? () => setMoving({ search: search.id }) : null}
              />
            ),
          )}
        </ul>
      )}
      {isEditing(null) && editor(null)}
      {place.examples.length > 0 && (
        <section className="flex flex-col gap-1">
          <PartHeading>{t('Examples')}</PartHeading>
          <ol className="divide-y" onCopy={copyInterlinear}>
            {place.examples.map((example, i) => {
              const search = place.searches.find((s) => s.id === example.search);
              return (
                <NoteExample
                  key={example.sentence}
                  example={example}
                  search={search}
                  count={search && counts.countFor(search.pattern)}
                  documents={page.documents}
                  projectId={page.projectId}
                  fields={page.fields}
                  first={i === 0}
                  last={i === place.examples.length - 1}
                  onAccept={() => change((n) => acceptExample(n, at, example.sentence))}
                  onLink={page.link}
                  writing={writing}
                  onUnpin={() => change((n) => unpin(n, at, example.sentence))}
                  onMoveBy={(by) => change((n) => moveExampleBy(n, at, example.sentence, by))}
                  onMove={canMove ? () => setMoving({ sentence: example.sentence }) : null}
                />
              );
            })}
          </ol>
        </section>
      )}
    </>
  );
});
Evidence.displayName = 'Evidence';
