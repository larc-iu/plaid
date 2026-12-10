// nfc, collationKey and textIncludes moved to
// plaid-convert/src/ui/domain/collation.js. The order below is the screens'
// own and stays here, since it follows the person's language and nothing the
// converter returns or writes may (igt/view/order.js there).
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
import { collationKey } from '../../../plaid-convert/src/ui/domain/collation.js';

export * from '../../../plaid-convert/src/ui/domain/collation.js';

/**
 * Alphabetical order for two pieces of user text. Numeric, so "a 10" follows
 * "a 9" rather than "a 1".
 */
export const compareText = (a, b) =>
  collationKey(a).localeCompare(collationKey(b), undefined, { numeric: true });
