// The lexicon entries a word or morpheme of a derived sentence is linked to,
// for a screen that only shows them.

import { lexiconViewOf } from './vocabLookup.js';

/** In the marks of a token (matchedTokens.js) whose link itself was asked about,
 * as in `m[!entry]`, and not one entry or another. */
export const ENTRY = Symbol('entry');

/** [{ id, form, vocabId }]: a token's own entry, then those of the multi-word
 * expressions of the sentence it is a word of. */
export const linkedEntries = (sentence, token) =>
  [
    token.vocabItem,
    ...(sentence.mwes ?? [])
      .filter((mwe) => mwe.memberTokenIds.includes(token.id))
      .map((mwe) => ({ ...mwe.item, vocabId: mwe.vocabId })),
  ].filter(Boolean);

/** The number an entry goes by now, '' for none. `vocabularies` is the
 * document's (IgtDocument). */
export const entryNumber = (vocabularies, { id, vocabId }) =>
  lexiconViewOf(vocabularies?.[vocabId]?.items).numbers.get(id) ?? '';
