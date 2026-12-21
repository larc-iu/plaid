// A sentence's text and where its words lie in it, for the build from
// outcomes (writeDocuments.js). Pure.

import { alignSurfaces, cutsAWord, placingSpelling } from '../align.js';
import { joinPhrase } from '../flex/flextextParser.js';

// Ordinary whitespace, collapsed to one space in a text: a no-break space
// (French punctuation) and a narrow one (which joins a Mongolian stem and
// its suffix) are part of the text and stay.
export const SPACES = /[^\S\u00A0\u202F]+/g;

// The word forms found in the text in order, up to the text's capitals
// where the exact spelling is not (a sentence's first letter, RP24 M4): the
// text is kept, and a word spelled otherwise is said (the text wins). Only
// where folding keeps every length, so the spans stay the text's.
export function foldedSurfaces(body, begin, end, forms) {
  const exact = alignSurfaces(body, begin, end, forms);
  if (exact) return exact;
  const piece = body.slice(begin, end);
  const fold = (x) => x.toLowerCase();
  // Words written in lower case only, as RINCO's: capitals in the words
  // (a sign gloss, FRIEND) are never matched to a text in lower case.
  if (fold(piece).length !== piece.length || forms.some((f) => fold(f) !== f)) return null;
  const found = alignSurfaces(fold(piece), 0, piece.length, forms.map(fold));
  return (
    found && {
      ...found,
      spans: found.spans.map((x) => ({ beginU16: x.beginU16 + begin, endU16: x.endU16 + begin })),
    }
  );
}

// Word forms: the mapped tier, whitespace collapsed as the utterance's
// is, so a word holding a tab or a line break is still found in the text.
export const formsOf = (anns) =>
  anns.map((a) =>
    String(a.value ?? '')
      .replace(SPACES, ' ')
      .trim(),
  );

// Whether the word forms that hold text are all found in `text`, in
// order, none cutting a word of it (as the words are then placed).
export const exactly = (t, forms) => {
  const exact = foldedSurfaces(t, 0, t.length, forms);
  return exact && !cutsAWord(t, exact.spans) ? exact.spans : null;
};

export const placesExactly = (text, forms) => {
  const spelled = placingSpelling(text, forms, exactly);
  return exactly(spelled.text, spelled.forms) !== null;
};

/**
 * One phrase's text from its words, `{text, ann}` in order, and where the
 * join put each word, found in order, so nothing is matched. A word of
 * punctuation alone is spaced as FLEx spaces punctuation (joinPhrase), so
 * "manoe" and "." make "manoe." (RP41 M4). Returns `{text, words: [{ann,
 * at, length}]}`.
 */
export function textFromPieces(pieces) {
  const kinds = pieces.map((p) => ({ ...p, kind: /^\p{P}+$/u.test(p.text) ? 'punct' : 'word' }));
  const text = joinPhrase(kinds).trimEnd();
  const words = [];
  let cursor = 0;
  for (const piece of pieces) {
    const found = text.indexOf(piece.text, cursor);
    words.push({ ann: piece.ann, at: found, length: piece.text.length });
    cursor = found + piece.text.length;
  }
  return { text, words };
}
