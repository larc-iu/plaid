// Where a field holds more than one annotation on a word, a morpheme or a
// sentence (REV5-WIRE-3): the server's own check of one annotation a unit
// names each such unit (its document, its first token and the annotations on
// it). A unit only on tokens Analyze shows no fields for (ignored tokens, or
// morphemes of them) cannot be reached there, so it is left out of every
// count and list (REV6-WIRE-5, REV7-WIRE-3): Validation's, the Put in force
// notice's and an import's.

// Relative imports only: an import's finish runs this from plain node too.
import { doublesIn, unitsIn } from './doublesIn.js';
import { tm } from '../../../plaid-ui/src/lib/i18n.js';

export * from './doublesIn.js';

/** How many units Validation lists for a field. */
const SHOWN_DOUBLES = 20;

/**
 * The units of span layer `layerId` holding more than one annotation:
 * `{count, hidden, rows}`, `count` all of them but those Analyze cannot
 * reach, `hidden` how many of those it left out,
 * `rows` the first `limit` of those as `{docId, docName, sentenceId, begin,
 * form, values}` in document and text order (`sentenceId` the sentence the
 * unit is in, `form` its text, and a morpheme's own form after its word's).
 * Every document holding a unit core lists is read once.
 */
export const findDoubles = async (client, layerId, { limit = SHOWN_DOUBLES } = {}) => {
  const rules = [{ type: 'single-span' }];
  let answer = await client.spanLayers.checkConstraints(layerId, rules);
  // Core lists 100 units unless asked for more. Which of the rest are on
  // ignored tokens is known only from their tokens, so past 100 every unit
  // is listed and read (REV8-APPS-2: 125 units, 57 reachable, counted 72).
  if (unitsIn(answer) > (answer?.violations?.length ?? 0)) {
    answer = await client.spanLayers.checkConstraints(layerId, rules, { limit: unitsIn(answer) });
  }
  const found = await doublesIn(answer, (id) => client.documents.get(id, true), layerId, limit);
  // A document with no name is named in the app's language.
  for (const row of found.rows) row.docName = tm(row.docName);
  found.rows.sort(
    (a, b) =>
      a.docName.localeCompare(b.docName) ||
      (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0) ||
      (a.begin ?? 0) - (b.begin ?? 0),
  );
  return found;
};
