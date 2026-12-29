// The word "Join with next word" joins a word with (Analyze's word popover).

import { cpSlice } from '@larc-iu/plaid-client';

/**
 * The next word of the same sentence as the word `tokenId`, as `{ word, next,
 * space }`, `space` the whitespace between the two (`{ begin, end }`, empty
 * when they touch), or null when there is none to join it with. Punctuation,
 * a token the ignored-tokens rule leaves out or any other text between the two
 * means none: they are no two parts of one word. `doc` is the document model.
 */
export function nextWordOf(doc, tokenId) {
  const word = doc.tokenLookup?.get(tokenId);
  const words = (word && doc.findSentenceForToken(word)?.tokens) || [];
  const next = words[words.findIndex((w) => w.id === tokenId) + 1];
  if (!word || !next || next.begin < word.end) return null;
  const space = { begin: word.end, end: next.begin };
  if (/[^\s\u0085]/u.test(cpSlice(doc.body || '', space.begin, space.end))) return null;
  return { word, next, space };
}
