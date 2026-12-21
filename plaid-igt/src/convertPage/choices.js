// What the converter's page hands the converter from the ELAN screen: the
// screen's settings as the choices `convert` takes, the same that the
// command line takes, so the page's download is what the command line gives
// for the same files and choices.

/**
 * What the screen offers where the app offers a project's: no fields of
 * its own, no vocabulary fields, no gloss field. The command line has no
 * project either, and its import runs with the same.
 */
export const NO_PROJECT = Object.freeze({ fields: {}, entryFields: [], glossField: null });

import { carriesSpeaker, speakerItemKey } from '@/import/elan/settings';

/**
 * The choices `roles`, `fieldNames` and `speakers` (reviewElan in the
 * converter's importers.js) that give `settings`, a Map of tier key to
 * `{becomes, field, speakers}`. Every setting is given, presets too, so the
 * converter settles on exactly these, and every speaker set where the
 * setting gives a speaker a meaning.
 */
export const choicesOf = (settings) => ({
  roles: { value: Object.fromEntries([...settings].map(([key, s]) => [key, s.becomes])) },
  fieldNames: {
    value: Object.fromEntries(
      [...settings].filter(([, s]) => s.field != null).map(([key, s]) => [key, s.field]),
    ),
  },
  speakers: {
    value: Object.fromEntries(
      [...settings]
        .filter(([, s]) => carriesSpeaker(s) && s.speakers)
        .flatMap(([key, s]) =>
          Object.entries(s.speakers).map(([id, speaker]) => [speakerItemKey(key, id), speaker]),
        ),
    ),
  },
});
