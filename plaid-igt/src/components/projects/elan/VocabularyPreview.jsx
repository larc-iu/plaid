// The vocabulary entries an import would make, under the Import card's
// vocabulary line, folded until opened as "Changes on import" is: each new
// entry as the vocabulary page lists it (the form with the number that tells
// it apart, the gloss, the uses), with its field values under it, then the
// entries already there that morphemes are linked to, briefly. Drawn from
// useImportVocabulary's preview (import/elan/preview.js vocabularyPreview).

import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { fieldDisplayName } from '@/domain/vocabFieldLabels';
import { FormLabel } from '../../vocabularies/FormLabel';

// The vocabulary page's columns: form, gloss, uses.
const COLS = 'grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto]';

const Row = ({ entry }) => (
  <li className="px-2 py-1" data-preview-entry>
    <div className={cn('grid items-baseline gap-2', COLS)}>
      <FormLabel form={entry.form} index={entry.number} className="truncate font-medium" />
      <span className="truncate font-text text-xs text-muted-foreground">{entry.gloss}</span>
      <span className="text-right text-xs tabular-nums text-muted-foreground">{entry.uses}</span>
    </div>
    {entry.values?.length > 0 && (
      <p className="truncate text-[11px] text-muted-foreground">
        {entry.values
          .map(([key, value]) => t('{field}: {value}', { field: fieldDisplayName(key), value }))
          .join(' · ')}
      </p>
    )}
  </li>
);

const More = ({ n }) =>
  n > 0 ? (
    <li className="px-2 py-1 text-xs text-muted-foreground" data-preview-more>
      {t('and {n, number} more', { n })}
    </li>
  ) : null;

const List = ({ label, entries, more }) => (
  <section aria-label={label}>
    {label && <h3 className="px-2 pt-1.5 text-xs font-medium text-muted-foreground">{label}</h3>}
    <ul className="divide-y">
      {entries.map((e) => (
        <Row key={e.id} entry={e} />
      ))}
      <More n={more} />
    </ul>
  </section>
);

/**
 * @param preview  vocabularyPreview's lists, or null while there are none
 */
export const VocabularyPreview = ({ preview, className = '' }) => {
  const [open, setOpen] = useState(false);
  if (!preview || (!preview.made.length && !preview.linked.length)) return null;
  const both = preview.linked.length > 0;
  return (
    <div className={cn('text-sm', className)} data-vocabulary-preview>
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1.5 text-start font-medium hover:underline"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
        )}
        {t('Entries')}
      </button>
      {open && (
        <div className="mt-1 max-h-80 overflow-y-auto rounded-md border">
          <div
            className={cn(
              'grid items-center gap-2 border-b px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground',
              COLS,
            )}
          >
            <span>{t('Form')}</span>
            <span>{t('Gloss')}</span>
            <span className="justify-self-end">{t('Uses')}</span>
          </div>
          {preview.made.length > 0 && (
            <List
              label={both ? t('New entries') : null}
              entries={preview.made}
              more={preview.moreMade}
            />
          )}
          {both && (
            <List
              label={t('Existing entries')}
              entries={preview.linked}
              more={preview.moreLinked}
            />
          )}
        </div>
      )}
    </div>
  );
};
