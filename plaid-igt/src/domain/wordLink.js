// The link a word's chip shows, and the token that link sits on.
//
// The built-in auto-link puts a word's link on its only morpheme, never on
// the word (autoLink.js, "MORPHEMES ARE RESOLVED FIRST"), and so does a
// person who linked from the morpheme chip. With morphemes hidden in Analyze
// (morphemesEnabled) that link would vanish from the grid. So, hidden, a word
// with no link of its own and exactly one stored morpheme that carries a link
// shows that morpheme's link on its word chip, and every action on the chip
// (unlink, relink, accept, discard) acts on it where it sits. Nothing is
// moved in storage by this rule.
//
// Fixed rule, no other case: a word linked itself shows its own link, a word
// with two or more morphemes keeps their links hidden, and a virtual morpheme
// (derive.js) never carries a link. With morphemes shown, the word chip is the
// word's own link, always.

/**
 * @param {object} word  a derived word token (doc.sentences[i].tokens[j])
 * @param {boolean} morphemesShown  whether Analyze draws morphemes
 * @returns {{tokenId: string, vocabItem: object|null}}  the token whose link the
 *   word chip shows and writes to, and that link (null when there is none)
 */
export function shownWordLink(word, morphemesShown) {
  const own = { tokenId: word?.id, vocabItem: word?.vocabItem ?? null };
  if (morphemesShown || !word || word.vocabItem) return own;
  const ms = word.morphemes || [];
  const m = ms.length === 1 ? ms[0] : null;
  if (!m || m.virtual || !m.vocabItem) return own;
  return { tokenId: m.id, vocabItem: m.vocabItem };
}

/**
 * The same rule over a copyable analysis (analysisMemory.js's extractAnalysis
 * shape), for a copy made with morphemes hidden: an analysis whose word has no
 * link and whose only morpheme has one carries that link as the word's. The
 * copy then gives other words the link their chip would show, as a word link,
 * which is where a link made with morphemes hidden goes.
 *
 * @param {{word: object, morphemes: object[]}} analysis
 * @returns {{word: object, morphemes: object[]}}  the analysis, with the
 *   shown link on its word (the same object when there is none to lift)
 */
export function liftShownLink(analysis) {
  const ms = analysis?.morphemes || [];
  if (!analysis || analysis.word?.vocabItemId || ms.length !== 1 || !ms[0].vocabItemId) {
    return analysis;
  }
  return { ...analysis, word: { ...analysis.word, vocabItemId: ms[0].vocabItemId } };
}
