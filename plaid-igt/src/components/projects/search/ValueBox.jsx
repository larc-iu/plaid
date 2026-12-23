import { useMemo, useRef, useState } from 'react';
import { SearchInput } from '@ui/components/shared/list-search';
import { cn } from '@ui/lib/utils.js';
import { isEnter } from '@ui/lib/chords.js';
import { keys } from '@/lib/keymap.js';
import { placeFields } from '@/search/index.js';
import { CompletionList } from './CompletionList.jsx';
import { typeOver, useCompletionList } from './useCompletionList.js';

const placeOf = (box) => box.getBoundingClientRect();

/**
 * The text of a row of the search form. The values its place holds are listed
 * under it as the person types, or with ↓, and none is chosen until an arrow
 * chooses one, so Enter searches for the text as typed. `values` is
 * useFieldValues's, and `onPick(entry)` is one entry chosen of several spelled
 * alike, { id, form }, once its form is the text. A regular expression is no
 * value, so nothing is listed. `boxRef` takes the box, and `missing` marks it as
 * one that needs a text. With `listAbove` the list stands over the box, for one
 * with more rows under it.
 */
export const ValueBox = ({
  row,
  onChange,
  onPick,
  onSubmit,
  values,
  boxRef,
  missing,
  listAbove = false,
  ...props
}) => {
  const box = useRef(null);
  const [listing, setListing] = useState(false);
  const accepting = useRef(false);
  const regex = row.matchType === 'regex';
  const completionFor = (text) =>
    regex || !row.domain
      ? null
      : // The box is one line, which holds no line break.
        { typed: text, values: placeFields(row.domain), resting: true, oneLine: true };
  const completion = useMemo(
    () => (listing ? completionFor(row.text) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [listing, row.text, row.domain, regex],
  );

  const close = () => setListing(false);
  const accept = (option) => {
    accepting.current = true;
    typeOver(box.current, 0, row.text.length, option.text);
    accepting.current = false;
    if (option.entry) onPick(option.entry);
    // The same text again is no change to the box, but it is to a row that was
    // for one entry.
    else onChange(option.text);
    close();
  };
  const { list, opening, onKeyDown, boxProps } = useCompletionList({
    completion,
    values,
    onAccept: accept,
    onClose: close,
  });
  const openFor = (text) => {
    setListing(true);
    opening(completionFor(text));
  };

  return (
    <>
      <SearchInput
        ref={(el) => {
          box.current = el;
          boxRef?.(el);
        }}
        aria-invalid={missing || undefined}
        inputClassName={cn(
          missing &&
            'border-destructive ring-1 ring-destructive focus-visible:border-destructive focus-visible:ring-destructive',
        )}
        // A pattern is a format and reads one way. A plain search is
        // whatever was typed into it.
        dir={regex ? 'ltr' : 'auto'}
        value={row.text}
        onChange={(text) => {
          onChange(text);
          if (accepting.current) return;
          if (text) openFor(text);
          else close();
        }}
        onKeyDown={(e) => {
          if (onKeyDown(e)) return;
          if (keys.is('pattern.complete', e) || (e.key === 'ArrowDown' && !list.open)) {
            e.preventDefault();
            openFor(row.text);
          } else if (isEnter(e)) {
            close();
            onSubmit();
          }
        }}
        onBlur={close}
        {...boxProps}
        {...props}
      />
      <CompletionList
        list={list}
        box={box}
        placeOf={placeOf}
        onAccept={accept}
        onClose={close}
        fitBox
        above={listAbove}
      />
    </>
  );
};
