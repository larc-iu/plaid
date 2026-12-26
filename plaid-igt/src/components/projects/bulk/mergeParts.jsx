import { Fragment } from 'react';
import { PROVENANCE_KEYS } from '@larc-iu/plaid-client';
import { FormLabel } from '@/components/vocabularies/FormLabel';
import { ExamplesPanel } from '@/components/vocabularies/DictionaryPanels';
import { refIds } from '@/domain/vocabDictionary';
import { editableMetadata, FIELD_TYPES } from '@/domain/vocabFields';
import { fieldDisplayName, morphTypeDisplayLabel } from '@/domain/vocabFieldLabels';
import { t, tx } from '@ui/lib/i18n.js';

// What a merge of lexicon entries shows, wherever it is done (Bulk Edit's
// Merge panel and the Entries screen's Merge dialog): one entry in full, and
// what the merge will do.
const strong = (c) => <strong>{c}</strong>;

// Provenance keys are bookkeeping rather than content. The structural keys
// (the sense tree, the examples, the import identity) are set apart by
// editableMetadata, and the two drawn apart are drawn below.
const isBookkeepingKey = (k) => PROVENANCE_KEYS.includes(k);

// The whole of one lexicon entry (minus its attestations): every configured
// field in schema order, then any other content the entry carries (custom
// keys), then its examples as the entry screen shows
// them, promoted and imported alike. Shown under a ticked row so what survives
// and what is lost in a merge is plain to see: the survivor takes the others'
// promoted examples (planMergeRefs). `nameOf` names another entry of the
// vocabulary, for the fields that refer to one.
export const EntryDetail = ({ item, fields, nameOf, client }) => {
  const meta = item.metadata || {};
  const known = new Set(fields.map((f) => f.name));
  const extras = Object.keys(editableMetadata(meta)).filter(
    (k) => !known.has(k) && !isBookkeepingKey(k),
  );
  const show = (v) =>
    v == null || String(v).trim() === '' ? (
      <span className="text-muted-foreground">—</span>
    ) : (
      String(v)
    );
  return (
    <div className="flex flex-col gap-2">
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-0.5 text-sm">
        {fields.map((f) => (
          <Fragment key={f.name}>
            <dt className="text-xs text-muted-foreground">{fieldDisplayName(f.name)}</dt>
            <dd>
              {f.type === FIELD_TYPES.ITEM
                ? show(refIds(item, f).map(nameOf).filter(Boolean).join(', '))
                : show(meta[f.name])}
            </dd>
          </Fragment>
        ))}
        {extras.map((k) => (
          <Fragment key={k}>
            <dt className="text-xs text-muted-foreground">{fieldDisplayName(k)}</dt>
            <dd>{show(typeof meta[k] === 'object' ? JSON.stringify(meta[k]) : meta[k])}</dd>
          </Fragment>
        ))}
      </dl>
      <ExamplesPanel item={item} client={client} linkedTokenIds={null} canEdit={false} />
    </div>
  );
};

// What the merge will do: the links that follow, the searches that stop
// finding a merged entry, and the type its morphemes go by. `plan` is
// planMerge's and `typing` mergeMorphType's.
export const MergeSummary = ({ items, numbers, survivor, losers, plan, typing }) => {
  const form = (id) => items.find((it) => it.id === id)?.form;
  return (
    <>
      <span className="text-sm">
        {tx(
          '{losers} → <strong>{entry}</strong>: {n, plural, one {# link} other {# links}} in {docs, plural, one {# document} other {# documents}} will follow.',
          {
            losers: losers.map((id, i) => (
              <Fragment key={id}>
                {i > 0 && ', '}
                <FormLabel form={form(id)} index={numbers.get(id)} />
              </Fragment>
            )),
            entry: <FormLabel form={form(survivor)} index={numbers.get(survivor)} />,
            n: plan.links,
            docs: plan.docs,
            strong,
          },
        )}
      </span>
      {/* Core moves links and the references in metadata. The pattern of a
          search is a person's own text, which nothing here rewrites. */}
      <span className="block text-sm">
        {t(
          'Saved searches and grammar notes that name a merged entry by its id will no longer find it.',
        )}
      </span>
      {typing?.take && (
        <span className="block text-sm">
          {tx('“{entry}” takes the type {type}.', {
            entry: <FormLabel form={form(survivor)} index={numbers.get(survivor)} />,
            type: morphTypeDisplayLabel(typing.take),
          })}
        </span>
      )}
      {typing?.differs && (
        <span className="block text-sm">
          {t('The merged entries’ morphemes will go by the survivor’s type.')}
        </span>
      )}
    </>
  );
};
