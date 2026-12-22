import { useMemo } from 'react';
import { Button } from '@ui/components/ui/button';
import { SearchInput } from '@ui/components/shared/list-search';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectGroup,
  SelectLabel,
} from '@ui/components/ui/select';
import { isEnter } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';
import { MATCH_TYPES } from './searchQueries.js';

/** The form that writes a pattern, for the Search tab and Bulk Edit. `form` is
 * useSimpleForm's, `onSubmit` runs on Enter and on the button, which reads
 * `submitLabel`. `placeholder` is the empty box's, and `children` stand before
 * the button. */
export const SimpleForm = ({
  form,
  onSubmit,
  submitLabel,
  placeholder,
  disabled = false,
  children,
}) => {
  const { domains, text, filled, matchType, domain } = form;
  const grouped = useMemo(() => {
    const word = domains.filter((d) => d.kind === 'token' || d.kind === 'morpheme');
    const fields = domains.filter((d) => d.kind === 'span');
    const lex = domains.filter((d) => d.kind === 'lexicon');
    return [
      ...(word.length ? [{ label: t('Forms'), items: word }] : []),
      ...(fields.length ? [{ label: t('Annotations'), items: fields }] : []),
      ...(lex.length ? [{ label: t('Lexicon'), items: lex }] : []),
    ];
  }, [domains]);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <SearchInput
        className="min-w-64 flex-1"
        placeholder={placeholder}
        // A pattern is a format and reads one way. A plain search is
        // whatever was typed into it.
        dir={matchType === 'regex' ? 'ltr' : 'auto'}
        value={text}
        onChange={form.setText}
        onKeyDown={(e) => {
          if (isEnter(e)) onSubmit();
        }}
      />
      <Select value={matchType} onValueChange={form.setMatchType}>
        <SelectTrigger className="w-[240px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {MATCH_TYPES.map((m) => (
            <SelectItem key={m.id} value={m.id}>
              {t(m.label)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={domain?.id ?? ''} onValueChange={form.setDomainId}>
        <SelectTrigger className="w-[210px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {grouped.map((g) => (
            <SelectGroup key={g.label}>
              <SelectLabel>{g.label}</SelectLabel>
              {g.items.map((d) => (
                <SelectItem key={d.id} value={d.id}>
                  {d.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {children}
      <Button onClick={onSubmit} disabled={disabled || !filled}>
        {submitLabel}
      </Button>
    </div>
  );
};
