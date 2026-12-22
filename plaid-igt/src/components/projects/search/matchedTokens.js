// The tokens a search pattern's results name, as the sentences that show them
// mark them: the Search tab's hits and a grammar note's.

/**
 * What the pattern asked of each token of some results: a map from token id to
 * the set of the plan's `shows` (compile.js) of its places in the pattern. A
 * token can have another place in another result.
 */
export const askedOf = (plan, results) => {
  const asked = new Map();
  for (const ids of results) {
    ids.forEach((id, k) => {
      if (!asked.has(id)) asked.set(id, new Set());
      asked.get(id).add(plan.shows[k]);
    });
  }
  return asked;
};

/**
 * The matched tokens of a sentence in reading order, itself included: a map
 * from token id to the set of its fields the pattern named. `asked` is
 * askedOf()'s.
 */
export const matchedIn = (sentence, asked) => {
  const found = new Map();
  const look = (token, unit) => {
    const places = asked.get(token.id);
    if (!places) return;
    const fields = [...places].flatMap((shows) => shows[unit]?.fields ?? []);
    found.set(token.id, new Set(fields.map((f) => f.name)));
  };
  look(sentence, 's');
  for (const word of sentence.tokens || []) {
    look(word, 'w');
    for (const m of word.morphemes || []) look(m, 'm');
  }
  return found;
};
