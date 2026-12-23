// The FLEx import's decisions that need no server: the fields, writing
// systems and document metadata a read implies (deriveImportConfig), the
// provenance a FLEx analysis carries, and the morph type an entry gives its
// senses. The planner (plan.js) and the review screen read these, and the
// converter through both.

import { stampInferred } from '../../../client/provenance.js';
import { SENTENCE_ROLES } from '../../domain/igtConfig.js';
import { withLangSuffix } from '../../domain/fieldNames.js';
import { pickEn, posName } from './fwdataParser.js';

// Everything a word carries comes out of ONE WfiAnalysis: its gloss, its
// category, and the morph bundles the segmentation is built from. FLEx records
// whether a person approved that analysis or whether only its parser proposed
// it (agent evaluations, see isHumanApproved in fwdataParser). An unapproved
// one is machine work nobody has checked, and imports as exactly that: violet
// in the grid, reachable by the review sweep, settled by editing or confirming
// it. An approved one is a person's work and carries no stamp, like anything
// typed by hand.
//
// Span-level stamping was left out of the 2026-06-11 import round because the
// island had no confirm-on-touch for spans and a stamp would have gone stale on
// the first human edit. `mutations/spans.js` merges `doc.editStamp` into every
// span edit now, so that reason is gone.
//
// Sentence-scope values (free and literal translations, notes) hang off the
// SEGMENT rather than an analysis and have no approval to read, so they are
// never stamped.
//
// The source names the FLEx agent that proposed it where FLEx says which
// ("flex-import:M3Parser"), which is the app-specific id shape the provenance
// convention already documents. Several agents join with "+", sorted, so the
// same project always yields the same string.
export const flexSource = (word) => {
  const agents = word?.machineAgents ?? [];
  return agents.length ? `flex-import:${agents.join('+')}` : 'flex-import';
};

// Only where FLEx POSITIVELY says a machine produced it, which means a
// non-human agent approved the analysis. An analysis FLEx records no opinion
// on at all is not evidence of a machine: `inferred` means "a machine wrote
// this", and claiming it without a parser behind it would assert more than the
// source says. Across the sample backups every analysis attached to a text is
// either human-approved or unevaluated, so this is rare in practice: FLEx's
// parser proposes into the wordform inventory and a person attaches one.
export const unapprovedStamp = (word) =>
  word && word.approved === false && word.morphemes && word.machineAgents?.length
    ? stampInferred(flexSource(word))
    : null;

/**
 * senseGuid -> the morph type the entry gives it, mirroring the way `entryMeta`
 * stamps `morphType` on every item an entry becomes. Keyed by each sense's guid
 * AND by the entry's own, since a one-sense entry is linked by either.
 *
 * A morpheme linked to a typed entry goes by the entry's type and stores none
 * of its own (derive.js `effectiveMorphType`).
 */
export const senseMorphTypes = (lexicon) => {
  const out = new Map();
  for (const entry of lexicon || []) {
    const type = entry?.morphType;
    if (type == null || type === '') continue;
    if (entry.guid) out.set(entry.guid, type);
    for (const sense of entry.senses || []) if (sense?.guid) out.set(sense.guid, type);
  }
  return out;
};

/**
 * A lexicon key for an analysis writing system: the primary ws keeps the bare
 * built-in key (`gloss`), whose language the vocab's field schema records, and
 * every other one carries its tag (`gloss (ru)`). Annotation fields are named
 * by their own rule in deriveImportConfig.
 */
export const entryKey = (base, ws, primaryWs) =>
  ws === primaryWs ? base : withLangSuffix(base, ws);

/**
 * Derive the wizard pre-fill from a parse: orthographies, annotation fields
 * (one per analysis ws that actually occurs), document metadata fields, and
 * the field→(scope, ws) mapping the engine later imports values through.
 *
 * opts.analysisWss: restrict annotation fields (and lexicon glosses /
 * definitions) to these analysis writing systems (default: every ws that
 * occurs in the data).
 * opts.lexiconFields: names of the other FLEx lexicon fields (Comment,
 * GeneralNote and so on, listed in ir.lexiconFields) to import as vocab item fields
 * (default: none).
 * opts.lexiconGlossWs: the language of the Gloss field of the lexicon being
 * added to, where it records one (default: the primary analysis language).
 * opts.posWs: which of ir.posWss the parts of speech are read in (default:
 * the one the file names its own categories in).
 */
// FLEx pins each custom field to one writing system in <CustomField
// wsSelector>: -1 analysis, -2 vernacular, and the plural -3..-6 forms of the
// same two. That is the writing system of the field's bare key, and the only
// record of what language a value with no writing system of its own is in,
// which the LIFT export needs to tag the <form>. Lexicon classes only.
const VERNACULAR_SELECTORS = new Set(['-2', '-4', '-6']);

function customFieldWritingSystems(ir, baselineWs, primaryAnalysisWs) {
  const out = {};
  for (const f of ir?.customFields ?? []) {
    if (f?.class !== 'LexEntry' && f?.class !== 'LexSense') continue;
    if (!f?.name) continue;
    out[f.name] = VERNACULAR_SELECTORS.has(String(f.wsSelector)) ? baselineWs : primaryAnalysisWs;
  }
  return out;
}

export function deriveImportConfig(ir, build, opts = {}) {
  const wsAllowed = opts.analysisWss ? new Set(opts.analysisWss) : null;
  // The first analysis writing system the person KEPT. Reading the file's own
  // first one whatever they ticked gave the bare `gloss` key to a language
  // the import was leaving out: every entry's built-in gloss came back empty,
  // the kept glosses went to a field declared not to show, and the project
  // recorded the dropped language as its own.
  const analysisWss = ir.writingSystems.analysis;
  const primaryAnalysisWs =
    analysisWss.find((ws) => !wsAllowed || wsAllowed.has(ws)) ?? analysisWss[0] ?? 'en';
  const perWs = [];
  // A field only for a language the texts being imported have a value in: the
  // files may hold it in a text left out.
  const words = build.documents.flatMap((d) => d.words);
  const sentences = build.documents.flatMap((d) => d.sentences ?? []);
  const inTexts = {
    wordGloss: words.map((w) => w.gloss),
    morphGloss: words.flatMap((w) => (w.morphemes ?? []).map((m) => m.gloss)),
    freeTranslation: sentences.map((s) => s.freeTranslation),
    literalTranslation: sentences.map((s) => s.literalTranslation),
    note: sentences.flatMap((s) => s.notes),
  };
  const addField = (kind, scope, base, wss) => {
    for (const ws of wss) {
      if (wsAllowed && !wsAllowed.has(ws)) continue;
      if (!inTexts[kind].some((m) => m?.[ws])) continue;
      perWs.push({ kind, scope, ws, base });
    }
  };
  // A part of speech is read as the category's English abbreviation when it
  // has one (pickEn), else its first form, so that is the language the POS
  // fields are in. It is recorded because it is NOT the primary analysis
  // language in general: the first real user glosses in Papuan Malay and names
  // her categories in English only, and FLEx matches an imported `pos` against
  // its categories in the writing system the file claims, creating a new
  // category when nothing matches.
  // A file says which writing systems it names its categories in (`posWss`,
  // most used first) and which of them it reads as its own (`posWs`). The two
  // are the same category, so exactly one is read, and `opts.posWs` is the
  // review screen's answer to which.
  const posWss = ir.posWss ?? (ir.posWs ? [ir.posWs] : []);
  const posWs =
    (opts.posWs && posWss.includes(opts.posWs) ? opts.posWs : null) ??
    ir.posWs ??
    (analysisWss.includes('en') && (!wsAllowed || wsAllowed.has('en')) ? 'en' : primaryAnalysisWs);
  addField('wordGloss', 'Word', 'Gloss', ir.wsUsage.wordGloss);
  if (build.documents.some((d) => d.words.some((w) => posName(w.pos, posWs)))) {
    perWs.push({ kind: 'wordPos', scope: 'Word', ws: posWs, name: 'POS' });
  }
  addField('morphGloss', 'Morpheme', 'Gloss', ir.wsUsage.morphGloss);
  if (
    build.documents.some((d) =>
      d.words.some((w) => w.morphemes?.some((m) => posName(m.pos, posWs))),
    )
  ) {
    perWs.push({ kind: 'morphPos', scope: 'Morpheme', ws: posWs, name: 'POS' });
  }
  addField('freeTranslation', 'Sentence', 'Translation', ir.wsUsage.freeTranslation);
  // i18n-ignore: a field name, stored in the project
  addField('literalTranslation', 'Sentence', 'Literal Translation', ir.wsUsage.literalTranslation);
  addField('note', 'Sentence', 'Note', ir.wsUsage.note);
  // Every field carries its tag once the import makes fields in more than one
  // language ("Gloss (pmy)" beside "Gloss (en)"), and none when there is only
  // one. None of them is the default: each records its own language
  // (config.igt.lang), and a bare name among tagged ones left the reader to
  // guess which it was. Which analysis writing system FLEx happens to list
  // first means nothing to a person reading the fields. The CLDF importer
  // names its translations by the same rule.
  const languages = new Set(perWs.filter((f) => f.base).map((f) => f.ws));
  // Each gloss field pairs with the lexicon's gloss in its language, the key
  // the lexicon import writes it under, and each POS field with `pos`.
  const lexiconFieldOf = ({ kind, ws }) =>
    kind === 'wordGloss' || kind === 'morphGloss'
      ? entryKey('gloss', ws, opts.lexiconGlossWs ?? primaryAnalysisWs)
      : kind === 'wordPos' || kind === 'morphPos'
        ? 'pos'
        : null;
  // Each sentence field's role is the FLEx item it holds.
  const sentenceRoleOf = ({ kind }) =>
    ({
      freeTranslation: SENTENCE_ROLES.TRANSLATION,
      literalTranslation: SENTENCE_ROLES.LITERAL_TRANSLATION,
      note: SENTENCE_ROLES.NOTE,
    })[kind] ?? null;
  const fields = perWs.map(({ base, ...f }) => ({
    ...(base ? { ...f, name: languages.size > 1 ? withLangSuffix(base, f.ws) : base } : f),
    lexiconField: lexiconFieldOf(f),
    ...(f.scope === 'Sentence' ? { sentenceRole: sentenceRoleOf(f) } : {}),
  }));

  // Alternate text titles (e.g. the English names of vernacular-titled texts)
  // and the abbreviations. A document field records no language of its own,
  // so its name is the only place to say which one it is in, and each is
  // tagged even where there is only one: a bare "Abbreviation" would go back
  // to FLEx under whatever tag the export uses for glosses.
  const titleWss = new Set();
  const abbrWss = new Set();
  for (const d of build.documents) {
    for (const ws of Object.keys(d.names)) {
      if (d.names[ws] !== d.name) titleWss.add(ws);
    }
    for (const [ws] of abbreviationsOf(d)) abbrWss.add(ws);
  }
  // Every text carries these three itself, so they are offered whether or not
  // this import fills them. Everything else is declared only where a text has
  // it: an empty "Abbreviation (nl)" beside a filled "Abbreviation (en)" reads
  // as a mistake, and the notebook fields exist only for a text given a record.
  const filled = new Set(build.documents.flatMap((d) => Object.keys(documentMetadataOf(d))));
  const taggedOf = (base) =>
    [...filled].filter((name) => name.startsWith(`${base} (`)).map((name) => ({ name }));
  const documentMetadata = [
    ...[...titleWss].map((ws) => ({ name: withLangSuffix('Title', ws) })),
    ...[...abbrWss].map((ws) => ({ name: withLangSuffix('Abbreviation', ws) })),
    { name: 'Source' },
    ...taggedOf('Source'),
    { name: 'Description' },
    ...taggedOf('Description'),
    { name: 'Genre' },
    ...NOTEBOOK_FIELDS.filter((name) => filled.has(name)).map((name) => ({ name })),
  ];

  return {
    // {ws, name}: ws is the FLEx writing-system tag, name the (renamable)
    // plaid orthography name shown in the UI.
    orthographies: build.orthographyWss.map((ws) => ({ ws, name: ws })),
    customFieldWs: customFieldWritingSystems(ir, build.baselineWs, primaryAnalysisWs),
    fields,
    documentMetadata,
    primaryAnalysisWs,
    posWs,
    lexiconFields: opts.lexiconFields ?? [],
    baselineWs: build.baselineWs,
  };
}

// What a text's notebook record contributes, in the order FLEx's Info tab
// shows it. Named as FLEx labels them: "Sources" is the record's own list of
// people, beside the text's own "Source" string.
const NOTEBOOK_FIELDS = [
  'Researchers',
  'Sources',
  'Participants',
  'Locations',
  'Anthropology Categories', // i18n-ignore: a metadata field name, stored in the project
];

/**
 * Roled participant groups → "Ana, Bo; Narrator: Cy". FLEx groups participants
 * by the role they played, and the group with no role is a plain list.
 */
const participantsText = (groups) =>
  groups
    .map((g) => (g.role ? `${g.role}: ${g.people.join(', ')}` : g.people.join(', ')))
    .join('; ');

/**
 * A text's abbreviations as [ws, abbreviation], one per distinct string: the
 * same string in two writing systems is one fact and is kept once, under the
 * first writing system FLEx lists it in.
 */
const abbreviationsOf = (doc) => {
  const seen = new Set();
  return Object.entries(doc.abbreviations || {}).filter(([, abbr]) => {
    if (!abbr || seen.has(abbr)) return false;
    seen.add(abbr);
    return true;
  });
};

/**
 * A text's Source or Description: the bare field, and one for each other
 * writing system that says something else ("Source (pt)").
 */
const inEachWs = (name, texts) => {
  if (!texts) return {};
  const main = pickEn(texts);
  const out = { [name]: main };
  const seen = new Set([main]);
  for (const [ws, text] of Object.entries(texts)) {
    if (seen.has(text)) continue;
    seen.add(text);
    out[withLangSuffix(name, ws)] = text;
  }
  return out;
};

/** Flatten a document's FLEx metadata onto the configured metadata fields. */
export function documentMetadataOf(doc) {
  const md = {};
  for (const [ws, title] of Object.entries(doc.names)) {
    if (title !== doc.name) md[withLangSuffix('Title', ws)] = title;
  }
  for (const [ws, abbr] of abbreviationsOf(doc)) md[withLangSuffix('Abbreviation', ws)] = abbr;
  Object.assign(md, inEachWs('Source', doc.source), inEachWs('Description', doc.description));
  if (doc.genres?.length) md.Genre = doc.genres.join(', ');
  const nb = doc.notebook;
  if (nb) {
    if (nb.researchers.length) md.Researchers = nb.researchers.join(', ');
    if (nb.sources.length) md.Sources = nb.sources.join(', ');
    if (nb.participants.length) md.Participants = participantsText(nb.participants);
    if (nb.locations.length) md.Locations = nb.locations.join(', ');
    // i18n-ignore: a metadata field name, stored in the project
    if (nb.anthroCodes.length) md['Anthropology Categories'] = nb.anthroCodes.join(', ');
  }
  return md;
}
