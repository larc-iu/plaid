import { useEffect, useRef, useState } from 'react';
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
import { FormLabel } from './FormLabel';
import { EntryDetail, MergeSummary } from '../projects/bulk/mergeParts.jsx';
import { Progress } from '../projects/bulk/parts.jsx';
import { useMergeEntries } from '../projects/bulk/useMergeEntries.js';

// Merges the entries ticked in the Entries list into the one kept, as Bulk
// Edit's Merge panel does (useMergeEntries). `entries` is the ticked ones, in
// the order they were ticked: the first is the one kept until another is
// chosen, as in Bulk Edit. Mounted while it is open.
//
// The links are counted as the dialog opens and again whenever another entry
// is kept. Merge waits for that count, so what it writes is what is said.
export const MergeDialog = ({
  entries,
  items,
  fields,
  numbers,
  client,
  vocabularyId,
  ready,
  linked,
  onMerged,
  onReread,
  onClose,
  // Where focus goes when the Merge button that opened this is gone with the
  // ticks. Returns whether it found a place (EntryDialogs does the same).
  focusAfterClose,
}) => {
  const [kept, setKept] = useState(() => entries[0]?.id ?? null);
  const ids = entries.map((it) => it.id);
  const survivor = ids.includes(settledId(kept)) ? settledId(kept) : null;
  const inputs = JSON.stringify([ids, survivor]);
  // The inputs last counted for. A count that failed is not tried again by
  // itself: Preview is there for that.
  const [counted, setCounted] = useState(null);
  const openerRef = useRef(null);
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
    onMerged: (...merged) => shown.current && onMerged(...merged),
    onReread: (fresh) => {
      if (!shown.current) return;
      setCounted(null);
      onReread(fresh);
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
  const nameOf = (id) =>
    itemLabel(
      items.find((it) => it.id === id),
      numbers,
    );

  return (
    <Dialog open onOpenChange={(o) => !o && !applying && onClose()}>
      <DialogContent
        className="max-w-2xl"
        onOpenAutoFocus={() => {
          openerRef.current = document.activeElement;
        }}
        onCloseAutoFocus={(e) => {
          if (openerRef.current?.isConnected) return;
          if (focusAfterClose()) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('Merge {n, plural, one {# entry} other {# entries}}', { n: entries.length })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'Links and references to the other entries move to the survivor, which also takes their examples from documents. Their field values are lost, and the entries are deleted.',
            )}
          </DialogDescription>
        </DialogHeader>
        <fieldset
          disabled={applying}
          className="max-h-[45vh] min-w-0 divide-y overflow-y-auto rounded-lg border"
        >
          <legend className="sr-only">{t('Entry to keep')}</legend>
          {entries.map((it) => (
            <div key={it.id} className="px-3 py-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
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
              <div className="pl-6 pt-1">
                <EntryDetail item={it} fields={fields} nameOf={nameOf} client={client} />
              </div>
            </div>
          ))}
        </fieldset>
        {plan && survivor && (
          <div className="flex flex-col gap-1" role="status">
            <MergeSummary
              items={items}
              numbers={numbers}
              survivor={survivor}
              losers={losers}
              plan={plan}
              typing={typing}
            />
          </div>
        )}
        <Progress text={r.previewing ? t('Counting links…') : r.progress} startedAt={r.startedAt} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={applying}>
            {t('Cancel')}
          </Button>
          {countable && counted === inputs && (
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
