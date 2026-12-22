import { useMemo } from 'react';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectGroup,
  SelectLabel,
} from '@ui/components/ui/select';
import { t } from '@ui/lib/i18n.js';
import { MATCH_TYPES } from './searchQueries.js';

/** The way a text is matched and the place it is looked for, out of `domains`
 * (searchDomains). */
export const MatchSelects = ({ domains, matchType, onMatchType, domain, onDomainId }) => {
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
    <>
      <Select value={matchType} onValueChange={onMatchType}>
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
      <Select value={domain?.id ?? ''} onValueChange={onDomainId}>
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
    </>
  );
};
