// FLEx interlinear XML (.flextext) serialization. Structure verified against
// FieldWorks' FlexInterlinear.xsd:
//
//   <document version="2">
//     <interlinear-text>                          (1..n per document)
//       <item type="title|title-abbreviation|source|comment">
//       <paragraphs><paragraph><phrases>
//         <phrase media-file? begin-time-offset? end-time-offset? speaker?>
//           <item type="segnum">
//           <words>
//             <word><item type="txt">…<morphemes><morph type="…"><item …/></morph></morphemes></word>
//             <word><item type="punct">…</word>
//           </words>
//           <item type="gls|lit|note">            (trailing translations)
//         </phrase>
//       </phrases></paragraph></paragraphs>
//       <languages><language lang vernacular?/>
//       <media-files><media guid location/>          (when timed + media)
//     </interlinear-text>
//   </document>
//
// Every <item> carries type + lang. <morph type> takes exactly the FLEx
// MoMorphType names, matching our metadata.morphType inventory
// (FLEX_MORPH_TYPES) 1:1, and the attribute is omitted when absent or invalid.
// GUIDs are always omitted (FLEx creates fresh objects on import).
//
// Morpheme forms go out WITH their affix markers ("-ar", "=ni"), which is what
// FLEx's own export writes and what its importer compares against. Plaid still
// never stores a marker: they are put back on here, at the boundary, from the
// morph type. See decorateWithAffixMarkers.
// Missing/empty values omit the <item> entirely; odd configs must degrade,
// not throw.
//
// A morpheme in several pieces (ui/domain/pieces.js) is one <morph> a piece,
// in the order they are said, as FieldWorks writes a circumfix: "ge-" typed
// prefix and "-t" typed suffix, each with the morpheme's gloss and the one
// entry's citation form, which our own import joins them by.
//
// options (from the export preset):
//   langs: { baseline, analysis, orthographies: {name→tag}, fieldOverrides: {field→tag} }
//   fieldLangs: {"<scope>:<field>"→tag} — what each field RECORDS, read from
//     the project at run time rather than frozen into the preset. A field with
//     neither an override nor a recorded language goes out under the tag in its
//     own name ("Gloss (nl)"), else `analysis`.
//   fieldMap: { sentence: {field→'gls'|'lit'|'note'}, word: {field→'gls'|'pos'},
//               morpheme: {field→'gls'|'msa'} }   (unmapped fields are omitted)
//   citationForms: bool   — emit <item type="cf"> (and "hn") for a linked morpheme

import { FLEX_MORPH_TYPES, decorateWithAffixMarkers, isClitic } from '../domain/affixMarkers.js';
import { piecesInOrder } from '../domain/igtExport.js';
import { flexTypeOfPiece, formForFlex } from '../domain/flexPieces.js';
import { pieceGapsOf } from '../../ui/domain/pieces.js';
import { hasValidTimes } from '../domain/alignmentTimes.js';
import { lexiconViewOf } from '../domain/vocabLookup.js';
import { buildHomographNumbers } from '../domain/vocabDictionary.js';
import { resolveFieldLang, writingSystemTag } from '../domain/fieldNames.js';
import { userMetadata } from '../../ui/domain/textDirection.js';
import { provState } from '../../client/provenance.js';
import { xmlEscape } from './xml.js';
import { isPictograph, isPunctOrSymbol } from '../../ui/domain/punctuationClasses.js';
import {
  containedIn,
  phraseTimingFor,
  sentenceSpeaker,
  sentenceTiming,
} from '../domain/sentenceSegments.js';

// ---- lang resolution -------------------------------------------------------

const baselineLang = (options) => writingSystemTag(options?.langs?.baseline) || 'und';
const analysisLang = (options) => writingSystemTag(options?.langs?.analysis) || 'en';

// A field's own writing system, most trustworthy first: the preset's override,
// then what the FIELD ITSELF records (config.igt.lang, which an importer that
// knew writes), then the one analysis tag. Never the field's name
// (resolveFieldLang in fieldNames.js).
//
// Without this every translation and gloss went out under one lang, and FLEx
// keeps one form per writing system, so two of three translations were
// silently dropped on import.
const fieldLang = (options, scope, field) =>
  resolveFieldLang(
    {
      overrides: options?.langs?.fieldOverrides,
      fieldLangs: options?.fieldLangs,
      analysis: options?.langs?.analysis,
    },
    scope,
    field,
  );

// The <item type> a field may take, per annotation scope. Shared by the writers
// and by the <languages> census so the two cannot disagree about which fields
// are actually exported.
const ITEM_TYPES_BY_SCOPE = {
  sentence: ['gls', 'lit', 'note'],
  word: ['gls', 'pos'],
  morpheme: ['gls', 'msa'],
};

/** The mapped fields of one scope, as [field, type] pairs. */
const mappedFields = (options, scope) =>
  Object.entries(options?.fieldMap?.[scope] || {}).filter(([, type]) =>
    ITEM_TYPES_BY_SCOPE[scope].includes(type),
  );

// A document metadata field FLEx has a text field for goes out as the item
// type that lands it there on import: Abbreviation and Source are the Info
// tab's own, and "comment" is what FLEx calls a text's Description. Verified
// against FieldWorks' InterlinearObjects.cs, which maps the two directions
// with this same table. Which field is which is the preset's `metadataMap`
// ({field: {type, lang?}}, proposed from the names when the preset is made,
// see presets.js), never the field's name. Everything the map leaves out
// becomes a comment naming the field it came from, which is the only place a
// .flextext has to put it.
const METADATA_ITEM_TYPES = ['title', 'title-abbreviation', 'source', 'comment'];

// What separates the fields sharing one comment. A newline is what it wants to
// be, and FLEx does store one, but its Info tab draws a comment on a single
// line and everything past the newline is invisible there. Wide enough to read
// against a participant list, which uses "," and ";" of its own.
const COMMENT_SEP = ' | ';

/**
 * A document's metadata as <interlinear-text> items.
 *
 * Every comment for one writing system is written as ONE item, the fields it
 * holds separated by COMMENT_SEP. FLEx keeps a single comment per writing
 * system and sets it from each item in turn, so a second comment item does not
 * join the first, it replaces it: a text with a genre and three notebook
 * fields would arrive in FLEx carrying only the last of them.
 *
 * A mapped field goes out in the language the map gives it, else the
 * baseline's for a title, which is the text's own, and the analysis one for
 * the rest.
 */
const metadataItems = (indent, metadata, options) => {
  const lines = [];
  const comments = new Map(); // lang → [line]
  const comment = (lang, text) => comments.set(lang, [...(comments.get(lang) ?? []), text]);
  const map = options?.metadataMap || {};
  for (const [key, value] of Object.entries(userMetadata(metadata))) {
    if (value == null || value === '') continue;
    const mapped = map[key];
    const type = METADATA_ITEM_TYPES.includes(mapped?.type) ? mapped.type : null;
    const lang =
      (typeof mapped?.lang === 'string' && mapped.lang.trim()) ||
      (type === 'title' ? baselineLang(options) : analysisLang(options));
    if (!type) comment(analysisLang(options), `${key}: ${value}`);
    else if (type === 'comment') comment(lang, String(value));
    else lines.push(...item(indent, type, lang, value));
  }
  for (const [lang, texts] of comments)
    lines.push(...item(indent, 'comment', lang, texts.join(COMMENT_SEP)));
  return lines;
};

// ---- element builders (each returns [] or [lines]) -------------------------

const item = (indent, type, lang, value, status = null) => {
  if (value == null || value === '') return [];
  const statusAttr = status ? ` analysisStatus="${status}"` : '';
  return [
    `${indent}<item type="${xmlEscape(type)}" lang="${xmlEscape(writingSystemTag(lang))}"${statusAttr}>${xmlEscape(value)}</item>`,
  ];
};

// Unreviewed work goes to FLEx as a guess (Luke, 2026-09-17): a machine's as
// guessByStatisticalAnalysis, a contributor's as guess. Human and verified
// work carries no status, which FLEx reads as humanApproved. When one mark
// covers both kinds, the machine's wins. Takes provState values.
function guessStatus(states) {
  let status = null;
  for (const state of states) {
    if (state === 'machine') return 'guessByStatisticalAnalysis';
    if (state === 'contributed') status = 'guess';
  }
  return status;
}

// The status of a word's <morphemes>: its morphemes, their written
// annotations and, when cf is written, their lexicon links.
function morphemesStatus(morphemes, options) {
  const states = [];
  const fields = mappedFields(options, 'morpheme');
  for (const m of morphemes) {
    if (!m.virtual) states.push(provState(m.metadata));
    for (const [field] of fields) {
      const ann = m.annotations?.[field];
      if (ann?.value != null && ann.value !== '') states.push(provState(ann.metadata));
    }
    if (options?.citationForms && m.vocabItem?.prov) states.push(m.vocabItem.prov);
  }
  return guessStatus(states);
}

// The morphs of a word: its pieces in the order they are said, each with the
// type FLEx gives it, which is the morpheme's own for one in one piece.
const morphsOf = (morphemes) => {
  const said = piecesInOrder(morphemes);
  const count = (i) => said.filter((p) => p.morpheme === i).length;
  return said.map((p) => ({
    ...p,
    morphType:
      p.gapBefore || p.gapAfter ? flexTypeOfPiece(p.piece, count(p.morpheme)) : p.morphType,
  }));
};

// A morph's txt as FLEx writes it, with the "=" typed before it
// (`typedBefore`) as its leading marker.
const morphTxt = (morph, typedBefore) =>
  decorateWithAffixMarkers(morph.morphType, morph.text, { equalsBefore: typedBefore });

// Whether a "=" typed before each morph of a word is written in front of it:
// not before the first, not where the morph before already ends in "=" (a
// proclitic), so the boundary is written once (REV-CLITIC CL-10), and only on
// a morph with no type or a clitic's. A morph FLEx types as no clitic keeps
// its own markers and loses the "=", which FLEx cannot say (CL-14, a loss the
// round-trip parity ruling accepts).
const typedBeforeEach = (morphs) => {
  let prev = '';
  return morphs.map((morph, i) => {
    const type = morph.morphType;
    const typed =
      i > 0 &&
      morph.equalsBefore &&
      (type == null || isClitic(type)) &&
      !String(prev ?? '').endsWith('=');
    prev = morphTxt(morph, typed);
    return typed;
  });
};

// The morphemes with no type in words of two or more: a "-" records nothing,
// and FLEx reads a morph with no type as a stem. The export says how many
// (H5-7). One in several pieces goes out typed by its pieces.
export const untypedInLongerWords = (doc) => {
  let n = 0;
  for (const s of doc?.sentences || []) {
    for (const w of s.tokens || []) {
      const ms = (w.morphemes || []).filter((m) => !m.virtual);
      if (ms.length < 2) continue;
      for (const m of ms) if (!m.morphType && !pieceGapsOf(m.metadata)) n++;
    }
  }
  return n;
};

function morphXml(indent, morph, options, lex, typedBefore) {
  const { m, morphType } = morph;
  const typeAttr = FLEX_MORPH_TYPES.includes(morphType) ? ` type="${xmlEscape(morphType)}"` : '';
  const lines = [`${indent}<morph${typeAttr}>`];
  // Decorated, because that is what FLEx writes in its own export and what its
  // allomorph lookup compares against.
  lines.push(...item(`${indent}  `, 'txt', baselineLang(options), morphTxt(morph, typedBefore)));
  if (options?.citationForms && m?.vocabItem) {
    // FLEx matches <item type="cf"> against the entry's LEXEME form, decorated
    // with its affix markers. BIRDInterlinearImporter.cs is explicit about it:
    // "cf records the lexeme, not the headword/citation form (in spite of the
    // name)", compared as DecorateFormWithAffixMarkers(LexemeFormOA.MorphTypeRA,
    // LexemeFormOA.Form). So this is NOT the vocab item's form, which the
    // .fwbackup importer set to the CITATION form. Across the sample corpus the
    // two differ for 29% of entries (59% in Sena), and every one of those would
    // have failed to link.
    // The linked item may be a sense: the lexeme form and the homograph
    // number are the headword's, and the morph type is the sense's own or,
    // failing that, the headword's. Failing THAT, the morpheme's own type,
    // so `cf` and `txt` can never disagree about what kind of morph this is:
    // an undecorated cf beside a decorated txt matches nothing in FLEx.
    const entry = lex?.(m.vocabItem) ?? { root: m.vocabItem, morphType: null };
    const meta = m.vocabItem.metadata ?? {};
    const rootMeta = entry.root?.metadata ?? {};
    const lexeme = meta.lexemeForm ?? rootMeta.lexemeForm ?? entry.root?.form ?? m.vocabItem.form;
    const lexemeType = entry.morphType ?? meta.morphType ?? m.morphType ?? null;
    lines.push(
      ...item(
        `${indent}  `,
        'cf',
        baselineLang(options),
        // With the typed "=" txt writes, so the two agree.
        decorateWithAffixMarkers(lexemeType, formForFlex(lexemeType, lexeme), {
          equalsBefore: typedBefore,
        }),
      ),
    );
    // Narrows the match when entries share a lexeme form. FLEx reads a missing
    // hn as 0 and falls back to the unfiltered set, so omitting it is safe.
    // The number FieldWorks gives the entry (see lexiconResolver).
    const hn = entry.homograph;
    if (hn) {
      lines.push(...item(`${indent}  `, 'hn', analysisLang(options), String(hn)));
    }
  }
  for (const [field, type] of mappedFields(options, 'morpheme')) {
    lines.push(
      ...item(
        `${indent}  `,
        type,
        fieldLang(options, 'Morpheme', field),
        m?.annotations?.[field]?.value,
      ),
    );
  }
  lines.push(`${indent}</morph>`);
  return lines;
}

function wordXml(indent, token, options, lex) {
  const lines = [`${indent}<word>`];
  lines.push(...item(`${indent}  `, 'txt', baselineLang(options), token.content));
  // Alternate orthographies are alternate vernacular writing systems: extra
  // txt items in their own lang — the exact inverse of the .fwbackup import.
  for (const [name, tag] of Object.entries(options?.langs?.orthographies || {})) {
    if (!tag) continue;
    lines.push(...item(`${indent}  `, 'txt', tag, token.orthographies?.[name]));
  }
  for (const [field, type] of mappedFields(options, 'word')) {
    lines.push(
      ...item(
        `${indent}  `,
        type,
        fieldLang(options, 'Word', field),
        token.annotations?.[field]?.value,
        guessStatus([provState(token.annotations?.[field]?.metadata)]),
      ),
    );
  }
  const morphemes = token.morphemes || [];
  if (morphemes.length) {
    const status = morphemesStatus(morphemes, options);
    lines.push(`${indent}  <morphemes${status ? ` analysisStatus="${status}"` : ''}>`);
    const morphs = morphsOf(morphemes);
    const typed = typedBeforeEach(morphs);
    morphs.forEach((morph, i) =>
      lines.push(...morphXml(`${indent}    `, morph, options, lex, typed[i])),
    );
    lines.push(`${indent}  </morphemes>`);
  }
  lines.push(`${indent}</word>`);
  return lines;
}

// Punctuation and symbols, minus emoji: the app's rule for a word it skips
// (domain/igtConfig.js), from its table.
const isPunct = (c) => isPunctOrSymbol(c) && !isPictograph(c);

/**
 * Text no word covers, written as one trimmed <item type="punct"> (FLEx's
 * spacing rule and our reader join it to its neighbours), with one exception.
 * In a sentence that has words, a run with whitespace or the phrase's edge on
 * both sides that holds a letter, digit or other word character is an
 * unanalyzed word of its own, <item type="txt"> with no morphemes, its leading
 * and trailing punctuation left outside it. Written as punctuation, such a run
 * was joined to the word before it when FLEx or the import rebuilt the phrase,
 * so "miro talu" with "talu" outside every word read back as "mirotalu".
 *
 * A run that touches a word ("g" between "tan" and "at" in "tangat") stays
 * punctuation, so it is joined back where it was. So does every gap of a
 * sentence with no words, which comes back as it went out, and a run of
 * format characters alone (U+200F, U+200D).
 *
 * `edges`: whether the gap begins at the phrase's start and ends at its end,
 * and whether the sentence has words.
 */
function gapXml(indent, content, options, { atStart, atEnd, hasWords }) {
  const text = String(content ?? '');
  const word = (type, value) => {
    const trimmed = value.trim();
    if (trimmed === '') return [];
    return [
      `${indent}<word>`,
      ...item(`${indent}  `, type, baselineLang(options), trimmed),
      `${indent}</word>`,
    ];
  };
  if (!hasWords) return word('punct', text);
  const chars = (s) => [...s];
  const lines = [];
  let from = 0;
  for (const run of text.matchAll(/\S+/gu)) {
    const begin = run.index;
    const end = begin + run[0].length;
    const free = (begin > 0 || atStart) && (end < text.length || atEnd);
    if (!free) continue;
    // The run without its leading and trailing punctuation, by UTF-16 offset.
    const cps = chars(run[0]);
    let lead = 0;
    while (lead < cps.length && isPunct(cps[lead])) lead++;
    let trail = cps.length;
    while (trail > lead && isPunct(cps[trail - 1])) trail--;
    const core = cps.slice(lead, trail);
    if (!core.some((c) => !/\p{Cf}/u.test(c))) continue;
    const coreBegin = begin + cps.slice(0, lead).join('').length;
    const coreEnd = coreBegin + core.join('').length;
    lines.push(...word('punct', text.slice(from, coreBegin)), ...word('txt', core.join('')));
    from = coreEnd;
  }
  lines.push(...word('punct', text.slice(from)));
  return lines;
}

// ---- time alignment --------------------------------------------------------
// flextext can express alignment only at phrase granularity (begin/end-time-
// offset attributes, FLEx's ELAN interop). We emit timings only where they are
// truthful: a sentence gets the span of the alignment tokens inside it, else the
// times of the one token that contains it. A partial overlap is skipped, since
// alignment is never invented. Times are stored in seconds (metadata.timeBegin/timeEnd);
// FLEx/ELAN expect integer milliseconds.

function phraseXml(
  indent,
  sentence,
  segnum,
  options,
  timing = null,
  mediaGuid = null,
  speaker = null,
  lex = null,
) {
  const timeAttrs = timing
    ? `${mediaGuid ? ` media-file="${xmlEscape(mediaGuid)}"` : ''}` +
      ` begin-time-offset="${timing.beginMs}" end-time-offset="${timing.endMs}"`
    : '';
  const speakerAttr = speaker ? ` speaker="${xmlEscape(speaker)}"` : '';
  const lines = [`${indent}<phrase${timeAttrs}${speakerAttr}>`];
  lines.push(...item(`${indent}  `, 'segnum', analysisLang(options), String(segnum)));
  lines.push(`${indent}  <words>`);
  const pieces = sentence.pieces || (sentence.tokens || []).map((t) => ({ type: 'token', ...t }));
  const hasWords = pieces.some((p) => p.type === 'token');
  pieces.forEach((piece, i) => {
    if (piece.type === 'token') lines.push(...wordXml(`${indent}    `, piece, options, lex));
    else {
      const edges = { atStart: i === 0, atEnd: i === pieces.length - 1, hasWords };
      lines.push(...gapXml(`${indent}    `, piece.content, options, edges));
    }
  });
  lines.push(`${indent}  </words>`);
  for (const [field, type] of mappedFields(options, 'sentence')) {
    lines.push(
      ...item(
        `${indent}  `,
        type,
        fieldLang(options, 'Sentence', field),
        sentence.annotations?.[field]?.value,
      ),
    );
  }
  lines.push(`${indent}</phrase>`);
  return lines;
}

// Group sentences into paragraphs: a new paragraph starts after a sentence
// whose text ends with a newline. Fallback (no body): one paragraph.
//
// This used to look for a newline BETWEEN two sentences, where there is never
// anything to find: the sentence layer is partitioning, so sentences tile the
// body with no gaps, and the newline that closes a paragraph belongs to the
// last sentence in it (the FLEx importer says so in as many words, and the
// ELAN importer joins utterances with a newline for this to read). Every
// export was therefore one paragraph holding every phrase.
//
// It matters beyond tidiness. FLEx derives a paragraph's segments from its
// text, so a paragraph holding phrases that no punctuation separates cannot
// keep them apart; on import FLEx writes its own segment-break character, U+00A7,
// into the baseline to preserve the division. One paragraph per unpunctuated
// phrase is how FieldWorks itself stores this material, and it needs no marker.
// A blank line is a paragraph too: FLEx keeps an empty paragraph for it, its
// own export writes one, and its line numbers count paragraphs, so a text
// with five blank lines that came back without them had every line after the
// first of them numbered one lower than the linguist's own copy. Each newline
// in the whitespace closing a paragraph beyond the first is one empty run.
function paragraphRuns(igtDoc) {
  const sentences = igtDoc.sortedSentences || [];
  if (!sentences.length) return [];
  const chars = [...(igtDoc.body ?? '')];
  const newlinesClosing = (stretch) => (/\s*$/.exec(stretch)[0].match(/\n/g) || []).length;
  const runs = [];
  // Blank lines before the first sentence.
  for (let k = 0; k < newlinesClosing(chars.slice(0, sentences[0].begin).join('')); k++) {
    runs.push([]);
  }
  runs.push([sentences[0]]);
  for (let i = 1; i < sentences.length; i++) {
    // From the previous sentence's start, so a newline inside it (a paragraph
    // FLEx never segmented) is not mistaken for the one that closes it.
    const upToHere = chars.slice(sentences[i - 1].begin, sentences[i].begin).join('');
    const breaks = newlinesClosing(upToHere);
    for (let k = 0; k < breaks; k++) runs.push([]);
    runs[runs.length - 1].push(sentences[i]);
  }
  return runs;
}

function languagesXml(indent, options) {
  const seen = new Set();
  const lines = [`${indent}<languages>`];
  const add = (given, vernacular) => {
    const tag = writingSystemTag(given);
    if (!tag || seen.has(tag)) return;
    seen.add(tag);
    lines.push(
      `${indent}  <language lang="${xmlEscape(tag)}"${vernacular ? ' vernacular="true"' : ''}/>`,
    );
  };
  add(baselineLang(options), true);
  for (const tag of Object.values(options?.langs?.orthographies || {})) add(tag, true);
  add(analysisLang(options), false);
  // Every writing system the fields themselves resolve to, not just the ones
  // named in the preset: a "Gloss (nl)" declares nl by its name alone.
  for (const scope of Object.keys(ITEM_TYPES_BY_SCOPE)) {
    const named = { sentence: 'Sentence', word: 'Word', morpheme: 'Morpheme' }[scope];
    for (const [field] of mappedFields(options, scope)) {
      add(fieldLang(options, named, field), false);
    }
  }
  lines.push(`${indent}</languages>`);
  return lines;
}

// The <media location> hint. The server's mediaUrl is the bare endpoint path
// (/api/v1/documents/<id>/media — no filename), so when its last segment
// carries no extension we fall back to the document name: a placeholder the
// user can name their media file after when placing it next to the .flextext
// (FLEx prompts to locate missing media on import either way).
const mediaLocationOf = (docData) => {
  const path = String(docData.mediaUrl).split(/[?#]/)[0];
  const base =
    path
      .split('/')
      .filter((s) => s !== '')
      .at(-1) ?? '';
  return base.includes('.') ? base : docData.name || base || 'media';
};

/**
 * A resolver from a linked item to the entry it belongs to, for `cf` and
 * `hn`: the headword (root) and the morph type the item goes by. Built once
 * per vocabulary of the document.
 */
const lexiconResolver = (vocabularies) => {
  const views = new Map();
  const homographs = new Map();
  for (const vocab of Object.values(vocabularies || {})) {
    const view = lexiconViewOf(vocab.items);
    views.set(vocab.id, view);
    // hn is a matching key, not the app's number. FieldWorks numbers
    // homographs by citation form (the item's form; the lexeme form when there
    // is none) within a morph-type class, and its flextext import picks the
    // entries whose cf is the morph's and then the one whose number is hn. So
    // entries are numbered the way FieldWorks numbers them: by the decorated
    // citation form (`ka` and `-ka` apart, kataba and kitab apart even when
    // both have the lexeme form ktb).
    const keyOf = (r) => decorateWithAffixMarkers(view.morphTypeOf(r.id), r.form ?? '');
    for (const [id, n] of buildHomographNumbers(vocab.items || [], undefined, keyOf)) {
      homographs.set(id, n);
    }
  }
  return (vocabItem) => {
    const view = views.get(vocabItem?.vocabId);
    if (!view || !view.byId.has(vocabItem.id)) return null;
    const rootId = view.tree.rootOf.get(vocabItem.id);
    return {
      root: view.byId.get(rootId) ?? vocabItem,
      morphType: view.morphTypeOf(vocabItem.id),
      homograph: homographs.get(rootId) ?? null,
    };
  };
};

export function interlinearTextXml(igtDoc, options, indent = '  ') {
  const docData = igtDoc.document || {};
  const lex = lexiconResolver(igtDoc.vocabularies);
  const lines = [`${indent}<interlinear-text>`];
  lines.push(...item(`${indent}  `, 'title', baselineLang(options), docData.name));
  lines.push(...metadataItems(`${indent}  `, docData.metadata, options));
  const alignment = igtDoc.alignmentTokens || [];
  const validAlignment = alignment.filter(hasValidTimes);
  const insideOf = containedIn(alignment);
  const validInside = containedIn(validAlignment);
  const mediaGuid = docData.mediaUrl ? docData.id : null;
  let anyTimed = false;
  lines.push(`${indent}  <paragraphs>`);
  let segnum = 0;
  for (const run of paragraphRuns(igtDoc)) {
    lines.push(`${indent}    <paragraph>`, `${indent}      <phrases>`);
    for (const sentence of run) {
      segnum += 1;
      // The span of the segments inside the sentence, else the times of the
      // one segment that covers it.
      const timing =
        sentenceTiming(sentence, validAlignment, validInside(sentence)) ??
        phraseTimingFor(sentence, validAlignment);
      if (timing) anyTimed = true;
      const speaker = sentenceSpeaker(sentence, alignment, insideOf(sentence));
      lines.push(
        ...phraseXml(
          `${indent}        `,
          sentence,
          segnum,
          options,
          timing,
          mediaGuid,
          speaker,
          lex,
        ),
      );
    }
    lines.push(`${indent}      </phrases>`, `${indent}    </paragraph>`);
  }
  lines.push(`${indent}  </paragraphs>`);
  lines.push(...languagesXml(`${indent}  `, options));
  if (mediaGuid && anyTimed) {
    lines.push(`${indent}  <media-files>`);
    lines.push(
      `${indent}    <media guid="${xmlEscape(mediaGuid)}" location="${xmlEscape(mediaLocationOf(docData))}"/>`,
    );
    lines.push(`${indent}  </media-files>`);
  }
  lines.push(`${indent}</interlinear-text>`);
  return lines.join('\n');
}

/**
 * Already-serialized <interlinear-text> blocks as a complete .flextext file.
 * A whole corpus goes in one file, which FLEx imports in a single pass.
 * runExport builds the blocks one document at a time, so a document that fails
 * to serialize becomes a warning instead of taking the corpus with it.
 */
export function flextextEnvelope(texts) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<document version="2" exportSource="plaid-igt">',
    ...texts,
    '</document>',
    '',
  ].join('\n');
}

/** One or more documents as a complete .flextext file. */
export function buildFlextextDocument(igtDocs, options) {
  return flextextEnvelope(igtDocs.map((d) => interlinearTextXml(d, options)));
}
