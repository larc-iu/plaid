import { useMemo } from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui/components/ui/select';
import { language, t } from '@ui/lib/i18n.js';
import { translationLanguageName, translationLanguages } from '@/domain/translationLanguages';

/**
 * The language a translation field is in, for the models trained on it: a
 * closed list of languages by name, with no default and no free text. Until
 * one is picked it shows the placeholder, and a model trainer trains nothing
 * for the field. A stored tag the list lacks (written outside this screen)
 * is shown as it is, so the picker never hides what is stored.
 *
 * `value` is the stored tag or null, `field` names the field for a screen
 * reader, `onChange(tag)` saves a pick.
 */
export const TranslationLanguagePicker = ({ value, field, onChange }) => {
  const locale = language();
  const choices = useMemo(() => translationLanguages(locale), [locale]);
  const label = (tag, name) => t('{name} ({tag})', { name, tag });
  return (
    <Select value={value ?? undefined} onValueChange={(tag) => tag !== value && onChange(tag)}>
      <SelectTrigger
        className="mt-1 h-8"
        aria-label={t('Translation language of {field}', { field })}
        data-testid="translation-language"
      >
        <SelectValue placeholder={t('Translation language')} />
      </SelectTrigger>
      <SelectContent>
        {value && !choices.some((c) => c.tag === value) && (
          <SelectItem value={value}>
            {label(value, translationLanguageName(value, locale))}
          </SelectItem>
        )}
        {choices.map((c) => (
          <SelectItem key={c.tag} value={c.tag}>
            {label(c.tag, c.name)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};
