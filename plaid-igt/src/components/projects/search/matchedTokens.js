// The tokens a search pattern matched, as the sentences that show them mark
// them: the Search tab's hits and a grammar note's.

import { ENTRY, linkedEntries } from '@/domain/linkedEntries.js';
import { valueMatches } from '@/search/index.js';

const addTo = (map, key, i) => map.set(key, [...(map.get(key) ?? []), i]);

/** The entries of a token that a pattern's element asked for, by id: those its
 * tests hold of, or all where no test tells them apart, since a word can have an
 * entry of its own and be in an expression with another. ENTRY is among them
 * when it asked about the link itself. */
const entriesAsked = (tests, linked) => {
  const met = linked.filter((e) =>
    tests.some((v) => (v.id ? v.id === e.id : valueMatches(v, e.form))),
  );
  const ids = (met.length ? met : linked).map((e) => e.id);
  return tests.length ? ids : [...ids, ENTRY];
};

/**
 * What a pattern matched in a document, sentence by sentence: a function of a
 * sentence that answers null when none of `results` (the results the server
 * found in the document, each a list of token ids) is in it, else
 *
 *   { hits, matched }
 *
 * `hits` is how many of the sentence's tokens the results name. `matched` is
 * every token the pattern matched there, itself included, in reading order: a
 * map from token id to { elements, fields, entries }. `elements` are the elements of the
 * pattern it matched, by their index in the plan's `elements`, lowest first,
 * and `fields` a map from the name of each of its fields that one of those
 * names to the elements that do. `entries` is the same for the lexicon entries
 * they ask for, by id, with ENTRY for the link itself. `doc` is an IgtDocument, read with the layers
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
    for (const token of tokens) {
      const { id } = token;
      if (!own.has(id)) continue;
      const elements = [...own.get(id)].sort((a, b) => a - b);
      const fields = new Map();
      const entries = new Map();
      for (const i of elements) {
        const { fields: named, entry } = plan.elements[i];
        for (const { name } of named) addTo(fields, name, i);
        if (entry)
          for (const e of new Set(entriesAsked(entry, linkedEntries(sentence, token))))
            addTo(entries, e, i);
      }
      matched.set(id, { elements, fields, entries });
    }
    return { hits, matched };
  };
};
