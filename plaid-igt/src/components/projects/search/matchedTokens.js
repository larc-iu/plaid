// The tokens a search pattern's results name, as the sentences that show them
// mark them: the Search tab's hits and a grammar note's.

import { ENTRY, linkedEntries } from '@/domain/linkedEntries.js';
import { valueMatches } from '@/search/index.js';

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
 * from token id to the set of its fields the pattern named, by name, and of its
 * entries the pattern asked for, by id. `asked` is askedOf()'s.
 */
export const matchedIn = (sentence, asked) => {
  const found = new Map();
  const look = (token, unit) => {
    const places = asked.get(token.id);
    if (!places) return;
    const named = [...places].map((shows) => shows[unit]).filter(Boolean);
    const marks = new Set(named.flatMap((shown) => shown.fields.map((f) => f.name)));
    found.set(token.id, marks);
    if (!named.some((shown) => shown.entry)) return;
    // A word can have an entry of its own and be in an expression with
    // another. What is linked is marked whole where no test tells them apart.
    const tests = named.flatMap((shown) => shown.entry || []);
    const linked = linkedEntries(sentence, token);
    const met = linked.filter((e) =>
      tests.some((v) => (v.id ? v.id === e.id : valueMatches(v, e.form))),
    );
    for (const e of met.length ? met : linked) marks.add(e.id);
    if (!tests.length) marks.add(ENTRY);
  };
  look(sentence, 's');
  for (const word of sentence.tokens || []) {
    look(word, 'w');
    for (const m of word.morphemes || []) look(m, 'm');
  }
  return found;
};
