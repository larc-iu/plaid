// The language of the converter's messages: the warnings Plaid IGT's own
// importers and exporters write through plaid-ui's t(). English unless a
// caller chooses otherwise, in Node and in the browser alike, whatever the
// machine's or the browser's own language: nothing here reads either.
//
// French comes from the catalogs the apps load (plaid-ui's and plaid-igt's
// src/locales/fr), added to the one i18next that t() reads, as plaid-ui's
// initI18n adds them. The choice holds for every conversion after it in this
// process, page or worker.

import i18next from 'i18next';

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

/** The language messages come out in now, 'en' or 'fr'. */
export const messageLanguage = () => i18next.language;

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
  if (CATALOGS[code] && !i18next.hasResourceBundle(code, 'translation')) {
    for (const catalog of await CATALOGS[code]()) {
      i18next.addResourceBundle(code, 'translation', catalog, true, true);
    }
  }
  await i18next.changeLanguage(code);
}
