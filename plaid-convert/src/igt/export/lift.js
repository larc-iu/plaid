// The lexicon half of the FLEx export target: the project's vocabularies as a
// LIFT file plus its .lift-ranges sidecar. .flextext carries texts but has no
// lexicon, and LIFT is FLEx's own lexicon interchange format, so a FLEx export
// is both files. Import the .lift FIRST so the entries exist, then the
// .flextext, whose <morph> citation forms match against them.
//
// Version 0.13 is deliberate: it is what FLEx reads and writes. (0.14 "never
// really saw use" per the standard's own migration stylesheet, and 0.15 renames
// <field type> to <field name>.) To validate, migrate the output forward with
// the standard's stylesheets and check the result against lift.rng:
//   xsltproc LIFT-0.13-0.14.xsl out.lift | xsltproc LIFT-0.14-0.15.xsl - > out15.lift
//   xmllint --noout --relaxng lift.rng out15.lift
//
// Vocab item → LIFT, the inverse of importLexicon (import/flex/importEngine.js):
//   item.form               → <citation> when a lexemeForm differs, else <lexical-unit>
//   metadata.lexemeForm     → <lexical-unit>
//   metadata.morphType      → <trait name="morph-type">        (entry)
//   a circumfix's pieces    → its forms spelled as FLEx does ("ge_t" is
//                             "ge-...-t") and a <variant> a piece, the
//                             allomorphs FLEx keeps for one
//   the number the app shows → entry @order, for a headword spelled like
//                             another (buildHomographNumbers; a stored
//                             metadata.homograph only orders the group)
//   metadata.flexEntry      → entry @guid, so re-importing into the FLEx project
//                             the data came from MERGES instead of duplicating
//   metadata.flexSense      → sense @id
//   a gloss field           → <gloss lang=…>                    (sense)
//   a definition field      → <definition><form lang=…>         (sense)
//   a part-of-speech field  → <grammatical-info value=…>        (sense)
//                             A derivational "v>n" is written as its two
//                             categories.
//                             Each by the role its field holds, in the
//                             language the field records (else the preset's
//                             analysis tag), never by its name.
//   metadata.examples       → <example><form>/<translation>     (sense)
//                             A promoted example is a {document, token}
//                             reference, so the sentence text comes from
//                             `exampleTexts`, keyed by exampleKey(); an
//                             imported FLEx example carries its own text.
//   a field of type `item`  → <relation type="<name>" ref=…>     (sense)
//   anything else           → <field type="<name>">             (sense)
// A headword and its senses become ONE entry with senses and subsenses, undoing
// the importer's item-per-sense flattening. A vocabulary built by hand has no
// such guids, so each of its items is an entry of its own.

import { byCodePoint } from '../view/order.js';
import { xmlEscape } from './xml.js';
import {
  allExamples,
  buildHomographNumbers,
  buildSenseTree,
  exampleKey,
} from '../domain/vocabDictionary.js';
import { readVocabFields } from '../domain/igtConfig.js';
import {
  ENTRY_ROLES,
  FIELD_SCOPES,
  FIELD_TYPES,
  RESERVED_ITEM_KEYS,
} from '../domain/vocabFields.js';
import { FLEX_MORPH_TYPES, decorateWithAffixMarkers } from '../domain/affixMarkers.js';
import { flexTypeOfPiece, formForFlex, formFromFlex, piecesOfEntry } from '../domain/flexPieces.js';
import { isLangTag, parseFieldName, writingSystemTag } from '../domain/fieldNames.js';
import { message } from '../../messages.js';

export const LIFT_VERSION = '0.13';

// Metadata keys this exporter reads structurally. Everything else an item
// carries becomes a <field>, so a hand-built vocabulary exports its own
// columns without any configuration.
// Entry-level keys the entry element carries itself, plus the reserved keys
// (the sense tree, the homograph number, the import identity): none is a
// field. The examples are the sense's, and the form is the item's own column.
const ENTRY_KEYS = new Set([
  'lexemeForm',
  'morphType',
  ...[...RESERVED_ITEM_KEYS].filter((k) => k !== 'form' && k !== 'examples'),
]);
const SENSE_KEYS = new Set(['examples']);

const isId = (v) => typeof v === 'string' && v.trim() !== '';

// Only scalars become field text. A nested object would stringify to
// "[object Object]", which is worse than omitting it.
const scalar = (v) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : null;

// ---- element builders (each returns [] or [lines]) -------------------------

const textEl = (indent, value) => `${indent}<text>${xmlEscape(value)}</text>`;

/**
 * A LIFT multitext: one <form> per writing system. Only one form per lang is
 * allowed in a parent, so the first value for a lang wins (two fields that
 * record one language would otherwise make the file invalid).
 */
function multitext(indent, values) {
  const lines = [];
  const seen = new Set();
  for (const [given, value] of values) {
    const lang = writingSystemTag(given);
    if (!lang || value == null || value === '' || seen.has(lang)) continue;
    seen.add(lang);
    lines.push(
      `${indent}<form lang="${xmlEscape(lang)}">`,
      textEl(`${indent}  `, value),
      `${indent}</form>`,
    );
  }
  return lines;
}

const wrap = (indent, tag, inner) =>
  inner.length ? [`${indent}<${tag}>`, ...inner, `${indent}</${tag}>`] : [];

const trait = (indent, name, value) =>
  `${indent}<trait name="${xmlEscape(name)}" value="${xmlEscape(value)}"/>`;

// ---- item metadata → the pieces of a sense ---------------------------------

// The roles a sense has an element for. A field that holds one is no <field>.
const ELEMENT_ROLES = new Set([ENTRY_ROLES.GLOSS, ENTRY_ROLES.DEFINITION, ENTRY_ROLES.POS]);

/**
 * The FLEx field each field of one vocabulary goes out as, `{key: type}`,
 * decided once so that every entry agrees. A name loses its bracket when the
 * bracket says the field's language ("Usage (ru)" is Usage in Russian), so
 * one field in several languages stays one. Any other bracket is part of the
 * name ("Dialect (north)"). LIFT holds one form per language, so a field whose
 * type and language an earlier one has goes out under its whole name.
 */
function fieldTypesOf(vocab, { analysisLang, fieldLangs, fieldRoles, refFields }) {
  const keys = new Set(Object.keys(readVocabFields(vocab?.config) ?? {}));
  for (const it of vocab?.items || []) {
    for (const key of Object.keys(it.metadata || {})) keys.add(key);
  }
  const types = {};
  const taken = new Set();
  for (const key of keys) {
    if (ENTRY_KEYS.has(key) || SENSE_KEYS.has(key) || refFields.has(key)) continue;
    if (ELEMENT_ROLES.has(fieldRoles[key])) continue;
    const { base, ws } = parseFieldName(key);
    const lang = writingSystemTag(fieldLangs[key] ?? analysisLang);
    const slot = `${base}\u0000${lang}`;
    const isLanguage = ws === null || ws === fieldLangs[key] || isLangTag(ws);
    if (!isLanguage || taken.has(slot)) {
      types[key] = key;
      continue;
    }
    taken.add(slot);
    types[key] = base;
  }
  return types;
}

/**
 * Bucket one item's metadata: glosses and definitions as [lang, text] pairs,
 * the part of speech, the leftover custom fields in their original order, and
 * the references. A field's role (`fieldRoles`) says whether it is a gloss, a
 * definition or the part of speech, and its language is the one the
 * vocabulary records for it (`fieldLangs`), else the preset's analysis tag.
 * `fieldTypes` (fieldTypesOf) says what each other field goes out as.
 */
function partitionMetadata(
  metadata,
  { analysisLang, refFields, fieldLangs, fieldRoles, fieldRank, fieldTypes = {} },
) {
  const glosses = [];
  const definitions = [];
  const fields = [];
  const relations = [];
  let pos = null;
  let posKey = null;
  for (const [key, value] of Object.entries(metadata || {})) {
    if (ENTRY_KEYS.has(key) || SENSE_KEYS.has(key)) continue;
    // A reference field holds item ids, which are not text: it becomes a
    // <relation> per target, not a <field>.
    if (refFields.has(key)) {
      const targets = Array.isArray(value) ? value : value == null ? [] : [value];
      for (const target of targets) if (isId(target)) relations.push({ type: key, target });
      continue;
    }
    const text = scalar(value);
    if (text == null || text === '') continue;
    const lang = fieldLangs[key] ?? analysisLang;
    const role = fieldRoles[key];
    if (role === ENTRY_ROLES.POS) {
      if (pos === null) [pos, posKey] = [text, key];
      continue;
    }
    if (role === ENTRY_ROLES.GLOSS || role === ENTRY_ROLES.DEFINITION) {
      (role === ENTRY_ROLES.GLOSS ? glosses : definitions).push({ key, lang, text });
      continue;
    }
    fields.push({ base: fieldTypes[key] ?? key, lang, text });
  }
  // In the vocabulary's field order, so where two share a language the first
  // field wins the one form LIFT allows per language.
  const ordered = (list) =>
    list
      .map((v, i) => [v, i])
      .sort(([a, ai], [b, bi]) => (fieldRank[a.key] ?? 1e9) - (fieldRank[b.key] ?? 1e9) || ai - bi)
      .map(([v]) => [v.lang, v.text]);
  return {
    glosses: ordered(glosses),
    definitions: ordered(definitions),
    pos,
    posKey,
    fields,
    relations,
  };
}

// FLEx's own LIFT spelling for the note and field properties built into
// LexEntry and LexSense, read off LiftExporter.cs (what FLEx writes) and
// LiftMerger.cs (what it reads back into the same property). The .fwbackup
// importer brings these across under their FLEx property names plus a
// writing-system suffix, so a lexicon that came from FLEx carries
// `Source (en)` and `Comment (en)` as ordinary fields. Written back as
// <field type="Source"> and declared in the header, FLEx tried to CREATE a
// custom field with a built-in's name and refused the whole file: "Field
// already exists: Source" (the first real user's lexicon, 450 senses with a
// Source). These go out exactly as FLEx writes them, and are never declared.
//
// Bibliography, Restrictions and ImportResidue exist on both classes. The
// importer flattened entry and sense into one item, so the name alone cannot
// say which it was; the sense is where FLEx keeps most of them.
const FLEX_BUILTIN_FIELDS = {
  // LexEntry
  Comment: { level: 'entry', el: 'note', type: null },
  LiteralMeaning: { level: 'entry', el: 'field', type: 'literal-meaning' },
  SummaryDefinition: { level: 'entry', el: 'field', type: 'summary-definition' },
  // LexSense
  Source: { level: 'sense', el: 'note', type: 'source' },
  AnthroNote: { level: 'sense', el: 'note', type: 'anthropology' },
  Bibliography: { level: 'sense', el: 'note', type: 'bibliography' },
  DiscourseNote: { level: 'sense', el: 'note', type: 'discourse' },
  EncyclopedicInfo: { level: 'sense', el: 'note', type: 'encyclopedic' },
  GeneralNote: { level: 'sense', el: 'note', type: null },
  GrammarNote: { level: 'sense', el: 'note', type: 'grammar' },
  PhonologyNote: { level: 'sense', el: 'note', type: 'phonology' },
  Restrictions: { level: 'sense', el: 'note', type: 'restrictions' },
  SemanticsNote: { level: 'sense', el: 'note', type: 'semantics' },
  SocioLinguisticsNote: { level: 'sense', el: 'note', type: 'sociolinguistics' },
  ScientificName: { level: 'sense', el: 'field', type: 'scientific-name' },
  Exemplar: { level: 'sense', el: 'field', type: 'exemplar' },
  ImportResidue: { level: 'sense', el: 'field', type: 'import-residue' },
};
const builtinOf = (name) =>
  Object.hasOwn(FLEX_BUILTIN_FIELDS, name) ? FLEX_BUILTIN_FIELDS[name] : undefined;

/**
 * The built-ins of one level among `grouped`, as the <note>/<field> lines
 * FLEx expects, plus the custom remainder for the caller to write and
 * declare. A built-in of the OTHER level is left out here: entryXml moves it
 * to where FLEx keeps it (placeBuiltins).
 */
function builtinsXml(indent, grouped, level) {
  const lines = [];
  const custom = new Map();
  for (const [base, values] of grouped) {
    const spec = builtinOf(base);
    if (!spec) {
      custom.set(base, values);
      continue;
    }
    if (spec.level !== level) continue;
    const attr = spec.type ? ` type="${xmlEscape(spec.type)}"` : '';
    lines.push(
      `${indent}<${spec.el}${attr}>`,
      ...multitext(`${indent}  `, values),
      `${indent}</${spec.el}>`,
    );
  }
  return { lines, custom };
}

/**
 * Custom fields grouped by type (fieldTypesOf), so "Comment" and "Comment (ru)"
 * become ONE <field type="Comment"> holding a form per writing system. Each form's language is the one the
 * vocabulary records for its field, else the analysis language.
 */
function groupFields(fields) {
  const byBase = new Map();
  for (const { base, lang, text } of fields) {
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push([lang, text]);
  }
  return byBase;
}

/**
 * Where the values of one entry's built-in fields go. A vocabulary has one set
 * of fields for headwords and senses alike, and FLEx keeps each built-in on
 * one of the two, so a value on the other one moves:
 *
 * - A headword's part of speech and sense fields, when it is not written as a
 *   sense, go to each of its senses that has none of its own.
 * - A sense's Comment, where it differs from the headword's, is the sense's
 *   general note. The importer puts an entry's Comment on every sense of it,
 *   so one equal to the headword's is not written again.
 * - A sense's LiteralMeaning or SummaryDefinition goes to the entry, when
 *   the entry has none.
 *
 * A value with no free place is counted in `ctx.homeless`, by field.
 *
 * @returns {{ entry: Map, senses: Map, pos: string|null }} the entry's grouped
 *   fields, each item's own (by item id), and the part of speech for a top
 *   sense with none.
 */
function placeBuiltins(group, headParts, headIsASense, ctx) {
  const entry = groupFields(headParts.fields);
  const senses = new Map([[group.head.id, new Map(entry)]]);
  const parts = new Map();
  const homeless = (field) => ctx.homeless.push(field);
  const valueIn = (values, lang) =>
    (values || []).find(([l]) => writingSystemTag(l) === writingSystemTag(lang))?.[1];
  // Puts a value in its language's place, or counts it when another is there.
  const put = (grouped, base, [lang, text], field) => {
    const there = valueIn(grouped.get(base), lang);
    if (there === undefined) grouped.set(base, [...(grouped.get(base) || []), [lang, text]]);
    else if (there !== text) homeless(field);
  };
  const headComment = entry.get('Comment');
  for (const item of group.items) {
    if (item === group.head) continue;
    const own = partitionMetadata(item.metadata, ctx);
    parts.set(item.id, own);
    const grouped = groupFields(own.fields);
    senses.set(item.id, grouped);
    for (const base of ['LiteralMeaning', 'SummaryDefinition']) {
      for (const value of grouped.get(base) || []) put(entry, base, value, base);
    }
    for (const value of grouped.get('Comment') || []) {
      if (valueIn(headComment, value[0]) !== value[1])
        put(grouped, 'GeneralNote', value, 'Comment');
    }
  }
  if (headIsASense) return { entry, senses, pos: null };

  const tops = group.senses.map((node) => node.item.id);
  if (headParts.pos !== null) {
    const free = tops.some((id) => [null, headParts.pos].includes(parts.get(id).pos));
    if (!free) homeless(headParts.posKey);
  }
  for (const [base, values] of senses.get(group.head.id)) {
    if (builtinOf(base)?.level !== 'sense') continue;
    for (const [lang, text] of values) {
      let placed = false;
      for (const id of tops) {
        const grouped = senses.get(id);
        const there = valueIn(grouped.get(base), lang);
        if (there === undefined) grouped.set(base, [...(grouped.get(base) || []), [lang, text]]);
        placed ||= there === undefined || there === text;
      }
      if (!placed) homeless(base);
    }
  }
  return { entry, senses, pos: headParts.pos };
}

/**
 * The examples of one sense. Two kinds live in the same list, in the order the
 * user put them: a promoted example is a {document, token} reference whose
 * sentence is read from `ctx.exampleTexts`, and an imported FLEx example
 * carries its own text. A reference whose sentence is not there — the document
 * could not be read, or the token is gone — is counted in `ctx.unresolved` and
 * left out.
 */
function examplesXml(indent, item, ctx) {
  const lines = [];
  for (const ex of allExamples(item)) {
    const source = ex.document ? ctx.exampleTexts.get(exampleKey(ex.document, ex.token)) : ex;
    const text = scalar(source?.text);
    if (text == null || text === '') {
      if (ex.document) ctx.unresolved.count += 1;
      continue;
    }
    const inner = [
      ...multitext(`${indent}  `, [[ctx.vern, text]]),
      ...wrap(
        `${indent}  `,
        'translation',
        multitext(`${indent}    `, [[ctx.analysisLang, scalar(source?.translation)]]),
      ),
    ];
    lines.push(...wrap(indent, 'example', inner));
  }
  return lines;
}

/**
 * A sense's LIFT id: the FLEx sense guid it came from, else its place under
 * the id above it. `assignLiftIds` walks the same tree with the same formula,
 * so a relation can name a sense that is written later.
 */
const senseIdOf = (item, parentId, index) =>
  scalar(item?.metadata?.flexSense) ?? `${parentId}_${index + 1}`;

/**
 * <relation> per reference, deduplicated. A reference to an entry this export
 * left out has nothing to point at, so it is dropped.
 */
function relationsXml(indent, relations, ctx) {
  const lines = [];
  const seen = new Set();
  for (const { type, target } of relations) {
    const ref = ctx.liftIds.get(target);
    if (!ref || seen.has(`${type}|${ref}`)) continue;
    seen.add(`${type}|${ref}`);
    ctx.relationTypes.add(type);
    lines.push(`${indent}<relation type="${xmlEscape(type)}" ref="${xmlEscape(ref)}"/>`);
  }
  return lines;
}

// A sense, with its own senses nested as <subsense>. `tag` is 'sense' at the
// top and 'subsense' below; `index` numbers it among its siblings for the id.
// `ctx.placed` is what placeBuiltins gave the entry.
function senseXml(indent, item, ctx, index, tag = 'sense', children = []) {
  const meta = item.metadata || {};
  const own = partitionMetadata(meta, ctx);
  const { glosses, definitions, relations } = own;
  const pos = own.pos ?? (tag === 'sense' ? ctx.placed.pos : null);
  const { lines: builtins, custom } = builtinsXml(
    `${indent}  `,
    ctx.placed.senses.get(item.id),
    'sense',
  );
  for (const base of custom.keys()) ctx.customNames.add(base);

  const id = senseIdOf(item, ctx.entryId, index);
  const inner = [];
  if (pos != null) {
    // A derivational affix ("v>n", FLEx's own label for one) names two
    // categories, which FLEx writes apart. As one value FLEx would make a
    // category "v>n".
    const [, from, to] = /^([^>]+)>([^>]+)$/.exec(pos) ?? [null, null, pos];
    ctx.posValues.add(to);
    if (from === null) {
      inner.push(`${indent}  <grammatical-info value="${xmlEscape(to)}"/>`);
    } else {
      ctx.posValues.add(from);
      inner.push(
        `${indent}  <grammatical-info value="${xmlEscape(to)}">`,
        `${indent}    <trait name="type" value="derivAffix"/>`,
        `${indent}    <trait name="from-part-of-speech" value="${xmlEscape(from)}"/>`,
        `${indent}  </grammatical-info>`,
      );
    }
  }
  const seenGlossLangs = new Set();
  for (const [given, text] of glosses) {
    const lang = writingSystemTag(given);
    if (seenGlossLangs.has(lang)) continue;
    seenGlossLangs.add(lang);
    inner.push(
      `${indent}  <gloss lang="${xmlEscape(lang)}">`,
      textEl(`${indent}    `, text),
      `${indent}  </gloss>`,
    );
  }
  inner.push(...wrap(`${indent}  `, 'definition', multitext(`${indent}    `, definitions)));
  // A headword-only reference belongs to the entry, and is written there.
  inner.push(
    ...relationsXml(
      `${indent}  `,
      relations.filter((r) => !ctx.entryRefFields.has(r.type)),
      ctx,
    ),
  );
  inner.push(...examplesXml(`${indent}  `, item, ctx));
  inner.push(...builtins);
  for (const [base, values] of custom) {
    inner.push(
      `${indent}  <field type="${xmlEscape(base)}">`,
      ...multitext(`${indent}    `, values),
      `${indent}  </field>`,
    );
  }
  for (const [i, child] of children.entries()) {
    inner.push(
      ...senseXml(
        `${indent}  `,
        child.item,
        { ...ctx, entryId: id },
        i,
        'subsense',
        child.children,
      ),
    );
  }
  // An item with nothing but a form says nothing a sense could hold, and an
  // entry is allowed to have none. FLEx makes one on its own when it needs to.
  // Unless a reference names it, which would otherwise point at no element.
  if (!inner.length && !ctx.referenced.has(item.id)) return [];
  return [`${indent}<${tag} id="${xmlEscape(id)}">`, ...inner, `${indent}</${tag}>`];
}

/**
 * An entry's LIFT id: its headword and the id of the item it is. The FLEx
 * guid is NOT used here, though it is the obvious candidate: a lexicon whose
 * senses were never placed under their headword has one item per FLEx SENSE,
 * so several entries share a guid and would share an id, which LIFT
 * does not allow. The
 * guid still rides on the entry's `guid` attribute, which is what a FLEx
 * re-import merges on. Same formula in `assignLiftIds`.
 */
function entryIdOf(group) {
  const meta = group.head.metadata || {};
  const citation = scalar(group.head.form) ?? '';
  const headword = scalar(meta.lexemeForm) ?? citation;
  return `${citation || headword}_${group.head.id ?? group.key}`;
}

/**
 * Every item's LIFT id, before anything is written: a headword is referred to
 * by its ENTRY id, a sense by its sense id. Relations point backwards and
 * forwards alike, so they cannot be resolved as the file is built.
 */
function assignLiftIds(groups) {
  const ids = new Map();
  for (const group of groups) {
    const entryId = entryIdOf(group);
    ids.set(group.head.id, entryId);
    // The headword's own gloss is the entry's first sense, so its senses
    // start at index 1.
    const walk = (nodes, parentId, start) =>
      nodes.forEach((node, i) => {
        const id = senseIdOf(node.item, parentId, start + i);
        ids.set(node.item.id, id);
        walk(node.children, id, 0);
      });
    walk(group.senses, entryId, 1);
  }
  return ids;
}

function entryXml(indent, group, ctx) {
  const first = group.head;
  const meta = first.metadata || {};
  const guid = scalar(meta.flexEntry);
  const lexemeForm = scalar(meta.lexemeForm);
  const citation = scalar(first.form) ?? '';
  // The importer took the citation form as the item form and kept the lexeme
  // form aside only when the two differed, so put both back where they came from.
  const headword = lexemeForm ?? citation;
  const entryId = entryIdOf(group);
  const homograph = ctx.homographs.get(first.id);
  const morphType = scalar(meta.morphType);
  // The lexeme form as Plaid writes one, which for a circumfix is not how
  // FLEx spells it: only a citation form that says something else is one.
  const ownLexeme = formFromFlex(morphType, headword);

  const attrs = [
    `id="${xmlEscape(entryId)}"`,
    ...(guid ? [`guid="${xmlEscape(guid)}"`] : []),
    ...(homograph ? [`order="${homograph}"`] : []),
  ];

  const inner = [
    ...wrap(
      `${indent}  `,
      'lexical-unit',
      multitext(`${indent}    `, [[ctx.vern, formForFlex(morphType, headword)]]),
    ),
    ...(lexemeForm != null && citation !== '' && citation !== ownLexeme && citation !== lexemeForm
      ? wrap(
          `${indent}  `,
          'citation',
          multitext(`${indent}    `, [[ctx.vern, formForFlex(morphType, citation)]]),
        )
      : []),
  ];
  if (morphType && FLEX_MORPH_TYPES.includes(morphType)) {
    inner.push(trait(`${indent}  `, 'morph-type', morphType));
  }
  (piecesOfEntry(morphType, ownLexeme) ?? []).forEach((piece, i, all) => {
    const type = flexTypeOfPiece(i, all.length);
    const form = decorateWithAffixMarkers(type, piece);
    inner.push(
      `${indent}  <variant>`,
      ...multitext(`${indent}    `, [[ctx.vern, form]]),
      trait(`${indent}    `, 'morph-type', type),
      `${indent}  </variant>`,
    );
  });
  // Headword-only references are the entry's, wherever in the group they sit.
  inner.push(
    ...relationsXml(
      `${indent}  `,
      group.items.flatMap((it) =>
        partitionMetadata(it.metadata, ctx).relations.filter((r) => ctx.entryRefFields.has(r.type)),
      ),
      ctx,
    ),
  );
  let senses = 0;
  // A headword that stands over senses and says nothing of its own is not one
  // of them: writing it as the first sense puts a gloss-less sense in front of
  // every real one, and re-importing that adds a spurious sense every round.
  // Its own fields are the entry's, and go after the senses. A part of speech
  // alone is not a meaning: LIFT has a place for one only on a sense, so it
  // goes to the senses that have none (placeBuiltins).
  const headParts = partitionMetadata(meta, ctx);
  // What the head's examples RENDER to, which is what decides whether the head
  // says anything a sense says. Asking the raw list instead would turn a
  // headword whose only example is unreadable into a gloss-less first sense,
  // the very thing the skip below exists to prevent.
  const unresolvedBefore = ctx.unresolved.count;
  const headExamples = examplesXml(`${indent}    `, first, ctx);
  const headIsASense =
    !group.senses.length ||
    headParts.glosses.length > 0 ||
    headParts.definitions.length > 0 ||
    headParts.relations.some((r) => !ctx.entryRefFields.has(r.type)) ||
    headExamples.length > 0;
  // That render counts an unreadable reference into ctx.unresolved as a side
  // effect. senseXml renders the head a second time when it is a sense, so the
  // probe's count is rolled back and the real pass does the counting. When the
  // head is NOT written, those examples really are dropped and the count of
  // them stands.
  if (headIsASense) ctx.unresolved.count = unresolvedBefore;
  const placed = placeBuiltins(group, headParts, headIsASense, ctx);
  const senseCtx = { ...ctx, entryId, placed };
  // The entry's own note and fields (Comment, LiteralMeaning, ...), where FLEx
  // writes them: on the entry, before its senses.
  const { lines: entryBuiltins, custom } = builtinsXml(`${indent}  `, placed.entry, 'entry');
  inner.push(...entryBuiltins);
  const trailing = [];
  if (!headIsASense) {
    for (const [base, values] of custom) {
      ctx.customNames.add(base);
      trailing.push(
        `${indent}  <field type="${xmlEscape(base)}">`,
        ...multitext(`${indent}    `, values),
        `${indent}  </field>`,
      );
    }
  }
  // The headword's own gloss, if any, is the first sense; its senses follow,
  // each with its own senses nested inside it.
  const top = [{ item: first, children: [] }, ...group.senses];
  top.forEach((node, i) => {
    if (i === 0 && !headIsASense) return;
    const lines = senseXml(`${indent}  `, node.item, senseCtx, i, 'sense', node.children);
    // Count what was written: a sense with nothing to say is left out.
    senses += lines.filter((l) => /^\s*<(sub)?sense /.test(l)).length;
    inner.push(...lines);
  });
  inner.push(...trailing);
  return {
    lines: [`${indent}<entry ${attrs.join(' ')}>`, ...inner, `${indent}</entry>`],
    senses,
  };
}

// ---- grouping --------------------------------------------------------------

/**
 * Items → entry groups, from the vocabulary's own sense tree and nothing
 * else: every headword is an entry, its senses its senses, theirs subsenses.
 * `{key, vocab, head, senses: [{item, children}], items}` per group, `items` being
 * every item in it, headword first, depth-first.
 */
export function groupEntries(vocabularies) {
  const groups = [];
  for (const vocab of vocabularies || []) {
    const tree = buildSenseTree(vocab.items || []);
    const node = (it) => ({
      item: it,
      children: (tree.childrenOf.get(it.id) || []).map(node),
    });
    const flat = (nodes) => nodes.flatMap((n) => [n.item, ...flat(n.children)]);
    for (const head of tree.roots) {
      const senses = (tree.childrenOf.get(head.id) || []).map(node);
      groups.push({
        key: `${vocab.id}:${head.id}`,
        vocab,
        head,
        senses,
        items: [head, ...flat(senses)],
      });
    }
  }
  return groups;
}

/**
 * Every promoted example reference in these vocabularies, deduplicated. The
 * caller reads the sentences out of the documents they point into and hands
 * them back to `buildLiftLexicon` as `exampleTexts`; nothing here fetches.
 */
export function collectExampleRefs(vocabularies) {
  const seen = new Set();
  const refs = [];
  for (const vocab of vocabularies || []) {
    for (const item of vocab.items || []) {
      for (const ex of allExamples(item)) {
        if (!ex.document) continue;
        const key = exampleKey(ex.document, ex.token);
        if (seen.has(key)) continue;
        seen.add(key);
        refs.push({ document: ex.document, token: ex.token });
      }
    }
  }
  return refs;
}

// ---- the files -------------------------------------------------------------

/**
 * The ranges the file uses: `grammatical-info` for the categories, so a FLEx
 * import creates them rather than guessing, and `lexical-relation` for the
 * reference fields that became relations. Morph types are a FLEx builtin list
 * and need no range.
 */
function rangesXml(ranges, analysisLang) {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<lift-ranges>'];
  for (const [id, values] of ranges) {
    lines.push(`  <range id="${xmlEscape(id)}">`);
    for (const value of [...values].sort(byCodePoint)) {
      lines.push(
        `    <range-element id="${xmlEscape(value)}">`,
        ...wrap('      ', 'label', multitext('        ', [[analysisLang, value]])),
        '    </range-element>',
      );
    }
    lines.push('  </range>');
  }
  lines.push('</lift-ranges>', '');
  return lines.join('\n');
}

/**
 * vocabularies: [{ id, name, items: [{ id, form, metadata }] }]
 * options: the FLEx preset's options — langs.baseline is the vernacular
 *   writing system, langs.analysis the default for glosses and definitions.
 * rangesHref: the .lift-ranges filename to point the header at (null to omit
 *   the ranges header, e.g. when no category is used anywhere).
 * exampleTexts: Map from exampleKey(document, token) to { text, translation },
 *   the sentences behind the promoted examples (see collectExampleRefs).
 *
 * @returns {{ lift: string, ranges: string|null, entryCount: number,
 *             senseCount: number, warnings: object[] }}
 *   (each warning a message, `{message, values}`, src/messages.js)
 */
export function buildLiftLexicon({
  vocabularies = [],
  options = {},
  rangesHref = null,
  exampleTexts = new Map(),
}) {
  const vern = writingSystemTag(options?.langs?.baseline) || 'und';
  const analysisLang = writingSystemTag(options?.langs?.analysis) || 'en';
  // A vocabulary can say which writing system a field is in (config.igt.fields
  // <name>.lang). Merged across vocabularies: a name shared by two lexicons is
  // the same field for LIFT's purposes. No prototype on these three: a field
  // may be named "constructor".
  const fieldLangs = Object.create(null);
  // And what each field holds (its role), merged the same way.
  const fieldRoles = Object.create(null);
  // And where each comes in its vocabulary's field order.
  const fieldRank = Object.create(null);
  // The reference fields, by name, merged the same way: their values are item
  // ids and become <relation>s rather than text.
  const refFields = new Set();
  // …and which of those are the entry's own rather than a sense's.
  const entryRefFields = new Set();
  for (const vocab of vocabularies) {
    for (const [name, spec] of Object.entries(readVocabFields(vocab?.config) ?? {})) {
      if (typeof spec?.lang === 'string' && spec.lang !== '') fieldLangs[name] = spec.lang;
      if (typeof spec?.role === 'string') fieldRoles[name] = spec.role;
      fieldRank[name] ??= Object.keys(fieldRank).length;
      if (spec?.type !== FIELD_TYPES.ITEM) continue;
      refFields.add(name);
      if (spec.scope === FIELD_SCOPES.ENTRY) entryRefFields.add(name);
    }
  }
  const allGroups = groupEntries(vocabularies);
  // An entry with no form at all has nothing to be looked up by, and FLEx
  // would reject it. Drop it rather than write an empty headword, and say so.
  // Dropped before the ids are handed out, so no relation can name one.
  const groups = allGroups.filter((g) => g.items.some((i) => scalar(i.form)));
  const formless = allGroups.length - groups.length;
  const fields = { analysisLang, refFields, fieldLangs, fieldRoles, fieldRank };
  // Every item a reference names. An empty sense is written anyway when
  // something points at it, since the alternative is a ref naming nothing.
  const referenced = new Set();
  for (const g of groups) {
    for (const it of g.items) {
      for (const r of partitionMetadata(it.metadata, fields).relations) {
        referenced.add(r.target);
      }
    }
  }
  const ctx = {
    referenced,
    vern,
    ...fields,
    entryRefFields,
    liftIds: assignLiftIds(groups),
    // The number the app shows, for every entry spelled like another.
    homographs: new Map(
      vocabularies.flatMap((vocab) => [...buildHomographNumbers(vocab.items || [])]),
    ),
    relationTypes: new Set(),
    posValues: new Set(),
    customNames: new Set(),
    exampleTexts,
    unresolved: { count: 0 },
    homeless: [],
  };
  const typesOf = new Map(vocabularies.map((vocab) => [vocab, fieldTypesOf(vocab, fields)]));
  const warnings = [];

  const entries = [];
  let senseCount = 0;
  for (const group of groups) {
    const { lines, senses } = entryXml('  ', group, {
      ...ctx,
      fieldTypes: typesOf.get(group.vocab),
    });
    entries.push(...lines);
    senseCount += senses;
  }
  if (formless > 0) {
    warnings.push(
      message(
        '{n, plural, one {# lexicon entry has no form and was left out of the .lift file.} other {# lexicon entries have no form and were left out of the .lift file.}}',
        { n: formless },
      ),
    );
  }

  if (ctx.unresolved.count > 0) {
    const n = ctx.unresolved.count;
    warnings.push(
      message(
        '{n, plural, one {# example could not be read from the document it points into and was left out of the .lift file.} other {# examples could not be read from the document they point into and were left out of the .lift file.}}',
        { n },
      ),
    );
  }

  if (ctx.homeless.length > 0) {
    warnings.push(
      message(
        '{n, plural, one {# value FLEx has no place for was left out of the .lift file: {fields}.} other {# values FLEx has no place for were left out of the .lift file: {fields}.}}',
        { n: ctx.homeless.length, fields: [...new Set(ctx.homeless)].join(', ') },
      ),
    );
  }

  const declared = [
    ...(ctx.posValues.size ? [['grammatical-info', ctx.posValues]] : []),
    ...(ctx.relationTypes.size ? [['lexical-relation', ctx.relationTypes]] : []),
  ];
  const ranges = declared.length ? rangesXml(declared, analysisLang) : null;
  const header = [];
  if (ranges && rangesHref) {
    header.push(
      '    <ranges>',
      ...declared.map(
        ([id]) => `      <range id="${xmlEscape(id)}" href="${xmlEscape(rangesHref)}"/>`,
      ),
      '    </ranges>',
    );
  }
  if (ctx.customNames.size) {
    // Field definitions are descriptive: the <field type> instances carry the
    // data. FLEx decides for itself whether an unrecognized one lands in a
    // custom field or in import residue.
    header.push('    <fields>');
    for (const name of [...ctx.customNames].sort(byCodePoint)) {
      header.push(
        `      <field tag="${xmlEscape(name)}">`,
        ...multitext('        ', [[analysisLang, `${name}, exported from Plaid.`]]),
        '      </field>',
      );
    }
    header.push('    </fields>');
  }

  const lift = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<lift version="${LIFT_VERSION}" producer="plaid-igt">`,
    ...wrap('  ', 'header', header),
    ...entries,
    '</lift>',
    '',
  ].join('\n');

  return {
    lift,
    ranges,
    entryCount: groups.length,
    senseCount,
    warnings,
  };
}
