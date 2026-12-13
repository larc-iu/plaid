// The languages a translation field may be confirmed in, for the model
// trainer outside the app that translates into it (config.igt.language,
// TRANSLATION_LANGUAGE_KEY in igtConfig.js). A closed list: a person picks
// one, the app never types, defaults or guesses one.
//
// The tags are the keys of `LANGUAGES` in plaid-models'
// src/plaid_models/plugins/nllb.py, the languages its NLLB plug-in maps to a
// code, plus `zh-Hant` from its `SCRIPTS` table for Chinese in traditional
// characters. Copied by hand: translationLanguages.test.js reads nllb.py and
// fails when the two differ. A tag the trainer cannot translate into still shows on the
// Models page as not supported, so a stale list fails visibly.
//
// Pure.

// prettier-ignore
const TAGS = [
  'af', 'am', 'ar', 'as', 'ay', 'az', 'be', 'bg', 'bn', 'bo', 'bs', 'ca',
  'ceb', 'ckb', 'cs', 'cy', 'da', 'de', 'el', 'en', 'eo', 'es', 'et', 'eu',
  'fa', 'fi', 'fil', 'fj', 'fo', 'fr', 'ga', 'gd', 'gl', 'gn', 'gu', 'ha',
  'he', 'hi', 'hr', 'ht', 'hu', 'hy', 'id', 'ig', 'is', 'it', 'ja', 'jv', 'ka',
  'kk', 'km', 'kn', 'ko', 'ku', 'ky', 'lb', 'ln', 'lo', 'lt', 'lv', 'mg', 'mi',
  'mk', 'ml', 'mn', 'mni', 'mr', 'ms', 'mt', 'my', 'nb', 'ne', 'nl', 'nn',
  'no', 'ny', 'oc', 'om', 'or', 'pa', 'pl', 'ps', 'pt', 'qu', 'ro', 'ru', 'rw',
  'sa', 'sd', 'si', 'sk', 'sl', 'sm', 'sn', 'so', 'sq', 'sr', 'st', 'sv', 'sw',
  'ta', 'te', 'tg', 'th', 'ti', 'tk', 'tl', 'tpi', 'tr', 'tt', 'ug', 'uk',
  'ur', 'uz', 'vi', 'wo', 'xh', 'yo', 'yue', 'zh', 'zu', 'zh-Hant',
]; // i18n-ignore: language tags

// A language's name in the interface language, from the browser's own list
// of names, else the tag itself.
const nameOf = (tag, locale) => {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(tag) || tag;
  } catch {
    return tag;
  }
};

/**
 * The languages to choose from, `[{tag, name}]`, sorted by name in `locale`
 * (the interface language). Each name is the language's name in that
 * language, as the browser gives it.
 */
export const translationLanguages = (locale = 'en') => {
  const collator = new Intl.Collator(locale);
  return TAGS.map((tag) => ({ tag, name: nameOf(tag, locale) })).sort((a, b) =>
    collator.compare(a.name, b.name),
  );
};

/** A tag's name in `locale`, for a tag in the list or any other. */
export const translationLanguageName = (tag, locale = 'en') => (tag ? nameOf(tag, locale) : '');
