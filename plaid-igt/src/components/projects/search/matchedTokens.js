// The tokens a search pattern matched, as the sentences that show them mark
// them: the Search tab's hits and a grammar note's.

/**
 * What a pattern matched in a document, sentence by sentence: a function of a
 * sentence that answers null when none of `results` (the results the server
 * found in the document, each a list of token ids) is in it, else
 *
 *   { hits, matched }
 *
 * `hits` is how many of the sentence's tokens the results name. `matched` is
 * every token the pattern matched there, itself included, in reading order: a
 * map from token id to { elements, fields }. `elements` are the elements of the
 * pattern it matched, by their index in the plan's `elements`, lowest first,
 * and `fields` a map from the name of each of its fields that one of those
 * names to the elements that do. `doc` is an IgtDocument, read with the layers
 * the plan reads.
 */
export const matchesOf = (plan, doc, results) => {
  const found = new Set(results.flat());
  const elementsIn = plan.matcher(doc.raw);
  return (sentence) => {
    const tokens = [
      sentence,
      ...(sentence.tokens || []).flatMap((word) => [word, ...(word.morphemes || [])]),
    ];
    const hits = tokens.filter((token) => found.has(token.id)).length;
    if (!hits) return null;
    const own = elementsIn(sentence.id);
    const matched = new Map();
    for (const { id } of tokens) {
      if (!own.has(id)) continue;
      const elements = [...own.get(id)].sort((a, b) => a - b);
      const fields = new Map();
      for (const i of elements)
        for (const { name } of plan.elements[i].fields)
          fields.set(name, [...(fields.get(name) ?? []), i]);
      matched.set(id, { elements, fields });
    }
    return { hits, matched };
  };
};
