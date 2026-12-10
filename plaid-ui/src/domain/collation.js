// nfc, collationKey and textIncludes moved to
// plaid-convert/src/ui/domain/collation.js. The orders below are the
// screens' own and stay here, since they follow the person's language and
// nothing the converter returns or writes may (igt/view/order.js there).
//
// ORDER. Comparing with `<` is code-point order, which files every letter
// outside ASCII after `z`: a Yoruba lexicon listed `ẹja` and the seven `ọ`
// words below the end of the alphabet. `localeCompare` puts them back among
// the letters they belong with.
//
// This is the LOCALE's order, not a dictionary's own. A stated alphabet
// (n-graphs, a custom order) lives in `config.dict` and only plaid-dict honours
// it. Locale order is right for the overwhelming majority of scripts and is a
// great deal righter than code points.
import { collationKey, nfc } from '../../../plaid-convert/src/ui/domain/collation.js';

export * from '../../../plaid-convert/src/ui/domain/collation.js';

/**
 * Alphabetical order for two pieces of user text. Numeric, so "a 10" follows
 * "a 9" rather than "a 1".
 */
export const compareText = (a, b) =>
  collationKey(a).localeCompare(collationKey(b), undefined, { numeric: true });

// One collator for every name sort: made once, since a sort compares
// thousands of times and `localeCompare` with options builds one per call.
const numericCollator = new Intl.Collator(undefined, { numeric: true });

/**
 * The order of DOCUMENT and PROJECT names wherever a list of them is sorted by
 * name. Projects number their texts in every shape ("(1) Frog story", "1.
 * Intro", "Text 1", "01_pear"), and a plain compare files "(10)" between "(1)"
 * and "(2)". This compares as `compareText` does, so a run of digits counts as
 * its number, in any script's digits. Names that compare equal ("02" and "2",
 * or two that differ only in case) fall back to the strings themselves, so the
 * order never depends on where a name started. A blank name is the smallest.
 *
 * Not for lexicon forms or vocabulary names: linguistic data keeps its own
 * order.
 */
export const compareNames = (a, b) => {
  const x = nfc(a);
  const y = nfc(b);
  const primary = numericCollator.compare(x.toLowerCase(), y.toLowerCase());
  if (primary !== 0) return primary;
  return x < y ? -1 : x > y ? 1 : 0;
};
