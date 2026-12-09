// The language of the messages the package's code writes (a warning, a
// problem, a note), through a translator its user gives it. The package
// keeps no language of its own: plaid-ui's language layer (lib/i18n.js)
// gives its own at load, so the apps, their tests and the converter's tool
// (which loads it) all translate as the apps do, and the messages are the
// app's own. Each call names its message by the English text, in ICU
// MessageFormat, as plaid-ui's I18N.md says.
//
// `msg` needs no translator: it marks a message held in a module-level
// constant and returns the English, and the place that shows it calls t().

let translator = null;

/**
 * Give the package its translator: `{t, language}`, each as
 * plaid-ui's lib/i18n.js has it. The last one given holds.
 */
export const setTranslator = (given) => {
  translator = given;
};

const need = () => {
  if (!translator) {
    throw new Error('No translator: load plaid-ui/src/lib/i18n.js, or call setTranslator.');
  }
  return translator;
};

/** The message in the translator's language, its values filled in. */
export const t = (message, values) => need().t(message, values);

/** Marks a message held in a module-level constant. */
export const msg = (message) => message;

/** The language in use, as a BCP 47 code, for Intl formatters. */
export const language = () => need().language();
