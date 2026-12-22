// The LaTeX book: a project, or the documents chosen, as LaTeX source a person
// adds front matter to and compiles with LuaLaTeX into a book of
// interlinear texts. One chapter per document, one numbered example per
// sentence (its number the Analyze tab's, a link between sentences printed as
// a reference to the other's number), and the example's lines in the order the Analyze tab shows them:
// the words, each orthography, each word field, the morphemes, each morpheme
// field, then the sentence fields under the grid.
//
// The bundle (buildLatexBook):
//   main.tex           preamble, title, table of contents, one \include per text
//   abbreviations.tex  every gloss abbreviation the texts use
//   texts/NNN-name.tex one chapter per document, in the order of the export
//   vocabulary.tex     the entries the texts use, when the preset asks for it
//   latexmkrc          makes latexmk (and so Overleaf) run LuaLaTeX
//   README.txt         how to compile it
//
// Glossing is ExPex (\begingl ... \endgl). It takes any number of gloss lines
// (\gla, then one \glb per line), and it breaks a sentence too long for the
// page into as many aligned blocks as it needs, which a book of real texts
// needs on nearly every page. gb4e's \glll stops at three lines and langsci's
// at four. The engine is LuaLaTeX, for two things only it gives: luaotfload's
// font fallback, so a character the main font lacks comes from the Noto font
// for its script without anyone choosing fonts, and \textdir, which lays out
// a right-to-left document's examples right to left.
//
// Every data string goes through the one TeX escaper (domain/tex.js), and the
// gloss cells through the copy formats' own ExPex cell rules (texWord,
// texGloss in domain/igtExport.js), small caps included.
//
// Pure functions: no DOM, no client.

import { morphFormOf, texCell, texGloss, texWord, wordCells } from '../domain/igtExport.js';
import {
  canNameWord,
  decorateWithAffixMarkers,
  equalsBefore,
  joinerBetween,
  morphTypeLabel,
} from '../domain/affixMarkers.js';
import { byFolded } from '../view/order.js';
import { texEscape, texLine } from '../domain/tex.js';
import { readTagsets } from '../domain/tagsets.js';
import { SENTENCE_ROLES, readVocabFields } from '../domain/igtConfig.js';
import { translationFieldOf } from '../domain/sentenceRole.js';
import {
  ENTRY_ROLES,
  FIELD_TYPES,
  exportedVocabFields,
  fieldLabel,
  fieldsWithRole,
} from '../domain/vocabFields.js';
import {
  buildItemNumbers,
  buildSenseTree,
  descendantsOf,
  exampleKey,
  exampleRefs,
  fieldsForItem,
  morphTypeOf,
  refIds,
} from '../domain/vocabDictionary.js';
import { detectDirection, userMetadata, RTL } from '../../ui/domain/textDirection.js';
import { phraseSpeakerFor } from '../domain/sentenceSegments.js';

// ---- the preset: which lines, in which order ------------------------------

// The lines an example can have, as the preset stores them: { kind, name? }.
// `name` is the field's or orthography's name, and absent for the two lines
// every project has.
export const ROW_KINDS = Object.freeze({
  WORDS: 'words',
  ORTHOGRAPHY: 'orthography',
  WORD_FIELD: 'wordField',
  MORPHEMES: 'morphemes',
  MORPHEME_FIELD: 'morphemeField',
});

// The scope of the field each field line shows, as `fieldRoles` keys it.
const ROW_SCOPES = { [ROW_KINDS.WORD_FIELD]: 'Word', [ROW_KINDS.MORPHEME_FIELD]: 'Morpheme' };

/** Every line the project can show, in the Analyze tab's order. */
const defaultRows = (layers) => [
  { kind: ROW_KINDS.WORDS },
  ...layers.orthographies.map((name) => ({ kind: ROW_KINDS.ORTHOGRAPHY, name })),
  ...layers.wordFields.map((name) => ({ kind: ROW_KINDS.WORD_FIELD, name })),
  ...(layers.hasMorphemes ? [{ kind: ROW_KINDS.MORPHEMES }] : []),
  ...layers.morphFields.map((name) => ({ kind: ROW_KINDS.MORPHEME_FIELD, name })),
];

const sameRow = (a, b) => a.kind === b.kind && (a.name ?? null) === (b.name ?? null);
// name-ok: entry field key
const sameField = (a, b) => a.name === b.name;

/**
 * `saved` (the preset's own list, in its order) with each entry of
 * `defaults` it lacks put back where the default order has it: right after
 * the nearest line before it that is there. Entries the project no longer
 * has are dropped, and so is a second copy of one.
 */
function mergeInDefaultOrder(saved, defaults, same) {
  const out = [];
  for (const r of saved) {
    if (defaults.some((d) => same(d, r)) && !out.some((o) => same(o, r))) out.push(r);
  }
  let after = -1;
  for (const d of defaults) {
    const at = out.findIndex((o) => same(o, d));
    if (at !== -1) {
      after = at;
      continue;
    }
    out.splice(after + 1, 0, d);
    after += 1;
  }
  return out;
}

/**
 * The preset's lines as the project has them now: every example line and
 * every sentence field, each `on` or not, in the preset's order. A line the
 * preset does not name (one added to the project since) is on, and goes right
 * after the line the Analyze tab's order puts before it (mergeInDefaultOrder).
 */
export function latexLayout(options, layers) {
  const savedRows = (Array.isArray(options?.rows) ? options.rows : [])
    .filter((r) => r && typeof r.kind === 'string')
    .map((r) => ({
      kind: r.kind,
      ...(r.name != null ? { name: r.name } : {}),
      on: r.on !== false,
    }));
  const rows = mergeInDefaultOrder(
    savedRows,
    defaultRows(layers).map((r) => ({ ...r, on: true })),
    sameRow,
  );
  const savedFields = (Array.isArray(options?.sentenceFields) ? options.sentenceFields : [])
    .filter((f) => f && typeof f.name === 'string')
    .map((f) => ({ name: f.name, on: f.on !== false }));
  const sentenceFields = mergeInDefaultOrder(
    savedFields,
    layers.sentFields.map((name) => ({ name, on: true })),
    sameField,
  );
  return { rows, sentenceFields };
}

/**
 * What an export prints: the lines that are on, in order (a field's line
 * marked `pos` when its stored role is part of speech), the sentence
 * fields that are on, in order, those of them whose stored role is
 * translation (`translationFields`, from the layers' `fieldRoles`), and
 * whether each chapter lists its metadata.
 */
export function latexSelection(options, layers) {
  const { rows, sentenceFields } = latexLayout(options, layers);
  const sentFields = sentenceFields.filter((f) => f.on).map((f) => f.name);
  return {
    rows: rows
      .filter((r) => r.on)
      .map(({ kind, name }) => ({
        kind,
        ...(name == null ? {} : { name }),
        ...(layers.fieldRoles?.[`${ROW_SCOPES[kind]}:${name}`] === ENTRY_ROLES.POS
          ? { pos: true }
          : {}),
      })),
    sentFields,
    translationFields: sentFields.filter(
      (name) => layers.fieldRoles?.[`Sentence:${name}`] === SENTENCE_ROLES.TRANSLATION,
    ),
    includeHeader: options?.includeHeader !== false,
  };
}

/** The preset options a new LaTeX preset starts with: every line, in the Analyze tab's order. */
export const defaultLatexOptions = (layers) => {
  const { rows, sentenceFields } = latexLayout({}, layers);
  return { rows, sentenceFields, includeHeader: true };
};

// ---- one cell -------------------------------------------------------------

// Scripts written right to left. A value in one is set in that script's own
// font, named in the preamble (\\PlaidScriptFont), not left to the fallback
// list: LuaTeX shapes a fallback font's right-to-left run backwards more often
// than not, and an explicit font it shapes correctly.
const RTL_SCRIPTS = [
  'Arabic',
  'Hebrew',
  'Syriac',
  'Thaana',
  'Nko',
  'Adlam',
  'Samaritan',
  'Mandaic',
  'Hanifi_Rohingya',
  'Mende_Kikakui',
  'Yezidi',
  'Old_Hungarian',
  'Phoenician',
  'Imperial_Aramaic',
  'Kharoshthi',
  'Avestan',
  'Old_Turkic',
];
// A character of one of those scripts, or one the scripts share that no
// script of the main font uses: the Arabic comma, question mark, semicolon and
// tatweel belong to the Common script and the Arabic vowel marks and hamza to
// the Inherited one, and Charis SIL has no glyph for them.
const RTL_SCRIPT_CLASS = RTL_SCRIPTS.map((name) => `\\p{Script=${name}}`).join('');
const RTL_SHARED_CLASS = `[${RTL_SCRIPTS.map((name) => `\\p{Script_Extensions=${name}}`).join('')}]--[${RTL_SCRIPT_CLASS}\\p{Script_Extensions=Latin}\\p{Script_Extensions=Greek}\\p{Script_Extensions=Cyrillic}]`;
const RTL_CLASS = `${RTL_SCRIPT_CLASS}[${RTL_SHARED_CLASS}]`;
const RTL_SHARED_RE = new RegExp(`[${RTL_SHARED_CLASS}]`, 'gv');
const rtlScriptRes = (property) =>
  RTL_SCRIPTS.map((name) => [name, new RegExp(`\\p{${property}=${name}}`, 'u')]);
const RTL_SCRIPT_RES = rtlScriptRes('Script');
const RTL_EXTENSION_RES = rtlScriptRes('Script_Extensions');
// A run's script is the one its letters are in, else the first that uses its
// punctuation.
const rtlScriptOf = (text) =>
  (RTL_SCRIPT_RES.find(([, re]) => re.test(text)) ??
    RTL_EXTENSION_RES.find(([, re]) => re.test(text)))?.[0] ?? null;
// A run of right-to-left letters with the marks and joiners that go with
// them, spaces between words included.
const RTL_RUN_RE = new RegExp(
  `[${RTL_CLASS}][${RTL_CLASS}\\p{M}\\u200c\\u200d]*(?:\\s+[${RTL_CLASS}][${RTL_CLASS}\\p{M}\\u200c\\u200d]*)*`,
  'gv',
);
// A script's name as the letters of a TeX control sequence.
const scriptCs = (script) => script.replace(/_/g, '');

// A value whose own letters read the other way from the document's is set in
// its own direction, so an English gloss under an Arabic word reads left to
// right and an Arabic gloss in an English text right to left. A value with no
// letters (a number, a punctuation mark, a tatweel alone) goes with the
// document.
const valueDir = (text, docDir) =>
  /\p{L}/u.test(text.replace(RTL_SHARED_RE, '')) ? detectDirection(text) : docDir;

// A number, digits with the separators between them, a range of two (a hyphen
// or an en dash between digits) and a percent or per mille sign after it.
// Digits read left to right in every script, and LuaTeX lays a right-to-left
// run out as it comes, so in one a number is boxed left to right or 1584
// prints as 4851 and 1990-2000 as 2000-1990. The percent sign is escaped by now.
const NUMBER_RE = /\p{Nd}+(?:[.,:/\u066b\u066c\-\u2013]\p{Nd}+)*(?:\\%|[\u066a\u2030])?/gu;
const ltrNumbers = (rendered) => rendered.replace(NUMBER_RE, (n) => `\\PlaidLTR{${n}}`);

// Each right-to-left run of `rendered` in its script's font. Inside text read
// left to right the run is also boxed right to left (\\PlaidRTL), since LuaTeX
// shapes a right-to-left run backwards in a left-to-right line. The rendered
// LaTeX is safe to scan: every macro in it is written in ASCII.
const rtlRuns = (rendered, boxed) =>
  rendered.replace(RTL_RUN_RE, (run) => {
    const inFont = `\\PlaidScript{${scriptCs(rtlScriptOf(run))}}{${run}}`;
    return boxed ? `\\PlaidRTL{${inFont}}` : inFont;
  });

// Wrapped in one of the preamble's style macros (\\PlaidWord and the rest),
// so a whole line's look is changed in one place.
const styled = (macro, rendered) => (macro ? `\\${macro}{${rendered}}` : rendered);

/**
 * `rendered` (the LaTeX for `text`) in `macro`'s style, in its own direction
 * where that is not the document's, with its right-to-left runs in their
 * script's font. The direction goes outside the style, so a translation's
 * quotation marks read with it. An empty cell stays a bare {}, which ExPex
 * needs to keep the columns aligned.
 */
const inScript = (rendered, text, docDir, macro = null) => {
  if (rendered === '{}') return rendered;
  if (valueDir(text, docDir) === RTL) {
    const body = styled(macro, ltrNumbers(rtlRuns(rendered, false)));
    return docDir === RTL ? body : `\\PlaidRTL{${body}}`;
  }
  const body = styled(macro, rtlRuns(rendered, true));
  return docDir === RTL ? `\\PlaidLTR{${body}}` : body;
};

/**
 * A heading (a chapter, the title): set in its script like any value, and
 * plain for the PDF's bookmarks, which cannot hold a font or a direction.
 * A name is data, so it prints as typed: an apostrophe in M'munda is the same
 * character in the heading as in the examples below it.
 */
const heading = (value) => {
  const set = runText(value, 'ltr', null, { prose: false });
  const plain = texEscape(texLine(value));
  return set === plain ? plain : `\\texorpdfstring{${set}}{${plain}}`;
};

// The book's fonts make no TeX ligatures, so every character of the data
// prints as itself: -- under a morpheme is two hyphens, not an en dash, and a
// straight quotation mark in a word stays straight. Running text (a
// translation, a note) is set as a book sets prose instead: -- is an
// en dash and --- an em dash, as TeX would make them, and each straight
// quotation mark is turned the way it faces, “ and ‘ at the start of a word,
// ” and ’ after one, so it's has an apostrophe. Text read right to left is
// left as it is.
const OPENS_QUOTE_RE = /[\s([{—–“‘]/u;
const asProse = (text) => {
  const dashed = text.replace(/---/g, '—').replace(/--/g, '–');
  return dashed.replace(/["']/g, (q, i) => {
    const opening = i === 0 || OPENS_QUOTE_RE.test(dashed[i - 1]);
    if (q === '"') return opening ? '“' : '”';
    return opening ? '‘' : '’';
  });
};

/** A value that is not a cell (a translation, a name, a heading), escaped and set in its script. */
const runText = (value, docDir, macro = null, { prose: asRunning = true } = {}) => {
  const text = texLine(value);
  if (text === '') return '';
  const prose = !asRunning || valueDir(text, docDir) === RTL ? text : asProse(text);
  return inScript(texEscape(prose), text, docDir, macro);
};

const plainCell = (macro, docDir) => (text) =>
  inScript(texCell(text), texLine(text), docDir, macro);

const glossCell = (macro, docDir) => (text, pieces) =>
  inScript(texWord((t) => texGloss(t, pieces))(text), texLine(text), docDir, macro);

// An entry's dotted number (buildItemNumbers) as a subscript after its form
// in the vocabulary, kai₁. Digits and dots only.
const homonym = (number) => (number ? `\\PlaidHomonym{${number}}` : '');

// An entry's name as a PDF destination: its id's UTF-8 bytes as the letters
// a to p, one per half byte. Letters only, so the passes over a rendered cell
// (ltrNumbers, rtlRuns) find nothing in it, and one name per id.
const LETTERS = 'abcdefghijklmnop';
export const entryAnchor = (id) =>
  [...new TextEncoder().encode(String(id))].map((b) => LETTERS[b >> 4] + LETTERS[b & 15]).join('');

// The links of a cell are laid over its text, invisible, and the text is set
// as a cell with no links is: in one piece, so no link breaks a kern, an
// italic correction or the shaping of a script, and the cell keeps its width.
// \\PlaidLinked{text}{links}, where the links are \\PlaidEntryLink{name}{piece},
// a link the size of the piece, and \\phantom{piece}, the room between them.
const linked = (rendered, links) => `\\PlaidLinked{${rendered}}{${links}}`;
const linkOver = (entries, id, rendered) =>
  id && entries?.has(id)
    ? `\\PlaidEntryLink{${entryAnchor(id)}}{${rendered}}`
    : `\\phantom{${rendered}}`;

// A word cell, linked to its entry when the chapter lists it.
const linkedWordCell = (macro, docDir, entries) => (text, id) =>
  inScript(
    texWord((t) =>
      id && entries?.has(id)
        ? linked(texEscape(t), linkOver(entries, id, texEscape(t)))
        : texEscape(t),
    )(text),
    texLine(text),
    docDir,
    macro,
  );

// A segmented word with each morpheme linked to its entry, the morphemes
// joined as the plain line joins them (joinerBetween on the bare forms).
// Null when the pieces do not spell `text`, so the cell is never other than
// the plain one.
const linkedMorphemes = (text, morphemes, entries) => {
  const forms = morphemes.map((m) => texLine(morphFormOf(m)));
  const piece = (i) => ({
    text: forms[i],
    morphType: morphemes[i].morphType ?? null,
    equalsBefore: equalsBefore(morphemes[i].metadata),
  });
  const joints = forms.map((_, i) => (i === 0 ? '' : joinerBetween(piece(i - 1), piece(i))));
  if (forms.map((f, i) => joints[i] + f).join('') !== text) return null;
  const links = forms
    .map(
      (form, i) =>
        `${joints[i] === '' ? '' : `\\phantom{${texEscape(joints[i])}}`}${form === '' ? '' : linkOver(entries, morphemes[i].vocabItem?.id, texEscape(form))}`,
    )
    .join('');
  return linked(texEscape(text), links);
};

// ---- one sentence ---------------------------------------------------------

/**
 * The columns of one sentence, in reading order: one per word token, and one
 * per whitespace-separated run of the text no token covers (punctuation left
 * untokenized, or a sentence nobody has tokenized at all). The Analyze tab
 * shows an uncovered stretch as one inert column. Here each run is its own,
 * so a long untokenized stretch can break across lines like any other.
 */
const namesOf = (rows, kind) => rows.filter((r) => r.kind === kind).map((r) => r.name);

const SPACE_START_RE = /^[\s\u0085\u2028\u2029]/u;
const SPACE_END_RE = /[\s\u0085\u2028\u2029]$/u;

function sentenceColumns(sentence, selection) {
  const fields = {
    morphFields: namesOf(selection.rows, ROW_KINDS.MORPHEME_FIELD),
    wordFields: namesOf(selection.rows, ROW_KINDS.WORD_FIELD),
  };
  const orthographies = namesOf(selection.rows, ROW_KINDS.ORTHOGRAPHY);
  const pieces = sentence.pieces || (sentence.tokens || []).map((t) => ({ type: 'token', ...t }));
  // The entry of the multi-word expression each word is in.
  const mweEntryOf = new Map();
  for (const mwe of sentence.mwes || []) {
    for (const id of mwe.memberTokenIds || []) {
      if (!mweEntryOf.has(id) && mwe.item?.id) mweEntryOf.set(id, mwe.item.id);
    }
  }
  const columns = [];
  // Whether the next column follows the last with no space between them.
  let glued = false;
  for (const piece of pieces) {
    if (piece.type === 'token') {
      const cells = wordCells(piece, fields);
      const morphemes = piece.morphemes || [];
      const word = piece.content ?? '';
      // A word with no morphemes (punctuation the project skips) has none to show.
      const segmented = morphemes.length ? cells.segmented : '';
      columns.push({
        word,
        orthographies: orthographies.map((o) => piece.orthographies?.[o] ?? ''),
        wordLines: cells.wordLines,
        segmented,
        morphLines: cells.morphLines,
        morphPieces: cells.morphPieces,
        morphemes,
        wordEntry: piece.vocabItem?.id ?? null,
        mweEntry: mweEntryOf.get(piece.id) ?? null,
        // A word that is its one morpheme goes to that morpheme's entry when
        // the morpheme line is not printed.
        soleEntry:
          morphemes.length === 1 && segmented === word
            ? (morphemes[0].vocabItem?.id ?? null)
            : null,
        glued,
      });
      glued = true;
      continue;
    }
    const raw = String(piece.content ?? '');
    const runs = texLine(raw)
      .split(' ')
      .filter((run) => run !== '');
    const touches = glued && !SPACE_START_RE.test(raw);
    runs.forEach((run, i) => {
      columns.push({
        word: run,
        orthographies: orthographies.map(() => ''),
        wordLines: fields.wordFields.map(() => ''),
        segmented: '',
        morphLines: fields.morphFields.map(() => ''),
        morphPieces: fields.morphFields.map(() => null),
        morphemes: [],
        wordEntry: null,
        mweEntry: null,
        soleEntry: null,
        glued: i === 0 && touches,
      });
    });
    if (raw !== '') glued = runs.length > 0 && !SPACE_END_RE.test(raw);
  }
  return attachPunctuation(columns);
}

// A mark of punctuation with nothing under it is set with a word rather than
// as a column of its own, as a sentence is written: "drowned." and "(said",
// not "drowned ." and "( said". It goes with the word it touches, else, when
// spaces stand on both sides, a closing mark (a full stop, a comma, a closing
// bracket or quotation mark) with the word before it and an opening one with
// the word after it. A dash or a straight quotation mark between spaces stays
// a column, and so does a spaced closing mark after punctuation alone. Its
// text is the column's `before` or `after`, printed on the word line only.
const PUNCTUATION_RE = /^\p{P}+$/u;
const CLOSING_RE =
  /^[\p{Pe}\p{Pf}.,;:!?\u2026\u060c\u061b\u061f\u06d4\u0964\u0965\u3001\u3002\uff0c\uff1f\uff01]+$/u;
const OPENING_RE = /^[\p{Ps}\p{Pi}\u00bf\u00a1]+$/u;
const bare = (c) =>
  PUNCTUATION_RE.test(c.word) &&
  c.segmented === '' &&
  !c.wordEntry &&
  !c.mweEntry &&
  ![...c.orthographies, ...c.wordLines, ...c.morphLines].some((v) => texLine(v) !== '');

function attachPunctuation(columns) {
  const out = [];
  let carry = '';
  columns.forEach((c, i) => {
    const next = columns[i + 1];
    const prev = carry === '' ? out[out.length - 1] : null;
    const word = next && !bare(next) ? next : null;
    // A spaced closing mark goes with a word, never with punctuation alone:
    // runs of punctuation that spaces part stay apart ("... !!!").
    const spaced = !c.glued && !word?.glued && CLOSING_RE.test(c.word);
    if (bare(c) && prev && (c.glued || (spaced && !bare(prev)))) {
      prev.after = `${prev.after ?? ''}${c.word}`;
      return;
    }
    if (bare(c) && word && (word.glued || OPENING_RE.test(c.word))) {
      carry += c.word;
      return;
    }
    out.push(carry ? { ...c, before: carry } : c);
    carry = '';
  });
  return out;
}

const hasValue = (cells) => cells.some((c) => texLine(c) !== '');

/**
 * The gloss lines of one sentence in the preset's order, each an array of
 * rendered cells. ExPex aligns every line to the first one alike, so any line
 * can come first and a field's line can sit anywhere. A line with nothing in
 * it in this sentence is left out, and so is the morpheme line when every
 * word in the sentence is its own single morpheme, which would only print the
 * words a second time. `glossTags` (a Set) is given the small-caps
 * abbreviations of every line but the parts of speech.
 */
function glossLines(columns, selection, docDir, entries, glossTags) {
  const lines = [];
  const add = (texts, render, pieces = null, pos = false) => {
    if (!hasValue(texts)) return;
    const line = texts.map((t, i) => render(t, pieces?.[i], i));
    if (glossTags && !pos) {
      for (const cell of line) for (const tag of smallCapsIn(cell)) glossTags.add(tag);
    }
    lines.push(line);
  };
  const morphemeLine =
    selection.rows.some((r) => r.kind === ROW_KINDS.MORPHEMES) &&
    columns.some((c) => c.segmented !== '' && c.segmented !== c.word);
  const index = { orthography: 0, wordField: 0, morphemeField: 0 };
  for (const row of selection.rows) {
    if (row.kind === ROW_KINDS.WORDS) {
      const word = linkedWordCell('PlaidWord', docDir, entries);
      const mark = plainCell('PlaidWord', docDir);
      add(
        columns.map((c) => `${c.before ?? ''}${c.word}${c.after ?? ''}`),
        (_, id, i) =>
          `${columns[i].before ? mark(columns[i].before) : ''}${word(columns[i].word, id)}${columns[i].after ? mark(columns[i].after) : ''}`,
        // A word goes to its own entry, else to its expression's, else (with
        // no morpheme line) to its one morpheme's: the first the chapter lists.
        columns.map((c) =>
          [c.wordEntry, c.mweEntry, morphemeLine ? null : c.soleEntry].find((id) =>
            entries?.has(id),
          ),
        ),
      );
    } else if (row.kind === ROW_KINDS.ORTHOGRAPHY) {
      const i = index.orthography++;
      add(
        columns.map((c) => c.orthographies[i]),
        plainCell('PlaidOrthography', docDir),
      );
    } else if (row.kind === ROW_KINDS.WORD_FIELD) {
      const i = index.wordField++;
      add(
        columns.map((c) => c.wordLines[i]),
        glossCell('PlaidWordField', docDir),
        null,
        row.pos,
      );
    } else if (row.kind === ROW_KINDS.MORPHEMES) {
      if (morphemeLine) {
        const plain = plainCell('PlaidMorphemes', docDir);
        add(
          columns.map((c) => c.segmented),
          (text, c) => {
            const linked =
              entries && c.morphemes.some((m) => entries.has(m.vocabItem?.id))
                ? linkedMorphemes(texLine(text), c.morphemes, entries)
                : null;
            return linked === null
              ? plain(text)
              : inScript(texWord(() => linked)(text), texLine(text), docDir, 'PlaidMorphemes');
          },
          columns,
        );
      }
    } else if (row.kind === ROW_KINDS.MORPHEME_FIELD) {
      const i = index.morphemeField++;
      add(
        columns.map((c) => c.morphLines[i]),
        glossCell('PlaidMorphemeField', docDir),
        columns.map((c) => c.morphPieces[i]),
        row.pos,
      );
    }
  }
  return lines;
}

/**
 * One sentence as an ExPex example. The free translation, in quotes, is the
 * first field whose role is translation that holds a value for the sentence
 * (translationFieldOf). Every other sentence field with a value follows under
 * its field name.
 */
export function formatExample(
  sentence,
  selection,
  { docDir = 'ltr', speaker = null, entries = null, links = [], glossTags = null } = {},
) {
  const columns = sentenceColumns(sentence, selection);
  const lines = glossLines(columns, selection, docDir, entries, glossTags);
  const translated = translationFieldOf(selection.translationFields, sentence.annotations);
  const others = selection.sentFields
    .filter((name) => name !== translated)
    .map((name) => ({ name, value: texLine(sentence.annotations?.[name]?.value ?? '') }))
    .filter((f) => f.value !== '');
  const out = ['\\ex', '\\begingl'];
  if (speaker) out.push(`\\glpreamble \\PlaidSpeaker{${runText(speaker, docDir)}} //`);
  // An empty sentence still takes its number, so the examples keep the
  // numbering the Analyze tab gives the sentences.
  const [first = ['{}'], ...rest] = lines;
  out.push(`\\gla ${first.join(' ')} //`);
  for (const line of rest) out.push(`\\glb ${line.join(' ')} //`);
  const translation = translated ? texLine(sentence.annotations[translated].value) : '';
  if (translation || others.length || links.length) {
    const parts = translation ? [runText(translation, docDir, 'PlaidTranslation')] : [];
    for (const f of others) {
      parts.push(`\\PlaidSentenceField{${runText(f.name, docDir)}}{${runText(f.value, docDir)}}`);
    }
    // Its links to other sentences of the text, each the label and the other
    // sentence's example number, as the Analyze tab's chips show them.
    if (links.length) {
      const said = links.map((l) =>
        l.out
          ? `\\PlaidLinkTo{${runText(l.label, docDir)}}{${l.n}}`
          : // The arrow points the way the line is read, from the other sentence.
            `\\PlaidLinkFrom${docDir === RTL ? 'RTL' : ''}{${l.n}}{${runText(l.label, docDir)}}`,
      );
      // On a line of its own after the translation and the fields, and on
      // the first line when there are none.
      parts.push(`${parts.length ? '\\newline' : ''}\\PlaidSentenceLinks{${said.join(', ')}}`);
    }
    // Braced, so a // in the text is not the end of the line.
    out.push(`\\glft {${parts.join(' ')}} //`);
  }
  out.push('\\endgl', '\\xe');
  return out.join('\n');
}

// ---- one document ---------------------------------------------------------

const RUNNING_HEAD_CHARS = 45;

/**
 * One document as a chapter: its name, the metadata fields that have a value
 * (when the preset includes them), and its sentences as examples numbered
 * from 1. `entries` (chapterEntryIds, the ids of the entries the vocabulary
 * chapter lists) makes each word and morpheme linked to one of them a link to
 * it in the PDF. `glossTags` (a Set) is given the small-caps abbreviations
 * of its lines, the parts of speech left out. Returns the file's text.
 */
export function formatChapter(igtDoc, selection, { entries = null, glossTags = null } = {}) {
  const docData = igtDoc.document || {};
  const docDir = igtDoc.textDirection === RTL ? RTL : 'ltr';
  const name = texLine(docData.name ?? '');
  const out = [`\\chapter{${heading(name)}}`];
  // The running head has one line. A long name is cut short there, and only
  // there.
  const chars = [...name];
  if (chars.length > RUNNING_HEAD_CHARS) {
    out.push(
      `\\chaptermark{${heading(
        `${chars
          .slice(0, RUNNING_HEAD_CHARS - 1)
          .join('')
          .trimEnd()}…`,
      )}}`,
    );
  }
  out.push('\\excnt=1', '');
  if (selection.includeHeader !== false) {
    const rows = Object.entries(userMetadata(docData.metadata))
      .filter(([, v]) => v != null && typeof v !== 'object' && texLine(String(v)) !== '')
      .map(([k, v]) => `\\PlaidMetadata{${runText(k, 'ltr')}}{${runText(String(v), 'ltr')}}`);
    if (rows.length)
      out.push('\\begin{PlaidMetadataList}', ...rows, '\\end{PlaidMetadataList}', '');
  }
  if (docDir === RTL) out.push('\\begin{PlaidRightToLeft}', '');
  const alignment = igtDoc.alignmentTokens || [];
  const sentences = igtDoc.sortedSentences || [];
  const numberOf = new Map(sentences.map((s, i) => [s.id, i + 1]));
  const links = igtDoc.sentenceLinks || [];
  for (const sentence of sentences) {
    const speaker = phraseSpeakerFor(sentence, alignment);
    const mine = links
      .filter((l) => l.source === sentence.id || l.target === sentence.id)
      .map((l) => {
        const out = l.source === sentence.id;
        return { out, label: l.label, n: numberOf.get(out ? l.target : l.source) };
      })
      .filter((l) => l.n);
    out.push(
      formatExample(sentence, selection, { docDir, speaker, entries, links: mine, glossTags }),
      '',
    );
  }
  if (docDir === RTL) out.push('\\end{PlaidRightToLeft}', '');
  return `${out.join('\n')}\n`;
}

// ---- fonts ----------------------------------------------------------------

// The scripts Charis SIL, the main font, sets itself.
const MAIN_FONT_SCRIPTS = new Set(['Latin', 'Greek', 'Cyrillic', 'Common', 'Inherited']);

// The Noto family for a script where it is not "Noto Serif <Script>" or
// "Noto Sans <Script>" by the script's name. Overleaf has the Noto fonts
// Ubuntu ships.
const NOTO_FAMILY = {
  Arabic: 'Noto Naskh Arabic',
  Han: 'Noto Serif CJK SC',
  Hiragana: 'Noto Serif CJK JP',
  Katakana: 'Noto Serif CJK JP',
  Hangul: 'Noto Serif CJK KR',
  Bopomofo: 'Noto Serif CJK TC',
  Nko: 'Noto Sans NKo',
  Canadian_Aboriginal: 'Noto Sans Canadian Aboriginal',
  Syriac: 'Noto Sans Syriac',
  Thaana: 'Noto Sans Thaana',
};
// Scripts with a Noto Serif face. The rest have Noto Sans only.
const NOTO_SERIF = new Set([
  'Armenian',
  'Bengali',
  'Devanagari',
  'Ethiopic',
  'Georgian',
  'Gujarati',
  'Gurmukhi',
  'Hebrew',
  'Kannada',
  'Khmer',
  'Lao',
  'Malayalam',
  'Myanmar',
  'Oriya',
  'Sinhala',
  'Tamil',
  'Telugu',
  'Thai',
  'Tibetan',
]);

// Every script a Unicode character can belong to that a text is likely to be
// written in. A script missing here costs its characters their fallback font,
// nothing else.
const SCRIPTS = [
  'Adlam',
  'Ahom',
  'Arabic',
  'Armenian',
  'Avestan',
  'Balinese',
  'Bamum',
  'Bassa_Vah',
  'Batak',
  'Bengali',
  'Bopomofo',
  'Brahmi',
  'Buginese',
  'Buhid',
  'Canadian_Aboriginal',
  'Carian',
  'Chakma',
  'Cham',
  'Cherokee',
  'Coptic',
  'Cuneiform',
  'Deseret',
  'Devanagari',
  'Egyptian_Hieroglyphs',
  'Ethiopic',
  'Georgian',
  'Glagolitic',
  'Gothic',
  'Gujarati',
  'Gunjala_Gondi',
  'Gurmukhi',
  'Han',
  'Hangul',
  'Hanifi_Rohingya',
  'Hanunoo',
  'Hebrew',
  'Hiragana',
  'Imperial_Aramaic',
  'Javanese',
  'Kannada',
  'Kayah_Li',
  'Katakana',
  'Kharoshthi',
  'Khmer',
  'Lao',
  'Lepcha',
  'Limbu',
  'Linear_B',
  'Lisu',
  'Lycian',
  'Lydian',
  'Malayalam',
  'Mandaic',
  'Masaram_Gondi',
  'Medefaidrin',
  'Meetei_Mayek',
  'Mende_Kikakui',
  'Miao',
  'Mongolian',
  'Mro',
  'Myanmar',
  'New_Tai_Lue',
  'Newa',
  'Nko',
  'Nyiakeng_Puachue_Hmong',
  'Ogham',
  'Ol_Chiki',
  'Old_Hungarian',
  'Old_Italic',
  'Old_Persian',
  'Old_Turkic',
  'Oriya',
  'Osage',
  'Pahawh_Hmong',
  'Phoenician',
  'Runic',
  'Samaritan',
  'Saurashtra',
  'Shavian',
  'Sinhala',
  'Sora_Sompeng',
  'Sundanese',
  'Syloti_Nagri',
  'Syriac',
  'Tagalog',
  'Tagbanwa',
  'Tai_Le',
  'Tai_Tham',
  'Tai_Viet',
  'Tamil',
  'Telugu',
  'Thaana',
  'Thai',
  'Tibetan',
  'Tifinagh',
  'Tirhuta',
  'Ugaritic',
  'Vai',
  'Wancho',
  'Warang_Citi',
  'Yezidi',
  'Yi',
];
const SCRIPT_RES = SCRIPTS.map((name) => [name, new RegExp(`\\p{Script=${name}}`, 'u')]);
const OUTSIDE_MAIN =
  /[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]/gu;

export const notoFamilyFor = (script) =>
  NOTO_FAMILY[script] ??
  `Noto ${NOTO_SERIF.has(script) ? 'Serif' : 'Sans'} ${script.replace(/_/g, ' ')}`;

/**
 * A running record of the scripts a text uses beyond the main font's.
 * `add(text)` reads a string, `scripts()` lists what it found in order of
 * first appearance. Each character outside the main font's scripts is looked
 * up once.
 */
export function scriptCollector() {
  const seen = new Map();
  const found = new Set();
  return {
    add(text) {
      for (const [ch] of String(text ?? '').matchAll(OUTSIDE_MAIN)) {
        if (seen.has(ch)) continue;
        const hit = SCRIPT_RES.find(([, re]) => re.test(ch))?.[0] ?? null;
        seen.set(ch, hit);
        if (hit && !MAIN_FONT_SCRIPTS.has(hit)) found.add(hit);
      }
      // Punctuation of a right-to-left script is set in that script's font.
      for (const [ch] of String(text ?? '').matchAll(RTL_SHARED_RE)) {
        if (seen.has(ch)) continue;
        const hit = rtlScriptOf(ch);
        seen.set(ch, hit);
        if (hit) found.add(hit);
      }
    },
    scripts: () => [...found],
  };
}

// ---- abbreviations --------------------------------------------------------

// The Leipzig Glossing Rules' own list, for an abbreviation no tagset
// describes.
const LEIPZIG = {
  1: 'first person',
  2: 'second person',
  3: 'third person',
  A: 'agent-like argument of canonical transitive verb',
  ABL: 'ablative',
  ABS: 'absolutive',
  ACC: 'accusative',
  ADJ: 'adjective',
  ADV: 'adverb(ial)',
  AGR: 'agreement',
  ALL: 'allative',
  ANTIP: 'antipassive',
  APPL: 'applicative',
  ART: 'article',
  AUX: 'auxiliary',
  BEN: 'benefactive',
  CAUS: 'causative',
  CLF: 'classifier',
  COM: 'comitative',
  COMP: 'complementizer',
  COMPL: 'completive',
  COND: 'conditional',
  COP: 'copula',
  CVB: 'converb',
  DAT: 'dative',
  DECL: 'declarative',
  DEF: 'definite',
  DEM: 'demonstrative',
  DET: 'determiner',
  DIST: 'distal',
  DISTR: 'distributive',
  DU: 'dual',
  DUR: 'durative',
  ERG: 'ergative',
  EXCL: 'exclusive',
  F: 'feminine',
  FOC: 'focus',
  FUT: 'future',
  GEN: 'genitive',
  IMP: 'imperative',
  INCL: 'inclusive',
  IND: 'indicative',
  INDF: 'indefinite',
  INF: 'infinitive',
  INS: 'instrumental',
  INTR: 'intransitive',
  IPFV: 'imperfective',
  IRR: 'irrealis',
  LOC: 'locative',
  M: 'masculine',
  N: 'neuter',
  NEG: 'negation, negative',
  NMLZ: 'nominalizer/nominalization',
  NOM: 'nominative',
  NSG: 'nonsingular',
  NPST: 'nonpast',
  OBJ: 'object',
  OBL: 'oblique',
  P: 'patient-like argument of canonical transitive verb',
  PASS: 'passive',
  PFV: 'perfective',
  PL: 'plural',
  POSS: 'possessive',
  PRED: 'predicative',
  PRF: 'perfect',
  PRS: 'present',
  PROG: 'progressive',
  PROH: 'prohibitive',
  PROX: 'proximal/proximate',
  PST: 'past',
  PTCP: 'participle',
  PURP: 'purposive',
  Q: 'question particle/marker',
  QUOT: 'quotative',
  RECP: 'reciprocal',
  REFL: 'reflexive',
  REL: 'relative',
  RES: 'resultative',
  S: 'single argument of canonical intransitive verb',
  SBJ: 'subject',
  SBJV: 'subjunctive',
  SG: 'singular',
  TOP: 'topic',
  TR: 'transitive',
  VOC: 'vocative',
};

const SMALL_CAPS_RE = /\\textsc\{([^{}]*)\}/g;

/** Every small-caps abbreviation in some LaTeX source, as texGloss wrote it (lower case). */
export const smallCapsIn = (tex) => [...String(tex).matchAll(SMALL_CAPS_RE)].map((m) => m[1]);

// A tagset value is written as the gloss has it ("1SG"), and \textsc takes
// it in lower case, so the two meet in lower case.
const tagsetDescriptions = (projectConfig) => {
  const out = new Map();
  for (const tagset of Object.values(readTagsets(projectConfig))) {
    for (const v of tagset.values) {
      const d = typeof v.description === 'string' ? v.description.trim() : '';
      const key = v.value.replace(/\u0130/g, 'i').toLowerCase();
      if (d && !out.has(key)) out.set(key, d);
    }
  }
  return out;
};

/**
 * The abbreviations chapter: each small-caps abbreviation the texts use, with
 * what the project's tagsets say it means, else what the Leipzig Glossing
 * Rules say, else nothing for the author to fill in. A tag that is not in
 * `glossTags` is used as a part of speech alone, which the Leipzig rules say
 * nothing about (N is a noun there, not a neuter).
 */
export function formatAbbreviations(tags, projectConfig, glossTags = new Set(tags)) {
  const described = tagsetDescriptions(projectConfig);
  const rows = [...new Set(tags)].sort(byFolded).map((tag) => {
    const meaning =
      described.get(tag) ?? (glossTags.has(tag) ? LEIPZIG[tag.toUpperCase()] : null) ?? '';
    return `\\PlaidAbbreviation{\\textsc{${tag}}}{${texEscape(texLine(meaning))}}`;
  });
  return [
    '\\chapter*{Abbreviations}',
    '\\phantomsection\\addcontentsline{toc}{chapter}{Abbreviations}',
    '\\markboth{Abbreviations}{Abbreviations}',
    '',
    ...(rows.length
      ? ['\\begin{PlaidAbbreviationList}', ...rows, '\\end{PlaidAbbreviationList}']
      : []),
    '',
  ].join('\n');
}

// ---- the vocabulary -------------------------------------------------------

// Which entries a vocabulary chapter lists: those the texts in the book link
// to (a headword with every sense, when any of them is linked), or all.
export const VOCAB_SCOPES = Object.freeze({ USED: 'used', ALL: 'all' });

// Fields a preset that never chose its fields leaves out: the field holding
// the status role says how far the entry's editing has got, which reads as
// noise in a book (Luke, 2026-10-16). A preset can still tick it.
const offByDefault = (field) => field.role === ENTRY_ROLES.STATUS;

// The morph type a chapter that prints morph types leaves out, since nearly
// every entry has it (Luke, 2026-10-16).
const PLAIN_MORPH_TYPE = 'stem';

/**
 * The preset's vocabulary choices as the project has them now. `vocabs` is
 * the project's list of vocabularies as a project read gives it ({ id, name,
 * config }). The chapter is on by default when there is a vocabulary, every
 * vocabulary and every field it exports is on unless the preset switched it
 * off (Status starts off), and the chapter lists the entries
 * the texts use.
 */
export function latexVocabulary(options, vocabs) {
  const saved =
    options?.vocabulary && typeof options.vocabulary === 'object' ? options.vocabulary : {};
  const savedVocabs = Array.isArray(saved.vocabularies) ? saved.vocabularies : [];
  const list = (vocabs || []).filter((v) => v && v.id);
  return {
    include: typeof saved.include === 'boolean' ? saved.include : list.length > 0,
    scope: saved.scope === VOCAB_SCOPES.ALL ? VOCAB_SCOPES.ALL : VOCAB_SCOPES.USED,
    vocabularies: list.map((v) => {
      const s = savedVocabs.find((x) => x?.id === v.id);
      const savedFields = Array.isArray(s?.fields) ? s.fields : [];
      return {
        id: v.id,
        name: v.name ?? '',
        on: s?.on !== false,
        fields: exportedVocabFields(readVocabFields(v.config)).map((f) => ({
          name: f.name,
          label: fieldLabel(f),
          // name-ok: entry field key, the saved option it reads
          on: savedFields.find((x) => x?.name === f.name)?.on ?? !offByDefault(f),
        })),
      };
    }),
  };
}

/** latexVocabulary's result as a preset stores it: ids and names, no labels. */
export const storedLatexVocabulary = (choice) => ({
  include: choice.include,
  scope: choice.scope,
  vocabularies: choice.vocabularies.map((v) => ({
    id: v.id,
    on: v.on,
    fields: v.fields.map((f) => ({ name: f.name, on: f.on })),
  })),
});

/**
 * The ids of the entries the vocabulary chapter can list: every headword of
 * the vocabularies `choice` has on, and every sense under one. With the
 * chapter off, none. A text links a word or morpheme only to one of these,
 * and the chapter lists every one a text links to.
 */
export const chapterEntryIds = (vocabularies, choice) => {
  const out = new Set();
  if (!choice?.include) return out;
  const on = new Set(choice.vocabularies.filter((v) => v.on).map((v) => v.id));
  for (const vocab of vocabularies || []) {
    if (!on.has(vocab.id)) continue;
    const tree = buildSenseTree(vocab.items || []);
    for (const root of tree.roots) {
      out.add(root.id);
      for (const sense of descendantsOf(tree, root.id)) out.add(sense.id);
    }
  }
  return out;
};

/** The ids of the entries a document's words and morphemes are linked to. */
export const linkedEntryIds = (igtDoc, out = new Set()) => {
  for (const vocab of Object.values(igtDoc?.vocabularies || {})) {
    for (const link of vocab?.vocabLinks || []) {
      const id = link?.vocabItem?.id ?? link?.vocabItem;
      if (typeof id === 'string') out.add(id);
    }
  }
  return out;
};

/**
 * The book's example number of each sentence, word and morpheme of `igtDoc`
 * that is in `wanted` (exampleKey strings), as [chapter, example]: the
 * chapter is the document's place in the book, the example its sentence's,
 * both from 1.
 */
export const exampleNumbersOf = (igtDoc, docId, chapter, wanted, out = new Map()) => {
  (igtDoc?.sortedSentences || []).forEach((sentence, i) => {
    const ids = [sentence.id];
    for (const token of sentence.tokens || []) {
      ids.push(token.id, ...(token.morphemes || []).map((m) => m.id));
    }
    for (const id of ids) {
      const key = exampleKey(docId, id);
      if (wanted.has(key) && !out.has(key)) out.set(key, [chapter, i + 1]);
    }
  });
  return out;
};

// A form with its entry number, set in its script. The number goes inside
// the form's direction, after it in reading order.
const entryName = (form, number, macro = null) => {
  const text = texLine(form);
  const body = macro ? `\\${macro}{${texEscape(text)}}` : texEscape(text);
  return inScript(`${body}${homonym(number)}`, text, 'ltr');
};

const fieldText = (value) =>
  Array.isArray(value)
    ? value.filter((v) => v != null && typeof v !== 'object').join('; ')
    : value != null && typeof value !== 'object'
      ? String(value)
      : '';

/**
 * One vocabulary's entries: each headword in the fixed order of a list a
 * person reads (view/order.js, rule 2), the same for every language, with
 * its number, its gloss and fields, the examples of the book that show it,
 * and then each of its senses by its number. Returns null when
 * no entry is listed.
 */
function vocabularyEntries({ vocab, choice, scope, used, exampleNumbers }) {
  const items = vocab.items || [];
  const tree = buildSenseTree(items);
  const numbers = buildItemNumbers(items, tree);
  const on = new Set(choice.fields.filter((f) => f.on).map((f) => f.name));
  // The gloss (the first field holding the gloss role) comes first, after
  // the form, and the other fields in the vocabulary's order.
  const all = exportedVocabFields(readVocabFields(vocab.config));
  const glossKey = fieldsWithRole(all, ENTRY_ROLES.GLOSS)[0]?.name ?? null;
  const fields = all
    .filter((f) => on.has(f.name))
    .sort((a, b) => (b.name === glossKey) - (a.name === glossKey));
  // An entry's form is stored bare and printed with its type's markers
  // (-s for a suffix), as the dictionary pages print it.
  const shown = (item) => decorateWithAffixMarkers(morphTypeOf(tree, item.id), item.form ?? '');
  const nameOf = (id) => {
    const target = tree.byId.get(id);
    return target ? entryName(shown(target), numbers.get(id)) : '';
  };
  // The gloss in small caps by the rule the texts' glosses follow, read as
  // an affix's when the entry can never name a word.
  const entryGloss = (value, item) => {
    const bound = !canNameWord(morphTypeOf(tree, item.id), item.form ?? '');
    return inScript(texGloss(value, [{ text: value, bound }]), value, 'ltr');
  };
  const parts = (item) => {
    const out = [];
    for (const f of fieldsForItem(fields, item)) {
      if (f.type === FIELD_TYPES.ITEM) {
        const names = refIds(item, f).map(nameOf).filter(Boolean);
        if (names.length) {
          out.push(`\\PlaidEntryField{${runText(fieldLabel(f), 'ltr')}}{${names.join(', ')}}`);
        }
        continue;
      }
      // A morph type goes by its name on screen (multi-word expression), and
      // a plain stem prints none.
      const raw = fieldText(item.metadata?.[f.name]);
      // name-ok: A15 built-in entry key
      if (f.name === 'morphType' && raw.trim().toLowerCase() === PLAIN_MORPH_TYPE) continue;
      const value = texLine(f.name === 'morphType' ? morphTypeLabel(raw) : raw);
      if (value === '') continue;
      out.push(
        f.name === glossKey
          ? `\\PlaidEntryGloss{${entryGloss(value, item)}}`
          : `\\PlaidEntryField{${runText(fieldLabel(f), 'ltr')}}{${runText(value, 'ltr')}}`,
      );
    }
    const refs = [];
    const seen = new Set();
    for (const ref of exampleRefs(item)) {
      const at = exampleNumbers.get(exampleKey(ref.document, ref.token));
      if (!at || seen.has(at.join('.'))) continue;
      seen.add(at.join('.'));
      refs.push(at);
    }
    refs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (refs.length) {
      out.push(
        `\\PlaidEntryExamples{${refs.map(([c, n]) => `\\PlaidExampleRef{${c}}{${n}}`).join(', ')}}`,
      );
    }
    return out;
  };
  const listed = tree.roots.filter(
    (root) =>
      scope === VOCAB_SCOPES.ALL ||
      used.has(root.id) ||
      descendantsOf(tree, root.id).some((s) => used.has(s.id)),
  );
  if (!listed.length) return null;
  const position = new Map(items.map((it, i) => [it.id, i]));
  const homographNo = (it) => Number.parseInt(numbers.get(it.id) || '0', 10);
  // Filed by the stored form, so an affix files under its letters: -s with s.
  const sortKey = (it) => texLine(it.form ?? '');
  listed.sort(
    (a, b) =>
      byFolded(sortKey(a), sortKey(b)) ||
      homographNo(a) - homographNo(b) ||
      position.get(a.id) - position.get(b.id),
  );
  // Each headword and sense is the destination of the texts' links to it.
  const target = (id, rendered) => `\\PlaidEntryTarget{${entryAnchor(id)}}{${rendered}}`;
  return listed.map((root) => {
    const body = parts(root);
    for (const sense of descendantsOf(tree, root.id)) {
      // A sense goes by its whole number, as the texts write it (kai 2.1).
      // One spelled like its headword shows no form of its own.
      const form =
        texLine(shown(sense)) !== texLine(shown(root))
          ? `${entryName(shown(sense), '', 'PlaidEntryForm')} `
          : '';
      body.push(
        `\\PlaidSense{${target(sense.id, numbers.get(sense.id))}}{${form}${parts(sense).join(' ')}}`,
      );
    }
    return `\\PlaidEntry{${target(root.id, entryName(shown(root), numbers.get(root.id), 'PlaidEntryForm'))}}{${body.join(' ')}}`;
  });
}

/**
 * The vocabulary at the end of the book: one chapter per vocabulary chosen,
 * headed "Vocabulary" when there is one and by each vocabulary's name when
 * there are several. A vocabulary with no entry to list is left out, and
 * with none left this returns null.
 *
 * vocabularies: the loaded vocabularies ({ id, name, config, items }).
 * choice: latexVocabulary's result. used: the ids of the entries the texts
 * link to. exampleNumbers: exampleKey -> [chapter, example] (exampleNumbersOf).
 * Entries are filed by their form's folded key (view/order.js, rule 2),
 * whatever language they are written in.
 */
export function formatVocabulary({
  vocabularies,
  choice,
  used = new Set(),
  exampleNumbers = new Map(),
}) {
  const byId = new Map((vocabularies || []).map((v) => [v.id, v]));
  const chapters = [];
  for (const c of choice.vocabularies) {
    const vocab = byId.get(c.id);
    if (!c.on || !vocab) continue;
    const entries = vocabularyEntries({
      vocab,
      choice: c,
      scope: choice.scope,
      used,
      exampleNumbers,
    });
    if (entries) chapters.push({ name: vocab.name ?? c.name ?? '', entries });
  }
  if (!chapters.length) return null;
  const out = [];
  for (const { name, entries } of chapters) {
    const title = chapters.length === 1 ? 'Vocabulary' : heading(texLine(name)) || 'Vocabulary';
    out.push(
      `\\chapter*{${title}}`,
      `\\phantomsection\\addcontentsline{toc}{chapter}{${title}}`,
      `\\markboth{${title}}{${title}}`,
      '',
      '\\begin{PlaidEntryList}',
      ...entries,
      '\\end{PlaidEntryList}',
      '',
    );
  }
  return out.join('\n');
}

// ---- the bundle -----------------------------------------------------------

/**
 * A text's file name: its place in the book, then its name in plain ASCII
 * letters, since \include cannot take a space and some TeX installations
 * cannot take anything outside ASCII in a file name.
 */
export const chapterFileName = (index, count, name) => {
  const number = String(index + 1).padStart(Math.max(3, String(count).length), '0');
  const slug = String(name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
    .toLowerCase();
  return slug ? `${number}-${slug}` : number;
};

const scriptFonts = (scripts) =>
  scripts
    .filter((s) => RTL_SCRIPTS.includes(s))
    .map((s) => `\\PlaidScriptFont{${scriptCs(s)}}{${notoFamilyFor(s)}}\n`)
    .join('');

const fallbackFonts = (scripts) =>
  [
    ...scripts.filter((s) => !RTL_SCRIPTS.includes(s)).map(notoFamilyFor),
    'Noto Serif',
    'Noto Sans',
    'Noto Sans Math',
    'Noto Sans Symbols',
    'Noto Sans Symbols2',
  ]
    .map((family) => `\\PlaidFallbackFont{${family}}`)
    .join('\n');

/** main.tex: the preamble, a place for front matter, and one \include per text. */
function formatMain({ title, chapters, scripts, abbreviations = true, vocabulary = false }) {
  const includes = chapters.map((c) => `\\input{texts/${c}}`).join('\n');
  return `% ${texLine(title)}
% Compile with LuaLaTeX, twice, or with latexmk, which runs it as often as
% the table of contents needs: latexmk -lualatex main.tex

\\ifdefined\\directlua\\else
  \\errmessage{Compile this book with LuaLaTeX}
  \\csname @@end\\endcsname
\\fi

% Charis SIL at 10 points reads as large as most book faces at 11.
\\documentclass[10pt,openany]{book}
\\raggedbottom

% A4, with the running head in the top margin and no footer, so the text
% block takes the page: interlinear lines are set in columns, and every
% column a line holds is one a sentence does not have to break for.
\\usepackage[a4paper,inner=22mm,outer=22mm,top=24mm,bottom=20mm,
  headheight=14pt,headsep=8mm,footskip=6mm]{geometry}
\\setlength{\\emergencystretch}{2em}
\\usepackage{fontspec}
\\usepackage{multicol}

% Page numbers and running heads at the top. A text's heading sits where the
% text begins, mid-page included.
\\usepackage{fancyhdr}
\\pagestyle{fancy}
\\fancyhf{}
\\fancyhead[LE,RO]{\\small\\thepage}
\\fancyhead[RE]{\\small\\itshape\\nouppercase{\\leftmark}}
\\fancyhead[LO]{\\small\\itshape\\nouppercase{\\rightmark}}
\\renewcommand{\\headrulewidth}{0pt}
\\fancypagestyle{plain}{\\fancyhf{}\\fancyhead[LE,RO]{\\small\\thepage}}
% The running head: the text's name, as written.
\\renewcommand{\\chaptermark}[1]{\\markboth{#1}{#1}}
% A page left blank so the next part begins on a right-hand page has no head.
\\makeatletter
\\renewcommand{\\cleardoublepage}{\\clearpage\\if@twoside\\ifodd\\c@page\\else
  \\hbox{}\\thispagestyle{empty}\\newpage\\fi\\fi}
\\makeatother

% Headings. Each text begins on a new page under its name, and that page
% has no running head. For the texts to run on, one after the other, make
% \\PlaidTextBreak empty: a heading then never begins at the foot of a page.
\\newcommand{\\PlaidTextBreak}{\\clearpage}
\\makeatletter
% A new page when less than #1 is left on this one.
\\newcommand{\\PlaidNeedspace}[1]{\\par\\penalty-100\\begingroup
  \\dimen@=#1\\relax\\dimen@ii=\\pagegoal\\advance\\dimen@ii-\\pagetotal
  \\ifdim\\dimen@>\\dimen@ii\\ifdim\\dimen@ii>\\z@\\vfil\\fi\\penalty-\\@M\\vskip\\z@\\fi
  \\endgroup}
\\renewcommand{\\chapter}{\\par\\PlaidTextBreak\\PlaidNeedspace{12\\baselineskip}%
  \\thispagestyle{plain}\\global\\@topnum\\z@\\@afterindentfalse\\secdef\\@chapter\\@schapter}
% A heading at the top of a page is set four lines down, one in mid-page
% (texts run on) has room above it.
\\newcommand{\\PlaidHeading}[1]{\\ifdim\\pagetotal>\\z@\\addvspace{2.5\\baselineskip plus .5\\baselineskip}%
  \\else\\vspace*{4\\baselineskip}\\fi
  {\\parindent\\z@\\raggedright\\normalfont\\huge #1\\par}\\nobreak\\vskip 2\\baselineskip}
\\def\\@makechapterhead#1{\\PlaidHeading{#1}}
\\def\\@makeschapterhead#1{\\PlaidHeading{#1}}
\\makeatother

% The table of contents: one line per text, its number, name and page.
\\makeatletter
\\renewcommand{\\@pnumwidth}{2.5em}
\\renewcommand{\\@dotsep}{3}
\\renewcommand*{\\l@chapter}{\\@dottedtocline{0}{0pt}{2.3em}}
\\makeatother

% ---- Fonts ----------------------------------------------------------------
% Charis SIL sets Latin (IPA included), Greek and Cyrillic. A character it
% lacks is taken from the first installed font in this list that has it.
% No font makes TeX ligatures, so -- and a straight quotation mark in the
% data print as typed.
\\def\\PlaidFallbacks{}
\\newcommand{\\PlaidFallbackFont}[1]{%
  \\IfFontExistsTF{#1}{\\edef\\PlaidFallbacks{\\PlaidFallbacks "#1:mode=harf;",}}{}}
${fallbackFonts(scripts)}
\\directlua{luaotfload.add_fallback("plaidfallback", {\\PlaidFallbacks})}
% The main font is the first of these that is installed.
\\newcommand{\\PlaidMainFont}{Latin Modern Roman}
\\IfFontExistsTF{Noto Serif}{\\renewcommand{\\PlaidMainFont}{Noto Serif}}{}
\\IfFontExistsTF{Charis}{\\renewcommand{\\PlaidMainFont}{Charis}}{}
\\IfFontExistsTF{Charis SIL}{\\renewcommand{\\PlaidMainFont}{Charis SIL}}{}
\\setmainfont{\\PlaidMainFont}[Renderer=HarfBuzz,Ligatures=TeXOff,RawFeature={fallback=plaidfallback}]
% A script written right to left has a font of its own.
\\newcommand{\\PlaidScriptFont}[2]{%
  \\IfFontExistsTF{#2}%
    {\\expandafter\\newfontfamily\\csname PlaidFont#1\\endcsname{#2}[Renderer=HarfBuzz,Ligatures=TeXOff]}%
    {\\expandafter\\let\\csname PlaidFont#1\\endcsname\\relax}}
\\DeclareRobustCommand{\\PlaidScript}[2]{{\\csname PlaidFont#1\\endcsname #2}}
\\ifdefined\\AddToNoCaseChangeList\\AddToNoCaseChangeList{\\PlaidScript}\\fi
${scriptFonts(scripts)}
% ---- Interlinear examples ---------------------------------------------------
\\usepackage{expex}
% A sentence too long for the line breaks into blocks, set ragged right, and
% an example too long for the page continues on the next.
\\lingset{glbreaking,glrightskip=0pt plus .5\\hsize,aboveglftskip=.3ex}
% Most of a line's space between examples, and a little between the blocks
% of one that breaks.
\\lingset{aboveexskip=1ex plus .5ex minus .2ex,belowexskip=1ex plus .5ex minus .2ex,
  extraglskip=.6ex}
\\usepackage{luacode}
% A long example breaks into blocks, and a line that has a value somewhere in
% the sentence keeps its place in every block. In a block where it is empty
% in every column it takes no room.
\\newattribute\\PlaidGlossRow
\\newcommand{\\PlaidGlossRows}{\\PlaidGlossRow=1\\relax}
\\lingset{everyglword=\\PlaidGlossRows}
\\begin{luacode*}
local HLIST, VLIST = node.id('hlist'), node.id('vlist')
local GLUE, KERN, RULE, GLYPH = node.id('glue'), node.id('kern'), node.id('rule'), node.id('glyph')
local ROW = luatexbase.attributes.PlaidGlossRow
local function inked(head)
  for n in node.traverse(head) do
    local id = n.id
    if id == GLYPH then return true end
    if id == RULE and n.width > 0 then return true end
    if (id == HLIST or id == VLIST) and n.head and inked(n.head) then return true end
  end
  return false
end
local function total(head)
  local t = 0
  for n in node.traverse(head) do
    local id = n.id
    if id == HLIST or id == VLIST or id == RULE then t = t + n.height + n.depth
    elseif id == GLUE or id == KERN then t = t + n.width end
  end
  return t
end
local function rowsOf(col)
  local rows = {}
  for n in node.traverse_id(HLIST, col.head) do rows[#rows + 1] = n end
  return rows
end
local function squeeze(line)
  local cols, count = {}, nil
  for n in node.traverse_id(VLIST, line.head) do
    local first = n.head
    while first and first.id ~= HLIST do first = first.next end
    if first and node.has_attribute(first, ROW) then
      local rows = rowsOf(n)
      if count and #rows ~= count then return end
      count = #rows
      cols[#cols + 1] = { box = n, rows = rows }
    end
  end
  if #cols < 1 or not count then return end
  local changed = false
  for k = count, 2, -1 do
    local empty = true
    for _, c in ipairs(cols) do
      if inked(c.rows[k].head) then empty = false break end
    end
    if empty then
      for _, c in ipairs(cols) do
        local row = c.rows[k]
        local before = row.prev
        if before and (before.id == GLUE or before.id == KERN) then
          c.box.head = node.remove(c.box.head, before)
          node.free(before)
        end
        c.box.head = node.remove(c.box.head, row)
        node.flush_node(row)
      end
      changed = true
    end
  end
  if not changed then return end
  for _, c in ipairs(cols) do
    local first = c.box.head
    local h = (first and (first.id == HLIST or first.id == VLIST)) and first.height or 0
    local t = total(c.box.head)
    c.box.height = h
    c.box.depth = t - h
  end
  local _, h, d = node.dimensions(line.glue_set, line.glue_sign, line.glue_order, line.head)
  line.height = h
  line.depth = d
end
luatexbase.add_to_callback('post_linebreak_filter', function(head)
  for line in node.traverse_id(HLIST, head) do squeeze(line) end
  return true
end, 'plaid.glossrows')
\\end{luacode*}
% A translation never begins a page: it stays with the last lines it translates.
\\usepackage{etoolbox}
\\makeatletter
\\patchcmd{\\gl@wrap@below@ft@a}{\\vskip\\lingaboveglftskip}{\\par\\nobreak\\vskip\\lingaboveglftskip}{}{}
% The blocks of a long example are evened out, so the last is never one or
% two words alone on lines of their own: its last block is broken like any
% other, ragged right, rather than left as short as it comes.
\\apptocmd{\\glw@printilgsetup}{\\parfillskip=\\z@\\hbadness=\\@M}{}{}
\\makeatother
% An example's number reads left to right in a text written right to left too,
% and the vocabulary links to it.
\\newcommand{\\PlaidExampleNumber}[1]{\\hypertarget{plaidex.\\thechapter.#1}{(#1)}}
\\lingset{exnoformat=\\begingroup\\textdir TLT\\PlaidExampleNumber X\\endgroup}

% The title page: the title a third of the way down, and under it the
% author and date when \\author and \\date below give them.
\\makeatletter
\\renewcommand{\\maketitle}{\\begin{titlepage}\\centering
  \\vspace*{.22\\textheight}
  {\\fontsize{28}{34}\\selectfont \\@title\\par}
  \\vspace{2.5\\baselineskip}
  {\\Large \\@author\\par}
  \\vspace{\\baselineskip}
  {\\large \\@date\\par}
  \\end{titlepage}}
\\makeatother

% How each line looks. Change one here to change it throughout the book.
\\newcommand{\\PlaidWord}[1]{\\textit{#1}}           % the words
\\newcommand{\\PlaidOrthography}[1]{#1}             % each orthography
\\newcommand{\\PlaidWordField}[1]{#1}               % each word field
\\newcommand{\\PlaidMorphemes}[1]{\\textit{#1}}      % the morphemes
\\newcommand{\\PlaidMorphemeField}[1]{#1}           % each morpheme field
\\newcommand{\\PlaidTranslation}[1]{‘#1’}           % the free translation
\\newcommand{\\PlaidSentenceField}[2]{\\newline\\textit{#1:} #2} % every other sentence field
\\newcommand{\\PlaidSentenceLinks}[1]{#1}  % the links to other sentences
\\newcommand{\\PlaidExampleLink}[1]{\\hyperlink{plaidex.\\thechapter.#1}{\\begingroup\\textdir TLT(#1)\\endgroup}} % another example of the chapter, by its number
\\newcommand{\\PlaidLinkTo}[2]{#1~\\PlaidExampleLink{#2}}  % a link from this sentence: its label, the other's number
\\newcommand{\\PlaidLinkFrom}[2]{\\ensuremath{\\leftarrow}\\,\\PlaidExampleLink{#1}~#2} % a link to this sentence: the other's number, its label
\\newcommand{\\PlaidLinkFromRTL}[2]{\\ensuremath{\\rightarrow}\\,\\PlaidExampleLink{#1}~#2} % the same, in a text written right to left
\\newcommand{\\PlaidSpeaker}[1]{\\textsc{#1}:}      % the speaker
\\newcommand{\\PlaidMetadata}[2]{\\par\\noindent\\hangindent=1em\\hangafter=1 \\textit{#1:}\\enspace #2\\par} % a document's metadata, labeled as a sentence field is
\\newenvironment{PlaidMetadataList}{\\par\\small\\raggedright\\parskip=0pt\\relax}{\\par\\addvspace{\\baselineskip}}
\\newcommand{\\PlaidAbbreviation}[2]{\\item[#1] #2}
\\newenvironment{PlaidAbbreviationList}{%
  \\begin{multicols}{2}\\raggedright
  \\begin{list}{}{\\setlength{\\labelwidth}{4.5em}\\setlength{\\leftmargin}{5em}%
    \\setlength{\\itemsep}{0pt}\\setlength{\\parsep}{0pt}\\renewcommand{\\makelabel}[1]{##1\\hfil}}}%
  {\\end{list}\\end{multicols}}

% The vocabulary. A linked word or morpheme in the texts links to its entry.
\\newcommand{\\PlaidHomonym}[1]{\\textsubscript{\\normalfont #1}} % an entry's number: kai₁
\\newcommand{\\PlaidEntry}[2]{\\par\\hangindent=1em\\hangafter=1\\noindent #1 #2\\par} % an entry
\\newcommand{\\PlaidEntryForm}[1]{\\textbf{#1}}     % an entry's form
\\newcommand{\\PlaidEntryGloss}[1]{‘#1’}            % its gloss
\\newcommand{\\PlaidEntryField}[2]{\\textit{#1:} #2.} % each other field
\\newcommand{\\PlaidEntryExamples}[1]{(#1)}         % the examples that show it
\\newcommand{\\PlaidExampleRef}[2]{\\hyperlink{plaidex.#1.#2}{#1.#2}} % chapter and example
\\newcommand{\\PlaidSense}[2]{\\textbf{#1.}~#2}     % a sense, by its number
\\newcommand{\\PlaidEntryTarget}[2]{\\hypertarget{plaidentry.#1}{#2}} % where a link to an entry goes
\\newcommand{\\PlaidLinked}[2]{\\leavevmode\\rlap{#2}#1}              % a cell, and over it its links
\\newcommand{\\PlaidEntryLink}[2]{\\hbox{\\hyperlink{plaidentry.#1}{\\phantom{\\strut #2}}}} % a link to an entry, invisible, the size of #2
\\newenvironment{PlaidEntryList}{\\begin{multicols}{2}\\raggedright\\small}{\\end{multicols}}

% Text that reads the other way from the text around it. A right-to-left run
% inside left-to-right text is boxed, since LuaTeX shapes it backwards
% otherwise.
\\DeclareRobustCommand{\\PlaidRTL}[1]{\\leavevmode\\hbox{\\textdir TRT #1}}
\\DeclareRobustCommand{\\PlaidLTR}[1]{{\\textdir TLT #1}}
% A text written right to left: its examples run right to left.
\\newenvironment{PlaidRightToLeft}{\\par\\pardir TRT\\textdir TRT}{\\par}

\\usepackage[hidelinks]{hyperref}

% The table of contents is read from the previous run, so the first run
% leaves it empty, and says so on the page and in the log. latexmk runs
% LuaLaTeX again by itself.
\\newcommand{\\PlaidContentsNote}{}
\\IfFileExists{\\jobname.toc}{}{\\renewcommand{\\PlaidContentsNote}{%
  \\emph{The table of contents is filled in when the book is compiled again.}%
  \\GenericWarning{}{LaTeX Warning: The table of contents is empty. Rerun to get cross-references right.}}}

\\begin{document}

% ---- Front matter -----------------------------------------------------------
% Add a title page, a preface, acknowledgments and the like here.
\\frontmatter
\\title{${heading(title)}}
\\author{}
\\date{}
\\maketitle
\\tableofcontents
\\PlaidContentsNote
${abbreviations ? '\\include{abbreviations}\n' : ''}% ---- End of front matter ----------------------------------------------------

\\mainmatter
% One chapter per text, each running on after the one before. To compile
% only some of them while you work, put a % before the others.
${includes}

\\backmatter
${vocabulary ? '\\include{vocabulary}\n' : ''}\\end{document}
`;
}

const LATEXMKRC = `# latexmk: compile main.tex with LuaLaTeX.
$pdf_mode = 4;
$pdflatex = 'lualatex %O %S';
$lualatex = 'lualatex %O %S';
`;

/** README.txt: how to compile, in the fewest words. */
const formatReadme = ({ title, chapterCount, vocabulary = false }) =>
  [
    `${texLine(title)}: LaTeX source for a book of interlinear texts, exported from Plaid.`,
    '',
    'Contents:',
    '  main.tex           the book: preamble, front matter, table of contents',
    '  abbreviations.tex  the gloss abbreviations the texts use',
    `  texts/             one chapter per text (${chapterCount})`,
    ...(vocabulary ? ['  vocabulary.tex     the vocabulary the texts use'] : []),
    '  latexmkrc          makes latexmk use LuaLaTeX',
    '',
    'To compile, with TeX Live 2023 or later:',
    '  latexmk -lualatex main.tex',
    '',
    'latexmk runs LuaLaTeX as many times as the book needs. Run by hand,',
    'LuaLaTeX has to run twice: the first run leaves the table of contents',
    'empty, and the second fills it in.',
    '  lualatex main.tex',
    '  lualatex main.tex',
    '',
    'An online editor that compiles with latexmk works too: upload the .zip',
    'and set its compiler to LuaLaTeX.',
    '',
    'Front matter (title page, preface, acknowledgments) goes between the',
    '"Front matter" markers in main.tex. The look of each interlinear line is',
    'set by the \\Plaid... commands in the preamble.',
    '',
    'Fonts: Charis SIL, with Noto fonts for other scripts. A character no',
    'installed font has is left out, and the log says so. main.tex names',
    'the Noto fonts it looks for.',
    '',
  ].join('\n');

/**
 * The whole bundle from each text's chapter source.
 *
 * texts: [{ name, tex }] in book order. vocabulary: the vocabulary
 * chapters' source (formatVocabulary), or null. glossTags: what formatChapter
 * gathered over the texts. Returns [{ path, data }] for assembleZip.
 */
export function buildLatexBook({
  title,
  texts,
  projectConfig,
  vocabulary = null,
  glossTags = null,
}) {
  const chapters = texts.map((t, i) => chapterFileName(i, texts.length, t.name));
  const scripts = scriptCollector();
  const tags = [];
  for (const t of texts) {
    scripts.add(t.tex);
    tags.push(...smallCapsIn(t.tex));
  }
  // The vocabulary's small caps are all glosses.
  const vocabularyTags = vocabulary ? smallCapsIn(vocabulary) : [];
  tags.push(...vocabularyTags);
  scripts.add(title);
  if (vocabulary) scripts.add(vocabulary);
  return [
    {
      path: 'main.tex',
      data: formatMain({ title, chapters, scripts: scripts.scripts(), vocabulary: !!vocabulary }),
    },
    {
      path: 'abbreviations.tex',
      data: formatAbbreviations(
        tags,
        projectConfig,
        glossTags ? new Set([...glossTags, ...vocabularyTags]) : undefined,
      ),
    },
    ...texts.map((t, i) => ({ path: `texts/${chapters[i]}.tex`, data: t.tex })),
    { path: 'latexmkrc', data: LATEXMKRC },
    ...(vocabulary ? [{ path: 'vocabulary.tex', data: vocabulary }] : []),
    {
      path: 'README.txt',
      data: formatReadme({ title, chapterCount: texts.length, vocabulary: !!vocabulary }),
    },
  ];
}
