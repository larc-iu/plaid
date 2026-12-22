// How a word's and a morpheme's form is matched in a query. One reading, for
// the search patterns (compile.js) and for Bulk Edit and Validation
// (components/projects/search/searchQueries.js).

/** Any value that is filled in (the REGEXP function matches anywhere). */
export const FILLED = Object.freeze({ regex: '.' });

// A value under `metadata`: a bare string beginning with "?" reads there as
// a variable, so an exact string is written as a literal.
export const metadataSpec = (spec) => (typeof spec === 'string' ? { literal: spec } : spec);

/**
 * A stored morpheme with no form of its own shows its word's surface when it
 * is alone in its word (beside others it is a gap, shown as ?), so a form is
 * matched by that surface, as the assistant does (plaid-agent
 * Corpus.shown_morph). `doc` is the document: an id, or a var. `token` is the
 * morpheme's variable and `prefix` begins the names of the others.
 */
export const formlessAlone = (layer, spec, doc, { token = '?t', prefix = '?f' } = {}) => {
  const at = (v, extra = {}) => [
    'token',
    v,
    { layer, doc, begin: { var: `${prefix}b` }, end: { var: `${prefix}e` }, ...extra },
  ];
  return [
    at(token, { value: spec }),
    ['not', ['token', token, { metadata: { form: FILLED } }]],
    ['not', at(`${prefix}a`), at(`${prefix}z`), ['precedes', `${prefix}a`, `${prefix}z`]],
  ];
};

/** The clause that keeps a word search to words, or none: a token the
 * ignored-tokens rule excludes is no word. `wordValue` is wordValueSpec's. */
export const wordsOnly = (wordValue, token = '?t') =>
  wordValue ? [['token', token, { value: wordValue }]] : [];
