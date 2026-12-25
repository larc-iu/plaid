// The language of the interface. Every string a person reads on screen goes
// through here.
//
// THE KEY IS THE ENGLISH. A call names its message by the English text itself,
// `t('Save')`, so the code reads as it did, English needs no catalog, and a
// test that looks for "Save" still finds it. A catalog for another language
// maps that English text to its translation (src/locales/<language>/*.json in
// this package and in each app). A message with no translation shows in
// English.
//
// MESSAGES ARE WHOLE SENTENCES in ICU MessageFormat, never joined fragments,
// because another language orders and agrees its words differently:
//
//   t('{n, plural, one {# sentence was} other {# sentences were}} left out.', { n })
//   t('Delete “{name}”?', { name })
//
// Never name a value `count`, `context`, `lng`, `ns`, `defaultValue` or
// `replace`: i18next reads those itself.
//
// THE WAYS IN:
//   t(message, values)    a string, anywhere: React, the lit-html island, a
//                         pure domain function building a warning.
//   tx(message, values)   React nodes, for a sentence with markup inside it:
//                         tx('Delete <b>{name}</b>?', { name, b: (c) => <b>{c}</b> })
//   tc(sense, message)    a string, for the second meaning of an English
//                         word. See tc below.
//   msg(message)          marks a message in a module-level constant (a table
//                         of labels), which is read before the language is
//                         known. It returns the English, and the place that
//                         shows it calls t() on it.
//   tm(m)                 a string, for what the shared code says: a
//                         message as data, `{message, values}`, or an error
//                         it threw. That code keeps no language: the place
//                         that shows its message calls tm() on it.
//
// `t` is never called at module level, for that same reason.
//
// CHANGING LANGUAGE RELOADS THE PAGE. Nothing has to subscribe to the
// language, so t() is a plain function with no hook behind it.

import i18next from 'i18next';
import ICU from 'i18next-icu';
import { IntlMessageFormat } from 'intl-messageformat';
import { isMessage, valuesShown } from '../../../plaid-convert/src/messages.js';

/** The languages the interface comes in, each named in itself. */
export const LANGUAGES = Object.freeze([
  { code: 'en', name: 'English' },
  { code: 'fr', name: 'Français' },
]);

const STORE_KEY = 'plaid.language';
const NAMESPACE = 'translation';
const supported = (code) => LANGUAGES.some((l) => l.code === code);

// Ready at import, in English with no catalog, so t() works in a test and in
// a script that never calls initI18n.
i18next.use(ICU).init({
  lng: 'en',
  fallbackLng: false,
  initAsync: false,
  keySeparator: false,
  nsSeparator: false,
  resources: {},
  i18nFormat: {
    // A message with no catalog entry, which is every message in English,
    // keeps its compiled form too. The plugin otherwise compiles it again on
    // each call, and a redraw of Analyze makes thousands.
    memoizeFallback: true,
    // A message that does not parse shows as written rather than throwing.
    parseErrorHandler: (_err, key) => key,
  },
});

/**
 * The locale of numbers and dates: the interface's language, or in English
 * the browser's own conventions (undefined).
 */
export const locale = () => (i18next.language === 'en' ? undefined : i18next.language);

// What a message formats its numbers with. One of each is kept, since making
// one is slow. A plural's rule is the language's own.
const madeOnce = (make) => {
  const made = new Map();
  return (lng, options) => {
    const key = `${lng}|${JSON.stringify(options ?? {})}`;
    if (!made.has(key)) made.set(key, make(lng, options));
    return made.get(key);
  };
};
const numbers = madeOnce((lng, options) => new Intl.NumberFormat(lng, options));
const dates = madeOnce((lng, options) => new Intl.DateTimeFormat(lng, options));
export const formatters = {
  getNumberFormat: (_, options) => numbers(locale(), options),
  getDateTimeFormat: (_, options) => dates(locale(), options),
  getPluralRules: madeOnce((lng, options) => new Intl.PluralRules(lng, options)),
};

// Each message's compiled form in the language in use, by its English. t()
// formats with it directly: a redraw of Analyze asks for a few labels per
// cell, thousands in all, and i18next's own lookup on every call was a
// quarter of the redraw. Null is a message that does not parse.
const compiled = new Map();
i18next.on('languageChanged', () => compiled.clear());
i18next.store.on('added', () => compiled.clear());

const formatted = (key, values) => {
  if (typeof key !== 'string') return i18next.t(key, values);
  let format = compiled.get(key);
  if (format === undefined) {
    const lng = i18next.language;
    const pattern = i18next.getResource(lng, NAMESPACE, key) ?? key;
    try {
      // Tags are text here, as in i18next. tx() is the one that renders them.
      format = new IntlMessageFormat(pattern, lng, undefined, { ignoreTag: true, formatters });
    } catch {
      format = null;
    }
    compiled.set(key, format);
  }
  // A message that does not parse, or lacks a value, shows as written.
  if (!format) return key;
  try {
    return format.format(values);
  } catch {
    return key;
  }
};

/**
 * The message in the interface's language, its values filled in. A value
 * that is a message made by the shared code is shown first.
 */
export const t = (message, values) => formatted(message, valuesShown(values, tm));

/**
 * What the shared code says, in the interface's language: a message
 * (`{message, values}`, see plaid-convert/src/messages.js), or an error it
 * threw (its `messageId` and `values`). Text, from a file or a server, or
 * already shown, is shown as it is.
 */
export const tm = (m) => {
  if (isMessage(m)) return t(m.message, m.values);
  if (m instanceof Error) return m.messageId === undefined ? m.message : t(m.messageId, m.values);
  return m;
};

/** Whether a value is a message the shared code made, not text. */
export { isMessage };

/**
 * A message whose English word means two things that another language says
 * two ways: "Comment" the noun and "Comment" the button. The second use
 * names its sense, `tc('verb', 'Comment')`, and a catalog translates it
 * under the key "Comment [verb]". English, and a language with no entry
 * for that key, get the plain message.
 */
export const tc = (sense, message, values) => {
  const key = `${message} [${sense}]`;
  return i18next.getResource(i18next.language, NAMESPACE, key) === undefined
    ? formatted(message, values)
    : formatted(key, values);
};

/** Marks a message held in a module-level constant. See the note above. */
export const msg = (message) => message;

// tx() lives in i18nMarkup.js, the one part of this layer that needs React,
// so that code with no React (igt's importers and exporters, the converter)
// reaches none through t().
export { tx } from './i18nMarkup.js';

/** The language in use, as a BCP 47 code, for Intl formatters. */
export const language = () => i18next.language;

/**
 * Names in a running list, joined as the language joins them: "A", "A and
 * B", "A, B and C" in English, "A, B et C" in French. `type: 'disjunction'`
 * joins them with "or".
 */
export const listOf = (names, { type = 'conjunction' } = {}) => {
  // British English: American English would put a comma before "and".
  const lng = i18next.language === 'en' ? 'en-GB' : i18next.language;
  return new Intl.ListFormat(lng, { type }).format(names.map(String));
};

const stored = () => {
  try {
    return globalThis.localStorage?.getItem(STORE_KEY) ?? null;
  } catch {
    return null;
  }
};

/**
 * The language to start in: the one this person picked, else the first of
 * the browser's languages that the interface comes in, else English.
 */
export const startingLanguage = () => {
  const picked = stored();
  if (supported(picked)) return picked;
  const wanted = globalThis.navigator?.languages ?? [];
  for (const tag of wanted) {
    const code = String(tag).toLowerCase().split('-')[0];
    if (supported(code)) return code;
  }
  return 'en';
};

/**
 * Load the starting language's catalogs and switch to it. Called once by
 * each app before it renders.
 *
 * @param catalogs  { fr: async () => [catalog, ...] }, each catalog an object
 *   of English message to translation. Later ones win.
 */
export async function initI18n(catalogs = {}) {
  const lng = startingLanguage();
  if (lng !== 'en' && catalogs[lng]) {
    for (const catalog of await catalogs[lng]()) {
      i18next.addResourceBundle(lng, NAMESPACE, catalog, true, true);
    }
  }
  await i18next.changeLanguage(lng);
  if (globalThis.document) globalThis.document.documentElement.lang = lng;
  return lng;
}

/**
 * Pick a language. It is remembered in this browser, and the page reloads if
 * it is in another one now. The language the page is in is remembered too when
 * picked: another tab may have stored a different one since this one opened.
 */
export function setLanguage(code) {
  if (!supported(code)) return;
  try {
    globalThis.localStorage?.setItem(STORE_KEY, code);
  } catch {
    // Storage is off: the choice lasts until the reload, which is no choice.
  }
  if (code !== i18next.language) globalThis.location?.reload();
}

// For a test: switch language in place with a catalog, no reload.
async function switchLanguage(code, catalog = {}) {
  if (code !== 'en') i18next.addResourceBundle(code, NAMESPACE, catalog, true, true);
  await i18next.changeLanguage(code);
}

export const __test = { switchLanguage };
