// What each part of In Plaid was made from, and what each annotation of the
// drawing became there: a reading of a file's outcomes (outcomes.js), for the
// two to be marked together where one is pointed at. Pure.
//
// A part is a sentence, word or morpheme, a field's value on one, or a field
// of the document, each by a key.

import { BECOMES } from '@/import/elan/settings';

/** The part of a sentence, word or morpheme, by its annotation's id. */
export const unitPart = (ann) => JSON.stringify(['unit', ann]);
/** The part of the field `name` on the unit of the annotation `ann`. */
export const fieldPart = (ann, name) => JSON.stringify(['field', ann, name]);
/** The part of the document's field `name`. */
export const documentPart = (name) => JSON.stringify(['document', name]);

/**
 * `{partsOf, annsOf}` of one file: the parts each annotation became, by its
 * id, and the annotations each part was made from, by its key. A sentence
 * made of its words was made from them too, and a value on a Morpheme Type
 * tier is part of its morpheme.
 */
export function linksOf(outcomes, settings) {
  const partsOf = new Map();
  const annsOf = new Map();
  const put = (map, key, v) => {
    if (map.has(key)) map.get(key).push(v);
    else map.set(key, [v]);
  };
  const link = (ann, part) => {
    put(partsOf, ann, part);
    put(annsOf, part, ann);
  };
  const ofWords = new Set();
  for (const o of outcomes) if (o.to === 'sentence' && o.text === 'words') ofWords.add(o.ann);
  for (const o of outcomes) {
    if (!o.to) continue;
    if (o.to === 'document') link(o.ann, documentPart(o.field));
    else if (['sentence', 'word', 'morpheme'].includes(o.to)) {
      link(o.ann, unitPart(o.ann));
      if (o.kept) link(o.ann, fieldPart(o.ann, o.kept));
      if (o.to === 'word' && ofWords.has(o.unit)) put(annsOf, unitPart(o.unit), o.ann);
    } else if (settings.get(o.key)?.becomes === BECOMES.MORPH_TYPE) link(o.ann, unitPart(o.unit));
    else link(o.ann, fieldPart(o.unit, o.field));
  }
  return { partsOf, annsOf };
}

/**
 * What is marked while `at` is pointed at, `{ann}` a box of the drawing or
 * `{part}` a part of In Plaid: `{anns, parts}`, each a Set, or null where
 * the one has nothing in the other.
 */
export function litBy({ partsOf, annsOf }, at) {
  const parts = at.part ? [at.part] : partsOf.get(at.ann);
  const anns = at.part ? annsOf.get(at.part) : [at.ann];
  return parts && anns ? { anns: new Set(anns), parts: new Set(parts) } : null;
}

/** The look of a box or a part marked so, the same in both. */
export const LIT = 'rounded-sm bg-foreground/10 ring-1 ring-foreground/60';
