// A vocabulary from an import's own analysis: every imported morpheme with a
// form and a gloss linked to an entry. Morphemes with the same form (case and
// composition aside), morpheme type and gloss share one entry, which takes
// the most frequent spelling and, from each morpheme field chosen as kept
// once per entry, its most frequent value. In a vocabulary
// that has entries, a morpheme whose key matches one links to it, and entries
// are made only for the rest. What a one-off script did for one project
// (Nafsan, 2026-12), offered on the ELAN import's review.
//
// Pure. It reads built documents (the shape the ELAN and CLDF builds give:
// `words[].morphemes[].{form, morphType, fields}`), the project as
// `projects.get` reads it and the vocabulary as `vocabLayers.get(id, true)`
// reads it. The plan (elan/plan.js) writes the entries into the vocabulary
// and the links into each document, as the FLEx and CLDF imports do.
//
//   const target = vocabularyTarget(project)          own vocabulary, or null for a new one
//   (or another of ownVocabularies(project), as a person chose)
//   const fields = vocabularyFields(project, vocab, { glossFields, entryFields })
//   const groups = groupAnalysis(documents, { ...fields, existing: vocab?.items })
//   const { entries, links } = analysisCounts(groups)

import { formKey } from './vocabBulk.js';
import { buildSenseTree, morphTypeOf } from '../domain/vocabDictionary.js';
import { entryRolesByKey } from '../domain/lexiconField.js';
import { ENTRY_ROLES } from '../domain/vocabFields.js';
import {
  findBaselineTextLayer,
  IGT_NAMESPACE,
  readLexiconField,
  readScope,
  readVocabFields,
  vocabImporting,
} from '../domain/igtConfig.js';
import { isBorrowed } from '../../ui/domain/permissions.js';
import { seededVocabConfig } from './flex/lexiconPlan.js';
import { MODES, readTagsets } from '../domain/tagsets.js';

const MORPHEME = 'Morpheme';

/**
 * A value as entries are compared and stored: trimmed, spaces inside as one,
 * composed.
 */
const value = (v) =>
  String(v ?? '')
    .replace(/\s+/gu, ' ')
    .trim()
    .normalize('NFC');

/**
 * The key morphemes and entries are matched by: the form with case and
 * composition aside, the morpheme type, and the gloss composed.
 */
export const entryKey = (form, morphType, gloss) =>
  [formKey(form, true), morphType ?? '', value(gloss)].join('\u0000');

/** The project's morpheme fields, `{name: Lexicon field key or null}`. */
export const morphemeLexiconFields = (project) => {
  const out = {};
  const textLayer = findBaselineTextLayer(project?.textLayers || []);
  for (const tl of textLayer?.tokenLayers || []) {
    for (const sl of tl.spanLayers || []) {
      if (readScope(sl.config) === MORPHEME) out[sl.name] = readLexiconField(sl.config);
    }
  }
  return out;
};

// The project's morpheme field tied to an entry key of `role`, the first.
function fieldOfRole(project, role) {
  const roles = entryRolesByKey(project?.vocabs);
  const [name] =
    Object.entries(morphemeLexiconFields(project)).find(([, key]) => key && roles[key] === role) ??
    [];
  return name ?? null;
}

/**
 * The project's morpheme field tied to an entry key of the gloss role, the
 * first of them, or null: the field a gloss answer names.
 */
export const glossFieldOf = (project) => fieldOfRole(project, ENTRY_ROLES.GLOSS);

/**
 * The project's morpheme field each entry key is tied to, `{key: name}`, the
 * first of them: the field a tier kept once per entry fills under that key.
 * Not the gloss or the morpheme type, filled otherwise, nor a key some
 * morpheme field has for its own name.
 */
export function entryFieldTies(project) {
  const fields = morphemeLexiconFields(project);
  const roles = entryRolesByKey(project?.vocabs);
  const out = {};
  for (const [name, key] of Object.entries(fields)) {
    if (!key || key === MORPH_TYPE_KEY || roles[key] === ENTRY_ROLES.GLOSS) continue;
    if (!Object.hasOwn(fields, key) && !Object.hasOwn(out, key)) out[key] = name;
  }
  return out;
}

/**
 * The vocabularies entries may go into, in the project's order: its own (a
 * borrowed one is another project's), not one an unfinished import is
 * filling.
 */
export const ownVocabularies = (project) =>
  (project?.vocabs || []).filter((v) => !isBorrowed(v, project) && !vocabImporting(v.config));

/**
 * The vocabulary the entries go into unless a person chooses another of
 * ownVocabularies. Of several, the first that declares, with the gloss role, a key a morpheme
 * field of the project is tied to, else the first. Null when
 * the project has none of its own: the import makes one.
 */
export function vocabularyTarget(project) {
  const own = ownVocabularies(project);
  if (!own.length) return null;
  const tied = new Set(Object.values(morphemeLexiconFields(project)).filter(Boolean));
  const declares = (v) =>
    Object.entries(readVocabFields(v.config) || {}).some(
      ([key, f]) => tied.has(key) && f?.role === ENTRY_ROLES.GLOSS,
    );
  return own.find(declares) ?? own[0];
}

/**
 * The entry fields of the vocabulary an import fills (`target`, by default
 * vocabularyTarget's, else a new one's as it is seeded), by key: the names a field kept once per
 * vocabulary entry may take to fill that field, such as the standard `pos`,
 * or the project's morpheme field tied to it (entryFieldTies), such as POS.
 * The gloss and the morpheme type are filled otherwise, and a field of a
 * closed list (the status) takes no tier's values: none of them are among
 * them.
 */
export function entryFieldNames(project, target = vocabularyTarget(project)) {
  const seeded = target ? null : seededVocabConfig();
  const fields = target ? readVocabFields(target.config) : seeded.fields;
  const tagsets = readTagsets(
    target ? target.config : { [IGT_NAMESPACE]: { tagsets: seeded.tagsets } },
  );
  // A field of a closed list takes none of a tier's own values.
  const closed = (f) => tagsets[f?.tagset]?.mode === MODES.CLOSED;
  const ties = entryFieldTies(project);
  return Object.entries(fields || {})
    .filter(([key, f]) => key !== MORPH_TYPE_KEY && f?.role !== ENTRY_ROLES.GLOSS && !closed(f))
    .map(([key]) => ties[key] ?? key);
}

/**
 * Which fields the entries are read from and which entry keys they fill:
 * `{glossFields, glossKey, entryFields}`. `glossFields` are the names of the
 * morpheme fields chosen as the gloss, `entryFields` the names of those
 * chosen as kept once per entry, `vocab` the target vocabulary as read (null
 * for a new one).
 *
 * The gloss goes under the key a chosen field of the project is already tied
 * to with the gloss role, else under the vocabulary's key of the role: one it
 * declares, else a new vocabulary's. Each entry field comes back as `{name,
 * key}`: the key the project's morpheme field of that name is tied to, else
 * its own name. A field tied to the gloss's key is the gloss, never an entry
 * field.
 */
export function vocabularyFields(project, vocab, { glossFields, entryFields = [] }) {
  const stored = morphemeLexiconFields(project);
  const projectRoles = entryRolesByKey(project?.vocabs);
  const declared = Object.entries(readVocabFields(vocab?.config) || {});
  const glossKey =
    glossFields.map((n) => stored[n]).find((k) => k && projectRoles[k] === ENTRY_ROLES.GLOSS) ??
    declared.find(([, f]) => f?.role === ENTRY_ROLES.GLOSS)?.[0] ??
    ENTRY_ROLES.GLOSS;
  return {
    glossFields,
    glossKey,
    entryFields: entryFields
      .map((name) => ({ name, key: stored[name] || name }))
      .filter((f) => f.key !== glossKey && f.key !== MORPH_TYPE_KEY),
  };
}

// The entry key that holds a morpheme type, never an entry field's.
const MORPH_TYPE_KEY = 'morphType';
// One mark in angle brackets and nothing else, such as "<p:>".
const MARK = /^<[^<>]*>$/u;

const counted = (map, v) => map.set(v, (map.get(v) ?? 0) + 1);
// The most frequent, the first seen of those as frequent.
const mostFrequent = (map) => {
  let best = null;
  for (const [v, n] of map) if (best == null || n > map.get(best)) best = v;
  return best;
};

/**
 * The morphemes of `documents` grouped by entry key, in first-seen order:
 * `[{key, item, form, morphType, gloss, values, uses}]`. `item` is the id of the
 * entry of `existing` (a vocabulary's items) the key matches, the first in
 * its order, else null. A morpheme's type is its own, else the one its "-"
 * and "=" markers give (`markedType`, as entry writers read them: the owner,
 * 2026-12-18, "Form and gloss, type from the dashes"). A morpheme with no
 * type at all matches the first entry of its form and gloss whatever the
 * entry's type, and a typed one with no entry of its type matches the first
 * of its form and gloss with no type. `form` is the most frequent, `values`
 * each entry field's most frequent value by its key, `uses` each
 * morpheme as `{document, morpheme}`: the document's index and the
 * morpheme's in the document, words in order. A morpheme with no form (its
 * word's text when it has none of its own), no gloss, or a form that is one
 * mark in angle brackets ("<p:>") is in none. The
 * first gloss field holding a value gives the gloss.
 */
export function groupAnalysis(
  documents,
  { glossFields, entryFields = [], existing = null, glossKey },
) {
  const known = new Map();
  // The first entry of each form and gloss, any type, for an untyped
  // morpheme, and the first with no type, for a typed one with no entry of
  // its type.
  const anyType = new Map();
  const noType = new Map();
  if (existing?.length) {
    const tree = buildSenseTree(existing);
    for (const item of existing) {
      const gloss = item.metadata?.[glossKey];
      if (typeof gloss !== 'string' || !value(gloss) || !value(item.form)) continue;
      const key = entryKey(item.form, morphTypeOf(tree, item.id), gloss);
      if (!known.has(key)) known.set(key, item.id);
      const loose = entryKey(item.form, null, gloss);
      if (!anyType.has(loose)) anyType.set(loose, item.id);
      if (!morphTypeOf(tree, item.id) && !noType.has(loose)) noType.set(loose, item.id);
    }
  }
  const groups = new Map();
  (documents || []).forEach((doc, document) => {
    const chars = [...(doc.body ?? '')];
    let morpheme = 0;
    for (const w of doc.words || []) {
      for (const m of w.morphemes || []) {
        const at = morpheme;
        morpheme += 1;
        const gloss = glossFields.map((f) => value(m.fields?.[f])).find(Boolean);
        const form = value(m.form ?? chars.slice(w.begin, w.end).join(''));
        // A mark in angle brackets, DoReCo's "<p:>" on every pause, is no
        // entry of the vocabulary (RP27 M3).
        if (!form || !gloss || MARK.test(form)) continue;
        const morphType = m.morphType ?? m.markedType ?? null;
        const key = entryKey(form, morphType, gloss);
        let g = groups.get(key);
        if (!g) {
          g = {
            key,
            item:
              (morphType
                ? (known.get(key) ?? noType.get(entryKey(form, null, gloss)))
                : anyType.get(key)) ?? null,
            morphType,
            gloss,
            forms: new Map(),
            values: new Map(),
            uses: [],
          };
          groups.set(key, g);
        }
        counted(g.forms, form);
        for (const { name, key } of entryFields) {
          const v = value(m.fields?.[name]);
          if (!v) continue;
          if (!g.values.has(key)) g.values.set(key, new Map());
          counted(g.values.get(key), v);
        }
        g.uses.push({ document, morpheme: at });
      }
    }
  });
  return [...groups.values()].map(({ forms, values, ...g }) => ({
    ...g,
    form: mostFrequent(forms),
    values: Object.fromEntries([...values].map(([key, seen]) => [key, mostFrequent(seen)])),
  }));
}

/**
 * What the groups come to: `entries`, the entries to make, and `links`, the
 * morphemes linked to entries already in the vocabulary.
 */
export const analysisCounts = (groups) => ({
  entries: groups.filter((g) => !g.item).length,
  links: groups.filter((g) => g.item).reduce((n, g) => n + g.uses.length, 0),
});

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The entries to make, `[{id, form, metadata}]` in the order of their keys,
 * and the entry of each key, made or matched (`Map<key, id>`). An entry's
 * metadata holds the gloss under `glossKey`, its morpheme type, and each
 * entry field's value under its key where it has one.
 */
export function planEntries(groups, { glossKey, mint }) {
  const itemOf = new Map();
  const items = [];
  for (const g of [...groups].sort((a, b) => byCodePoint(a.key, b.key))) {
    if (g.item) {
      itemOf.set(g.key, g.item);
      continue;
    }
    const metadata = { ...g.values, [glossKey]: g.gloss };
    if (g.morphType) metadata[MORPH_TYPE_KEY] = g.morphType;
    const item = { id: mint(), form: g.form, metadata };
    items.push(item);
    itemOf.set(g.key, item.id);
  }
  return { items, itemOf };
}
