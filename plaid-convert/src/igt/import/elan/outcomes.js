// The one list of an ELAN, TextGrid or subtitle import: for every
// annotation of every file, one outcome, where its value goes or why it is
// not imported. Documents are written from it (writeDocuments.js) and every
// count is a sum over it (counts.js). Nothing else decides. Pure.
//
// An outcome is plain data, built once:
//   { file, tier, key, name, speaker, ann, value,
//     to:   'sentence' | 'word' | 'morpheme' | 'sentenceField' | 'wordField'
//           | 'morphemeField' | 'document' | null,
//     unit: for a sentence its own id, for a word, morpheme or field value
//           the id of the sentence, word or morpheme it is placed in, for
//           a document field or a value not imported null,
//     why:  a reason (REASONS) where `to` is null, else null,
//     blank: `noUnit` only, where the unit it is linked under in ELAN is
//           blank, `{level, tier}` of that unit (or of the blank unit that
//           one is linked under), for the screen to name,
//     parentOff: `noUnit` only, with no `blank`, where it is linked under
//           a tier left out or unassigned (or its unit is), `{tier, why}`,
//           the nearest such tier's id and `leftOut` or `notChosen`,
//     text: sentences only, 'line' (its own value) or 'words' (made of its
//           words),
//     kept: sentences only, the field its own value is kept in where it is
//           made of its words, else null, and `lineTooLong` set where that
//           value is longer than a field holds and is not kept,
//     ownTimes: words and morphemes only, whether it had times of its own,
//           which are not kept,
//     order: words and morphemes only, its place among those of its unit,
//           from 0,
//     field, joined: field values only, the field it fills and how many
//           values of that unit fill it, joined into one }
// `key` is the tier's key (settings.js tierKeys), which its setting is
// found by, `name` its row name.

import { BECOMES as B, KIND, fieldOf, speakersOf, tierKey, tierName } from './settings.js';
import { AMBIGUOUS, linkParents, placeAmong, timesOf } from './place.js';
import { METADATA_STRING_LENGTH } from '../coreLimits.js';
import { SPACES, formsOf, placesExactly } from './sentenceText.js';
import { INTERNAL_PROPERTIES } from './buildDocuments.js';
import { FLEX_MORPH_TYPES } from '../../domain/affixMarkers.js';
import { sameName } from '../../../ui/lib/nameKey.js';

/** Why a value is not imported, a closed list. */
export const REASONS = Object.freeze([
  'notChosen',
  'leftOut',
  'empty',
  'noUnit',
  'over',
  'otherSpeaker',
  'tooLong',
  'sameAsWord',
  'notAType',
]);

/** The reasons that lose a value. `notChosen` waits, the rest lose nothing. */
export const LOST = new Set(['leftOut', 'noUnit', 'over', 'otherSpeaker', 'tooLong', 'notAType']);

/** The level of the unit each destination is placed in. */
export const UNIT_OF = Object.freeze({
  word: 'sentence',
  morpheme: 'word',
  sentenceField: 'sentence',
  wordField: 'word',
  morphemeField: 'morpheme',
});

// The setting whose annotations are the units of each level.
const UNIT_SETTING = Object.freeze({
  sentence: B.SENTENCES,
  word: B.WORDS,
  morpheme: B.MORPHEMES,
});

const isBlank = (a) => !String(a.value ?? '').trim();
const lineOf = (a) =>
  String(a.value ?? '')
    .replace(SPACES, ' ')
    .trim();

// Words or morphemes of one unit in reading order: by the start of their
// own times (`timesOfAnn`, exact as placement reads them), the file's order
// on a tie, else, where any has none, the file's order. Inherited times
// are not read here: a word that inherits its sentence's start would come
// before every timed word of the sentence.
const inOrder = (anns, timesOfAnn) => {
  const at = anns.map(timesOfAnn);
  if (!at.every(Boolean)) return anns;
  return anns
    .map((a, i) => ({ a, i }))
    .sort((x, y) => at[x.i].begin - at[y.i].begin || x.i - y.i)
    .map((x) => x.a);
};

/**
 * Every outcome of `files` under `settings` (Map of tier key to
 * `{becomes, field}`), files in order, then tiers and annotations in file
 * order. `options.glossField` is the field Glosses fill.
 */
export const outcomesOf = (files, settings, options = {}) =>
  files.flatMap((file) => outcomesOfFile(file, settings, options));

/** The outcomes of one file, which depend on that file and the settings alone. */
export function outcomesOfFile(file, settings, options = {}) {
  // Each tier's speaker: the file's rule, or the one set for it (speakersOf).
  const speakers = speakersOf(file, settings);
  const tiers = file.tiers.map((tier) => ({
    tier,
    key: tierKey(file, tier),
    name: tierName(tier).name,
    speaker: speakers.get(tier),
  }));
  const byId = new Map();
  const tierOf = new Map();
  for (const t of tiers) {
    for (const a of t.tier.annotations) {
      if (!byId.has(a.id)) byId.set(a.id, a);
      tierOf.set(a, t);
    }
  }
  const parentOf = linkParents(file, byId);
  const decided = new Map();
  const decide = (a, to, rest = {}) => {
    if (decided.has(a)) throw new Error(`${file.fileName}: ${a.id} has two outcomes`);
    const t = tierOf.get(a);
    decided.set(a, {
      file: file.fileName,
      tier: t.tier.id,
      key: t.key,
      name: t.name,
      speaker: t.speaker,
      ann: a.id,
      value: a.value,
      to,
      unit: null,
      why: null,
      ...rest,
    });
  };

  // Every annotation by its tier's setting: not chosen, left out and blank
  // values are decided at once, the rest wait for their step.
  const pending = new Map(Object.keys(KIND).map((k) => [k, []]));
  for (const t of tiers) {
    const s = settings.get(t.key);
    for (const a of t.tier.annotations) {
      const blank = isBlank(a);
      if (!s || (s.becomes !== B.OUT && !KIND[s.becomes]))
        decide(a, null, { why: blank ? 'empty' : 'notChosen' });
      else if (s.becomes === B.OUT) decide(a, null, { why: blank ? 'empty' : 'leftOut' });
      else if (blank && s.becomes !== B.SENTENCES && s.becomes !== B.MORPHEMES)
        decide(a, null, { why: 'empty' });
      else pending.get(s.becomes).push(a);
    }
  }

  // The units so far, by level, and placing among them (the ruling on
  // links and inherited times). Up the links in ELAN: the first annotation
  // of a tier set to the level needed decides, its unit, or where it is
  // not one (blank, or itself not placed) no unit. Where the links never
  // meet such a tier, by times (place.js): its own, else those of its
  // nearest linked ancestor with times, as ELAN reads a symbolic
  // annotation. With none, in no unit.
  const levelOf = new Map();
  const placer = (level) => {
    const units = [];
    for (const t of tiers) {
      for (const a of t.tier.annotations) {
        if (levelOf.get(a) === level)
          units.push({ ann: a, speaker: t.speaker, ...linkedTimesOf(a) });
      }
    }
    return placeAmong(units);
  };
  const own = (a) => a.kind === 'alignable' && a.beginMs != null && a.endMs != null;
  const ownTimesOf = (a) => (own(a) ? timesOf(byId, a) : null);
  const linkedTimesOf = (a) => {
    const seen = new Set();
    for (let x = a; x && !seen.has(x); x = parentOf.get(x)) {
      seen.add(x);
      if (own(x)) return timesOf(byId, x);
    }
    return null;
  };
  const place = (a, level, among) => {
    const seen = new Set([a]);
    // The nearest tier it is linked under that is left out or unassigned.
    let off = null;
    for (let p = parentOf.get(a); p && !seen.has(p); p = parentOf.get(p)) {
      if (p === AMBIGUOUS) return { why: 'over' };
      seen.add(p);
      const s = settings.get(tierOf.get(p).key);
      if (s?.becomes === UNIT_SETTING[level]) {
        if (levelOf.get(p) === level) return { unit: p };
        // The blank unit it is linked under, for the screen to name: that
        // one, or the one that one is linked under. Else the tier left out
        // or unassigned that one is linked under.
        const o = decided.get(p);
        const blank = o?.why === 'empty' ? { level, tier: o.tier } : o?.blank;
        if (blank) return { why: 'noUnit', blank };
        return { why: 'noUnit', ...(o?.parentOff ? { parentOff: o.parentOff } : {}) };
      }
      if (!off && (!s || (s.becomes !== B.OUT && !KIND[s.becomes])))
        off = { tier: tierOf.get(p).tier.id, why: 'notChosen' };
      else if (!off && s.becomes === B.OUT) off = { tier: tierOf.get(p).tier.id, why: 'leftOut' };
    }
    const times = linkedTimesOf(a);
    const r = times ? among(times, tierOf.get(a).speaker) : { why: 'noUnit' };
    return r.why === 'noUnit' && off ? { ...r, parentOff: off } : r;
  };
  // A value not placed: why, and the blank unit or the tier left out or
  // unassigned it is linked under, if any.
  const notPlaced = (r) =>
    r.blank
      ? { why: r.why, blank: r.blank }
      : r.parentOff
        ? { why: r.why, parentOff: r.parentOff }
        : { why: r.why };
  // A value placed on its unit in `into`, or its outcome said.
  const add = (into, key, a) => {
    if (into.has(key)) into.get(key).push(a);
    else into.set(key, [a]);
  };
  const put = (into, a, level, among, ifNot = null) => {
    const r = place(a, level, among);
    if (r.unit) add(into, r.unit, a);
    else decide(a, null, ifNot ? { why: ifNot } : notPlaced(r));
    return r;
  };

  // Sentences, then the words placed among them. A blank sentence with
  // words is made of them, one with none is empty, and the words are placed
  // again without those, so a speaker whose only sentences are empty has
  // none here (rule P, M4). A sentence's own value is its text where its
  // words are found in it, else it is made of them.
  for (const s of pending.get(B.SENTENCES)) levelOf.set(s, 'sentence');
  const placeWords = () => {
    const sentences = placer('sentence');
    const into = new Map();
    const not = new Map();
    for (const w of pending.get(B.WORDS)) {
      const r = place(w, 'sentence', sentences);
      if (r.unit) add(into, r.unit, w);
      else not.set(w, r);
    }
    return { into, not };
  };
  let placed = placeWords();
  const empty = pending.get(B.SENTENCES).filter((s) => isBlank(s) && !placed.into.has(s));
  for (const s of empty) {
    levelOf.delete(s);
    decide(s, null, { why: 'empty' });
  }
  if (empty.length) placed = placeWords();
  for (const [w, r] of placed.not) decide(w, null, notPlaced(r));
  const wordsOf = placed.into;
  const keptOn = new Map();
  for (const s of pending.get(B.SENTENCES)) {
    if (!levelOf.has(s)) continue;
    const words = inOrder(wordsOf.get(s) ?? [], ownTimesOf);
    if (!words.length && isBlank(s)) {
      levelOf.delete(s);
      decide(s, null, { why: 'empty' });
      continue;
    }
    const line = !isBlank(s) && (!words.length || placesExactly(lineOf(s), formsOf(words)));
    const { key, name } = tierOf.get(s);
    const keep = !line && !isBlank(s) ? fieldOf(settings.get(key), name, options) : null;
    const length = String(s.value).trim().length;
    const long = !!keep && length > METADATA_STRING_LENGTH;
    if (keep && !long) keptOn.set(s, { field: keep, length });
    decide(s, 'sentence', {
      unit: s.id,
      text: line ? 'line' : 'words',
      kept: long ? null : keep,
      ...(long ? { lineTooLong: true } : {}),
    });
    words.forEach((w, order) => {
      decide(w, 'word', { unit: s.id, ownTimes: own(w), order });
      levelOf.set(w, 'word');
    });
  }

  // Morphemes among the words, then every field value among the units.
  const morphemesOf = new Map();
  const words = placer('word');
  for (const m of pending.get(B.MORPHEMES)) {
    if (put(morphemesOf, m, 'word', words, isBlank(m) ? 'empty' : null).unit)
      levelOf.set(m, 'morpheme');
  }
  // On a unit, or the file for a document field.
  const valuesOn = new Map();
  const among = { sentence: placer('sentence'), word: words, morpheme: placer('morpheme') };
  for (const [becomes, list] of pending) {
    const { to, needs } = KIND[becomes];
    if (to === 'document') for (const a of list) add(valuesOn, file, a);
    else if (to.endsWith('Field')) for (const a of list) put(valuesOn, a, needs, among[needs]);
  }

  // Field values, each kept or not by what is stored on its unit. Morpheme
  // Type values fill the morpheme's type, apart from its fields: kept where
  // they name one of the types (FLEX_MORPH_TYPES, any case), the values of
  // one morpheme joined, else not a type. A field is too long where its
  // value as stored is longer than core keeps (coreLimits.js, UTF-16
  // units): its values trimmed and joined, after a sentence's own line kept
  // in it, or a header property of the same name the document keeps (H3).
  // Decided before the morphemes, since only a value kept keeps a blank
  // morpheme.
  const property = (field) => {
    const value = Object.hasOwn(file.properties ?? {}, field) ? file.properties[field] : '';
    const kept =
      options.keepProperties !== false &&
      field !== 'documentName' &&
      !INTERNAL_PROPERTIES.has(field) &&
      value &&
      value.length <= METADATA_STRING_LENGTH;
    return kept ? value.length + 1 : 0;
  };
  const verdict = new Map();
  for (const [unit, list] of valuesOn) {
    const fields = new Map();
    for (const a of list) {
      const { key, name } = tierOf.get(a);
      const s = settings.get(key);
      const type = s.becomes === B.MORPH_TYPE;
      const field = fieldOf(s, name, options);
      const group = type ? 'type' : `field\u0000${field}`;
      if (!fields.has(group)) fields.set(group, { type, field, values: [] });
      fields.get(group).values.push(a);
    }
    for (const { type, field, values } of fields.values()) {
      const stored = values.map((a) => String(a.value).trim()).join(' ');
      const before =
        unit === file
          ? property(field)
          : keptOn.get(unit)?.field === field
            ? keptOn.get(unit).length + 1
            : 0;
      const why = type
        ? !FLEX_MORPH_TYPES.includes(stored.toLowerCase()) && 'notAType'
        : before + stored.length > METADATA_STRING_LENGTH && 'tooLong';
      for (const a of values) verdict.set(a, why ? { why } : { field, joined: values.length });
    }
  }
  const keeps = (m) => (valuesOn.get(m) ?? []).some((a) => !verdict.get(a).why);

  // Morphemes final: a blank one with a field value kept on it has no form,
  // one with none is empty, and a word's only morpheme with no field value
  // kept and the word's own spelling is the word again (our own export
  // writes one for every word nobody segmented).
  for (const [w, list] of morphemesOf) {
    const kept = inOrder(
      list.filter((m) => !isBlank(m) || keeps(m)),
      ownTimesOf,
    );
    for (const m of list) if (!kept.includes(m)) decide(m, null, { why: 'empty' });
    const raw = kept.length === 1 && !keeps(kept[0]) ? String(kept[0].value).trim() : null;
    const bare = raw != null && sameName(raw, lineOf(w));
    kept.forEach((m, order) => {
      if (bare) decide(m, null, { why: 'sameAsWord' });
      else decide(m, 'morpheme', { unit: w.id, ownTimes: own(m), order });
    });
  }

  // The field values as decided above: a value kept is on a unit kept, as a
  // morpheme with one is kept.
  for (const [unit, list] of valuesOn) {
    for (const a of list) {
      const { why, field, joined } = verdict.get(a);
      const { to } = KIND[settings.get(tierOf.get(a).key).becomes];
      if (why) decide(a, null, { why });
      else decide(a, to, { unit: unit === file ? null : unit.id, field, joined });
    }
  }

  // The invariant: each annotation one outcome, each unit named one of the
  // level its value needs.
  const out = tiers.flatMap((t) => t.tier.annotations.map((a) => decided.get(a)));
  const units = new Map();
  for (const o of out) {
    if (!o) throw new Error(`${file.fileName}: an annotation has no outcome`);
    if (['sentence', 'word', 'morpheme'].includes(o.to)) {
      if (units.has(o.ann)) throw new Error(`${file.fileName}: two units are ${o.ann}`);
      units.set(o.ann, o);
    }
  }
  if (decided.size !== out.length) throw new Error(`${file.fileName}: an outcome of no annotation`);
  for (const o of out) {
    if (UNIT_OF[o.to] && units.get(o.unit)?.to !== UNIT_OF[o.to])
      throw new Error(`${file.fileName}: ${o.ann} is on ${o.unit}, no ${UNIT_OF[o.to]}`);
  }
  return out;
}
