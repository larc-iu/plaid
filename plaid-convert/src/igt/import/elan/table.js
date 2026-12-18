// The ELAN import as one table: a row for each tier of the batch (the rows of
// compareSchemas, one for a tier across files and speakers), each with what
// it becomes. The importer's fixed rules fill every row (the session's
// suggested roles and field names), and a person or an assistant changes a
// row through `setRow`, the one way in. Plaid IGT's import screen holds one of
// these, and an assistant's answer goes through the same function, so the
// two cannot disagree about what a setting does.
//
//   let t = startTable({ fields })
//   t = addFiles(t, parsed)
//   t = setRow(t, key, { becomes: BECOMES.GLOSSES })
//   const s = tableSession(t)             // what sessionBuild builds
//
// What a row may become depends only on where its tier sits: a top tier is
// the sentences or left out, a tier dividing the sentences the words, one
// dividing the words the morphemes, and a tier under the sentences, words or
// morphemes a value on each of them (under the morphemes also the glosses, or
// a value kept once per vocabulary entry). A tier under nothing imported can
// only be left out. So a row's choices follow from the rows above it, and a
// setting that no longer fits is kept and counts again once it fits.
//
// A setting is filed under the row's key, so it holds for that tier in every
// file of the batch. Nothing is guessed: the glosses and the values kept once
// per entry are never a row's default.

import { adoptBatch, emptySession, removeFile } from './session.js';
import {
  isSegmentNumberTier,
  likeliestMorphemes,
  likeliestWords,
  nodeLabel,
  onTimesOf,
  ROLES,
  tierIdsIn,
} from './schema.js';
import { message } from '../../../messages.js';
import { nameKey } from '../../../ui/lib/nameKey.js';

/** What a row can become. Plain ids, never text for a person. */
export const BECOMES = Object.freeze({
  SENTENCES: 'sentences',
  WORDS: 'words',
  MORPHEMES: 'morphemes',
  GLOSSES: 'glosses',
  ENTRY: 'entry',
  ON_MORPHEME: 'onMorpheme',
  ON_WORD: 'onWord',
  ON_SENTENCE: 'onSentence',
  TIMES: 'times',
  SPELLING: 'spelling',
  MORPH_TYPE: 'morphType',
  OUT: 'out',
});

const B = BECOMES;

/** The settings that take a name: a field's, or a spelling's. */
export const NAMED = new Set([B.ENTRY, B.ON_MORPHEME, B.ON_WORD, B.ON_SENTENCE, B.SPELLING]);

/** The level of the field a setting fills, null for none. */
export const SCOPE_OF = Object.freeze({
  [B.GLOSSES]: 'Morpheme',
  [B.ENTRY]: 'Morpheme',
  [B.ON_MORPHEME]: 'Morpheme',
  [B.ON_WORD]: 'Word',
  [B.ON_SENTENCE]: 'Sentence',
});

const ROLE_OF = {
  [B.SENTENCES]: ROLES.UTTERANCE,
  [B.WORDS]: ROLES.WORD,
  [B.MORPHEMES]: ROLES.MORPHEME,
  [B.GLOSSES]: ROLES.MORPH_FIELD,
  [B.ENTRY]: ROLES.MORPH_FIELD,
  [B.ON_MORPHEME]: ROLES.MORPH_FIELD,
  [B.ON_WORD]: ROLES.WORD_FIELD,
  [B.ON_SENTENCE]: ROLES.SENTENCE_FIELD,
  [B.TIMES]: ROLES.ALIGNMENT,
  [B.SPELLING]: ROLES.ORTHOGRAPHY,
  [B.MORPH_TYPE]: ROLES.MORPH_TYPE,
  [B.OUT]: ROLES.OFF,
};

const BECOMES_OF_ROLE = {
  [ROLES.UTTERANCE]: B.SENTENCES,
  [ROLES.WORD]: B.WORDS,
  [ROLES.MORPHEME]: B.MORPHEMES,
  [ROLES.MORPH_FIELD]: B.ON_MORPHEME,
  [ROLES.WORD_FIELD]: B.ON_WORD,
  [ROLES.SENTENCE_FIELD]: B.ON_SENTENCE,
  [ROLES.ALIGNMENT]: B.TIMES,
  [ROLES.ORTHOGRAPHY]: B.SPELLING,
  [ROLES.MORPH_TYPE]: B.MORPH_TYPE,
  [ROLES.OFF]: B.OUT,
};

/** Why a row is left out, where a fixed rule says so. */
export const LEFT_OUT = Object.freeze({
  EMPTY: 'empty',
  NUMBERS: 'numbers',
  NOT_UNDER: 'notUnder',
  SEVERAL: 'several',
  NOT_SENTENCES: 'notSentences',
  ABOVE: 'above',
  NO_PARENT: 'noParent',
});

/** Who set a row: an assistant, or a person (whose rows an assistant changes only when answering their reply). */
export const BY = Object.freeze({ PERSON: 'person', ASSISTANT: 'assistant' });

/**
 * A table with no files.
 *
 * @param options.fields  the project's fields by level, `{Sentence: [name],
 *   Word: [name], Morpheme: [name]}`, the names a field's box suggests.
 * @param options.entryFields  the names of the entry fields of the
 *   vocabulary the import fills (entryFieldNames), which a row kept once per
 *   vocabulary entry may take.
 * @param options.glossField  the project's morpheme field tied to the
 *   entries' gloss, the field a tier set to Glosses fills, or null.
 * @param options.schema  adoptBatch's options (skipEmptyTiers, namesFor).
 */
export const startTable = (options = {}) => ({
  session: emptySession(),
  set: {},
  by: {},
  options,
});

/**
 * Add parsed files to the batch. A file of a name the batch has is read
 * again from the new copy. The settings stand for the rows still there.
 */
export function addFiles(t, chosen) {
  const parsed = apartByName(chosen);
  const names = new Set(parsed.map((f) => f.fileName));
  const kept = (t.session.files ?? []).filter((f) => !names.has(f.fileName));
  const files = [...kept, ...parsed];
  return { ...t, session: adoptBatch(t.session, files, schemaOf(t, files)) };
}

// Files of one choice with the same name (from two folders) told apart:
// the second is "name (2).eaf", the third "name (3).eaf". A file chosen
// again later takes the place of the one of its name (addFiles).
function apartByName(files) {
  const taken = new Set(files.map((f) => f.fileName));
  const seen = new Set();
  return files.map((f) => {
    if (!seen.has(f.fileName)) {
      seen.add(f.fileName);
      return f;
    }
    const dot = f.fileName.lastIndexOf('.');
    const [stem, ext] =
      dot > 0 ? [f.fileName.slice(0, dot), f.fileName.slice(dot)] : [f.fileName, ''];
    let k = 2;
    while (taken.has(`${stem} (${k})${ext}`)) k += 1;
    const fileName = `${stem} (${k})${ext}`;
    taken.add(fileName);
    seen.add(fileName);
    return { ...f, fileName };
  });
}

/** Drop one file from the batch. */
export const dropFile = (t, fileName) => {
  const files = (t.session.files ?? []).filter((f) => f.fileName !== fileName);
  return { ...t, session: removeFile(t.session, fileName, schemaOf(t, files)) };
};

// The table's schema options: each speaker's sentences (suggestRoles'
// everySpeaker), read once for each options object so the caches below hold.
// With `priorTiers`, what an earlier import set each file's tiers to.
const tableSchemas = new WeakMap();
const NO_SCHEMA = {};
const NO_PRIOR = () => null;
// The project's fields ride along, for a file's tiers alone to check an
// earlier import's field names against them as the table does.
const tableSchema = (schema = NO_SCHEMA, priorTiers = NO_PRIOR, options = {}) => {
  if (!tableSchemas.has(schema)) tableSchemas.set(schema, new WeakMap());
  const byPrior = tableSchemas.get(schema);
  if (!byPrior.has(priorTiers)) {
    const { fields, entryFields } = options;
    byPrior.set(priorTiers, { ...schema, everySpeaker: true, priorTiers, fields, entryFields });
  }
  return byPrior.get(priorTiers);
};

// What each tier of a file becomes with the file alone, by tier id, read
// once for each parsed file and schema options.
const aloneCache = new WeakMap();
function aloneDefaults(file, schema) {
  let bySchema = aloneCache.get(file);
  if (!bySchema) aloneCache.set(file, (bySchema = new Map()));
  if (!bySchema.has(schema)) {
    const t = {
      ...startTable({
        schema,
        priorTiers: schema.priorTiers,
        fields: schema.fields,
        entryFields: schema.entryFields,
      }),
      session: adoptBatch(emptySession(), [file], schema),
    };
    const out = new Map();
    for (const r of rowsOf(t)) {
      // What it becomes, and its name where that takes one.
      const name = NAMED.has(r.preset) ? (r.name ?? '') : '';
      const alone = name ? `${r.preset}\u0000${name}` : r.preset;
      for (const ref of r.row.refs ?? []) out.set(ref.slice(ref.indexOf('\u0000') + 1), alone);
    }
    bySchema.set(schema, out);
  }
  return bySchema.get(schema);
}

// The schema options a batch of `files` is read with: each tier's default
// alone, so that a file's tiers are set in the batch as they are alone
// (compareSchemas' `defaults`). One file is its own default.
function schemaOf(t, files) {
  const schema = tableSchema(t.options.schema, t.options.priorTiers, t.options);
  if (files.length < 2) return schema;
  const byName = new Map(files.map((f) => [f.fileName, f]));
  return {
    ...schema,
    defaults: (fileName, tierId) => aloneDefaults(byName.get(fileName), schema).get(tierId),
  };
}

const isSubdivisionLike = (row) => !!row.stereotype && row.stereotype !== 'Symbolic_Association';

// The row a row hangs from for its level: its parent, or up a chain of
// one-to-one tiers the first that is not one, never past a top tier nor past
// a row that is the sentences, words or morphemes (schema.js's anchorOf, on
// the rows as they are set).
function anchorOf(byKey, row, becomes) {
  let cur = row.parentKey ? byKey.get(row.parentKey) : null;
  let guard = 0;
  while (
    cur &&
    cur.parentKey &&
    cur.stereotype === 'Symbolic_Association' &&
    ![B.SENTENCES, B.WORDS, B.MORPHEMES].includes(becomes[cur.key]) &&
    guard++ < 50
  ) {
    cur = byKey.get(cur.parentKey) ?? null;
  }
  return cur ?? null;
}

// What a row may become where it sits, and why it may only be left out.
// `onSentences` says a top row is on the very times of the sentences.
// `above` says the row is above a row that is the sentences, and `aboveOn`
// that it is a top row on that row's very times: a value on each sentence.
// A tier with times of its own or dividing its parent's time may be the
// sentences, whatever its parent is set to.
function placeOf(byKey, row, becomes, suggested, { onSentences, above, aboveOn, underAboveOn }) {
  // A file with no annotations at all keeps its top tier as the sentences:
  // it is a file without sentences, said so, alone and in a batch alike.
  if (!row.annotationCount && !row.parentKey && suggested === ROLES.UTTERANCE) {
    return { choices: [B.SENTENCES, B.OUT], why: null };
  }
  if (!row.annotationCount) return { choices: [B.OUT], why: LEFT_OUT.EMPTY };
  if (row.orphan) return { choices: [B.OUT], why: LEFT_OUT.NO_PARENT };
  if (above) {
    return aboveOn
      ? { choices: [B.ON_SENTENCE, B.OUT], why: null }
      : { choices: [B.OUT], why: LEFT_OUT.ABOVE };
  }
  // A one-to-one tier of a top tier above the sentences on their times (a
  // comment on an id) is a value on each sentence too, read through it.
  if (underAboveOn && !row.sameTimes) return { choices: [B.ON_SENTENCE, B.OUT], why: null };
  const place = placeUnder(byKey, row, becomes, suggested, onSentences);
  // A top tier hung on another's very times may be the sentences in its
  // place (an IPA line beside the orthography), whatever its parent is set
  // to, and the parent is then a value on each.
  if (row.sameTimes && !place.choices.includes(B.SENTENCES)) {
    return {
      choices: [...place.choices.filter((c) => c !== B.OUT), B.SENTENCES, B.OUT],
      why: null,
    };
  }
  if (!row.parentKey || !row.alignable || !row.stereotype || place.choices.includes(B.SENTENCES)) {
    return place;
  }
  return { choices: [...place.choices.filter((c) => c !== B.OUT), B.SENTENCES, B.OUT], why: null };
}

function placeUnder(byKey, row, becomes, suggested, onSentences) {
  if (!row.parentKey && onSentences) {
    return { choices: [B.ON_SENTENCE, B.SENTENCES, B.OUT], why: null };
  }
  if (!row.parentKey) return { choices: [B.SENTENCES, B.OUT], why: null };
  if (isSegmentNumberTier(row)) return { choices: [B.OUT], why: LEFT_OUT.NUMBERS };
  const parent = becomes[row.parentKey];
  const above = byKey.get(row.parentKey);
  const anchor = anchorOf(byKey, row, becomes);
  const level = anchor ? becomes[anchor.key] : null;
  // The rarer settings, only where the fixed rules gave them and the place
  // makes them certain.
  const rare =
    suggested === ROLES.ALIGNMENT && parent === B.SENTENCES
      ? [B.TIMES]
      : suggested === ROLES.MORPH_TYPE && parent === B.MORPHEMES
        ? [B.MORPH_TYPE]
        : suggested === ROLES.ORTHOGRAPHY && level === B.WORDS
          ? [B.SPELLING]
          : [];
  // The words may also divide a one-to-one tier of the sentences (a text
  // under a tier of ids), read through it (buildDocuments.js wordsOn).
  const viaOne =
    above?.stereotype === 'Symbolic_Association' &&
    above.parentKey &&
    becomes[above.parentKey] === B.SENTENCES;
  if (isSubdivisionLike(row) && (parent === B.SENTENCES || viaOne)) {
    return { choices: [B.WORDS, B.ON_SENTENCE, ...rare, B.OUT], why: null };
  }
  if (isSubdivisionLike(row) && parent === B.WORDS) {
    return { choices: [B.MORPHEMES, B.ON_WORD, ...rare, B.OUT], why: null };
  }
  if (level === B.SENTENCES) return { choices: [B.ON_SENTENCE, ...rare, B.OUT], why: null };
  if (level === B.WORDS) return { choices: [B.ON_WORD, ...rare, B.OUT], why: null };
  if (level === B.MORPHEMES) {
    return { choices: [B.GLOSSES, B.ENTRY, B.ON_MORPHEME, ...rare, B.OUT], why: null };
  }
  return { choices: [B.OUT], why: LEFT_OUT.NOT_UNDER };
}

// What the fixed rules make a row where it sits: its suggested role where
// the place offers it, a value on each unit there where the rules took the
// tier for a value of another level, else left out. Left out by the rules
// under the same sentences, words or morphemes, it stays left out: under a
// row the rules took for something else they had no level to put it at, and
// it is a value on each unit there. The words and morphemes are picked apart
// (rowsOf).
function defaultOf(choices, suggested, sameAnchor) {
  const wanted = BECOMES_OF_ROLE[suggested] ?? B.OUT;
  if (wanted === B.OUT && sameAnchor) return B.OUT;
  if (wanted !== B.OUT && choices.includes(wanted)) return wanted;
  return choices.find((c) => SCOPE_OF[c] && c !== B.GLOSSES && c !== B.ENTRY) ?? B.OUT;
}

const rowsCache = new WeakMap();

/**
 * Every row of the table in tree order, parents first: `{key, row, label,
 * depth, parentKey, choices, becomes, name, scope, by, why, preset}`.
 * `becomes` is the row's setting where its place offers it, else the fixed
 * rules' (`preset`). `name` is the field's or spelling's name for a setting
 * that takes one, and for the glosses the field they fill. `by` says who set
 * the row (BY), null for the fixed rules. `why` says why a left-out row is
 * left out (LEFT_OUT), null where nothing fixed says.
 */
export function rowsOf(t) {
  const cached = rowsCache.get(t);
  if (cached) return cached;
  const s = t.session;
  const nodes = s.comparison?.nodes ?? [];
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const becomes = {};
  // The words of each sentence row and the morphemes of each word row, as
  // the fixed rules pick them among the tiers dividing it: likeliestWords,
  // and the suggested morphemes, else likeliestMorphemes where the
  // suggestion did not take that row for the words.
  const picks = new Map();
  const dividing = (key) =>
    nodes.filter((n) => n.parentKey === key && n.annotationCount > 0 && isSubdivisionLike(n));
  const pickOf = (kind, key) => {
    const at = `${kind}\u0000${key}`;
    if (!picks.has(at)) {
      const under = dividing(key);
      picks.set(
        at,
        kind === B.WORDS
          ? (likeliestWords(under)?.key ?? null)
          : (under.find((n) => s.roles[n.key] === ROLES.MORPHEME)?.key ??
              (s.roles[key] === ROLES.WORD
                ? null
                : (likeliestMorphemes(under, nodes)?.key ?? null))),
      );
    }
    return picks.get(at);
  };
  // The words of a one-to-one tier of the sentences (a text under a tier
  // of ids) are a choice, never the default: they were not before it was
  // offered, and a file that imported well imports the same.
  const besideWords = (row, spine) => spine === B.WORDS && becomes[row.parentKey] !== B.SENTENCES;
  // The top rows that are the sentences, decided first, so that a top row
  // on their very times is a value on each sentence whatever the order of
  // the tiers.
  // So are the rows above a row that is the sentences, which can only be a
  // value on each sentence (a top row on its very times) or left out.
  const tops = nodes.filter((n) => !n.parentKey && n.annotationCount > 0);
  // What an earlier import set the row's tiers to, `[becomes, name]`, where
  // every tier of it has one and they agree (startTable's priorTiers).
  const priorOf = (row) => {
    const get = t.options.priorTiers;
    if (!get) return null;
    const seen = (row.refs ?? []).map((ref) => {
      const at = ref.indexOf('\u0000');
      return get(ref.slice(0, at))?.[ref.slice(at + 1)] ?? null;
    });
    if (!seen.length || !seen.every((x) => Array.isArray(x) && typeof x[0] === 'string')) {
      return null;
    }
    const first = JSON.stringify(seen[0]);
    if (!seen.every((x) => JSON.stringify(x) === first)) return null;
    // A field the project no longer has (renamed since) is not filled by
    // that name: the row starts from the fixed rules. Glosses take the
    // vocabulary's field, never the recorded name.
    const [as, field] = seen[0];
    const known =
      as === B.GLOSSES || !NAMED.has(as) || !field
        ? null
        : as === B.ENTRY
          ? t.options.entryFields
          : t.options.fields?.[SCOPE_OF[as]];
    if (known && !known.includes(field)) return null;
    return seen[0];
  };
  const aloneAsOf = (n) => n.alone?.split('\u0000')[0];
  const isSentences = (n) =>
    t.set[n.key]
      ? t.set[n.key].becomes === B.SENTENCES
      : priorOf(n)
        ? priorOf(n)[0] === B.SENTENCES
        : aloneAsOf(n)
          ? aloneAsOf(n) === B.SENTENCES
          : s.roles[n.key] === ROLES.UTTERANCE;
  const files = s.files ?? [];
  const above = new Map();
  for (const n of nodes.filter((x) => x.parentKey && x.annotationCount > 0 && isSentences(x))) {
    let up = byKey.get(n.parentKey);
    for (let guard = 0; up && guard < 50; guard += 1) {
      const on = !up.parentKey && onTimesOf(files, up, n);
      above.set(up.key, (above.get(up.key) ?? true) && on);
      up = up.parentKey ? byKey.get(up.parentKey) : null;
    }
  }
  const sentenceTops = tops.filter((n) => isSentences(n) && !above.has(n.key));
  const onSentences = new Set(
    tops
      .filter((n) => sentenceTops.some((x) => x !== n && onTimesOf(files, n, x)))
      .map((n) => n.key),
  );
  const out = nodes.map((row) => {
    const suggested = s.roles[row.key] ?? ROLES.OFF;
    const on = onSentences.has(row.key);
    const underAboveOn =
      row.stereotype === 'Symbolic_Association' &&
      !!row.parentKey &&
      above.get(row.parentKey) === true &&
      becomes[row.parentKey] === B.ON_SENTENCE;
    const placed = placeOf(byKey, row, becomes, suggested, {
      onSentences: on,
      above: above.has(row.key),
      aboveOn: above.get(row.key) === true,
      underAboveOn,
    });
    let { choices } = placed;
    const { why } = placed;
    const spine = [B.WORDS, B.MORPHEMES].find((c) => choices.includes(c));
    const anchor = anchorOf(byKey, row, becomes);
    const sameAnchor =
      !anchor || (BECOMES_OF_ROLE[s.roles[anchor.key]] ?? B.OUT) === becomes[anchor.key];
    const worked =
      (on && suggested !== ROLES.UTTERANCE) || above.get(row.key) === true || underAboveOn
        ? B.ON_SENTENCE
        : !spine
          ? defaultOf(choices, suggested, sameAnchor)
          : pickOf(spine, row.parentKey) === row.key && !besideWords(row, spine)
            ? spine
            : defaultOf(
                choices.filter((c) => c !== spine),
                suggested,
                sameAnchor,
              );
    // A file's tiers are set in a batch as they are alone: a row's tiers
    // agree on that default (compareSchemas), and it stands.
    const [aloneAs, aloneName] = row.alone ? row.alone.split('\u0000') : [];
    // A file an earlier import brought into the project starts as that
    // import set it, where every file of the row agrees and the place
    // offers it: a second import lands on the same fields.
    const prior = priorOf(row);
    const fromPrior = prior && choices.includes(prior[0]) ? prior : null;
    const alone = fromPrior
      ? fromPrior[0]
      : aloneAs && choices.includes(aloneAs)
        ? aloneAs
        : worked;
    // A tier kept on every morpheme in the project's gloss field is its
    // glosses: it starts as Glosses, as the project already reads that field.
    const glossField = t.options.glossField;
    const named = (fromPrior?.[1] || aloneName) ?? s.fieldNames[row.key] ?? '';
    const preset =
      !fromPrior &&
      alone === B.ON_MORPHEME &&
      choices.includes(B.GLOSSES) &&
      glossField &&
      nameKey(named).trim() === nameKey(glossField).trim()
        ? B.GLOSSES
        : alone;
    const given = t.set[row.key];
    // A row set by hand keeps what it was in its menu: choosing it again
    // undoes the setting in one step.
    if (
      given?.was &&
      choices.includes(given.becomes) &&
      !choices.includes(given.was) &&
      Object.values(B).includes(given.was)
    ) {
      choices = [...choices.filter((c) => c !== B.OUT), given.was, B.OUT];
    }
    const value = given && choices.includes(given.becomes) ? given.becomes : preset;
    becomes[row.key] = value;
    const own = given?.name ?? named;
    const name =
      value === B.GLOSSES ? (t.options.glossField ?? own) : NAMED.has(value) ? own : null;
    return {
      key: row.key,
      row,
      label: nodeLabel(row),
      depth: row.depth ?? 0,
      parentKey: row.parentKey ?? null,
      choices,
      becomes: value,
      preset,
      name,
      // Started as an earlier import of its files set it.
      fromPrior: !given && !!fromPrior && value === fromPrior[0],
      scope: SCOPE_OF[value] ?? null,
      by: given && choices.includes(given.becomes) ? (t.by[row.key] ?? null) : null,
      why:
        value !== B.OUT
          ? null
          : (why ??
            (preset !== B.OUT
              ? null
              : !row.parentKey
                ? LEFT_OUT.NOT_SENTENCES
                : row.manyPerParent
                  ? LEFT_OUT.SEVERAL
                  : null)),
    };
  });
  // Every row set to Glosses fills one gloss field: the project's, else the
  // one named after the first such row, so two corpora's gloss tiers make one
  // gloss line, the same on every import.
  const firstGloss = out.find((r) => r.becomes === B.GLOSSES);
  if (firstGloss && !t.options.glossField) {
    for (const r of out) if (r.becomes === B.GLOSSES) r.name = firstGloss.name;
  }
  rowsCache.set(t, out);
  return out;
}

/** One row by key, or null. */
export const rowOf = (t, key) => rowsOf(t).find((r) => r.key === key) ?? null;

/**
 * Set a row: `{becomes, name}`, `name` for a setting that takes one (kept
 * from before when not given). By a person unless said: a row a person set
 * is changed by an assistant only on a turn answering the person's reply
 * (`overPerson`), else `by: BY.ASSISTANT` throws for it.
 * Throws for a row the table does not have or a setting its place does not
 * offer.
 */
export function setRow(t, key, { becomes, name }, { by = BY.PERSON, overPerson = false } = {}) {
  const r = rowOf(t, key);
  if (!r) throw new Error(`No tier ${key}`);
  if (!r.choices.includes(becomes)) throw new Error(`Not a choice for ${r.label}: ${becomes}`);
  if (by === BY.ASSISTANT && t.by[key] === BY.PERSON && !overPerson) {
    throw new Error(`${r.label} was set by a person`);
  }
  if (name != null && typeof name !== 'string') throw new Error(`Not a name: ${name}`);
  const before = t.set[key]?.name;
  const kept = name ?? before;
  // What the row was, kept in its menu while this setting stands, so one
  // step undoes one step (rowsOf).
  const was = r.becomes !== becomes ? r.becomes : (t.set[key]?.was ?? null);
  const entry = kept != null ? { becomes, name: kept } : { becomes };
  if (was) entry.was = was;
  let next = {
    ...t,
    set: { ...t.set, [key]: entry },
    by: { ...t.by, [key]: by },
    followed: null,
  };
  // A person's setting follows the tier's name into the other rows of that
  // name that were set as this one was and offer it, one row at a time.
  // `followed` keeps the rows it moved and how they stood, so the page can
  // say so and undo it (keepToRow), until the next setting.
  if (by !== BY.PERSON) return next;
  const alike = rowsOf(t)
    .filter((x) => x.key !== key && x.label === r.label && x.becomes === r.becomes)
    .map((x) => x.key);
  const moved = [];
  for (const k of alike) {
    const x = rowOf(next, k);
    if (!x || !x.choices.includes(becomes) || x.becomes === becomes) continue;
    const e = kept != null && NAMED.has(becomes) ? { becomes, name: kept } : { becomes };
    e.was = x.becomes;
    moved.push({ key: k, set: t.set[k], by: t.by[k] });
    next = { ...next, set: { ...next.set, [k]: e }, by: { ...next.by, [k]: by } };
  }
  if (moved.length) next.followed = { key, moved };
  return next;
}

/**
 * The rows the last setting moved by the tier's name (setRow's `followed`),
 * `{key, rows}`, or null.
 */
export const followedRows = (t) =>
  t.followed ? { key: t.followed.key, rows: t.followed.moved.map((m) => m.key) } : null;

/** The last setting kept to its own row: the rows it moved put back. */
export function keepToRow(t) {
  if (!t.followed) return t;
  const set = { ...t.set };
  const by = { ...t.by };
  for (const m of t.followed.moved) {
    if (m.set) set[m.key] = m.set;
    else delete set[m.key];
    if (m.by) by[m.key] = m.by;
    else delete by[m.key];
  }
  return { ...t, set, by, followed: null };
}

// A short name of a set of files that stays while their tiers do (FNV-1a
// over compareSchemas' signature).
function groupId(group) {
  let h = 0x811c9dc5;
  for (const ch of group.signature) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * The files of the batch by their tiers: one entry for each set of files
 * with the same tiers (compareSchemas' groups, largest first), `{id, files,
 * rows, speakers}`, `id` a short name that stays while their tiers do,
 * `files` their names, `rows` the keys of their rows in tree order,
 * `speakers` how many speakers each row has in the file of them with the
 * most (one tier for each speaker).
 */
// How many speakers each row has in the most of any one file of `g`: its
// tiers in that file, one per speaker.
function speakersIn(nodes, g) {
  const out = {};
  const mine = new Set(g.rowOf.values());
  for (const n of nodes) {
    if (!mine.has(n.key)) continue;
    const most = Math.max(0, ...g.files.map((f) => tierIdsIn(n, f.fileName).length));
    out[n.key] = Math.max(1, most);
  }
  return out;
}

export function groupsOf(t) {
  const c = t.session.comparison;
  if (!c) return [];
  return c.groups.map((g) => {
    const mine = new Set(g.rowOf.values());
    return {
      id: groupId(g),
      files: g.files.map((f) => f.fileName),
      rows: c.nodes.filter((n) => mine.has(n.key)).map((n) => n.key),
      speakers: speakersIn(c.nodes, g),
    };
  });
}

/**
 * Up to `n` different values a row's tiers hold, in file order: what the
 * tier is, for someone who cannot see the files. With `fileNames`, of those
 * files alone.
 */
export function examplesOf(t, key, n = 4, fileNames = null) {
  const r = rowOf(t, key);
  const out = [];
  if (!r) return out;
  const refs = new Set(r.row.refs ?? []);
  const only = fileNames ? new Set(fileNames) : null;
  for (const file of t.session.files ?? []) {
    if (only && !only.has(file.fileName)) continue;
    for (const tier of file.tiers) {
      if (!refs.has(`${file.fileName}\u0000${tier.id}`)) continue;
      for (const a of tier.annotations) {
        const v = String(a.value ?? '').trim();
        if (v && !out.includes(v)) out.push(v);
        if (out.length >= n) return out;
      }
    }
  }
  return out;
}

/**
 * The names given to more than one tier at one level: `[{name, scope,
 * tiers}]`, `tiers` the tiers' names. Tiers given one field name are one
 * field: in different files their values meet in it. With `keys`, only the
 * names one of those rows has (a structure's).
 */
export function sharedNames(t, keys = null) {
  const at = new Map();
  const touched = new Set();
  for (const r of rowsOf(t)) {
    if (!r.scope || !r.name?.trim()) continue;
    const k = `${r.scope}\u0000${nameKey(r.name).trim()}`;
    if (!at.has(k)) at.set(k, { name: r.name.trim(), scope: r.scope, tiers: [] });
    const entry = at.get(k);
    if (!entry.tiers.includes(r.label)) entry.tiers.push(r.label);
    if (keys?.includes(r.key)) touched.add(entry);
  }
  return [...at.values()].filter((x) => x.tiers.length > 1 && (!keys || touched.has(x)));
}

/**
 * The names a row's field box offers: the names other rows at its level go
 * by, then the project's own fields of that level, each once, and for a row
 * kept once per vocabulary entry the vocabulary's entry fields first (such
 * as `pos`, the part of speech). A row fills the entry field it is named
 * after, never one its tier's name looks like.
 */
export function namesFor(t, key) {
  const r = rowOf(t, key);
  const scope = r?.scope;
  if (!scope) return [];
  const used = rowsOf(t)
    .filter((x) => x.key !== key && x.scope === scope && x.name?.trim())
    .map((x) => x.name.trim());
  const entry = r.becomes === B.ENTRY ? (t.options.entryFields ?? []) : [];
  return [...new Set([...entry, ...used, ...(t.options.fields?.[scope] ?? [])])];
}

/**
 * The session the rows make, as sessionBuild builds it, with `gloss` the row
 * keys set to Glosses, `entry` those kept once per vocabulary entry, and
 * `problems` the rows the table itself refuses (a field with no name), each
 * with the row keys it is about as `rows`.
 */
export function tableSession(t) {
  const s = t.session;
  if (!s.comparison) return s;
  const rows = rowsOf(t);
  const roles = {};
  const fieldNames = { ...s.fieldNames };
  const problems = [];
  for (const r of rows) {
    roles[r.key] = ROLE_OF[r.becomes];
    if (r.name != null) fieldNames[r.key] = r.name.trim();
    if (r.name != null && !r.name.trim()) {
      problems.push(message('“{tier}” needs a name.', { tier: r.label, rows: [r.key] }));
    }
  }
  const keys = rows.map((r) => r.key);
  return {
    ...s,
    roles,
    rolesChosen: new Set(keys),
    fieldNames,
    namesChosen: new Set(keys),
    textFrom: {},
    gloss: rows.filter((r) => r.becomes === B.GLOSSES).map((r) => r.key),
    entry: rows.filter((r) => r.becomes === B.ENTRY).map((r) => r.key),
    problems,
  };
}

// The field names of some row keys of a session, each once.
const namesOf = (s, keys) => [
  ...new Set((keys ?? []).map((key) => s.fieldNames?.[key]).filter(Boolean)),
];

/** The fields of a session (tableSession's) set to Glosses, by name. */
export const glossFields = (s) => namesOf(s, s.gloss);

/** The fields kept once per vocabulary entry, by name. */
export const entryFields = (s) => namesOf(s, s.entry);
