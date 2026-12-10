// The language of the converter's messages: the warnings, notes, problems
// and loss report sentences of a conversion. The package's code writes each
// as data, `{message, values}` with the English (src/messages.js), and here,
// at the tool's edge, it is shown in the language chosen: English unless a
// caller chooses otherwise, in Node and in the browser alike, whatever the
// machine's or the browser's own language: nothing here reads either.
//
// English is the package's own formatMessage. French comes from the catalogs
// the apps load (plaid-ui's and plaid-igt's src/locales/fr), and is shown as
// plaid-ui's t() shows it: the catalog's pattern for the English, compiled
// for the language, and the English as written where a message does not
// parse or lacks a value. The choice holds for every conversion after it in
// this process, page or worker.
//
// The app's own modules the converter runs (the LIFT writer, the export and
// import runs of tool/server.js) still write through plaid-ui's t(), so the
// language is also given to the one i18next that t() reads, as plaid-ui's
// initI18n gives it.

import i18next from 'i18next';
import { IntlMessageFormat } from 'intl-messageformat';
import { formatMessage, isMessage, valuesShown } from '../src/messages.js';

/** The languages the messages come in. */
export const MESSAGE_LANGUAGES = Object.freeze(['en', 'fr']);

// Each language's catalogs, loaded only when it is chosen.
const CATALOGS = {
  fr: async () =>
    (
      await Promise.all([
        import('../../plaid-ui/src/locales/fr.js'),
        import('../../plaid-igt/src/locales/fr.js'),
        // The loss report's sentences, which the app's catalog leaves out.
        import('../../plaid-igt/src/locales/fr/losses.json'),
      ])
    ).map((m) => m.default),
};

// The language chosen, and each loaded language's catalog: English message
// to translation, later catalogs over earlier ones, as i18next merges them.
let chosen = 'en';
const loaded = new Map();
// Each translation's compiled form, by language and pattern. Null is one
// that does not parse.
const compiled = new Map();

/** The language messages come out in now, 'en' or 'fr'. */
export const messageLanguage = () => chosen;

/**
 * Choose the language of the messages, 'en' (the default) or 'fr'. Returns
 * once the language's catalogs are loaded.
 */
export async function setMessageLanguage(code) {
  if (!MESSAGE_LANGUAGES.includes(code)) {
    throw new Error(
      `Unknown message language "${code}". Languages: ${MESSAGE_LANGUAGES.join(', ')}.`,
    );
  }
  if (CATALOGS[code] && !loaded.has(code)) {
    const catalogs = await CATALOGS[code]();
    loaded.set(code, Object.assign({}, ...catalogs));
    for (const catalog of catalogs) {
      i18next.addResourceBundle(code, 'translation', catalog, true, true);
    }
  }
  await i18next.changeLanguage(code);
  chosen = code;
}

// A message in a language with a catalog.
const translated = (m, lng) => {
  const pattern = loaded.get(lng)?.[m.message] ?? m.message;
  const key = `${lng}\u0000${pattern}`;
  let format = compiled.get(key);
  if (format === undefined) {
    try {
      format = new IntlMessageFormat(pattern, lng, undefined, { ignoreTag: true });
    } catch {
      format = null;
    }
    compiled.set(key, format);
  }
  if (!format) return m.message;
  try {
    return format.format(valuesShown(m.values, (v) => translated(v, lng)));
  } catch {
    return m.message;
  }
};

/**
 * A message in the language chosen. An error the package threw is its
 * message, and text is shown as it is.
 */
const say = (m) => {
  if (m instanceof Error && m.messageId !== undefined) {
    return say({ message: m.messageId, values: m.values });
  }
  if (!isMessage(m)) return m;
  return chosen === 'en' ? formatMessage(m) : translated(m, chosen);
};

/**
 * `x` with every message in it, at any depth, in the language chosen: the
 * result of a conversion, a description or a loss report, as a person reads
 * it. What holds no message is the same object, and bytes and other objects
 * that are not plain data are left as they are.
 */
export const shown = (x) => {
  if (isMessage(x)) return say(x);
  if (Array.isArray(x)) {
    const out = x.map(shown);
    return out.some((v, i) => v !== x[i]) ? out : x;
  }
  if (x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) {
    const entries = Object.entries(x).map(([k, v]) => [k, shown(v)]);
    return entries.some(([k, v]) => v !== x[k]) ? Object.fromEntries(entries) : x;
  }
  return x;
};

/** An error the package threw, its message in the language chosen. */
export const shownError = (e) => {
  if (e instanceof Error && e.messageId !== undefined) e.message = say(e);
  return e;
};
