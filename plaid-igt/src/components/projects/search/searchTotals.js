import { t } from '@ui/lib/i18n.js';

// The Search tab running a pattern, as a route. A link beside the tab goes with
// OPEN as its `state`, which runs the pattern again where the tab's address has
// it already.
export const OPEN = { open: true };
export const searchPath = (projectId, pattern) =>
  `/projects/${projectId}?tab=search&q=${encodeURIComponent(pattern)}`;

// How much a search found, one line, as the Search tab and the assistant's
// search card say it. `sentences` is null where the hits are sentences.
export const hitsLine = ({ hits, sentences, documents }) =>
  sentences == null
    ? t(
        '{n, plural, one {# hit} other {# hits}} in {docs, plural, one {# document} other {# documents}}',
        { n: hits, docs: documents },
      )
    : t(
        '{n, plural, one {# hit} other {# hits}} in {sentences, plural, one {# sentence} other {# sentences}} in {docs, plural, one {# document} other {# documents}}',
        { n: hits, sentences, docs: documents },
      );

// The same of a `count by`: how many values, and hits in all.
export const valuesLine = ({ values, hits }) =>
  t(
    '{n, plural, one {# distinct value} other {# distinct values}} · {total, plural, one {# total occurrence} other {# total occurrences}}',
    { n: values, total: hits },
  );
