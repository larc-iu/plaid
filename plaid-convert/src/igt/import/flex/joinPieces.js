// FieldWorks analyses a circumfix as one morph a piece, each linked to the one
// entry ("ge-" and "-t" around "sag"). Plaid keeps one morpheme in pieces
// (ui/domain/pieces.js), so a word's morphs are joined where they are
// certainly one circumfix: every one linked to the same circumfix entry, and
// exactly as many of them as the entry's form has pieces. Any other count
// stays as the separate morphemes FieldWorks has. A .flextext has no lexicon,
// only each morph's citation form, so there the same citation form with "..."
// in it stands for the entry.

import { readAffixMarkers } from '../../domain/affixMarkers.js';
import { piecesOfFlexForm } from '../../domain/flexPieces.js';
import { PIECE_SEPARATOR, gapsOfDisplay } from '../../../ui/domain/pieces.js';
import { pickEn } from './fwdataParser.js';

const pieceCount = (form) => piecesOfFlexForm(form)?.length ?? null;

/**
 * The circumfix entries of a lexicon as `(morph) => {key, count} | null`: which
 * one a morph is a piece of, and how many pieces it has.
 */
export function circumfixesOf(lexicon, baselineWs) {
  const countIn = (forms) => pieceCount(forms?.[baselineWs] ?? pickEn(forms));
  const entries = new Map();
  const owners = new Map();
  for (const entry of lexicon) {
    for (const sense of entry.senses ?? []) owners.set(sense.guid, entry.guid);
    if (entry.morphType !== 'circumfix') continue;
    const count = countIn(entry.forms) ?? countIn(entry.citationForm);
    if (count) entries.set(entry.guid, { key: entry.guid, count });
  }
  return (morph) => {
    if (morph.citation) {
      const { form, homograph } = morph.citation;
      const count = pieceCount(form);
      return count && { key: `${form}\n${homograph}`, count };
    }
    return entries.get(owners.get(morph.senseGuid) ?? morph.entryGuid) ?? null;
  };
}

// What the first piece says, and from the others only what it does not.
const filled = (morphs, field) => {
  const all = Object.assign({}, ...morphs.map((m) => m[field]).reverse());
  return Object.keys(all).length ? all : null;
};

// Whether a piece says something the joined morph does not: another sense, or
// another gloss or category in a language both have one in.
const saysOther = (morph, joined) =>
  (morph.senseGuid && morph.senseGuid !== joined.senseGuid) ||
  ['gloss', 'pos'].some((field) =>
    Object.entries(morph[field] ?? {}).some(([ws, text]) => text && text !== joined[field][ws]),
  );

/**
 * A word's morphs with each circumfix in it one morph, `pieceGaps` its gaps.
 * Pieces that differ in sense, gloss or category keep the first one's, and
 * `onDropped` is called for each circumfix that lost another's.
 */
export function joinCircumfixes(morphs, circumfixOf, baselineWs, onDropped = () => {}) {
  const formOf = (m) =>
    readAffixMarkers(m.morphType, m.forms?.[baselineWs] ?? pickEn(m.forms)).form;
  const groups = new Map();
  for (const m of morphs) {
    const of = circumfixOf(m);
    if (!of) continue;
    const group = groups.get(of.key) ?? { ...of, morphs: [] };
    group.morphs.push(m);
    groups.set(of.key, group);
  }
  const groupOf = new Map();
  for (const group of groups.values()) {
    const forms = group.morphs.map(formOf);
    // A form with a "_" of its own could not be told from two pieces.
    if (forms.length !== group.count || forms.some((f) => !f || f.includes(PIECE_SEPARATOR)))
      continue;
    const [first] = group.morphs;
    const joined = {
      ...first,
      forms: { [baselineWs ?? '']: forms.join(PIECE_SEPARATOR) },
      gloss: filled(group.morphs, 'gloss'),
      pos: filled(group.morphs, 'pos'),
      morphType: 'circumfix',
      senseGuid: group.morphs.find((m) => m.senseGuid)?.senseGuid ?? null,
    };
    if (group.morphs.some((m) => saysOther(m, joined))) onDropped();
    for (const m of group.morphs) groupOf.set(m, joined);
  }
  if (!groupOf.size) return morphs;
  return gapsOfDisplay(morphs.map((m) => groupOf.get(m) ?? m)).map(({ key, gaps }) =>
    gaps.length ? { ...key, pieceGaps: gaps } : key,
  );
}
