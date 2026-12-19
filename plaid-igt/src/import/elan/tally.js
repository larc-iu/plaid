// What an ELAN Add documents run did, in one line: the result panel and the
// toast both say it, so they never disagree. Each part is a phrase of its own,
// and the parts are a list.

import { t } from '@ui/lib/i18n.js';

/** "1 document added, 2 documents kept, a recording added to an existing document." */
export function elanTally(results) {
  const parts = [];
  const added = results.imported - results.redone;
  // No "0 documents added" beside the copies or the replacements: said only
  // when some were added, or when nothing else was done.
  const other = results.copied || results.skipped || results.redone || results.done;
  if (added || !other) {
    parts.push(t('{n, plural, one {# document added} other {# documents added}}', { n: added }));
  }
  if (results.copied) {
    parts.push(
      t('{n, plural, one {# document added as a copy} other {# documents added as copies}}', {
        n: results.copied,
      }),
    );
  }
  if (results.skipped)
    parts.push(
      t('{n, plural, one {# document kept} other {# documents kept}}', { n: results.skipped }),
    );
  if (results.redone)
    parts.push(
      t('{n, plural, one {# document replaced} other {# documents replaced}}', {
        n: results.redone,
      }),
    );
  if (results.done)
    parts.push(
      t('{n, plural, one {# document already imported} other {# documents already imported}}', {
        n: results.done,
      }),
    );
  if (results.entries) {
    parts.push(
      t('{n, plural, one {# vocabulary entry made} other {# vocabulary entries made}}', {
        n: results.entries,
      }),
    );
  }
  if (results.recordingsAdded) {
    parts.push(
      t(
        '{n, plural, one {a recording added to an existing document} other {{n} recordings added to existing documents}}',
        { n: results.recordingsAdded },
      ),
    );
  }
  if (results.recordingsUnused) {
    parts.push(
      t('{n, plural, one {a recording not used} other {{n} recordings not used}}', {
        n: results.recordingsUnused,
      }),
    );
  }
  return `${parts.join(', ')}.`;
}
