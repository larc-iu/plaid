// What an ELAN Add documents run did, in one line: the result panel and the
// toast both say it, so they never disagree. Each part is a phrase of its own,
// and the parts are a list.

import { t } from '@ui/lib/i18n.js';

/** "2 documents added, 40 vocabulary entries made." */
export function elanTally(results) {
  const parts = [
    t('{n, plural, one {# document added} other {# documents added}}', { n: results.imported }),
  ];
  if (results.done)
    parts.push(
      t('{n, plural, one {# document already imported} other {# documents already imported}}', {
        n: results.done,
      }),
    );
  if (results.entries) {
    parts.push(
      t('{n, plural, one {# vocabulary entry created} other {# vocabulary entries created}}', {
        n: results.entries,
      }),
    );
  }
  return `${parts.join(', ')}.`;
}
