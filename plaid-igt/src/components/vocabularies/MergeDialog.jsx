import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@ui/components/ui/dialog';
import { t } from '@ui/lib/i18n.js';
import { itemLabel } from '@/domain/vocabDictionary';
import { settledId } from '@ui/domain/pendingIds.js';
import { collationKey } from '@ui/domain/collation';
import { FormLabel } from './FormLabel';
import { ItemPicker } from './ItemPicker';
import { EntryDetail, MergeSummary } from '../projects/bulk/mergeParts.jsx';
import { Progress } from '../projects/bulk/parts.jsx';
import { useMergeEntries } from '../projects/bulk/useMergeEntries.js';

// Merges other entries with the open one, as Bulk Edit's Merge panel does
// (useMergeEntries). It starts from the entry `openedId`, which is the one kept
// until another is chosen, and the others are found and added here. Mounted
// while it is open.
//
// The links are counted as an entry is added and again whenever the choice
// changes. Merge waits for that count, so what it writes is what is said.
export const MergeDialog = ({
  openedId,
  items,
  fields,
  numbers,
  tree,
  usageCounts,
  client,
  vocabularyId,
  ready,
  linked,
  onMerged,
  onReread,
  onClose,
  // Where focus goes when the open entry, and with it the Merge action that
  // opened this, is gone. Returns whether it found a place (EntryDialogs does
  // the same). After a merge the caller puts focus on the entry kept.
  focusAfterClose,
}) => {
  const nameOf = (id) =>
    itemLabel(
      items.find((it) => it.id === id),
      numbers,
    );
  const [opened] = useState(openedId);
  // The entries to merge with it, in the order they were added. One that is
  // gone from the vocabulary is not among them any more, and is named as gone.
  const [added, setAdded] = useState([]);
  const [kept, setKept] = useState(opened);
  // The name each entry had as it came into the merge.
  const names = useRef(new Map([[opened, nameOf(settledId(opened))]]));
  const entries = [opened, ...added]
    .map((id) => items.find((it) => it.id === settledId(id)))
    .filter(Boolean);
  const ids = entries.map((it) => it.id);
  const gone = [opened, ...added].filter((id) => !ids.includes(settledId(id)));
  const isOpened = (id) => id === settledId(opened);
  const survivor = ids.includes(settledId(kept)) ? settledId(kept) : null;
  const inputs = JSON.stringify([ids, survivor]);
  // The inputs last counted for. A count that failed is not tried again by
  // itself: Preview is there for that.
  const [counted, setCounted] = useState(null);
  const merged = useRef(false);
  // The open entry was gone at the last read.
  const openedGone = useRef(false);
  // A merge that lands after this screen is left says so and moves no one.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const { r, losers, typing, preview, apply } = useMergeEntries({
    client,
    vocabId: vocabularyId,
    items,
    fields,
    numbers,
    chosen: ids,
    survivor,
    canMerge: true,
    inputs,
    ready,
    linked,
    onMerged: (...result) => {
      if (!shown.current) return;
      merged.current = true;
      onMerged(...result);
    },
    onReread: (fresh) => {
      if (!shown.current) return;
      setCounted(null);
      openedGone.current = !fresh.some((it) => isOpened(it.id));
      onReread(fresh);
      // With fewer than two left there is nothing to merge.
      if (fresh.filter((it) => ids.includes(it.id)).length < 2) onClose();
    },
  });
  const { plan } = r;
  const countable = !r.busy && !plan && !!survivor && losers.length > 0;
  useEffect(() => {
    if (!countable || counted === inputs) return;
    setCounted(inputs);
    preview();
    // `preview` is made anew every render, and `inputs` is all it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countable, counted, inputs]);
  const applying = r.busy && !r.previewing;
  // Offered before anything is typed: the entries spelled as the open one, those
  // of its own sense tree last.
  const suggested = useMemo(() => {
    const id = settledId(opened);
    const form = collationKey(tree.byId.get(id)?.form);
    const alike = items.filter((it) => collationKey(it.form) === form);
    const own = (it) => tree.rootOf.get(it.id) === tree.rootOf.get(id);
    return [...alike.filter((it) => !own(it)), ...alike.filter(own)];
  }, [items, tree, opened]);
  const searchId = useId();
  const keepId = useId();
  const drop = (id) => {
    setAdded((prev) => prev.filter((x) => settledId(x) !== id));
    if (survivor === id) setKept(opened);
    // Added again, it is counted again.
    setCounted(null);
    // The Remove button goes with the entry.
    document.getElementById(searchId)?.focus();
  };
  const uncounted = countable && counted === inputs;
  // Why Merge is off, except while the links are counted, which Progress says.
  const why =
    entries.length < 2
      ? t('Add an entry to merge.')
      : !survivor
        ? t('Choose the entry to keep.')
        : uncounted
          ? t('The links were not counted.')
          : null;

  return (
    <Dialog open onOpenChange={(o) => !o && !applying && onClose()}>
      <DialogContent
        // Where the dialog is as high as the window, the entries scroll, and
        // what the merge does stays in view with its button.
        className="flex max-w-2xl flex-col [&>*]:shrink-0"
        onCloseAutoFocus={(e) => {
          if (merged.current || ((openedGone.current || !ids.some(isOpened)) && focusAfterClose()))
            e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('Merge entries')}</DialogTitle>
          <DialogDescription>
            {t(
              'Links and references to the other entries move to the survivor, which also takes their examples from documents. Their field values are lost, and the entries are deleted.',
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <ItemPicker
            inline
            autoFocus
            id={searchId}
            items={items}
            numbers={numbers}
            usageCounts={usageCounts}
            suggested={suggested}
            exclude={new Set(ids)}
            disabled={applying}
            // Not said once the entries spelled alike stand below, added.
            noneSuggested={
              suggested.every((it) => it.id === settledId(opened))
                ? t('No other entry is spelled alike.')
                : null
            }
            onPick={(id) => {
              names.current.set(id, nameOf(id));
              setAdded((prev) => [...prev, id]);
            }}
          />
        </div>
        <div className="flex min-h-28 min-w-0 !shrink flex-col gap-1.5">
          <p id={keepId} className="text-xs font-medium text-muted-foreground">
            {t('Entry to keep')}
          </p>
          <div className="max-h-[45vh] min-h-0 overflow-y-auto rounded-lg border">
            <fieldset disabled={applying} aria-labelledby={keepId} className="min-w-0 divide-y">
              {entries.map((it) => (
                <div key={it.id} className="relative px-3 py-2">
                  <label className="flex cursor-pointer items-center gap-2 pr-8 text-sm">
                    <input
                      type="radio"
                      name="vocab-merge-survivor"
                      checked={survivor === it.id}
                      onChange={() => setKept(it.id)}
                      className="accent-primary"
                      aria-label={t('Keep {name}', { name: nameOf(it.id) })}
                    />
                    <FormLabel form={it.form} index={numbers.get(it.id)} className="font-medium" />
                    {survivor === it.id && (
                      <span className="text-xs text-muted-foreground">{t('Survivor')}</span>
                    )}
                  </label>
                  {!isOpened(it.id) && (
                    <button
                      type="button"
                      aria-label={t('Remove {name}', { name: nameOf(it.id) })}
                      onClick={() => drop(it.id)}
                      className="absolute right-3 top-2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <div className="pl-6 pt-1">
                    <EntryDetail item={it} fields={fields} nameOf={nameOf} client={client} />
                  </div>
                </div>
              ))}
            </fieldset>
          </div>
        </div>
        {/* As high as what a merge says, so counting again moves nothing. */}
        <div className="flex min-h-12 flex-col gap-1 text-sm">
          <div className="flex flex-col gap-1" role="status">
            {gone.map((id) => (
              <span key={id}>{t('“{name}” was deleted.', { name: names.current.get(id) })}</span>
            ))}
            {why && <span>{why}</span>}
            {plan && survivor && (
              <MergeSummary
                items={items}
                numbers={numbers}
                survivor={survivor}
                losers={losers}
                plan={plan}
                typing={typing}
              />
            )}
          </div>
          <Progress
            text={r.previewing ? t('Counting links…') : r.progress}
            startedAt={r.startedAt}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={applying}>
            {t('Cancel')}
          </Button>
          {uncounted && (
            <Button variant="outline" onClick={preview}>
              {t('Preview')}
            </Button>
          )}
          <Button onClick={apply} disabled={r.busy || !plan || !survivor}>
            {t('Merge')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
