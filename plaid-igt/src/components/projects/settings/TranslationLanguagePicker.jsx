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

// The choice that clears the language.
const NO_LANGUAGE = '__none__';

/**
 * The language a translation field is in, for the models trained on it: a
 * closed list of languages by name, with no default and no free text. Until
 * one is picked it shows the placeholder, and a model trainer trains nothing
 * for the field. A stored tag the list lacks (written outside this screen)
 * is shown as it is, so the picker never hides what is stored.
 *
 * `value` is the confirmed tag or null, `field` names the field for a screen
 * reader, `onChange(tag)` saves a pick, `onChange(null)` clears it.
 * `triggerRef` reaches the button, for a page that focuses it on arrival.
 * Typing a language's first letters finds it in the open list.
 */
export const TranslationLanguagePicker = ({ value, field, onChange, triggerRef }) => {
  const locale = language();
  const choices = useMemo(() => translationLanguages(locale), [locale]);
  const label = (tag, name) => t('{name} ({tag})', { name, tag });
  return (
    <Select
      value={value ?? undefined}
      onValueChange={(tag) => {
        const next = tag === NO_LANGUAGE ? null : tag;
        if (next !== value) onChange(next);
      }}
    >
      <SelectTrigger
        ref={triggerRef}
        className="h-8 w-full"
        aria-label={t('Training language of {field}', { field })}
        data-testid="translation-language"
      >
        <SelectValue placeholder={t('Choose a training language')} />
      </SelectTrigger>
      <SelectContent>
        {value && <SelectItem value={NO_LANGUAGE}>{t('None')}</SelectItem>}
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
