import { useEffect, useRef, useState } from 'react';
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
import { markColour } from '@/components/shared/marking.js';
import { cn } from '@ui/lib/utils.js';
import { msg, t } from '@ui/lib/i18n.js';
import { joinsFor } from '@/search/index.js';
import { MatchSelects } from './MatchSelects.jsx';
import { PatternEntries } from './PatternEntries.jsx';
import { ValueBox } from './ValueBox.jsx';
import { useFieldValues } from './useCompletionList.js';
import { atMostRows } from './useSearchForm.js';

// Each label is a message: the place that shows it calls t().
const JOIN_LABELS = {
  next: msg('directly followed by'),
  same: msg('directly followed by, in the same word'),
  across: msg('directly followed by, in the next word'),
  word: msg('later in the same word'),
  later: msg('later in the same sentence'),
  with: msg('in the same sentence'),
  without: msg('in a sentence with no'),
};

// One that a change elsewhere in the form set is outlined, until the next
// change.
const JoinSelect = ({ rows, i, reset, onChange }) => {
  return (
    <Select value={rows[i].join} onValueChange={onChange}>
      <SelectTrigger
        className={cn('w-auto min-w-[240px]', reset && 'ring-2 ring-ring')}
        data-reset={reset || undefined}
        aria-label={t('Relation to the row above')}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {joinsFor(rows, i).map((join) => (
          <SelectItem key={join} value={join}>
            {t(JOIN_LABELS[join])}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

// The colour of a row's hits, or its place, so that no row moves as they come and
// go.
const Swatch = ({ mark = null }) => (
  <span
    aria-hidden="true"
    data-swatch={mark ?? undefined}
    className={cn('h-4 w-4 shrink-0 rounded-sm', mark !== null && 'border border-foreground/20')}
    style={mark === null ? undefined : { background: markColour(mark) }}
  />
);

/** The form that writes the Search tab's pattern, row by row. `form` is
 * useSearchForm's, `onSubmit` runs on Enter and on the button, `max` is the
 * most rows it takes, and `children` stand before the button. `since` is the
 * last result (PatternEntries, useFieldValues). `marks` is the mark of each row's hits, or [] when
 * there are none on screen or they are not told apart. */
export const SearchForm = ({
  form,
  onSubmit,
  busy,
  max,
  client,
  project,
  layerInfo,
  since = null,
  marks = [],
  children,
}) => {
  const values = useFieldValues({ client, project, layerInfo, since });
  const boxes = useRef([]);
  // Whether a search was asked for while a row had no text.
  const [asked, setAsked] = useState(false);
  const submit = () => {
    const empty = form.rows.findIndex((row) => !row.text.trim());
    setAsked(empty >= 0);
    if (empty >= 0) boxes.current[empty]?.focus();
    else onSubmit();
  };
  const addButton = useRef(null);
  // Whether the rows came from the button, whose new row then takes the focus.
  const [adding, setAdding] = useState(false);
  const { rows } = form;
  // Rows that come later, of another search, take none.
  useEffect(() => setAdding(false), [rows.length]);
  const several = rows.length > 1;
  const run = (
    <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
      <Button
        ref={addButton}
        variant="outline"
        disabled={!form.domains.length || rows.length >= max}
        title={rows.length >= max ? atMostRows(max) : undefined}
        onClick={() => {
          setAdding(true);
          setAsked(false);
          form.add();
        }}
      >
        <Plus className="h-4 w-4" />
        {t('Add row')}
      </Button>
      {children}
      <Button onClick={submit} disabled={busy || !form.domains.length}>
        {busy ? t('Searching…') : t('Search')}
      </Button>
    </div>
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
          {several && <Swatch mark={marks[i]} />}
          {i > 0 && (
            <JoinSelect
              rows={rows}
              i={i}
              reset={form.reset.includes(i)}
              onChange={(join) => form.set(i, { join })}
            />
          )}
          <ValueBox
            className="min-w-64 flex-1"
            placeholder={i ? t('Search…') : t('Search this project…')}
            autoFocus={adding && i > 0}
            row={row}
            onChange={(text) => form.set(i, { text, entry: undefined })}
            onPick={({ id, form: text }) => form.set(i, { text, entry: id, matchType: 'exact' })}
            onSubmit={submit}
            values={values}
            listAbove={several}
            boxRef={(el) => {
              boxes.current[i] = el;
            }}
            missing={asked && !row.text.trim()}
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
      {several && run}
    </div>
  );
};
