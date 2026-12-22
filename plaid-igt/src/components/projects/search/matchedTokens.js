// The tokens a search pattern matched, as the sentences that show them mark
// them: the Search tab's hits and a grammar note's.

const inOrder = (indexes) => [...new Set(indexes)].sort((a, b) => a - b);

/**
 * What the pattern asked of each token it matched in a document: a map from
 * token id to { hit, places, marked }. `results` are the results found there
 * and `marks` findMarks()'s (run.js). `hit` says that a result names the
 * token, and `places` where in the results.
 */
export const askedOf = (plan, results, marks = null) => {
  const asked = new Map();
  const at = (id) => {
    if (!asked.has(id)) asked.set(id, { hit: false, places: new Set(), marked: new Set() });
    return asked.get(id);
  };
  for (const ids of results)
    ids.forEach((id, k) => {
      at(id).hit = true;
      at(id).places.add(k);
    });
  for (const [id, elements] of marks ?? []) for (const i of elements) at(id).marked.add(i);
  return asked;
};

/**
 * The matched tokens of a sentence in reading order, itself included: a map
 * from token id to { hit, elements, fields }. `elements` are the elements of
 * the pattern the token matched, by their index in the plan's `elements`, and
 * `fields` a map from the name of each of its fields the pattern named to the
 * elements that named it. Empty for a sentence with no result in it. `asked`
 * is askedOf()'s.
 */
export const matchedIn = (sentence, asked, plan) => {
  const found = new Map();
  let hit = false;
  const look = (token, unit) => {
    const of = asked.get(token.id);
    if (!of) return;
    hit ||= of.hit;
    const places = [...of.places];
    const elements = inOrder([...places.flatMap((k) => plan.placed[k][unit] ?? []), ...of.marked]);
    const fields = new Map(
      places.flatMap((k) => plan.shows[k][unit]?.fields ?? []).map((f) => [f.name, []]),
    );
    for (const i of elements)
      for (const { name } of plan.elements[i].fields)
        fields.set(name, [...(fields.get(name) ?? []), i]);
    found.set(token.id, { hit: of.hit, elements, fields });
  };
  look(sentence, 's');
  for (const word of sentence.tokens || []) {
    look(word, 'w');
    for (const m of word.morphemes || []) look(m, 'm');
  }
  return hit ? found : new Map();
};
