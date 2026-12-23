import { useState, useEffect, useMemo, useRef } from 'react';
import { notifyError } from '@/utils/feedback';
import { statusOf } from '@ui/lib/errors.js';
import { planDeleteRefs, morphTypeOf } from '@/domain/vocabDictionary';
import {
  planKeptTypes,
  queueKeptTypes,
  busyLinkedDocument,
  linkedWhereNotWritable,
} from '@/domain/keptMorphType';
import { dropPrecedent } from '@/domain/precedentCache';
import { settledId } from '@ui/domain/pendingIds.js';
import { t } from '@ui/lib/i18n.js';

// Deleting the open entry: what it would touch, the link count the delete
// names and the server checks, and a refusal for that count, which opens the
// question again on the server's number. `entries` is useVocabEntries'.
export function useEntryDelete({
  entries,
  client,
  user,
  vocabularyId,
  fields,
  tree,
  selectedItem,
  dialog,
  dispatch,
  goItem,
}) {
  const {
    items,
    setItems,
    vocabLinked,
    fetchUsageCounts,
    readNow,
    bulkRepoint,
    metadataNow,
    foldPatches,
    selectedIdRef,
    unseedUnlessTyped,
    sendInTurn,
  } = entries;

  // What deleting the open entry would touch besides itself: the senses under
  // it (which become entries) and the fields that name it (cleared), all in
  // the same operation as the delete. Said in the question. The delete plans
  // them again on the entries read at Delete (`confirmDelete`).
  const deleteRefPatches = useMemo(
    () => (selectedItem ? planDeleteRefs(items, fields, [selectedItem.id]) : []),
    [items, fields, selectedItem],
  );
  // Only say the senses are freed when there are some: the count above covers
  // both them and the fields that name the entry.
  const deleteFreesSenses = !!tree.childrenOf.get(selectedItem?.id)?.length;

  // Deleting an entry deletes its links, so the delete names how many it
  // saw, and the server refuses it when that is no longer the number.
  // `deleteCountRef` is the count read when the dialog opened, compared at
  // Delete with a count read then: a link made meanwhile keeps the dialog
  // open on the new count. Null when it cannot be told (the count failed),
  // and then the delete goes unchecked, as before there was a count.
  // A refused delete leaves the number the server gave in `refusedDeleteRef`
  // for that entry, with the count read here just after the refusal: links
  // in projects this person cannot open are counted there and not here, so
  // the next Delete of it, while the count here is still that one, names the
  // server's. The refusal opens the question again on the server's count
  // (`deleteHidden`: the total, and how many of those this person cannot
  // see), unless another entry or dialog is open by then.
  const deleteCountRef = useRef(null);
  const refusedDeleteRef = useRef(new Map());
  // A morpheme that went by the entry's type keeps it only where this person
  // can write the project (planKeptTypes). Whether a link is in a project
  // they read and cannot write, asked when the question opens for an entry
  // with a type: { id, lost }. Links in projects they cannot open are known
  // from the refusal (`deleteHidden`).
  const [typesElsewhere, setTypesElsewhere] = useState(null);
  const typesElsewhereRef = useRef(null);
  typesElsewhereRef.current = typesElsewhere;
  const [deleteLinksChanged, setDeleteLinksChanged] = useState(false);
  const [deleteRefsChanged, setDeleteRefsChanged] = useState(false);
  const [deleteHidden, setDeleteHidden] = useState(null); // { id, total, hidden } | null
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;
  // Whether these entries are still on screen: a refusal can come back after
  // this person has gone to another page or another vocabulary, and the
  // queue outlives this screen.
  const shownRef = useRef({ mounted: true, vocabularyId });
  shownRef.current.vocabularyId = vocabularyId;
  useEffect(() => {
    const shown = shownRef.current;
    shown.mounted = true;
    return () => {
      shown.mounted = false;
    };
  }, []);
  const countLinks = async (id) => {
    try {
      if (!(await vocabLinked())) return 0;
      const res = await client.query({
        where: [['link', '?l', { item: settledId(id) }]],
        return: { group: [], aggregates: [['count']] },
      });
      return res?.results?.[0]?.[0] ?? 0;
    } catch (err) {
      console.error('Link count failed:', err);
      return null;
    }
  };
  const openDelete = () => {
    const id = selectedItem?.id;
    deleteCountRef.current = null;
    setDeleteLinksChanged(false);
    setDeleteRefsChanged(false);
    if (deleteHidden?.id !== id) setDeleteHidden(null);
    dispatch({ type: 'dialog/open', kind: 'delete' });
    if (!id) return;
    const counting = countLinks(id).then((n) => ({ id, n }));
    deleteCountRef.current = counting;
    if (typesElsewhere?.id !== id) setTypesElsewhere(null);
    if (morphTypeOf(tree, id)) {
      linkedWhereNotWritable(client, user, [settledId(id)])
        .then((lost) => setTypesElsewhere({ id, lost }))
        .catch((err) => console.error('Reading where the links are failed:', err));
    }
  };

  // The press of Delete whose reads are still on their way, one at a time.
  // Closing the question takes it back, so nothing is deleted once they land.
  const pressRef = useRef(null);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    if (dialog?.kind === 'delete') return;
    pressRef.current = null;
    setDeleting(false);
  }, [dialog]);
  const confirmDelete = async (e) => {
    e?.preventDefault?.();
    if (!selectedItem || pressRef.current) return;
    const press = {};
    pressRef.current = press;
    setDeleting(true);
    try {
      await deleteAsked(() => pressRef.current === press && shownRef.current.mounted);
    } finally {
      if (pressRef.current === press) {
        pressRef.current = null;
        setDeleting(false);
      }
    }
  };
  // `stillAsked()` is false once the question was closed.
  const deleteAsked = async (stillAsked) => {
    const deletedId = selectedItem.id;
    const opened = await deleteCountRef.current;
    const seen = await countLinks(deletedId);
    // What refers to it is cleared as the entries are stored now, not as this
    // page read them: another person may have added a sense under it, pointed
    // a field at it, or changed an entry that does (H2-2-1). The question
    // stays open when more entries refer to it than it said.
    let stored;
    try {
      stored = await readNow();
    } catch (err) {
      if (stillAsked()) notifyError(err, t('Failed to delete the entry'));
      return;
    }
    if (!stillAsked()) return;
    const patches = planDeleteRefs(stored, fields, [settledId(deletedId)]);
    const linksChanged =
      opened?.id === deletedId && opened.n != null && seen != null && seen !== opened.n;
    const refsGrew = patches.length > deleteRefPatches.length;
    if (linksChanged || refsGrew) {
      if (linksChanged) {
        deleteCountRef.current = Promise.resolve({ id: deletedId, n: seen });
        setDeleteLinksChanged(true);
        fetchUsageCounts();
      }
      if (refsGrew) setDeleteRefsChanged(true);
      return;
    }
    const refused = refusedDeleteRef.current.get(deletedId);
    const expectedLinkCount =
      seen == null ? undefined : refused && refused.seen === seen ? refused.server : seen;
    // A headword with many senses, or a root with many variants, is one
    // repoint per referring entry: the same walk the load-time repair does,
    // so the same bulk write.
    const before = metadataNow(stored);
    const deletedItem = selectedItem;
    const deletedType = morphTypeOf(tree, deletedId);
    const deletedFrom = vocabularyId;
    // The count the server found, when it refused the delete for its count.
    let serverCount = null;
    dispatch({ type: 'dialog/close' });
    goItem(null, { replace: true });
    if (patches.length) foldPatches(patches);
    setItems((prev) => prev.filter((i) => i.id !== deletedId));
    sendInTurn(
      `Delete entry "${selectedItem.form}"`,
      async () => {
        try {
          // The morphemes its links leave keep the type it gave them (Q1).
          const kept = await planKeptTypes(
            client,
            user,
            { itemIds: [settledId(deletedId)] },
            () => deletedType,
          );
          // The repoints, the types and the delete are one batch, so a delete
          // refused for its count leaves everything where it was.
          await client.batched(async (b) => {
            if (patches.length) await bulkRepoint(patches, before, b);
            queueKeptTypes(b, kept);
            await b.vocabItems.delete(settledId(deletedId), undefined, { expectedLinkCount });
          });
          refusedDeleteRef.current.delete(deletedId);
        } catch (err) {
          if (statusOf(err) === 409 && expectedLinkCount != null) {
            // The refusal's body carries the count the server found.
            const server = err?.responseData?.links;
            if (Number.isInteger(server)) serverCount = server;
          }
          throw err;
        } finally {
          // Its links go with it, in documents no editor has open.
          dropPrecedent();
        }
      },
      t('Failed to delete the entry'),
      {
        answered: (err) => serverCount != null || !!busyLinkedDocument(err),
        refused: async (err) => {
          unseedUnlessTyped();
          const busy = busyLinkedDocument(err);
          if (busy) notifyError(busy, t('Entry not deleted'));
          if (serverCount == null) return;
          const now = await countLinks(deletedId);
          const visible = now ?? expectedLinkCount;
          refusedDeleteRef.current.set(deletedId, { seen: visible, server: serverCount });
          const hidden = Math.max(0, serverCount - visible);
          const lost =
            deletedType != null &&
            (hidden > 0 ||
              (typesElsewhereRef.current?.id === deletedId && typesElsewhereRef.current.lost));
          const linkedTo = hidden
            ? t(
                'It is linked to {n, plural, one {# word/morpheme} other {# words/morphemes}}, {hidden} of them in projects you cannot open.',
                { n: serverCount, hidden },
              )
            : t('It is linked to {n, plural, one {# word/morpheme} other {# words/morphemes}}.', {
                n: serverCount,
              });
          const linked = lost
            ? `${linkedTo} ${t('Morphemes in projects you cannot write that took their type from it will have none.')}`
            : linkedTo;
          // Someone moved on meanwhile (another entry or dialog open, or
          // this screen left): the count is said, not asked again. A refusal can come back before
          // the delete's own close and navigation have rendered.
          const openId = selectedIdRef.current && settledId(selectedIdRef.current);
          const movedOn =
            !shownRef.current.mounted ||
            shownRef.current.vocabularyId !== deletedFrom ||
            (openId && openId !== deletedId) ||
            (dialogRef.current && dialogRef.current.kind !== 'delete');
          if (movedOn) {
            notifyError(linked, t('Entry not deleted'));
            return;
          }
          setItems((prev) =>
            prev.some((i) => i.id === deletedId) ? prev : [...prev, deletedItem],
          );
          deleteCountRef.current = Promise.resolve({ id: deletedId, n: now });
          setDeleteLinksChanged(visible !== expectedLinkCount);
          setDeleteHidden({ id: deletedId, total: serverCount, hidden });
          goItem(deletedId, { replace: true });
          dispatch({ type: 'dialog/open', kind: 'delete' });
        },
      },
    );
  };

  const openId = selectedItem?.id;
  // Said in the question while it is about an entry with a type and some of
  // its links are where its type would be lost.
  const deleteTypesLost =
    !!openId &&
    !!morphTypeOf(tree, openId) &&
    ((typesElsewhere?.id === openId && typesElsewhere.lost) ||
      (deleteHidden?.id === openId && deleteHidden.hidden > 0));

  return {
    deleteRefPatches,
    deleteFreesSenses,
    deleteLinksChanged,
    deleteRefsChanged,
    deleteHidden,
    deleteTypesLost,
    deleting,
    openDelete,
    confirmDelete,
  };
}
