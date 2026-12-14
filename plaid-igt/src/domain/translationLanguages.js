// The name of a translation field's language, as the Models page shows it.
//
// Pure.

/**
 * A language code's name in `locale` (the interface language), from the
 * browser's own list of names, else the code itself. An ISO 639-3 code
 * (`eng`) is named as its two-letter twin (`en`) is. Empty for no code.
 */
export const translationLanguageName = (tag, locale = 'en') => {
  if (!tag) return '';
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(tag) || tag;
  } catch {
    return tag;
  }
};
