import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@ui/components/ui/select';
import { msg, t } from '@ui/lib/i18n.js';
import { inOneWord, joinsFor } from '@/search/index.js';
import { MatchSelects } from './MatchSelects.jsx';
import { PatternEntries } from './PatternEntries.jsx';
import { ValueBox } from './ValueBox.jsx';
import { useFieldValues } from './useCompletionList.js';

// Each label is a message: the place that shows it calls t().
const JOIN_LABELS = {
  next: msg('directly followed by'),
  word: msg('later in the same word'),
  later: msg('later in the same sentence'),
  with: msg('in the same sentence'),
  without: msg('in a sentence with no'),
};

const JoinSelect = ({ rows, i, onChange }) => {
  // Rows held in one word are so from the first to the last.
  const label = (join) =>
    join === 'next' &&
    inOneWord(
      rows.map((row, k) => (k === i ? { ...row, join } : row)),
      i,
    )
      ? t('next in the same word')
      : t(JOIN_LABELS[join]);
  return (
    <Select value={rows[i].join} onValueChange={onChange}>
      <SelectTrigger className="w-[240px]" aria-label={t('Relation to the row above')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {joinsFor(rows, i).map((join) => (
          <SelectItem key={join} value={join}>
            {label(join)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

/** The form that writes the Search tab's pattern, row by row. `form` is
 * useSearchForm's, `onSubmit` runs on Enter and on the button, and `children`
 * stand before the button. `since` is the last result (PatternEntries). */
export const SearchForm = ({
  form,
  onSubmit,
  busy,
  client,
  project,
  layerInfo,
  since = null,
  children,
}) => {
  const values = useFieldValues({ client, project, layerInfo });
  const addButton = useRef(null);
  // Whether the rows came from the button, whose new row then takes the focus.
  const [adding, setAdding] = useState(false);
  const { rows } = form;
  const several = rows.length > 1;
  const run = (
    <>
      <Button
        ref={addButton}
        variant="outline"
        disabled={!form.domains.length}
        onClick={() => {
          setAdding(true);
          form.add();
        }}
      >
        <Plus className="h-4 w-4" />
        {t('Add row')}
      </Button>
      {children}
      <Button onClick={onSubmit} disabled={busy || !form.filled}>
        {busy ? t('Searching…') : t('Search')}
      </Button>
    </>
  );
  return (
    <div className="flex flex-col gap-3">
      {rows.map((row, i) => (
        <div
          key={i}
          role={several ? 'group' : undefined}
          aria-label={several ? t('Row {n}', { n: i + 1 }) : undefined}
          className="flex flex-wrap items-center gap-2"
        >
          {i > 0 && <JoinSelect rows={rows} i={i} onChange={(join) => form.set(i, { join })} />}
          <ValueBox
            className="min-w-64 flex-1"
            placeholder={i ? t('Search…') : t('Search this project…')}
            autoFocus={adding && i > 0}
            row={row}
            onChange={(text) => form.set(i, { text, entry: undefined })}
            onPick={({ id, form: text }) => form.set(i, { text, entry: id, matchType: 'exact' })}
            onSubmit={onSubmit}
            values={values}
          />
          <MatchSelects
            domains={form.domains}
            matchType={row.matchType}
            onMatchType={(matchType) => form.set(i, { matchType, entry: undefined })}
            domain={row.domain}
            onDomainId={(id) =>
              form.set(i, {
                domain: form.domains.find((domain) => domain.id === id),
                entry: undefined,
              })
            }
          />
          {several ? (
            <Button
              variant="ghost"
              size="icon"
              title={t('Remove row')}
              aria-label={t('Remove row')}
              onClick={() => {
                flushSync(() => form.remove(i));
                addButton.current.focus();
              }}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          ) : (
            run
          )}
        </div>
      ))}
      <PatternEntries pattern={form.written()} project={project} client={client} since={since} />
      {/* At the end of the line, where the list of values under a text does not
          cover it. */}
      {several && <div className="flex flex-wrap items-center justify-end gap-2">{run}</div>}
    </div>
  );
};
