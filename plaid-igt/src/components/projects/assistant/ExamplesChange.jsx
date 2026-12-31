import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useExport } from '@ui/components/assistant/exportContext.js';
import { t, tx } from '@ui/lib/i18n.js';
import { formatNumber } from '@ui/lib/formatNumber.js';
import { cn } from '@ui/lib/utils.js';

// Why sentences were left out of the plan, by the service's key
// (plaid-agent igt/examples.py `LEFT`).
const LEFT = {
  unsettled: () => t('Still text examples, no word matches the entry'),
  unlinked: () => t('In the document without a link, no word matches the entry'),
  unnamed: () => t('Rows whose form is no entry'),
  several: () => t('Rows whose form is several entries'),
  blank: () => t('Rows without a sentence'),
  repeated: () => t('Repeated sentences'),
  elsewhere: () => t('Word linked otherwise, or changed'),
};

const Count = ({ n, children }) => (
  <li className="flex gap-2">
    <span className="min-w-8 text-end tabular-nums">{formatNumber(n)}</span>
    <span>{children}</span>
  </li>
);

// The box a long list scrolls in, as a plan card's own rows do.
const BOX = 'max-h-80 overflow-auto';

const Sample = ({ rows, label, boxed = false }) =>
  rows.length > 0 && (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground">{label}</span>
      <ul className={cn('flex flex-col gap-1', boxed && BOX)}>
        {rows.map((r, i) => {
          // Offsets count code points, as the server's do.
          const chars = [...r.text];
          return (
            <li key={i} className="border-s-2 ps-2" data-testid="examples-sample">
              <bdi>
                {chars.slice(0, r.begin).join('')}
                <strong>{chars.slice(r.begin, r.end).join('')}</strong>
                {chars.slice(r.end).join('')}
              </bdi>{' '}
              <span className="text-muted-foreground">
                → <bdi>{r.entry}</bdi>
              </span>
              {r.translation && (
                <div dir="auto" className="text-muted-foreground">
                  {r.translation}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );

/** Example sentences made into a document, on a plan card (`examples` of the
 * change's detail): what is written, what is left out and why, and a sample
 * with the word each sentence is linked by, the assistant's own picks first.
 * `rows` are the stored change's, which only an undecided plan has: every pick
 * is read from them, so a settled card shows the sample's and their total. */
export const ExamplesChange = ({ examples, rows = [] }) => {
  const { document, lexicon, into, sample = [], left = [], later = 0, chosen = 0 } = examples;
  const exported = !!useExport();
  const [open, setOpen] = useState(false);
  const first = sample.filter((r) => r.chosen);
  // A row names its entry where the assistant picked its word.
  const all = rows.filter((r) => r.entry).map((r) => ({ ...r, end: r.begin + [...r.word].length }));
  const more = all.length > first.length;
  const picked = more && (open || exported) ? all : first;
  const b = (chunks) => <strong>{chunks}</strong>;
  return (
    <div className="flex flex-col gap-2 py-1" data-testid="examples-change">
      <p className="text-foreground">
        {into
          ? tx('Examples of {lexicon} from document <b>{document}</b>', { lexicon, document, b })
          : tx('New document <b>{document}</b> of examples of {lexicon}', { lexicon, document, b })}
      </p>
      <ul>
        {!into && <Count n={examples.sentences}>{t('Sentences')}</Count>}
        {!into && <Count n={examples.translations}>{t('Translations')}</Count>}
        <Count n={examples.links}>{t('Links from a word to its entry')}</Count>
        <Count n={examples.examples}>{t('Examples on entries')}</Count>
      </ul>
      {(left.length > 0 || later > 0) && (
        <div>
          <span className="font-medium text-foreground">{t('Left out')}</span>
          <ul data-testid="examples-left">
            {left.map(([why, n]) => (
              <Count key={why} n={n}>
                {LEFT[why]?.() ?? why}
              </Count>
            ))}
            {later > 0 && <Count n={later}>{t('Over the limit of one plan')}</Count>}
          </ul>
        </div>
      )}
      <Sample
        rows={picked}
        label={t('Words picked by the assistant: {shown, number} of {total, number}', {
          shown: picked.length,
          total: chosen,
        })}
        boxed={!exported && chosen > first.length}
      />
      {more && !open && !exported && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex items-center gap-1 self-start text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className="h-3 w-3" /> {t('Show all {n, number}', { n: all.length })}
        </button>
      )}
      <Sample rows={sample.filter((r) => !r.chosen)} label={t('For example')} />
    </div>
  );
};
