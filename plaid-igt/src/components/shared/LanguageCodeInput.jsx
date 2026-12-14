import { forwardRef, useMemo, useState } from 'react';
import { useLanguageTable } from '@/hooks/useLanguageTable';
import { Combobox } from '@ui/components/shared/combobox.jsx';
import { isEnter } from '@ui/lib/chords.js';
import { language as uiLanguage } from '@ui/lib/i18n.js';
import { cn } from '@ui/lib/utils';
import {
  isExactMatch,
  languageCode,
  languageNameOfCode,
  languageRowLabel,
  searchLanguages,
} from '@/domain/languageTable';

// The shared Input's look, for the Combobox's own input.
const INPUT_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

/**
 * A free-text input for a language code with Glottolog's languages under it.
 * Typing part of a name, an ISO 639-3 code or a Glottocode lists the
 * languages that match. Arrow keys and Enter, or a click, pick one, which
 * writes its ISO 639-3 code, else its Glottocode. Whatever is typed and left
 * without a pick stays as typed: nothing is refused.
 *
 * `value`, `onChange(text)` as an input's. `onPick(code, language)` on a
 * pick, `language` the row `{name, iso, glottocode}`. `codeOf(language)` is
 * the code a pick writes, by default the ISO 639-3 code else the Glottocode,
 * and a language it gives no code for is not listed. The first row is the
 * active one only when it matches the whole text exactly (isExactMatch), so
 * Enter picks it. Otherwise no row is active until the arrows or the pointer
 * choose one, and Enter with no active row, or with no list open, leaves the
 * input, so `onBlur` is where a typed value is kept. `showName` puts the name of the stored code under the
 * input: the table's, else the browser's for a two- or three-letter code.
 * The table loads on first focus, or at once when a name is to be shown.
 * Only the input that has focus searches it: a fields table has one input per
 * row, and the combobox runs its filter on every render, so every row
 * searching the 8,623 languages for its own value made each keystroke in the
 * table wait on all of them.
 */
export const LanguageCodeInput = forwardRef(function LanguageCodeInput(
  {
    value,
    onChange,
    onPick,
    onFocus,
    onBlur,
    codeOf = languageCode,
    showName = false,
    className,
    wrapperClassName,
    ...inputProps
  },
  ref,
) {
  const { rows, load } = useLanguageTable(showName && Boolean(value));
  const [focused, setFocused] = useState(false);
  // Once the table is in, so a name does not change under the reader.
  const shownName = showName && rows ? languageNameOfCode(rows, value, uiLanguage() || 'en') : '';
  const listed = useMemo(
    () => (rows && codeOf !== languageCode ? rows.filter((row) => codeOf(row)) : rows),
    [rows, codeOf],
  );
  const input = (
    <Combobox
      ref={ref}
      // The list is the search's, not a filter over options handed in.
      options={[]}
      filter={({ search }) =>
        focused
          ? searchLanguages(listed, search).map((row) => ({
              value: codeOf(row),
              label: languageRowLabel(row),
              row,
            }))
          : []
      }
      value={value ?? ''}
      onChange={(text) => onChange?.(text)}
      onSubmit={(code, option) => onPick?.(code, option.row)}
      // The first row is chosen on its own only when it is what was typed.
      autoHighlight={(option) => isExactMatch(option.row, value)}
      onFocus={(e) => {
        setFocused(true);
        load();
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
      onKeyDown={(e, state) => {
        if (isEnter(e) && (!state.open || !state.activeOption)) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      // A code reads left to right whatever the page does.
      dir="ltr"
      autoComplete="off"
      spellCheck={false}
      className={cn(INPUT_CLASS, className)}
      {...inputProps}
    />
  );
  if (!showName) return input;
  return (
    <div className={cn('flex flex-col gap-0.5', wrapperClassName)}>
      {input}
      {shownName && (
        <span className="truncate text-xs text-muted-foreground" data-testid="language-name">
          {shownName}
        </span>
      )}
    </div>
  );
});
