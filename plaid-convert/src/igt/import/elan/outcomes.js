// The one list of an ELAN, TextGrid or subtitle import: for every
// annotation of every file, one outcome, where its value goes or why it is
// not imported. Documents are written from it (writeDocuments.js) and every
// count is a sum over it (counts.js). Nothing else decides. Pure.
//
// An outcome is plain data, built once:
//   { file, tier, name, speaker, ann, value,
//     to:   'sentence' | 'word' | 'morpheme' | 'sentenceField' | 'wordField'
//           | 'morphemeField' | 'document' | null,
//     unit: for a sentence its own id, for a word, morpheme or field value
//           the id of the sentence, word or morpheme it is placed in, for
//           a document field or a value not imported null,
//     why:  a reason (REASONS) where `to` is null, else null,
//     text: sentences only, 'line' (its own value) or 'words' (made of its
//           words, its own value kept as a field),
//     ownTimes: words and morphemes only, whether it had times of its own,
//           which are not kept }

import { BECOMES as B, KIND, fieldOf, tierName } from './settings.js';
import { linkParents, placeAmong, timesOf } from './place.js';
import { stereotypeOf } from './readEaf.js';
import { SPACES, formsOf, placesExactly } from './sentenceText.js';
import { readMorphForm } from './buildDocuments.js';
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
]);

/** The reasons that lose a value. `notChosen` waits, the rest lose nothing. */
export const LOST = new Set(['leftOut', 'noUnit', 'over', 'otherSpeaker', 'tooLong']);

/**
 * The longest string core stores in metadata, in UTF-16 units (a JS
 * string's length): plaid.sql.metadata max-metadata-string-length, which
 * Clojure's count measures so. A field value on a sentence, word or
 * morpheme is a span value, which core does not limit.
 */
export const METADATA_LIMIT = 10 * 1024;

/** The level of the unit each destination is placed in. */
export const UNIT_OF = Object.freeze({
  word: 'sentence',
  morpheme: 'word',
  sentenceField: 'sentence',
  wordField: 'word',
  morphemeField: 'morpheme',
});

const isBlank = (a) => !String(a.value ?? '').trim();
const lineOf = (a) =>
  String(a.value ?? '')
    .replace(SPACES, ' ')
    .trim();

/**
 * Words or morphemes of one unit in reading order: by their own start
 * times where all have one, the file's order on a tie, else the file's
 * order.
 */
export const inOrder = (anns) =>
  anns.every((a) => a.beginMs != null)
    ? anns
        .map((a, i) => ({ a, i }))
        .sort((x, y) => x.a.beginMs - y.a.beginMs || x.i - y.i)
        .map((x) => x.a)
    : anns;

/**
 * Every outcome of `files` under `settings` (Map of tier name to
 * `{becomes, field}`), files in order, then tiers and annotations in file
 * order. `options.glossField` is the field Glosses fill.
 */
export const outcomesOf = (files, settings, options = {}) =>
  files.flatMap((file) => outcomesOfFile(file, settings, options));

/** The outcomes of one file, which depend on that file and the settings alone. */
export function outcomesOfFile(file, settings, options = {}) {
  const tiers = file.tiers.map((tier) => ({ tier, ...tierName(tier) }));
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
    const s = settings.get(t.name);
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

  // The units so far, by level, and placing among them: up the links in
  // ELAN to the first unit of the level needed, past anything else (edge
  // ruling 1). Where the links reach none, by its own times (place.js), and
  // with none of its own it is in no unit (ruling after E4). Its own times:
  // an aligned annotation's, or for one of a Symbolic_Association tier
  // those of the annotation it stands for, as ELAN gives it. A part of a
  // Symbolic_Subdivision has none.
  const levelOf = new Map();
  const placer = (level) => {
    const units = [];
    for (const t of tiers) {
      for (const a of t.tier.annotations) {
        if (levelOf.get(a) === level)
          units.push({ ann: a, speaker: t.speaker, ...timesOf(byId, a) });
      }
    }
    return placeAmong(units);
  };
  const own = (a) => a.kind === 'alignable' && a.beginMs != null && a.endMs != null;
  const ownTimesOf = (a) => {
    const seen = new Set();
    for (let x = a; x && !seen.has(x); x = byId.get(x.ref)) {
      seen.add(x);
      if (own(x)) return timesOf(byId, x);
      if (x.kind !== 'ref' || stereotypeOf(file, tierOf.get(x).tier) !== 'Symbolic_Association')
        return null;
    }
    return null;
  };
  const place = (a, level, among) => {
    const seen = new Set([a]);
    for (let p = parentOf.get(a); p && !seen.has(p); p = parentOf.get(p)) {
      seen.add(p);
      if (levelOf.get(p) === level) return { unit: p };
    }
    const times = ownTimesOf(a);
    return times ? among(times, tierOf.get(a).speaker) : { why: 'noUnit' };
  };
  // A value placed on its unit in `into`, or its outcome said.
  const add = (into, key, a) => into.set(key, [...(into.get(key) ?? []), a]);
  const put = (into, a, level, among, ifNot = null) => {
    const r = place(a, level, among);
    if (r.unit) add(into, r.unit, a);
    else decide(a, null, { why: ifNot ?? r.why });
    return r;
  };

  // Sentences, then the words placed among them. A blank sentence with
  // words is made of them, one with none is empty. A sentence's own value
  // is its text where its words are found in it, else it is made of them.
  for (const s of pending.get(B.SENTENCES)) levelOf.set(s, 'sentence');
  const wordsOf = new Map();
  const sentences = placer('sentence');
  for (const w of pending.get(B.WORDS)) put(wordsOf, w, 'sentence', sentences);
  for (const s of pending.get(B.SENTENCES)) {
    const words = inOrder(wordsOf.get(s) ?? []);
    if (!words.length && isBlank(s)) {
      levelOf.delete(s);
      decide(s, null, { why: 'empty' });
      continue;
    }
    const line = !isBlank(s) && (!words.length || placesExactly(lineOf(s), formsOf(words)));
    decide(s, 'sentence', { unit: s.id, text: line ? 'line' : 'words' });
    for (const w of words) {
      decide(w, 'word', { unit: s.id, ownTimes: own(w) });
      levelOf.set(w, 'word');
    }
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

  // Morphemes final: a blank one with a field value on it has no form, one
  // with none is empty, and a word's only morpheme with no field value
  // and the word's own spelling is the word again (our own export writes
  // one for every word nobody segmented).
  for (const [w, list] of morphemesOf) {
    const kept = list.filter((m) => !isBlank(m) || valuesOn.has(m));
    for (const m of list) if (!kept.includes(m)) decide(m, null, { why: 'empty' });
    const raw = kept.length === 1 && !valuesOn.has(kept[0]) ? String(kept[0].value).trim() : null;
    const form = raw == null ? null : readMorphForm(raw);
    const bare =
      raw != null &&
      (sameName(raw, lineOf(w)) || (!form.morphType && sameName(form.form, lineOf(w))));
    for (const m of kept) {
      if (bare) decide(m, null, { why: 'sameAsWord' });
      else decide(m, 'morpheme', { unit: w.id, ownTimes: own(m) });
    }
  }

  // Field values. Those core stores as metadata (a document field, a
  // spelling) are all too long where their joined value is (METADATA_LIMIT).
  for (const [unit, list] of valuesOn) {
    const fields = new Map();
    for (const a of list) {
      const { name } = tierOf.get(a);
      add(fields, fieldOf(settings.get(name), name, options), a);
    }
    for (const values of fields.values()) {
      const length = values.reduce((n, a) => n + String(a.value).trim().length + 1, -1);
      for (const a of values) {
        const { becomes } = settings.get(tierOf.get(a).name);
        const { to } = KIND[becomes];
        const metadata = to === 'document' || becomes === B.SPELLING;
        if (metadata && length > METADATA_LIMIT) decide(a, null, { why: 'tooLong' });
        else decide(a, to, { unit: unit === file ? null : unit.id });
      }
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
