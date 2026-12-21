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

import { speakerChoices, speakerItemKey, tierSummary } from '@/import/elan/settings';

/**
 * The choices `roles`, `fieldNames` and `speakers` (reviewElan in the
 * converter's importers.js) that give `settings` for `files`. Every setting
 * is given, presets too, and every speaker where a setting gives a speaker a
 * meaning (speakerChoices), so the converter settles on exactly these.
 * `summary` is tierSummary(files).
 */
export const choicesOf = (settings, files, summary = tierSummary(files)) => {
  const tiers = [...settings].filter(([key]) => typeof key === 'string');
  const { names, bare } = speakerChoices(files, settings);
  const nameOf = new Map(summary.map((n) => [n.key, n.name]));
  return {
    roles: { value: Object.fromEntries(tiers.map(([key, s]) => [key, s.becomes])) },
    fieldNames: {
      value: Object.fromEntries(
        tiers.filter(([, s]) => s.field != null).map(([key, s]) => [key, s.field]),
      ),
    },
    speakers: {
      value: {
        ...names,
        ...Object.fromEntries(
          Object.entries(bare).map(([key, v]) => [speakerItemKey(key, nameOf.get(key)), v]),
        ),
      },
    },
  };
};
