// The settings of an ELAN, TextGrid or subtitle import: one per tier for
// the whole upload, `Map<key, {becomes, field, speaker}>`, the key that says
// which tiers are the same tier (tierKeys), and the speakers' renames under
// RENAMES. A key with no setting is not chosen yet. Pure.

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
 * (readEaf `wholeName`) is on the row of its whole id, with no speaker. A
 * tier of a subtitle voice (readSubtitles `voice`) is on the row "Subtitles@",
 * its speaker the voice exactly as written.
 */
export function tierName(tier) {
  const id = String(tier.id ?? '').normalize('NFC');
  if (tier.voice)
    return { name: `${id.slice(0, id.indexOf('@'))}@`, speaker: tier.voice.normalize('NFC') };
  const named = tier.wholeName ? null : speakerOfName(id);
  if (named) return { name: `${named.base}@`, speaker: named.speaker };
  return { name: id, speaker: String(tier.participant ?? '').normalize('NFC') };
}

/**
 * Whether a tier of `setting` has a speaker that means something: its
 * values are sentences, or are placed in a sentence, word or morpheme,
 * where a speaker's value goes to that speaker's units (place.js) and a
 * sentence stores its speaker. A document field, a tier left out and a
 * tier unassigned have none.
 */
export const carriesSpeaker = (setting) => {
  const kind = KIND[setting?.becomes];
  return !!kind && kind.to !== 'document';
};

/**
 * The key of the speakers' renames in the settings, beside the tiers' keys:
 * `{[speaker]: name}`, a speaker as the files name it (fileSpeakersOf) to
 * the name it is imported under. A Symbol, so no tier's key is ever it.
 */
export const RENAMES = Symbol('renames');

/** The renames of `settings` (RENAMES), `{}` for none. */
export const renamesOf = (settings) => settings.get(RENAMES) ?? {};

const clean = (name) => (typeof name === 'string' ? name.normalize('NFC').trim() : '');

/**
 * The speaker the files give each tier of `file` (tierName), Map from the
 * tier as read to its speaker ('' for none). Only these are renamed
 * (RENAMES). A tier of none may be given one (`speaker` of its setting).
 */
export const fileSpeakersOf = (file) =>
  new Map(file.tiers.map((tier) => [tier, tierName(tier).speaker]));

/**
 * The speaker of each tier of `file` that has one only by the rule for
 * Sentences tiers of no speaker, Map from the tier as read to its row name:
 * where two or more tiers of the file set to Sentences have no speaker of
 * the files', each one is its own name's, unless it is given a speaker.
 */
export function bareSpeakersOf(file, settings) {
  const tiers = file.tiers.filter(
    (tier) => !tierName(tier).speaker && settings.get(tierKey(file, tier))?.becomes === B.SENTENCES,
  );
  return new Map(tiers.length > 1 ? tiers.map((tier) => [tier, tierName(tier).name]) : []);
}

/**
 * The speaker of each tier of `file` under `settings`, Map from the tier as
 * read to its speaker ('' for none), by one fixed rule: the files' speaker
 * (fileSpeakersOf), else the speaker given to the tier's key (`speaker` of
 * its setting), else its name by the rule for Sentences tiers of no speaker
 * (bareSpeakersOf), then renamed where RENAMES renames it. So a rename holds
 * on every tier of that speaker in every file, two speakers renamed to one
 * name are one speaker, and a tier given a speaker of the files (by its
 * files' name, speakerNamed) is that speaker, renamed with it.
 */
export function speakersOf(file, settings) {
  const renames = renamesOf(settings);
  const bare = bareSpeakersOf(file, settings);
  const out = new Map();
  for (const tier of file.tiers) {
    const given =
      tierName(tier).speaker ||
      clean(settings.get(tierKey(file, tier))?.speaker) ||
      bare.get(tier) ||
      '';
    out.set(tier, given && Object.hasOwn(renames, given) ? renames[given] : given);
  }
  return out;
}

/**
 * Every speaker the files of `files` name (fileSpeakersOf), to the name it
 * is imported under: `{[speaker]: name}`.
 */
export function speakerNames(files, settings) {
  const renames = renamesOf(settings);
  const out = {};
  for (const file of files)
    for (const speaker of fileSpeakersOf(file).values())
      if (speaker) out[speaker] = Object.hasOwn(renames, speaker) ? renames[speaker] : speaker;
  return out;
}

/**
 * What a name typed for a tier with no speaker of the files' stores, by one
 * fixed rule: the speaker of the files that is imported under that name at
 * that moment, by its files' name (the one of that files' name where two
 * are, else the first), so the tier follows that speaker's later renames.
 * Any other name is stored as typed: the files' name of a speaker, which is
 * that speaker, or a new speaker of that name. Blank for none. `names` is
 * speakerNames' (or speakerChoices').
 */
export function speakerNamed(names, typed) {
  const name = clean(typed);
  const under = Object.keys(names).filter((from) => names[from] === name);
  return under.includes(name) ? name : (under[0] ?? name);
}

/**
 * `settings` with the speaker `from` (a speaker the files name) renamed
 * `to`. A blank `to`, or `from` itself, takes the rename away, so the files'
 * own name holds again.
 */
export function withRename(settings, from, to) {
  const renames = { ...renamesOf(settings) };
  const name = clean(to);
  if (!name || name === from) delete renames[from];
  else renames[from] = name;
  const out = new Map(settings);
  if (Object.keys(renames).length) out.set(RENAMES, renames);
  else out.delete(RENAMES);
  return out;
}

/**
 * A rename typed on a tier of the files' speaker `from`, as the screen makes
 * it: every speaker imported under the same name as `from` (two or more
 * where a rename merged them) renamed `to` (withRename), so a merged
 * speaker is renamed whole, and a blank `to` puts each back to its own
 * name, which undoes the merge. A tier given that name as a new speaker
 * (not the files' name of a speaker) is given `to` with them, where `to` is
 * not blank. Gives `{settings, speakers, keys}`, the speakers renamed and
 * the keys whose speaker changed.
 */
export function withNameOf(files, settings, from, to) {
  const names = speakerNames(files, settings);
  const shown = Object.hasOwn(names, from) ? names[from] : from;
  const speakers = [...new Set([from, ...Object.keys(names).filter((s) => names[s] === shown)])];
  const out = speakers.reduce((m, s) => withRename(m, s, to), settings);
  const name = clean(to);
  const keys = [];
  if (name && !Object.hasOwn(names, shown)) {
    for (const [key, s] of out) {
      if (typeof key !== 'string' || clean(s?.speaker) !== shown) continue;
      out.set(key, { ...s, speaker: name });
      keys.push(key);
    }
  }
  return { settings: out, speakers, keys };
}

/**
 * A setting with `speaker` given to its tiers that have no speaker of the
 * files', blank for none. The name stored is speakerNamed's.
 */
export const withSpeaker = (setting, speaker) => {
  const { speaker: _, ...rest } = setting ?? {};
  return clean(speaker) ? { ...rest, speaker: clean(speaker) } : rest;
};

/**
 * The command line's name for the speaker given to the tier `key` whose
 * row name is `name`: `note in tx@ > note (Symbolic_Association)`.
 */
export const speakerItemKey = (key, name) => `${name} in ${key}`;

/**
 * The speakers of `files` under `settings` for the command line and the
 * assistant, on the tiers not assigned yet or whose setting gives a speaker
 * a meaning (carriesSpeaker): `names`, each speaker the files name to the
 * name it is imported under, and `bare`, each key with a tier of no speaker
 * of the files' to the name of the speaker given to it ('' for none).
 */
export function speakerChoices(files, settings) {
  const all = speakerNames(files, settings);
  const names = {};
  const bare = {};
  for (const file of files) {
    for (const tier of file.tiers) {
      const key = tierKey(file, tier);
      const s = settings.get(key);
      if (s && !carriesSpeaker(s)) continue;
      const from = tierName(tier).speaker;
      if (from) names[from] = all[from];
      else {
        const given = clean(s?.speaker);
        bare[key] = Object.hasOwn(all, given) ? all[given] : given;
      }
    }
  }
  return { names, bare };
}

const KEYS = new WeakMap();

/**
 * The key of each tier of `file`, Map from the tier as read: the one rule
 * of what the same tier is (owner, 2026-12-20). Two tiers are the same
 * tier, with one setting for the whole upload, where they have the same
 * row name (tierName), the same link type to their parent (the ELAN
 * stereotype, none for a top tier, a TextGrid or subtitle tier) and the
 * same row names of their ancestors up to the root. The key is written as
 * those row names, root first, joined by " > ", then the link type as the
 * file writes it in brackets: `tx@ > ft@ (Symbolic_Association)`. A top
 * tier's key is its row name. In a row name a "\" is written "\\" and a
 * ">" with a space or the name's start or end on each side is written
 * "\>", so a name never reads as a path (H12, H-SETTINGS-6). A
 * PARENT_REF that names no tier of the file makes a top tier.
 * Parsed files never change, so each file's keys are worked out once.
 */
export function tierKeys(file) {
  const had = KEYS.get(file);
  if (had) return had;
  const keys = new Map();
  for (const [tier, { path, type }] of tierPaths(file)) {
    const names = path
      .map((name) => name.replace(/\\/g, '\\\\').replace(/(^| )>(?= |$)/g, '$1\\>'))
      .join(' > ');
    keys.set(tier, type ? `${names} (${type})` : names);
  }
  KEYS.set(file, keys);
  return keys;
}

// Each tier's row names from the root to itself, and its link type to its
// parent (null for a top tier), the parts of its key.
function tierPaths(file) {
  const byId = new Map();
  for (const t of file.tiers) if (!byId.has(t.id)) byId.set(t.id, t);
  const parentOf = (t) => (t.parentRef ? (byId.get(t.parentRef) ?? null) : null);
  const out = new Map();
  for (const tier of file.tiers) {
    const path = [];
    const seen = new Set();
    for (let x = tier; x && !seen.has(x); x = parentOf(x)) {
      seen.add(x);
      path.unshift(tierName(x).name);
    }
    out.set(tier, { path, type: parentOf(tier) ? stereotypeOf(file, tier) : null });
  }
  return out;
}

/** The key of one tier of `file` (tierKeys). */
export const tierKey = (file, tier) => tierKeys(file).get(tier);

/** A row's name as a field's: the row "base@" fills the field "base". */
export const baseOf = (name) => (name.endsWith('@') && name.length > 1 ? name.slice(0, -1) : name);

/** The name of the field a setting fills, in the shape the documents store it. */
export function fieldOf(setting, name, options = {}) {
  if (setting.becomes === B.GLOSSES) return options.glossField || 'Gloss'; // i18n-ignore: a stored field name
  const field = setting.field || baseOf(name);
  if (setting.becomes === B.ENTRY && Object.hasOwn(options.entryTies ?? {}, field))
    return options.entryTies[field];
  return setting.becomes === B.SPELLING ? orthographyKey(field) : field;
}

const filled = (a) => String(a.value ?? '').trim() !== '';

/**
 * The settings with the presets filled in for every name `chosen` has no
 * setting for. Presets, and nothing more: a name with no value in any file
 * is left out, a name all of whose tiers hang under tiers left out is left
 * out (unless leaveOutRest left them out), a subtitle cue tier is the sentences, and a name all of whose tiers
 * are Symbolic_Association under names of one level (a unit of it or a
 * field on it) is a field on that level, named after the tier, or after the
 * field our own export's record says the tier is, except a name with a
 * tier under a tier on Morphemes, which stays unassigned.
 */
/**
 * The field the tiers of `key` fill unless a person names one, from their
 * row name, never their key: the name our own export recorded for its
 * tiers (ELAN_FIELD_NAMES_PROPERTY) in a file that has them, else the row
 * name less a final "@".
 */
export function defaultField(files, key) {
  let name = null;
  for (const file of files) {
    const tier = file.tiers.find((t) => tierKey(file, t) === key);
    if (!tier) continue;
    name ??= tierName(tier).name;
    const field = readElanFieldNames(file.properties?.[ELAN_FIELD_NAMES_PROPERTY]).get(
      baseOf(name),
    );
    if (field) return field;
  }
  return baseOf(name ?? key);
}

export function withPresets(files, chosen = new Map()) {
  const tiers = files.flatMap((file) => {
    const byId = new Map();
    for (const t of file.tiers) if (!byId.has(t.id)) byId.set(t.id, t);
    const above = ancestry(file);
    return file.tiers.map((tier) => {
      const parent = tier.parentRef ? byId.get(tier.parentRef) : null;
      return {
        name: tierKey(file, tier),
        file,
        tier,
        above: above.get(tierKey(file, tier)).flat(),
        parent: parent ? tierKey(file, parent) : null,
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
      // A parent left out by a pattern's foot button (leaveOutRest) is not
      // followed: the button changes the tiers of its own pattern only.
      if (
        list.every(
          (t) =>
            t.parent != null && out.get(t.parent)?.becomes === B.OUT && !out.get(t.parent).rest,
        )
      ) {
        out.set(name, { becomes: B.OUT });
        changed = true;
        continue;
      }
      // A tier under a tier on Morphemes is never assigned by a preset: a
      // person or the assistant assigns it (the owner, 2026-12-21).
      if (list.some((t) => t.above.some((k) => out.get(k)?.becomes === B.MORPHEMES))) continue;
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

/**
 * Every tier of `files` with no setting in `settings` set to Leave out, by
 * key, marked `rest`, which no preset of a tier under it follows
 * (withPresets).
 */
export function leaveOutRest(files, settings) {
  const out = new Map(settings);
  for (const file of files) {
    for (const key of tierKeys(file).values())
      if (!out.has(key)) out.set(key, { becomes: B.OUT, rest: true });
  }
  return out;
}

/** How many examples of a tier tierSummary keeps. */
const EXAMPLES = 4;

/**
 * What each tier (tierKeys) holds across `files`, in the order the keys
 * first come: `{key, name, above, parent, stereotype, files, annotations,
 * filled, speakers, examples}`, `name` its row name, `above` the row names
 * of the tiers above it, root first, `parent` the nearest of them,
 * `parentKey` that tier's key in the first file and `stereotype` its link
 * type (null for a top tier),
 * `files` the names of the files that have it, `filled` its values with
 * text, `speakers` its speakers by the file's own rule, `examples` its
 * first distinct values with text.
 */
export function tierSummary(files) {
  const keys = new Map();
  for (const file of files) {
    const paths = tierPaths(file);
    for (const tier of file.tiers) {
      const key = tierKey(file, tier);
      const { name, speaker } = tierName(tier);
      if (!keys.has(key)) {
        const { path, type } = paths.get(tier);
        const above = path.slice(0, -1);
        const parentTier = tier.parentRef ? file.tiers.find((t) => t.id === tier.parentRef) : null;
        keys.set(key, {
          key,
          name,
          above,
          parent: above.length ? above[above.length - 1] : null,
          parentKey: parentTier ? tierKey(file, parentTier) : null,
          stereotype: type,
          files: [],
          annotations: 0,
          filled: 0,
          speakers: [],
          examples: [],
        });
      }
      const n = keys.get(key);
      if (!n.files.includes(file.fileName)) n.files.push(file.fileName);
      n.annotations += tier.annotations.length;
      for (const a of tier.annotations) {
        const value = String(a.value ?? '').trim();
        if (!value) continue;
        n.filled += 1;
        if (n.examples.length < EXAMPLES && !n.examples.includes(value)) n.examples.push(value);
      }
      if (speaker && !n.speakers.includes(speaker)) n.speakers.push(speaker);
    }
  }
  return [...keys.values()];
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
 * The settings that fill one fixed field of a morpheme: at most one tier
 * under each tier on Morphemes may have each, since two tiers would be
 * joined into the one field of the same morphemes (the owner, 2026-12-21).
 */
export const ONCE = Object.freeze([B.GLOSSES, B.MORPH_TYPE]);

// Each tier's key and the keys of the tiers above it in ELAN, nearest
// first, as `Map<key, chains>`, a key's distinct chains of its tiers.
function ancestry(file) {
  const keys = tierKeys(file);
  const byId = new Map();
  for (const t of file.tiers) if (!byId.has(t.id)) byId.set(t.id, t);
  const out = new Map();
  for (const tier of file.tiers) {
    const chain = [];
    const seen = new Set([tier]);
    for (let p = byId.get(tier.parentRef); p && !seen.has(p); p = byId.get(p.parentRef)) {
      seen.add(p);
      chain.push(keys.get(p));
    }
    const key = keys.get(tier);
    const list = out.get(key) ?? [];
    if (!list.some((c) => c.join('\u0000') === chain.join('\u0000'))) list.push(chain);
    out.set(key, list);
  }
  return out;
}

/**
 * The keys of each pattern of `files` (structuresOf), each a Map from a key
 * to the keys above its tiers in ELAN, nearest first (one chain for each
 * distinct chain its tiers have). A pattern's files have the same keys, so
 * its first file says it for all.
 */
export const keyGroups = (files) => structuresOf(files).map((st) => ancestry(st.files[0]));

// The tiers on Morphemes the tiers of `key` lie under in `group`: for each,
// the nearest above it in ELAN, null for one under none.
const morphemesOver = (group, key, settings) =>
  new Set(
    (group.get(key) ?? [[]]).map(
      (chain) => chain.find((k) => settings.get(k)?.becomes === B.MORPHEMES) ?? null,
    ),
  );

/**
 * Whether two tiers of one pattern may not both have one setting of ONCE,
 * by one fixed rule: where both lie under one tier on Morphemes, `{under}`
 * that tier, and where either lies under none, so that its values are
 * placed by their times and may reach any morpheme, `{loose}` that one
 * (`a` first). Else null: their values reach different morphemes.
 */
function clash(group, a, b, settings) {
  const over = morphemesOver(group, a, settings);
  const other = morphemesOver(group, b, settings);
  if (over.has(null)) return { under: null, loose: a };
  if (other.has(null)) return { under: null, loose: b };
  const under = [...over].find((k) => other.has(k));
  return under ? { under, loose: null } : null;
}

/**
 * Which settings of ONCE are closed to which tier: a setting is closed to a
 * tier while another tier of one of its patterns has it and the two clash
 * (clash). A tier in two patterns is closed by either. The tiers of several
 * speakers that are one tier are one key, never in conflict with
 * themselves. Gives `Map<key, Map<becomes, {other, under, loose}>>`, `other`
 * the first such tier in its pattern's order, `under` and `loose` clash's,
 * a key with nothing closed absent.
 *
 * @param groups  the keys of each pattern (keyGroups)
 * @param settings  the settings in effect, by key
 */
export function closedChoices(groups, settings) {
  const out = new Map();
  for (const group of groups) {
    const keys = [...group.keys()];
    for (const becomes of ONCE) {
      const holders = keys.filter((k) => settings.get(k)?.becomes === becomes);
      for (const key of keys) {
        if (out.get(key)?.has(becomes)) continue;
        for (const other of holders) {
          const why = other !== key && clash(group, key, other, settings);
          if (!why) continue;
          if (!out.has(key)) out.set(key, new Map());
          out.get(key).set(becomes, { other, ...why });
          break;
        }
      }
    }
  }
  return out;
}

/**
 * The one check that refuses an import: two or more tiers of one pattern
 * with one setting of ONCE that clash (clash). Gives `[{group, becomes,
 * keys, under, loose}]`, `group` the pattern's index in `groups`. Where a
 * tier with it lies under no tier on Morphemes, one entry with every tier
 * of the pattern that has it, `under` null and `loose` those under none.
 * Else one entry for each tier on Morphemes with two or more of them under
 * it, `under` that tier and `loose` empty. `keys` in the pattern's order.
 * Empty where nothing is refused.
 */
export const twiceOnce = (groups, settings) =>
  groups.flatMap((group, i) =>
    ONCE.flatMap((becomes) => {
      const keys = [...group.keys()].filter((k) => settings.get(k)?.becomes === becomes);
      if (keys.length < 2) return [];
      const over = new Map(keys.map((k) => [k, morphemesOver(group, k, settings)]));
      const loose = keys.filter((k) => over.get(k).has(null));
      if (loose.length) return [{ group: i, becomes, keys, under: null, loose }];
      const unders = [...new Set(keys.flatMap((k) => [...over.get(k)]))];
      return unders
        .map((under) => ({
          group: i,
          becomes,
          keys: keys.filter((k) => over.get(k).has(under)),
          under,
          loose: [],
        }))
        .filter((x) => x.keys.length > 1);
    }),
  );

/**
 * The tiers on Sentences that lie under others on Sentences in ELAN, at any
 * depth, by the structure alone: `[{key, over}]`, `key` the lower tier's key
 * and `over` the keys of those over it, the nearest first, each once across
 * the files, in the order the files give them. A tier with one of its own
 * under it is in that one's `over` and has no entry of its own. Each sentence
 * of the lowest tier repeats one of each tier over it, so it is imported
 * once for each. Tiers on Sentences side by side give none.
 */
export function sentencesUnderSentences(files, settings) {
  const on = (k) => settings.get(k)?.becomes === B.SENTENCES;
  const out = new Map();
  for (const file of files) {
    const lines = [...ancestry(file)]
      .filter(([key]) => on(key))
      .flatMap(([key, chains]) => chains.map((chain) => [key, ...chain.filter(on)]))
      .filter((line) => line.length > 1);
    const has = new Set(
      lines.flatMap((line) => line.slice(1).map((_, i) => idOfLine(line, i + 1))),
    );
    for (const line of lines) {
      const id = idOfLine(line);
      if (!has.has(id)) out.set(id, { key: line[0], over: line.slice(1) });
    }
  }
  return [...out.values()];
}
const idOfLine = (line, from = 0) => JSON.stringify(line.slice(from));

/**
 * The patterns (structuresOf) none of whose tiers is assigned to Sentences,
 * and the tiers their words lie under, by one fixed rule: `under` holds,
 * each once in the file's order, the parent tier of each tier of the
 * pattern assigned to Words, as linked in ELAN, a parent on Words passed
 * for its own. A Words tier that is a top tier adds none, so `under` is
 * empty where nothing is on Words or each Words tier is a top tier, and a
 * tier that a pattern with a tier on Sentences also has is not named. A
 * speaker's tiers are one key, so tx@Ana and
 * tx@Ben give one tier. Gives `[{group, files, keys, under}]`, `group` the
 * pattern's index, `files` its files' names, `keys` its tiers' keys, in the
 * file's order. A pattern's files have the same keys, so its first file
 * says it for all.
 */
export function patternsWithoutSentences(files, settings) {
  // The tiers of the patterns that have a tier on Sentences: one of them on
  // Sentences would add sentences there too, so none is named.
  const withSentences = new Set();
  const found = structuresOf(files).flatMap((st, group) => {
    const file = st.files[0];
    const keys = tierKeys(file);
    const all = [...new Set(keys.values())];
    if (all.some((key) => settings.get(key)?.becomes === B.SENTENCES)) {
      for (const key of all) withSentences.add(key);
      return [];
    }
    const byId = new Map();
    for (const t of file.tiers) if (!byId.has(t.id)) byId.set(t.id, t);
    const under = [];
    for (const tier of file.tiers) {
      if (settings.get(keys.get(tier))?.becomes !== B.WORDS) continue;
      // A parent on Words is passed for its own parent (LOW-4).
      let parent = tier.parentRef ? byId.get(tier.parentRef) : null;
      const seen = new Set([tier]);
      while (parent && !seen.has(parent) && settings.get(keys.get(parent))?.becomes === B.WORDS) {
        seen.add(parent);
        parent = parent.parentRef ? byId.get(parent.parentRef) : null;
      }
      const key = parent && !seen.has(parent) ? keys.get(parent) : null;
      if (key && !under.includes(key)) under.push(key);
    }
    return [{ group, files: st.files.map((f) => f.fileName), keys: all, under }];
  });
  return found.map((p) => ({ ...p, under: p.under.filter((key) => !withSentences.has(key)) }));
}

/**
 * The files grouped by their tier structure, for display only: a file's
 * structure is the set of its tiers' keys (tierKeys), by that one fixed
 * rule. Gives `[{key, files}]`, the structure of the most files first, a
 * tie in the order of each one's first file.
 */
export function structuresOf(files) {
  const groups = new Map();
  for (const file of files) {
    const key = JSON.stringify([...new Set(tierKeys(file).values())].sort());
    if (!groups.has(key)) groups.set(key, { key, files: [] });
    groups.get(key).files.push(file);
  }
  return [...groups.values()].sort((a, b) => b.files.length - a.files.length);
}
