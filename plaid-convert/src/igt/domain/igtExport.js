// Render a derived sentence (IgtDocument doc.sentences[i] shape) as
// publication-ready interlinear text. Pure functions — unit-tested, no DOM.
//
// Formats:
//   plain   — column-aligned text (one line per tier + quoted free translation)
//   tsv     — one row per tier, tab-separated (pastes cleanly into spreadsheets)
//   gb4e    — LaTeX \begin{exe}\ex\gll … (two aligned lines + \glt)
//   expex   — LaTeX \ex\begingl \gla/\glb/\glft … (safe expex subset)
//   leipzig — HTML for leipzig.js (<div data-gloss> + one <p> per line)
//
// Line 1 is always the morpheme-segmented word forms ("tod-os"); the gloss
// line(s) join each word's morpheme values the same way. The joint between
// two morphemes is "=" when either is a clitic (metadata.morphType), else "-"
// — see domain/affixMarkers.js; markers are display-only, never stored.
// Words with no morphemes fall back to their surface form. LaTeX formats
// need equal token counts per line, so an empty cell becomes {} and a cell
// with a space in it is braced (texWord). They also set the gloss line's
// grammatical abbreviations in small caps (texGloss). Untokenized baseline
// text (punctuation) gets its own column with empty gloss cells.

import { canNameWord, equalsBefore, joinMorphemes } from './affixMarkers.js';
import { layoutPieces, pieceGapsOf } from '../../ui/domain/pieces.js';
import { boundByPieces, glossSmallCaps } from './tagsets.js';
import { isTexSpecial, texEscape, texLine } from './tex.js';
import { displayWidth, padToWidth } from '../../ui/lib/displayWidth.js';
import { htmlText } from '../../ui/lib/html.js';
import { tsvCell } from '../export/vocabTsv.js';
import { translationFieldOf } from './sentenceRole.js';
import { msg } from '../../messages.js';

// The formats' labels are messages, shown through t().

export const COPY_FORMATS = [
  { id: 'plain', label: msg('Plain text (aligned)') },
  { id: 'tsv', label: msg('Tab-separated (spreadsheet)') },
  { id: 'gb4e', label: msg('LaTeX: gb4e') },
  { id: 'expex', label: msg('LaTeX: ExPex') },
  { id: 'leipzig', label: msg('HTML: leipzig.js') },
];

export const COPY_FORMAT_STORAGE_KEY = 'plaid_igt_copy_format';

/** A morpheme's display form: the user-editable metadata.form when the key
 * exists (it may legitimately be ''), else the raw baseline content. Shared
 * with the document/flextext exporters in src/export/. */
export const morphFormOf = (m) => {
  const meta = m?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return m?.content ?? '';
};

/**
 * A word's pieces in the order they are said (layoutPieces), one a morpheme
 * for every morpheme in one piece. `morphemes` are the word's as derived, and
 * each piece is `{ m, morpheme, piece, text, gapBefore, gapAfter, morphType,
 * equalsBefore }`: the morpheme it is of, that one's index, and what
 * joinerBetween reads.
 */
export const piecesInOrder = (morphemes) =>
  layoutPieces(
    morphemes.map((m) => ({ form: morphFormOf(m), gaps: pieceGapsOf(m?.metadata) })),
  ).map((p) => {
    const m = morphemes[p.morpheme];
    return {
      ...p,
      m,
      morphType: m?.morphType ?? null,
      equalsBefore: equalsBefore(m?.metadata),
    };
  });

// When EVERY piece is blank (e.g. an unglossed multi-morpheme word) the result
// is empty rather than a bare run of joints ("-"/"--"), which read as a stray
// gloss in exports/copy.
const joinPieces = (pieces) =>
  pieces.some(({ text }) => (text ?? '').trim() !== '') ? joinMorphemes(pieces) : '';

/** A word's segmented form, its pieces joined with -/= from the morphemes'
 * morphTypes: "ge-sag-t". Shared with src/export/. */
export const joinMorphemeForms = (morphemes) => joinPieces(piecesInOrder(morphemes));

/** One value a morpheme (`texts` and `morphemes` are parallel arrays), joined
 * as the forms are, a morpheme's value under each of its pieces:
 * "PTCP-say-PTCP". */
export const joinMorphemeTexts = (morphemes, texts) =>
  joinPieces(piecesInOrder(morphemes).map((p) => ({ ...p, text: texts[p.morpheme] })));

// Per-word cells: surface and segmented form + one value per orthography +
// one joined-gloss string per morph field + one value per word field. morphPieces holds, per morph field, the
// gloss under each piece and whether it can never name the word, which is how
// the LaTeX small caps read the joined gloss (texGloss).
export function wordCells(token, { morphFields, wordFields, orthographies = [] }) {
  const morphemes = token.morphemes || [];
  const bound = morphemes.map((m) => !canNameWord(m.morphType, morphFormOf(m)));
  const said = piecesInOrder(morphemes);
  const segmented = morphemes.length ? joinMorphemeForms(morphemes) : (token.content ?? '');
  const morphLines = morphFields.map((f) =>
    morphemes.length
      ? joinMorphemeTexts(
          morphemes,
          morphemes.map((m) => m.annotations?.[f]?.value ?? ''),
        )
      : '',
  );
  const morphPieces = morphFields.map((f) =>
    said.map(({ m, morpheme }) => ({
      text: m.annotations?.[f]?.value ?? '',
      bound: bound[morpheme],
    })),
  );
  const wordLines = wordFields.map((f) => token.annotations?.[f]?.value ?? '');
  const orthLines = orthographies.map((name) => token.orthographies?.[name] ?? '');
  return { surface: token.content ?? '', segmented, orthLines, morphLines, morphPieces, wordLines };
}

// One cell column per piece of the sentence in reading order: word tokens plus
// the baseline runs no token covers (punctuation, stray characters), which the
// Analyze grid shows as inert columns and which the built-in tokenizer leaves
// untokenized on purpose. A gap contributes its text to line 1 and nothing to
// the gloss/word tiers. Whitespace-only gaps (ordinary spacing) are dropped.
// A sentence without derived `pieces` (a test fixture) falls back to its
// token list.
function columnCells(sentence, fields) {
  const pieces =
    sentence.pieces || (sentence.tokens || []).map((tok) => ({ type: 'token', ...tok }));
  const cells = [];
  for (const piece of pieces) {
    if (piece.type === 'token') {
      cells.push(wordCells(piece, fields));
      continue;
    }
    const text = (piece.content ?? '').trim();
    if (text === '') continue;
    cells.push({
      surface: text,
      segmented: text,
      orthLines: (fields.orthographies || []).map(() => ''),
      morphLines: fields.morphFields.map(() => ''),
      morphPieces: fields.morphFields.map(() => null),
      wordLines: fields.wordFields.map(() => ''),
    });
  }
  return cells;
}

// A line break or tab inside a value would break every copy format's
// layout: the plain text's columns, a Leipzig word, a TSV row. Each becomes
// one space here, once for all of them.
const oneLine = (s) => String(s ?? '').replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, ' ');

/**
 * A sentence's aligned lines, one cell per column: the word line, then one
 * line per morph field and per word field. `fields.wordLine` asks for the
 * word as written ('surface'), segmented into its morphemes ('segmented', the
 * default) or both, and `fields.orthographies` adds a line per orthography
 * after the word line (the plain-text export's selection).
 */
export function tiers(sentence, fields) {
  const cells = columnCells(sentence, fields);
  const wordLine = fields.wordLine || 'segmented';
  const lines = [];
  if (wordLine !== 'segmented') {
    lines.push({ label: null, cells: cells.map((c) => oneLine(c.surface)) });
  }
  if (wordLine !== 'surface') {
    lines.push({ label: null, cells: cells.map((c) => oneLine(c.segmented)) });
  }
  (fields.orthographies || []).forEach((name, i) => {
    lines.push({ label: name, cells: cells.map((c) => oneLine(c.orthLines[i])) });
  });
  fields.morphFields.forEach((f, i) => {
    lines.push({
      label: f,
      cells: cells.map((c) => oneLine(c.morphLines[i])),
      pieces: cells.map((c) => c.morphPieces[i]),
    });
  });
  fields.wordFields.forEach((f, i) => {
    lines.push({ label: f, cells: cells.map((c) => oneLine(c.wordLines[i])) });
  });
  return lines;
}

// The free translation: the value of the first field whose role is
// translation that holds one (`fields.translationFields`, translationFieldOf),
// '' when none does.
const freeTranslation = (sentence, fields) => {
  const field = translationFieldOf(fields.translationFields, sentence.annotations);
  return (field && sentence.annotations[field].value) || '';
};

// The sentence fields under the tiers, each with a value: the free
// translation (freeTranslation's field) quoted, every other one, a note or a
// literal translation, under its field name.
function sentenceLines(sentence, fields) {
  const translated = translationFieldOf(fields.translationFields, sentence.annotations);
  return fields.sentFields
    .map((f) => ({
      label: f,
      value: sentence.annotations?.[f]?.value ?? '',
      translation: f === translated,
    }))
    .filter((tok) => tok.value !== '');
}

// ---- plain ----------------------------------------------------------------
export function formatPlain(sentence, fields) {
  const lines = tiers(sentence, fields);
  const n = lines[0].cells.length;
  const widths = Array.from({ length: n }, (_, i) =>
    Math.max(...lines.map((l) => displayWidth(l.cells[i]))),
  );
  const out = lines.map((l) =>
    l.cells
      .map((c, i) => padToWidth(c, widths[i]))
      .join('  ')
      .trimEnd(),
  );
  for (const tok of sentenceLines(sentence, fields)) {
    out.push(tok.translation ? `‘${tok.value}’` : `${tok.label}: ${tok.value}`);
  }
  return out.join('\n');
}

// ---- tsv ------------------------------------------------------------------
// Cells through the one TSV escaper (vocabTsv.js tsvCell).

export function formatTsv(sentence, fields) {
  const out = tiers(sentence, fields).map((l) => l.cells.map(tsvCell).join('\t'));
  for (const tok of sentenceLines(sentence, fields)) {
    out.push(tok.translation ? tsvCell(tok.value) : `${tsvCell(tok.label)}\t${tsvCell(tok.value)}`);
  }
  return out.join('\n');
}

// ---- LaTeX ----------------------------------------------------------------
// A gloss as a paper sets it: each grammatical abbreviation in small caps
// (glossSmallCaps, the tagsets' rule, which the Analyze tab also shows by),
// written in lowercase because \textsc only changes lowercase letters and
// \textsc{NOM} prints as full capitals. "1SG.NOM" gives \textsc{1sg}.\textsc{nom}.
// A word's joined morpheme gloss is read by its pieces: its stems' glosses as
// one unit with the fall-back, so pass.PST=and keeps pass, and an affix's or a
// clitic's with none, so the suffix of pass.PST-sbj:3.pfv is all tags. A part
// holds only letters, marks and digits, none of them a LaTeX special.
//
// Lowercase for \textsc. Turkish capital dotted I (U+0130) lowercases to i
// plus a combining dot above everywhere but a Turkish locale, and the dot
// would then print over a small-caps i. It is set as a plain i.
const smallCapsText = (part) => part.replace(/\u0130/g, 'i').toLowerCase();
export const texGloss = (s, pieces) =>
  glossSmallCaps(s, { bound: boundByPieces(pieces) })
    .map((p) => (p.smallCaps ? `\\textsc{${smallCapsText(p.text)}}` : texEscape(p.text)))
    .join('');

// gb4e and ExPex split each line into words at spaces, so a cell is always one
// word: a blank one is {} and one with a space inside ("look after") is braced.
// ExPex also ends a line at the first //, so a cell holding one (a URL, a
// gloss like PST//FUT) is braced too, where the delimiter cannot see it.
// A run of whitespace becomes one space, since a blank line inside \gll or
// \gla would end the paragraph.
//
// ExPex also stops ("Extra \else") or misaligns the line when a \gla word is
// one escaped special alone (\{, \_, \$, \textbackslash{}), braced or not, so
// a cell that opens with a special opens with an empty group, which it prints
// as nothing. A \gla word that is one of + @ [ ] alone is ExPex markup (a
// bracket, a skipped gloss), so such a cell opens with one too.
const EXPEX_MARKUP_WORD = /^[+@[\]]$/;
export const texWord = (render) => (s) => {
  const text = texLine(s);
  if (text === '') return '{}';
  const lead = isTexSpecial(text[0]) || EXPEX_MARKUP_WORD.test(text) ? '{}' : '';
  const body = lead + render(text);
  return text.includes(' ') || text.includes('//') ? `{${body}}` : body;
};
export const texCell = texWord(texEscape);
// A gloss line's cells, each read by its morpheme pieces when it has them
// (a word field's line has none, and each cell is one word's gloss).
const texGlossCells = (line, n) =>
  (line?.cells ?? Array.from({ length: n }, () => '')).map((c, i) =>
    texWord((tok) => texGloss(tok, line?.pieces?.[i]))(c),
  );

export function formatGb4e(sentence, fields) {
  const lines = tiers(sentence, fields);
  const forms = lines[0].cells.map(texCell).join(' ');
  // gb4e's \gll takes exactly two aligned lines: forms + the first gloss tier.
  const gloss = texGlossCells(lines[1], lines[0].cells.length).join(' ');
  const tr = freeTranslation(sentence, fields);
  return [
    '\\begin{exe}',
    '\\ex',
    `\\gll ${forms}\\\\`,
    `     ${gloss}\\\\`,
    `\\glt \`${texEscape(texLine(tr))}'`,
    '\\end{exe}',
  ].join('\n');
}

export function formatExpex(sentence, fields) {
  const lines = tiers(sentence, fields);
  const forms = lines[0].cells.map(texCell).join(' ');
  const gloss = texGlossCells(lines[1], lines[0].cells.length).join(' ');
  const tr = freeTranslation(sentence, fields);
  return [
    '\\ex',
    '\\begingl',
    `\\gla ${forms} //`,
    `\\glb ${gloss} //`,
    // Braced, so a // in the translation is not the end of the line.
    `\\glft {\`${texEscape(texLine(tr))}'} //`,
    '\\endgl',
    '\\xe',
  ].join('\n');
}

// ---- HTML (leipzig.js) ------------------------------------------------------
// leipzig.js: <div data-gloss> with one <p> per aligned line + a final <p>
// for the free translation. leipzig.js splits a line into words with
// /{(.*?)}|([^\s]+)/g, so a blank cell is `{}` and a cell holding whitespace
// is braced whole, as in gb4e and ExPex. A non-breaking space will not do:
// \s matches it. leipzig.js 0.8.0 has no escape for a brace, so a cell
// holding one still breaks the alignment ("{x" and "y}" side by side read as
// one word, a cell "{y}" loses its braces). Left so (REV-R4-IGT E2).
export function formatLeipzig(sentence, fields) {
  const cell = (s) => (s === '' || /\s/.test(s) ? `{${htmlText(s)}}` : htmlText(s));
  const lines = tiers(sentence, fields).map((l) => `  <p>${l.cells.map(cell).join(' ')}</p>`);
  const tr = freeTranslation(sentence, fields);
  if (tr) lines.push(`  <p>‘${htmlText(tr)}’</p>`);
  return ['<div data-gloss>', ...lines, '</div>'].join('\n');
}

export function formatSentence(sentence, fields, format) {
  if (format === 'tsv') return formatTsv(sentence, fields);
  if (format === 'gb4e') return formatGb4e(sentence, fields);
  if (format === 'expex') return formatExpex(sentence, fields);
  if (format === 'leipzig') return formatLeipzig(sentence, fields);
  return formatPlain(sentence, fields);
}
