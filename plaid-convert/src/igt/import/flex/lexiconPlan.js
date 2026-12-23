// The FLEx lexicon as data: the vocabulary items an import makes, each with
// the metadata it is stored with (its place under its entry and, when asked
// for, its variants and components already in it), and the field schema the
// vocabulary ends with. Nothing here talks to a server: a lexicon being added
// to is read beforehand (`existing`, as `vocabLayers.get(id, true)` answers)
// and everything the old engine learned from the server's answers (the ids
// of the items it made, which senses were there already, the fields the
// vocabulary had) is decided here over that read and the ids minted for the
// new items.
//
//   planFlexLexicon(lexicon, opts)
//     -> {items, fields, fieldsBefore, senseToItem, entryToItem, created}

import { entryForm } from '../../../client/entryForms.js';
import { requireMint } from '../mint.js';
import {
  ENTRY_ROLES,
  FIELD_SCOPES,
  FIELD_TYPES,
  isReservedFieldName,
  seedDefaultFields,
} from '../../domain/vocabFields.js';
import { statusFieldSeed } from '../../domain/vocabDictionary.js';
import { readVocabFields } from '../../domain/igtConfig.js';
import { formFromFlex } from '../../domain/flexPieces.js';
import { itemsBySourceKey } from '../lexicon.js';
import { entryKey } from './config.js';
import { pickEn, posName } from './fwdataParser.js';

/**
 * The config a vocabulary setup makes starts with (executeSetup.js, step 8):
 * the core fields plus Status and its list. A FLEx import's new lexicon has
 * this before the import adds its own fields.
 */
export const seededVocabConfig = () => {
  const { fieldsConfig, tagsets } = statusFieldSeed({
    fieldsConfig: seedDefaultFields(),
    tagsets: {},
  });
  return { tagsets, fields: fieldsConfig };
};

// The fields FLEx's variants and complex forms land in. A variant entry
// points at what it varies, a complex form at what it is built from, and each
// keeps the name FLEx gives the relation ("Dialectal Variant", "Compound").
// All four are entry-scope: FLEx owns the relation at the entry, not the sense.
const VARIANT_FIELDS = {
  variantOf: { inline: false, type: FIELD_TYPES.ITEM, many: true, scope: FIELD_SCOPES.ENTRY },
  variantType: { inline: false, scope: FIELD_SCOPES.ENTRY },
  components: { inline: false, type: FIELD_TYPES.ITEM, many: true, scope: FIELD_SCOPES.ENTRY },
  componentType: { inline: false, scope: FIELD_SCOPES.ENTRY },
};

// A gloss or definition keeps the bare name for the PRIMARY analysis writing
// system and carries the tag in the name for every other one ("gloss (ru)"),
// so the bare key's language is known here and nowhere else.
const BARE_PRIMARY = new Set(['gloss', 'definition']);

// A value in the main writing system, else in another it has.
const pickIn = (m, ws) => (m == null ? null : (m[ws] ?? pickEn(m)));

/**
 * An entry's headword in a project whose main writing system is `baselineWs`:
 * its CITATION form (the dictionary headword) when one exists, else the lexeme
 * form, each in that writing system before either in another (a citation form
 * may be filled in an audio one alone). `{form, morphType}` without affix or clitic markers, FLEx's type kept
 * (R38), and the `lexemeForm` as FLEx writes it. A circumfix's form is its
 * pieces with "_" between them (flexPieces.js).
 */
export function headwordOf(entry, baselineWs) {
  const lexemeForm = pickIn(entry.forms, baselineWs);
  const form =
    entry.citationForm?.[baselineWs] ??
    entry.forms?.[baselineWs] ??
    pickEn(entry.citationForm) ??
    lexemeForm;
  return {
    ...entryForm(entry.morphType ?? null, formFromFlex(entry.morphType, form)),
    lexemeForm,
  };
}

/**
 * The items `lexicon` (the IR's) becomes, one per FLEx sense (an entry with
 * several senses is a container item with its senses under it), as the old
 * engine made them:
 *
 * - an item already in the vocabulary with the sense's guid as its
 *   `flexSense` is reused, not made again,
 * - multilingual values go per analysis writing system (`entryKey`), all
 *   but those of `leftOutWss` (the ones a person was offered and unticked),
 * - an entry that had one sense when it was imported and has more now gets its
 *   new senses under the item it is there, and no second headword,
 * - a sense the import makes under an entry with several senses carries
 *   `parent` and `senseOrder`, and with `variants` an entry the import makes
 *   carries its `variantOf`/`components` and their types, written into its
 *   metadata where the engine patched them in after creation,
 * - the vocabulary's field schema is what it held (`existing.config`, or the
 *   seeded config for a new one) with every key the items fill merged in.
 *
 * `existing` is the vocabulary as read, `{config, items}`, or null for one
 * this import makes. `mint` makes each new item's id, in creation order.
 *
 * Answers `{items, fields, fieldsBefore, senseToItem, entryToItem, created}`:
 * the items to make, in order, `{id, form, metadata}`, the field schema after,
 * the one before (null for a new vocabulary), the item of each sense guid
 * (made or reused), the one that is each entry by its guid (the headword, or
 * the one sense), and the ids made.
 */
export function planFlexLexicon(
  lexicon,
  {
    existing = null,
    baselineWs,
    primaryAnalysisWs = 'en',
    posWs = 'en',
    leftOutWss = [],
    lexiconFields = [],
    customFieldWs = {},
    variants = false,
    mint,
  },
) {
  requireMint(mint, 'planFlexLexicon');
  const senseToItem = itemsBySourceKey(existing?.items, 'flexSense');

  const leftOut = new Set(leftOutWss);
  // What this import knows of each key it writes, for the field schema: the
  // writing system of a per-language key, and the role of a gloss or a
  // definition. Never read back from the key's name.
  const keyLang = new Map();
  // `own` is the writing system the bare key is in, unless the lexicon being
  // added to has a field of that name in another.
  const fieldsBefore = existing ? readVocabFields(existing.config) : null;
  const perWs = (base, m, own = primaryAnalysisWs) => {
    const out = {};
    for (const [ws, text] of Object.entries(m ?? {})) {
      if (leftOut.has(ws)) continue;
      const key = entryKey(base, ws, fieldsBefore?.[base]?.lang ?? own);
      out[key] = text;
      keyLang.set(key, ws);
    }
    return out;
  };
  const keyRole = new Map([
    ['gloss', ENTRY_ROLES.GLOSS],
    ['definition', ENTRY_ROLES.DEFINITION],
    ['pos', ENTRY_ROLES.POS],
  ]);
  const senseText = (base, m) => {
    const out = perWs(base, m);
    for (const key of Object.keys(out)) keyRole.set(key, base);
    return out;
  };
  const wanted = new Set(lexiconFields);
  const extras = (extra) => {
    const out = {};
    for (const [name, m] of Object.entries(extra ?? {})) {
      if (wanted.has(name)) Object.assign(out, perWs(name, m));
    }
    return out;
  };

  // An entry with several senses whose headword is not in the lexicon, though a
  // sense of it is (it had one sense when it was imported, which was the entry
  // then): that sense's item, or the one it was put under, is its headword.
  const held = new Map((existing?.items ?? []).map((it) => [it.id, it]));
  const rootOf = new Map();
  for (const { guid, senses } of lexicon) {
    if (senses.length < 2 || senseToItem.has(guid)) continue;
    const here = senses.filter((s) => senseToItem.has(s.guid));
    const sense = here.find((s) => !s.parentSense) ?? here[0];
    if (!sense) continue;
    const id = senseToItem.get(sense.guid);
    rootOf.set(guid, held.get(id)?.metadata?.parent ?? id);
  }

  // An example holds one translation: the one in the primary analysis language,
  // else in another that was not unticked.
  const translationOf = ({ translations }) => {
    const all = (translations ?? []).flatMap((m) => Object.entries(m));
    const kept = all.filter(([ws]) => !leftOut.has(ws));
    return (kept.find(([ws]) => ws === primaryAnalysisWs) ?? kept[0])?.[1];
  };
  const customs = (custom) => {
    const out = {};
    for (const [name, value] of Object.entries(custom ?? {})) {
      if (typeof value === 'string') out[name] = value;
      else Object.assign(out, perWs(name, value, customFieldWs[name]));
    }
    return out;
  };

  const pending = [];
  // Every metadata key written, in first-seen order, for the field schema.
  // The settled core fields come first even when no item fills them.
  const fieldKeys = new Set(['gloss', 'pos', 'definition', 'morphType', 'lexemeForm']);
  const note = (metadata) => {
    for (const k of Object.keys(metadata)) if (!isReservedFieldName(k)) fieldKeys.add(k);
  };
  for (const entry of lexicon) {
    // When the headword differs from the lexeme form, the lexeme form is kept
    // as metadata.
    const { form, morphType, lexemeForm } = headwordOf(entry, baselineWs);
    if (!form) continue;
    // FLEx custom-field values (entry-level + sense-level) become item
    // metadata under the custom field's own name, and so do the opt-in extra
    // fields, entry-level ones on every sense of the entry. A sense-level
    // value wins over an entry-level one under the same name.
    const entryMeta = (sense) => ({
      ...(morphType != null && { morphType }),
      ...(entry.homograph ? { homograph: entry.homograph } : {}),
      ...(lexemeForm != null && lexemeForm !== form && { lexemeForm }),
      ...customs(entry.custom),
      ...customs(sense?.custom),
      ...extras(entry.extra),
      ...extras(sense?.extra),
      flexEntry: entry.guid,
      flexSense: sense?.guid ?? entry.guid,
    });
    // An entry with more than one sense is a CONTAINER (its form and
    // entry-level fields, no gloss) with every FLEx sense under it, numbered
    // as FLEx numbered them. With one sense, the sense is the entry.
    if (entry.senses.length > 1 && !rootOf.has(entry.guid)) {
      const metadata = entryMeta(null);
      note(metadata);
      pending.push({ key: entry.guid, form, metadata });
    }
    for (const sense of entry.senses) {
      const examples = (sense.examples ?? [])
        .map((ex) => {
          const translation = translationOf(ex);
          return {
            text: pickIn(ex.text, baselineWs),
            ...(translation != null && { translation }),
          };
        })
        .filter((ex) => ex.text);
      const metadata = {
        // gloss first: the editor popover's no-config fallback shows the
        // first metadata value.
        ...senseText('gloss', sense.gloss),
        ...senseText('definition', sense.definition),
        // One category, named in each analysis writing system: the entry
        // takes it in the one the import reads, as the words do.
        ...(sense.pos && { pos: posName(sense.pos, posWs) }),
        ...(examples.length ? { examples } : {}),
        ...entryMeta(sense),
      };
      note(metadata);
      pending.push({ key: sense.guid, form, metadata });
    }
    // Entries with no senses still become one item (form-only).
    if (entry.senses.length === 0) {
      const metadata = entryMeta(null);
      note(metadata);
      pending.push({ key: entry.guid, form, metadata });
    }
  }

  // The field schema, MERGED into what the vocabulary declares, never
  // written over it: a vocabulary being added to keeps its own fields, order
  // and inline flags, and keys new to it are appended. `lang` records the
  // writing system of every per-language key this import writes ("gloss
  // (ru)" is in ru), and `role` what a gloss, a definition or the part of
  // speech is, whatever the key is called. A gloss or definition already
  // declared with no language takes the primary one (the seeded fields of a
  // new lexicon are), and one that has a language keeps it: a lexicon
  // someone declared by hand is not this import's to relabel.
  const fields = { ...((existing ? fieldsBefore : seededVocabConfig().fields) ?? {}) };
  for (const n of fieldKeys) {
    if (n in fields) {
      if (BARE_PRIMARY.has(n) && !fields[n].lang)
        fields[n] = { ...fields[n], lang: primaryAnalysisWs };
      continue;
    }
    const role = keyRole.get(n);
    const lang = keyLang.get(n) ?? customFieldWs[n];
    fields[n] = {
      inline: n === 'gloss' || n === 'pos',
      ...(lang ? { lang } : {}),
      ...(BARE_PRIMARY.has(n) ? { lang: primaryAnalysisWs } : {}),
      ...(role ? { role } : {}),
    };
  }

  // The items this import makes. Which entries are already there is read
  // once, before any is made, so a guid FLEx lists twice is made twice and
  // the later one is the one its senses and links name, as the engine had it.
  const items = [];
  const created = new Set();
  const byId = new Map();
  for (const e of pending.filter((p) => !senseToItem.has(p.key))) {
    const item = { id: mint(), form: e.form, metadata: e.metadata };
    items.push(item);
    byId.set(item.id, item);
    created.add(item.id);
    senseToItem.set(e.key, item.id);
  }

  // The sense tree: each sense of an entry with several senses under its
  // entry, a subsense under the sense that owned it, numbered as FLEx
  // numbered them. Only items made here are placed, so an entry already in
  // the lexicon is left as someone arranged it.
  const place = (id, patch) => {
    const item = byId.get(id);
    item.metadata = { ...item.metadata, ...patch };
  };
  for (const entry of lexicon) {
    if (entry.senses.length < 2) continue;
    const root = senseToItem.get(entry.guid) ?? rootOf.get(entry.guid);
    if (!root) continue;
    for (const s of entry.senses) {
      const id = senseToItem.get(s.guid);
      const parent = s.parentSense ? senseToItem.get(s.parentSense) : root;
      if (!id || !parent || id === parent) continue;
      if (!created.has(id)) continue;
      place(id, { parent, senseOrder: s.senseIndex + 1 });
    }
  }

  // The item that IS an entry: its headword, or its only sense.
  const entryToItem = new Map();
  for (const { guid, senses } of lexicon) {
    const id =
      senseToItem.get(guid) ??
      rootOf.get(guid) ??
      (senses.length === 1 ? senseToItem.get(senses[0].guid) : undefined);
    if (id) entryToItem.set(guid, id);
  }

  if (variants) {
    planVariants(lexicon, { senseToItem, entryToItem, created, existing, fields, place });
  }
  return { items, fields, fieldsBefore, senseToItem, entryToItem, created };
}

/**
 * Variants and complex forms: a variant entry's `variantOf`, a complex
 * form's `components`, each an item reference, with FLEx's names for the
 * relation in `variantType`/`componentType`. Only items made here are given
 * references, and the four fields are declared (appended to `fields`) only
 * if something landed in them.
 */
function planVariants(lexicon, { senseToItem, entryToItem, created, existing, fields, place }) {
  // A component is a LexEntry or a LexSense, and either way one of our items.
  const itemFor = (guid) => senseToItem.get(guid) ?? entryToItem.get(guid);
  // A reference the entry already carries is somebody's edit and stays.
  const existingMeta = new Map((existing?.items || []).map((it) => [it.id, it.metadata || {}]));
  const patches = new Map();
  for (const entry of lexicon) {
    if (!entry.entryRefs?.length) continue;
    const id = entryToItem.get(entry.guid);
    if (!id || !created.has(id)) continue;
    const patch = patches.get(id) ?? {};
    for (const ref of entry.entryRefs) {
      const targets = ref.components.map(itemFor).filter((t) => t && t !== id);
      if (!targets.length) continue;
      const field = ref.variant ? 'variantOf' : 'components';
      patch[field] = [...new Set([...(patch[field] ?? []), ...targets])];
      if (ref.types.length) {
        const typeField = ref.variant ? 'variantType' : 'componentType';
        const types = new Set([
          ...(patch[typeField] ? patch[typeField].split(', ') : []),
          ...ref.types,
        ]);
        patch[typeField] = [...types].join(', ');
      }
    }
    const held = existingMeta.get(id);
    if (held) for (const k of Object.keys(patch)) if (held[k] != null) delete patch[k];
    if (Object.keys(patch).length) patches.set(id, patch);
  }
  if (!patches.size) return;
  const used = new Set([...patches.values()].flatMap((p) => Object.keys(p)));
  for (const name of Object.keys(VARIANT_FIELDS)) {
    if (used.has(name) && !(name in fields)) fields[name] = { ...VARIANT_FIELDS[name] };
  }
  for (const [id, patch] of patches) place(id, patch);
}
