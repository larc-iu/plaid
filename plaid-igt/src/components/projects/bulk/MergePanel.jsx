import { useEffect, useMemo, useState } from 'react';
import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import { Button } from '@ui/components/ui/button';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@ui/components/ui/select';
import { cn } from '@ui/lib/utils';
import { notifyError, humanizeError } from '@/utils/feedback';
import { buildItemNumbers, itemLabel, refIds } from '@/domain/vocabDictionary';
import { FormLabel } from '@/components/vocabularies/FormLabel';
import { normalizeVocabFields, FIELD_TYPES } from '@/domain/vocabFields';
import { readVocabFields } from '@/domain/igtConfig';
import { t, tx } from '@ui/lib/i18n.js';
import { Checkbox } from '../../shared/Checkbox.jsx';
import { ApplyBar, Progress } from './parts.jsx';
import { EntryDetail, MergeSummary } from './mergeParts.jsx';
import { useMergeEntries } from './useMergeEntries.js';
import { usePreviewFocus } from './usePreviewFocus.js';
import { textIncludes } from '@ui/domain/collation.js';
import { canManageVocabulary } from '@ui/domain/permissions.js';
import { useVocabularyHomes, vocabularyHome } from '../../../hooks/useVocabularyHomes.js';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { useAuth } from '@/contexts/AuthContext';
import { readVocabulary } from '@/domain/vocabCache';

const strong = (c) => <strong>{c}</strong>;

// Merge entries: fold one lexicon entry into another, relinking its uses. The
// Entries screen of a vocabulary merges the entries ticked there the same way
// (vocabularies/MergeDialog.jsx), through the same useMergeEntries.
export const MergePanel = ({ project, client }) => {
  const vocabs = project.vocabs || [];
  const [vocabId, setVocabId] = useState(vocabs[0]?.id ?? '');
  const [items, setItems] = useState(null);
  const [fields, setFields] = useState([]);
  // A merge deletes the merged entries, which only a maintainer of the
  // vocabulary's project may do (core refuses anyone else), wherever they
  // stand. For a vocabulary this project borrows, that project is read, and
  // one the person cannot read is no role.
  const { user } = useAuth();
  const homes = useVocabularyHomes(client, project);
  const [layer, setLayer] = useState(null);
  const home = layer ? vocabularyHome(layer, project, homes) : null;
  const canMerge = !!layer && canManageVocabulary(layer, home, user);
  const [filter, setFilter] = useState('');
  const [chosen, setChosen] = useState(() => new Set());
  const [survivor, setSurvivor] = useState(null);
  const inputs = JSON.stringify([vocabId, filter, [...chosen], survivor]);

  useEffect(() => {
    let cancelled = false;
    setItems(null);
    setChosen(new Set());
    setSurvivor(null);
    setLayer(null);
    if (!vocabId) return undefined;
    readVocabulary(client, vocabId)
      .then((read) => {
        if (cancelled) return;
        setLayer(read);
        setItems(read.items || []);
        setFields(normalizeVocabFields(readVocabFields(read.config)));
      })
      .catch((err) => {
        console.error('Load vocabulary failed:', err);
        if (!cancelled) notifyError(humanizeError(err), t('Failed to load the vocabulary'));
      });
    return () => {
      cancelled = true;
    };
  }, [vocabId, client]);

  const numbers = useMemo(() => buildItemNumbers(items || []), [items]);
  const itemById = useMemo(() => new Map((items || []).map((it) => [it.id, it])), [items]);
  // An entry named the way the vocabulary names it: form and number.
  const nameOf = (id) => itemLabel(itemById.get(id), numbers);
  const shown = useMemo(() => {
    if (!items) return [];
    const q = filter.trim().toLowerCase();
    const list = q ? items.filter((it) => textIncludes(it.form || '', q)) : items;
    return [...list].sort((a, b) => (a.form || '').localeCompare(b.form || '')).slice(0, 200);
  }, [items, filter]);
  const pick = (id, on) => {
    setChosen((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
    if (on && survivor == null) setSurvivor(id);
    if (!on && survivor === id) setSurvivor(null);
  };

  const { r, losers, typing, preview, apply } = useMergeEntries({
    client,
    vocabId,
    items,
    fields,
    numbers,
    chosen: [...chosen],
    survivor,
    canMerge,
    inputs,
    onMerged: (entries) => {
      setItems(entries);
      setChosen(new Set());
      setSurvivor(null);
    },
    // The list, the ticks and the survivor follow what is there now.
    onReread: (entries) => {
      const ids = new Set(entries.map((it) => it.id));
      setItems(entries);
      setChosen((prev) => new Set([...prev].filter((id) => ids.has(id))));
      if (survivor && !ids.has(survivor)) setSurvivor(null);
    },
  });

  const results = usePreviewFocus(inputs);
  const showPreview = async () => {
    results.begin();
    if (await preview()) results.shown();
  };

  const plan = r.plan;
  // The at-a-glance line for an unticked entry: its inline fields (the ones
  // the vocabulary table shows as columns), values only, an Entry field's by
  // the names of the entries it refers to.
  const inlineLine = (it) =>
    fields
      .filter((f) => f.inline)
      .map((f) =>
        f.type === FIELD_TYPES.ITEM
          ? refIds(it, f).map(nameOf).filter(Boolean).join(', ')
          : it.metadata?.[f.name],
      )
      .filter((v) => v != null && String(v).trim() !== '')
      .join(' · ');

  if (vocabs.length === 0) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        {t('This project has no linked vocabulary.')}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-end gap-2">
          {vocabs.length > 1 && (
            <div className="flex flex-col gap-1">
              <Label>{t('Vocabulary')}</Label>
              {/* The entries on screen are the ones a run is merging. */}
              <Select value={vocabId} onValueChange={setVocabId} disabled={r.busy}>
                <SelectTrigger className="w-[220px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {vocabs.map((v) => (
                    <SelectItem key={v.id} value={v.id}>
                      {v.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex min-w-48 flex-1 flex-col gap-1">
            <Label htmlFor="bulk-merge-filter">{t('Find entries')}</Label>
            <Input
              id="bulk-merge-filter"
              compose
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('filter by form')}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'Tick the entries to merge and choose the survivor. Every word and morpheme linked to the others is re-linked to the survivor. The survivor’s fields are kept, it takes the others’ examples from documents, and the other entries are deleted.',
          )}
        </p>
        {items && !canMerge && (
          <Notice tone="info">
            {home
              ? tx('Only a maintainer of “<span>{name}</span>” can merge its entries.', {
                  name: home.name,
                  span: (c) => <span dir="auto">{c}</span>,
                })
              : t('This vocabulary belongs to another project.')}
          </Notice>
        )}
      </div>

      {items && (
        <div className="rounded-lg border bg-card">
          <div className="grid grid-cols-[3.5rem_3rem_1fr] items-center border-b bg-muted/50 px-3 py-2 text-xs font-medium text-muted-foreground">
            <span className="text-center">{t('Merge')}</span>
            <span className="text-center">{t('Keep')}</span>
            <span>{t('Entry')}</span>
          </div>
          <div className="divide-y">
            {shown.map((it) => {
              const on = chosen.has(it.id);
              const idx = numbers.get(it.id);
              return (
                <div
                  key={it.id}
                  className={cn(
                    'grid grid-cols-[3.5rem_3rem_1fr] items-center px-3 py-1.5 text-sm',
                    on && 'bg-muted/30',
                  )}
                >
                  <Checkbox
                    checked={on}
                    onChange={(v) => pick(it.id, v)}
                    aria-label={
                      idx
                        ? t('Merge {form} {index}', { form: it.form, index: idx })
                        : t('Merge {form}', { form: it.form })
                    }
                    className="h-4 w-4 cursor-pointer justify-self-center accent-primary"
                  />
                  <input
                    type="radio"
                    name="bulk-survivor"
                    checked={survivor === it.id}
                    disabled={!on}
                    onChange={() => setSurvivor(it.id)}
                    className="justify-self-center accent-primary disabled:opacity-30"
                    title={t('Keep this entry')}
                  />
                  <span className="min-w-0 truncate">
                    <FormLabel form={it.form} index={idx} className="font-medium" />
                    {!on && inlineLine(it) && (
                      <span className="ml-2 text-xs text-muted-foreground">{inlineLine(it)}</span>
                    )}
                  </span>
                  {on && (
                    <div className="col-start-3 pb-1 pt-1">
                      <EntryDetail item={it} fields={fields} nameOf={nameOf} client={client} />
                    </div>
                  )}
                </div>
              );
            })}
            {shown.length === 0 && (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                {t('No entries.')}
              </p>
            )}
            {items.length > 200 && shown.length === 200 && (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                {t('Showing the first 200. Narrow the filter to find others.')}
              </p>
            )}
          </div>
        </div>
      )}

      {chosen.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3 text-sm">
          <span>
            {survivor
              ? tx(
                  '{n, plural, one {# entry} other {# entries}} ticked, keeping <strong>{entry}</strong>',
                  {
                    n: chosen.size,
                    entry: (
                      <FormLabel
                        form={itemById.get(survivor)?.form}
                        index={numbers.get(survivor)}
                      />
                    ),
                    strong,
                  },
                )
              : t('{n, plural, one {# entry} other {# entries}} ticked', { n: chosen.size })}
          </span>
          <Button
            className="ml-auto"
            variant="outline"
            onClick={showPreview}
            disabled={!canMerge || r.busy || !survivor || losers.length === 0}
          >
            {r.previewing ? t('Counting links…') : t('Preview')}
          </Button>
        </div>
      )}
      <Progress text={r.progress} startedAt={r.startedAt} dropped={r.dropped} />
      {plan && survivor && (
        <ApplyBar
          focusRef={results.ref}
          count={losers.length}
          busy={r.busy}
          onApply={apply}
          summary={tx(
            '{n, plural, one {# entry} other {# entries}} will be merged into “{entry}”: their links move to it, and the merged entries are deleted.',
            {
              n: losers.length,
              entry: (
                <FormLabel form={itemById.get(survivor)?.form} index={numbers.get(survivor)} />
              ),
            },
          )}
        >
          <MergeSummary
            items={items}
            numbers={numbers}
            survivor={survivor}
            losers={losers}
            plan={plan}
            typing={typing}
          />
        </ApplyBar>
      )}
    </div>
  );
};

// ---- the tab -------------------------------------------------------------------
