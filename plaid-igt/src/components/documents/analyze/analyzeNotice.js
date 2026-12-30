import { t } from '@ui/lib/i18n.js';

// What Auto-analyze's service steps say, from the counts the services report
// (the core manual, "Service results"). Each step gives its parts, lower-case
// clauses the dialog joins into one toast with the other steps', and whether
// it wrote anything. The same parts word a step rejoined after a reload
// (analyzeNotice, translateNotice), so the two say the same thing (R18).
//
// Pure, so analyzeNotice.test.js can drive every shape.

const count = (n) => (Number.isInteger(n) && n > 0 ? n : 0);

// What a service could not do. Services report per-sentence failures in the
// result rather than failing the request, and the sentences never sent once
// the model stopped answering in `sentencesNotAsked`.
// `couldNot` words the first, for the step's own verb, and `tooLong` those
// whose failure has the code `too-long` (a sentence too long for the model),
// where the step has words for them.
const failureParts = (result, couldNot, tooLong = null) => {
  const all = Array.isArray(result?.sentencesFailed) ? result.sentencesFailed : [];
  const long = tooLong ? all.filter((f) => f?.code === 'too-long').length : 0;
  const failed = all.length - long;
  const notAsked = Array.isArray(result?.sentencesNotAsked) ? result.sentencesNotAsked.length : 0;
  return [
    ...(failed ? [couldNot(failed)] : []),
    ...(long ? [tooLong(long)] : []),
    ...(notAsked
      ? [
          t(
            'stopped early: the model did not answer ({n, plural, one {# sentence} other {# sentences}} not asked)',
            { n: notAsked },
          ),
        ]
      : []),
  ];
};

// `replace` is the label of the dialog's switch that replaces what the step
// left alone, null where the step has none and for a step rejoined after a
// reload.
export const translateParts = (result, replace = null) => {
  const written = count(result?.sentencesWritten);
  const kept = count(result?.skipped?.protected);
  return {
    wrote: written > 0,
    parts: [
      ...(written
        ? [
            t('proposed translations for {n, plural, one {# sentence} other {# sentences}}', {
              n: written,
            }),
          ]
        : []),
      ...(kept
        ? [
            replace
              ? t(
                  'left {n, plural, one {# sentence} other {# sentences}} with a person’s translation alone (“{option}” replaces them)',
                  { n: kept, option: replace },
                )
              : t(
                  'left {n, plural, one {# sentence} other {# sentences}} with a person’s translation alone',
                  { n: kept },
                ),
          ]
        : []),
      ...failureParts(
        result,
        (n) => t('could not translate {n, plural, one {# sentence} other {# sentences}}', { n }),
        (n) =>
          t(
            'left {n, plural, one {# sentence} other {# sentences}} untranslated, too long for the model to translate whole',
            { n },
          ),
      ),
      // A field the service reads only for context, and went on without.
      ...(result?.glossFieldMissing
        ? [t('read no glosses (no morpheme field “{name}”)', { name: result.glossFieldMissing })]
        : []),
    ],
  };
};

// `replace` as in translateParts. The words left alone are those a person
// analyzed (`protected`) and those that hold an unconfirmed copy of a
// person's analysis (`precedent`).
export const analyzeParts = (result, replace = null) => {
  const written = count(result?.wordsWritten);
  const kept = count(result?.skipped?.protected);
  const copied = count(result?.skipped?.precedent);
  const unaligned = count(result?.skipped?.unaligned);
  return {
    wrote: written > 0,
    parts: [
      ...(written
        ? [t('proposed analyses for {n, plural, one {# word} other {# words}}', { n: written })]
        : []),
      ...(kept
        ? [
            replace
              ? t(
                  'left {n, plural, one {# word} other {# words}} with a person’s morphemes or morpheme glosses alone (“{option}” replaces them)',
                  { n: kept, option: replace },
                )
              : t(
                  'left {n, plural, one {# word} other {# words}} with a person’s morphemes or morpheme glosses alone',
                  { n: kept },
                ),
          ]
        : []),
      ...(copied
        ? [
            replace
              ? t(
                  'left {n, plural, one {# word} other {# words}} with a copied analysis alone (“{option}” replaces them)',
                  { n: copied, option: replace },
                )
              : t('left {n, plural, one {# word} other {# words}} with a copied analysis alone', {
                  n: copied,
                }),
          ]
        : []),
      ...(unaligned
        ? [t('got no analysis for {n, plural, one {# word} other {# words}}', { n: unaligned })]
        : []),
      ...failureParts(result, (n) =>
        t('could not analyze {n, plural, one {# sentence} other {# sentences}}', { n }),
      ),
      ...(result?.translationFieldMissing
        ? [
            t('read no translations (no sentence field “{name}”)', {
              name: result.translationFieldMissing,
            }),
          ]
        : []),
    ],
  };
};

// A Tag step's parts. `field` names its field in the dialog's toast, and
// `level` ('Word' or 'Morpheme') is said too where the dialog's line says it.
// A step rejoined after a reload has only the result, and says the count
// alone.
export const tagParts = (result, field = null, level = null) => {
  const written = count(result?.valuesWritten);
  let filled = null;
  if (written && field && level === 'Word') {
    filled = t(
      'filled {n, plural, one {# empty {field} value on words} other {# empty {field} values on words}}',
      { n: written, field },
    );
  } else if (written && field && level === 'Morpheme') {
    filled = t(
      'filled {n, plural, one {# empty {field} value on morphemes} other {# empty {field} values on morphemes}}',
      { n: written, field },
    );
  } else if (written && field) {
    filled = t('filled {n, plural, one {# empty {field} value} other {# empty {field} values}}', {
      n: written,
      field,
    });
  } else if (written) {
    filled = t('filled {n, plural, one {# empty value} other {# empty values}}', { n: written });
  }
  return {
    wrote: written > 0,
    parts: [
      ...(filled ? [filled] : []),
      ...failureParts(result, (n) =>
        t('could not tag {n, plural, one {# sentence} other {# sentences}}', { n }),
      ),
    ],
  };
};

// The one toast for the parts of every step that ran. It says what was done
// and nothing about how machine work is marked (Luke, 2026-12-15: users know).
export const partsNotice = ({ parts, wrote }) => {
  // The clauses are a list of their own messages, so the join stays here.
  const joined = `${parts.join(', ')}.`; // i18n-ignore: punctuation joining whole clauses
  const text = parts.length ? joined : t('Nothing new to apply.');
  return {
    level: wrote ? 'success' : 'warning',
    title: t('Auto-analyze'),
    message: text.charAt(0).toUpperCase() + text.slice(1),
  };
};

export const translateNotice = (result) => partsNotice(translateParts(result));
export const analyzeNotice = (result) => partsNotice(analyzeParts(result));
export const tagNotice = (result) => partsNotice(tagParts(result));
