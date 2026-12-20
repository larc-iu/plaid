// The settings of an ELAN, TextGrid or subtitle import: one per tier name
// for the whole upload, `Map<name, {becomes, field}>`. A name with no
// setting is not chosen yet. Pure.

import { speakerOfName, stereotypeOf } from './readEaf.js';
import { ELAN_FIELD_NAMES_PROPERTY, readElanFieldNames } from '../../domain/elanFieldNames.js';
import { orthographyKey } from '../../domain/igtConfig.js';

/** What a tier name can become. Plain ids, never text for a person. */
export const BECOMES = Object.freeze({
  SENTENCES: 'sentences',
  WORDS: 'words',
  MORPHEMES: 'morphemes',
  GLOSSES: 'glosses',
  ENTRY: 'entry',
  ON_MORPHEME: 'onMorpheme',
  ON_WORD: 'onWord',
  ON_SENTENCE: 'onSentence',
  SPELLING: 'spelling',
  MORPH_TYPE: 'morphType',
  ON_DOCUMENT: 'onDocument',
  OUT: 'out',
});
const B = BECOMES;

/**
 * For each setting but Leave out: what its values become (`to`, an outcome's
 * destination) and the level of the unit each value must be placed in
 * (`needs`), null where it is placed in none.
 */
export const KIND = Object.freeze({
  [B.SENTENCES]: { to: 'sentence', needs: null },
  [B.WORDS]: { to: 'word', needs: 'sentence' },
  [B.MORPHEMES]: { to: 'morpheme', needs: 'word' },
  [B.ON_SENTENCE]: { to: 'sentenceField', needs: 'sentence' },
  [B.ON_WORD]: { to: 'wordField', needs: 'word' },
  [B.SPELLING]: { to: 'wordField', needs: 'word' },
  [B.GLOSSES]: { to: 'morphemeField', needs: 'morpheme' },
  [B.ENTRY]: { to: 'morphemeField', needs: 'morpheme' },
  [B.ON_MORPHEME]: { to: 'morphemeField', needs: 'morpheme' },
  [B.MORPH_TYPE]: { to: 'morphemeField', needs: 'morpheme' },
  [B.ON_DOCUMENT]: { to: 'document', needs: null },
});

/**
 * A tier's row and speaker, by one fixed rule. A tier id holding an "@"
 * (split at the last one, both parts non-empty) is on the row "base@", its
 * speaker the part after the "@". Any other id is on the row of its whole
 * id, its speaker the PARTICIPANT the file declares, if any. The PARTICIPANT
 * never changes the row. A tier our own export's record names whole
 * (readEaf `wholeName`) is on the row of its whole id, with no speaker.
 */
export function tierName(tier) {
  const id = String(tier.id ?? '').normalize('NFC');
  const named = tier.wholeName ? null : speakerOfName(id);
  if (named) return { name: `${named.base}@`, speaker: named.speaker };
  return { name: id, speaker: String(tier.participant ?? '').normalize('NFC') };
}

/** A row's name as a field's: the row "base@" fills the field "base". */
export const baseOf = (name) => (name.endsWith('@') && name.length > 1 ? name.slice(0, -1) : name);

/** The name of the field a setting fills, in the shape the documents store it. */
export function fieldOf(setting, name, options = {}) {
  if (setting.becomes === B.GLOSSES) return options.glossField || 'Gloss'; // i18n-ignore: a stored field name
  const field = setting.field || baseOf(name);
  return setting.becomes === B.SPELLING ? orthographyKey(field) : field;
}

const filled = (a) => String(a.value ?? '').trim() !== '';

/**
 * The settings with the presets filled in for every name `chosen` has no
 * setting for. Presets, and nothing more: a name with no value in any file
 * is left out, a name all of whose tiers hang under tiers left out is left
 * out, a subtitle cue tier is the sentences, and a name all of whose tiers
 * are Symbolic_Association under names of one level (a unit of it or a
 * field on it) is a field on that level, named after the tier, or after the
 * field our own export's record says the tier is.
 */
/**
 * The field a row fills unless a person names one: the name our own export
 * recorded for its tiers (ELAN_FIELD_NAMES_PROPERTY) in a file that has
 * them, else the row's name less a final "@".
 */
export function defaultField(files, name) {
  for (const file of files) {
    if (!file.tiers.some((t) => tierName(t).name === name)) continue;
    const field = readElanFieldNames(file.properties?.[ELAN_FIELD_NAMES_PROPERTY]).get(
      baseOf(name),
    );
    if (field) return field;
  }
  return baseOf(name);
}

export function withPresets(files, chosen = new Map()) {
  const tiers = files.flatMap((file) => {
    const byId = new Map(file.tiers.map((t) => [t.id, t]));
    return file.tiers.map((tier) => {
      const parent = tier.parentRef ? byId.get(tier.parentRef) : null;
      const { name } = tierName(tier);
      return {
        name,
        file,
        tier,
        parent: parent ? tierName(parent).name : null,
        association: !!parent && stereotypeOf(file, tier) === 'Symbolic_Association',
      };
    });
  });
  const names = new Map();
  for (const t of tiers) names.set(t.name, [...(names.get(t.name) ?? []), t]);
  // A chosen field with no name of its own fills the row's default field.
  const out = new Map(
    [...chosen].map(([name, s]) => [
      name,
      NAMED.has(s.becomes) && !s.field ? { ...s, field: defaultField(files, name) } : s,
    ]),
  );
  for (const [name, list] of names) {
    if (out.has(name)) continue;
    if (!list.some((t) => t.tier.annotations.some(filled))) out.set(name, { becomes: B.OUT });
    else if (list.every((t) => t.file.subtitles)) out.set(name, { becomes: B.SENTENCES });
  }
  // Presets that follow a parent's setting, until nothing changes.
  const levelOf = (name) => {
    const s = out.get(name);
    if (!s || !KIND[s.becomes]) return null;
    const { to, needs } = KIND[s.becomes];
    return ['sentence', 'word', 'morpheme'].includes(to) ? to : needs;
  };
  const FIELD_ON = { sentence: B.ON_SENTENCE, word: B.ON_WORD, morpheme: B.ON_MORPHEME };
  for (let changed = true; changed; ) {
    changed = false;
    for (const [name, list] of names) {
      if (out.has(name)) continue;
      if (list.every((t) => t.parent != null && out.get(t.parent)?.becomes === B.OUT)) {
        out.set(name, { becomes: B.OUT });
        changed = true;
        continue;
      }
      const levels = new Set(list.map((t) => (t.association ? levelOf(t.parent) : null)));
      const [level] = levels;
      if (levels.size === 1 && level) {
        out.set(name, {
          becomes: FIELD_ON[level],
          field: defaultField(files, name),
        });
        changed = true;
      }
    }
  }
  return out;
}

/** Every name of `files` with no setting in `settings` set to Leave out. */
export function leaveOutRest(files, settings) {
  const out = new Map(settings);
  for (const file of files) {
    for (const tier of file.tiers) {
      const { name } = tierName(tier);
      if (!out.has(name)) out.set(name, { becomes: B.OUT });
    }
  }
  return out;
}

/** How many examples of a tier name tierSummary keeps. */
const EXAMPLES = 4;

/**
 * What each tier name holds across `files`, in the order the names first
 * come: `{name, files, annotations, filled, speakers, kinds, examples}`,
 * `files` the names of the files that have it, `filled` its values with
 * text, `speakers` its speakers, `kinds` each kind of tier it is
 * (`{stereotype, parent, files}`, the parent tier's name and how many files
 * have that kind), `examples` its first distinct values with text.
 */
export function tierSummary(files) {
  const names = new Map();
  for (const file of files) {
    const byId = new Map(file.tiers.map((t) => [t.id, t]));
    for (const tier of file.tiers) {
      const { name, speaker } = tierName(tier);
      if (!names.has(name))
        names.set(name, {
          name,
          files: [],
          annotations: 0,
          filled: 0,
          speakers: [],
          kinds: [],
          examples: [],
        });
      const n = names.get(name);
      if (!n.files.includes(file.fileName)) n.files.push(file.fileName);
      n.annotations += tier.annotations.length;
      for (const a of tier.annotations) {
        const value = String(a.value ?? '').trim();
        if (!value) continue;
        n.filled += 1;
        if (n.examples.length < EXAMPLES && !n.examples.includes(value)) n.examples.push(value);
      }
      if (speaker && !n.speakers.includes(speaker)) n.speakers.push(speaker);
      const parentTier = tier.parentRef ? byId.get(tier.parentRef) : null;
      const kind = {
        stereotype: parentTier ? stereotypeOf(file, tier) : null,
        parent: parentTier ? tierName(parentTier).name : null,
      };
      const same = n.kinds.find(
        (k) => k.stereotype === kind.stereotype && k.parent === kind.parent,
      );
      if (same) same.files += 1;
      else n.kinds.push({ ...kind, files: 1 });
    }
  }
  return [...names.values()];
}

/**
 * The settings that name a field, the field box beside them: every field
 * setting but Glosses, which fill the project's gloss field.
 */
export const NAMED = new Set([
  B.ON_SENTENCE,
  B.ON_WORD,
  B.ON_MORPHEME,
  B.ENTRY,
  B.SPELLING,
  B.ON_DOCUMENT,
]);

/**
 * The files grouped by their tier structure, for display only: a file's
 * structure is the set of its (tier name, parent tier name) pairs, by that
 * one fixed rule. Gives `[{key, files}]`, the structure of the most files
 * first, a tie in the order of each one's first file.
 */
export function structuresOf(files) {
  const groups = new Map();
  for (const file of files) {
    const byId = new Map(file.tiers.map((t) => [t.id, t]));
    const pairs = new Set(
      file.tiers.map((tier) => {
        const parent = tier.parentRef ? byId.get(tier.parentRef) : null;
        return JSON.stringify([tierName(tier).name, parent ? tierName(parent).name : null]);
      }),
    );
    const key = [...pairs].sort().join('\n');
    if (!groups.has(key)) groups.set(key, { key, files: [] });
    groups.get(key).files.push(file);
  }
  return [...groups.values()].sort((a, b) => b.files.length - a.files.length);
}
