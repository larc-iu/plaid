// The .umr file: a sequence of sentences, each four blocks — tokens, sentence
// level graph, alignment, document level graph — separated by a line of 80 '#'
// (docs/umr/umr-file-format.md).
//
// Reading is deliberately more forgiving than umrtools/validate.py, because
// every released corpus breaks the spec somewhere: the English file puts two
// empty lines between blocks, three files have no '# :: sntN' line at all,
// Arapaho and Sanapaná use interlinear headers that predate the standard,
// Navajo writes 'sNv :0-0' with the space on the wrong side of the colon, and
// Sanapaná still has UMR 1.0's '-1--1' for unaligned. Each tolerance used
// leaves a warning behind, and writing always produces the modern spelling.

import {
  nfc,
  parsePenman,
  penmanOrder,
  penmanProblems,
  serializePenman,
  relationProblem,
} from './penman.js';
import { displayWidth, padToWidth } from '../../../../plaid-ui/src/lib/displayWidth.js';
import { t } from '../../../../plaid-ui/src/lib/i18n.js';

const SEPARATOR = '#'.repeat(80);

// Block headers, matched loosely so that spacing and a missing colon still
// find the block, and compared against the canonical spelling for a warning.
const BLOCK_HEADERS = [
  {
    key: 'graph',
    canonical: '# sentence level graph:',
    re: /^#\s*sentence\s+level\s+graph\s*:?\s*$/i,
  },
  { key: 'alignment', canonical: '# alignment:', re: /^#\s*alignment\s*:?\s*$/i },
  {
    key: 'doc',
    canonical: '# document level annotation:',
    re: /^#\s*document\s+level\s+(annotation|graph)\s*:?\s*$/i,
  },
];

const SENT_ID = /^#\s*::\s*snt([0-9]+)(?:\s+(.*))?$/;

// Language names the obsolete headers spell out, and the ISO codes they mean.
const LANGUAGE_CODES = {
  english: 'en',
  spanish: 'es',
  portuguese: 'pt',
  chinese: 'zh',
  french: 'fr',
};

const languageCode = (text) => {
  const value = String(text).trim();
  if (/^[a-z]{2,3}$/.test(value)) return value;
  return LANGUAGE_CODES[value.toLowerCase()] ?? null;
};

// The modern headers (validate.py:123). Everything else that is recognized is
// obsolete and is upgraded when the file is written back.
const MODERN = [
  [/^Index$/, 'index', null],
  [/^Words$/, 'words', null],
  [/^Word Gloss \(([a-z]{2,3})\)$/, 'word-gloss', 1],
  [/^Part of Speech$/, 'pos', null],
  [/^Morphemes$/, 'morphemes', null],
  [/^Morpheme Gloss \(([a-z]{2,3})\)$/, 'morpheme-gloss', 1],
  [/^Morpheme Category$/, 'morpheme-category', null],
  [/^Sentence$/, 'sentence', null],
  [/^Sentence Gloss \(([a-z]{2,3})\)$/, 'sentence-gloss', 1],
];

// The headers the released corpora actually use (validate.py:124 plus the
// Arapaho and Sanapaná spellings it does not cover).
const OBSOLETE = [
  [/^tx$/, 'words', null],
  [/^mb$/, 'morphemes', null],
  [/^ge$/, 'morpheme-gloss', null],
  [/^ps$/, 'pos', null],
  [/^tr$/, 'sentence-gloss', null],
  [/^Morpheme Gloss\s*\(([^)]+)\)$/, 'morpheme-gloss', 1],
  [/^Morphemes\s*\(([^)]+)\)$/, 'morpheme-gloss', 1],
  [/^Morpheme Cat$/, 'morpheme-category', null],
  [/^Word Gloss\s*\(([^)]+)\)$/, 'word-gloss', 1],
  [/^Word Gloss$/, 'word-gloss', null],
  [/^Translation\s*\(([^)]+)\)$/, 'sentence-gloss', 1],
  [/^Sentence Gloss\s*\(([^)]+)\)$/, 'sentence-gloss', 1],
  [/^([A-Za-z]+) Sent Gloss$/, 'sentence-gloss', 1],
  [/^Part of Speech$/, 'pos', null],
];

function classifyHeader(header) {
  const text = header.trim();
  for (const [re, key, group] of MODERN) {
    const match = re.exec(text);
    if (match) return { key, lang: group === null ? null : match[group], obsolete: false };
  }
  for (const [re, key, group] of OBSOLETE) {
    const match = re.exec(text);
    if (match) {
      return { key, lang: group === null ? null : languageCode(match[group]), obsolete: true };
    }
  }
  return { key: 'other', lang: null, obsolete: false };
}

// A gloss line's modern header needs a language code. Where the obsolete
// header carried none, 'und' (ISO 639-3 for undetermined) says so rather than
// guessing, and keeps the written line inside the standard's grammar.
const GLOSS_KEYS = new Set(['word-gloss', 'morpheme-gloss', 'sentence-gloss']);

// The format's own headers, written into the file.
const MODERN_HEADERS = {
  index: 'Index',
  words: 'Words',
  'word-gloss': 'Word Gloss', // i18n-ignore: a file header
  pos: 'Part of Speech', // i18n-ignore: a file header
  morphemes: 'Morphemes',
  'morpheme-gloss': 'Morpheme Gloss', // i18n-ignore: a file header
  'morpheme-category': 'Morpheme Category', // i18n-ignore: a file header
  sentence: 'Sentence',
  'sentence-gloss': 'Sentence Gloss', // i18n-ignore: a file header
};

/** The header to write for an interlinear line, upgrading an obsolete one. */
export function modernHeader(line) {
  const base = MODERN_HEADERS[line.key];
  if (!base) return line.header;
  if (!GLOSS_KEYS.has(line.key)) return base;
  return `${base} (${line.lang || 'und'})`;
}

const RANGE = /^([0-9]+)-([0-9]+)$/;

function parseAlignmentValue(text, warn, variable) {
  const spans = [];
  for (const piece of text.split(',')) {
    const value = piece.trim();
    if (value === '0-0' || value === '') continue;
    if (value === '-1--1') {
      warn(
        'legacy-unaligned',
        t("Alignment '-1--1' of ''{v}'' is UMR 1.0 for unaligned.", { v: variable }),
      );
      continue;
    }
    const match = RANGE.exec(value);
    if (!match) {
      warn(
        'invalid-token-range',
        t("Cannot read the token range ''{value}'' of ''{v}''.", { value, v: variable }),
      );
      continue;
    }
    spans.push([Number(match[1]), Number(match[2])]);
  }
  return spans;
}

/**
 * The alignment block: each line a variable, a colon and the word ranges it
 * covers. Exported so that mending a sentence the parser kept as text can
 * anchor the nodes it writes to the words the file named.
 *
 * @param {string[]|string} block the block's lines, or its text
 * @param {(code: string, message: string) => void} [warn]
 * @returns {Map<string, Array<[number, number]>>}
 */
export function readAlignment(block, warn = () => {}) {
  const lines = Array.isArray(block) ? block : String(block ?? '').split('\n');
  const alignment = new Map();
  for (const line of lines) {
    if (isBlank(line)) continue;
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon === -1) {
      warn(
        'invalid-alignment',
        t("Alignment line without a colon: ''{line}''.", { line: trimmed }),
      );
      continue;
    }
    const variable = trimmed.slice(0, colon).trim();
    if (/\s/.test(trimmed.slice(0, colon))) {
      warn(
        'alignment-space-before-colon',
        t("Alignment of ''{v}'' has a space before the colon.", { v: variable }),
      );
    }
    if (alignment.has(variable)) {
      warn('duplicate-alignment', t("Repeated alignment of node ''{v}''.", { v: variable }));
    }
    alignment.set(variable, parseAlignmentValue(trimmed.slice(colon + 1), warn, variable));
  }
  return alignment;
}

// The triples inside one relation group. Read by brackets rather than by
// position, because Kukama writes '(past-reference / past-reference
// :contained s2m)' — a triple carrying a concept it does not need. Taking the
// relation as the anchor keeps the two nodes around it.
function triplesFrom(slice, group, warn) {
  const triples = [];
  let j = 0;
  while (j < slice.length) {
    if (slice[j] !== '(') {
      warn(
        'invalid-document-level',
        t("Stray token ''{token}'' in the ''{group}'' group.", { token: slice[j], group }),
      );
      j++;
      continue;
    }
    j++;
    const parts = [];
    let depth = 1;
    while (j < slice.length) {
      if (slice[j] === '(') depth++;
      else if (slice[j] === ')' && --depth === 0) {
        j++;
        break;
      } else parts.push(slice[j]);
      j++;
    }
    const at = parts.findIndex((part) => part.startsWith(':'));
    if (at <= 0 || at === parts.length - 1) {
      warn(
        'invalid-document-level',
        t("Cannot read a ''{group}'' triple from ''{text}''.", { group, text: parts.join(' ') }),
      );
      continue;
    }
    triples.push([parts[at - 1], parts[at], parts[at + 1]]);
  }
  return triples;
}

// The document-level block is its own little grammar: one node per sentence
// whose "relations" are labelled groups of bracketed triples.
function parseDocGraph(text, warn) {
  const tokens = text.match(/\(|\)|[^\s()]+/g);
  if (!tokens || !tokens.length) return null;
  let i = 0;
  const peek = () => tokens[i];

  // The token run inside the brackets that start here, brackets balanced.
  const balanced = () => {
    const start = ++i;
    let depth = 1;
    while (i < tokens.length) {
      if (tokens[i] === '(') depth++;
      else if (tokens[i] === ')' && --depth === 0) break;
      i++;
    }
    const slice = tokens.slice(start, i);
    if (tokens[i] === ')') i++;
    else
      warn(
        'missing-closing-bracket',
        t('The document level graph ends without a closing bracket.'),
      );
    return slice;
  };

  if (peek() !== '(') {
    warn(
      'invalid-document-level',
      t("Expected the opening bracket, found ''{token}''.", { token: String(peek()) }),
    );
    return null;
  }
  i++;
  const variable = peek();
  i++;
  if (!/^s[0-9]+s0$/.test(String(variable))) {
    warn(
      'invalid-document-level',
      t("Document-level variable ''{v}'' is not of the form sNs0.", { v: String(variable) }),
    );
  }
  if (peek() === '/') i++;
  else warn('invalid-document-level', t("Expected '/' after the document-level variable."));
  if (peek() === 'sentence') i++;
  else {
    warn(
      'missing-sentence-concept',
      t("Expected the concept 'sentence', found ''{token}''.", { token: String(peek()) }),
    );
  }

  const graph = { var: variable, temporal: [], modal: [], coref: [] };
  while (i < tokens.length && peek() !== ')') {
    const group = String(peek());
    i++;
    const bucket = /^:(temporal|modal|coref)$/.test(group) ? graph[group.slice(1)] : null;
    if (!bucket) {
      warn(
        'unknown-document-relation-group',
        t("Unknown document-level relation group ''{group}''.", { group }),
      );
    }
    if (peek() !== '(') {
      warn('invalid-document-level', t("Expected the bracketed ''{group}'' group.", { group }));
      continue;
    }
    const triples = triplesFrom(balanced(), group, warn);
    if (bucket) bucket.push(...triples);
  }
  return graph;
}

const isBlank = (line) => line.trim() === '';

function trimBlankEnds(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && isBlank(lines[start])) start++;
  while (end > start && isBlank(lines[end - 1])) end--;
  return lines.slice(start, end);
}

/**
 * Read a .umr file, in Unicode NFC as the format requires: a file written
 * with combining accents reads as the composed characters.
 *
 * @param {string} text
 * @returns {{ sentences: Array<object>, warnings: Array<{code: string, message: string, sentence: number|null}>, errors: Array<{code: string, message: string, sentence: number|null}> }}
 */
export function parseUmrFile(text) {
  const warnings = [];
  const errors = [];
  let currentSentence = null;
  const warn = (code, message) => warnings.push({ code, message, sentence: currentSentence });
  const error = (code, message) => errors.push({ code, message, sentence: currentSentence });

  const lines = nfc(String(text ?? '')).split('\n');
  const chunks = [];
  let preamble = [];
  let current = null;
  for (const line of lines) {
    if (/^#{3,}\s*$/.test(line)) {
      if (line.trimEnd() !== SEPARATOR) {
        warn('sentence-separator-width', t('A sentence separator is not exactly 80 hashes.'));
      }
      current = [];
      chunks.push(current);
      continue;
    }
    if (current) current.push(line);
    else preamble.push(line);
  }
  if (preamble.some((line) => !isBlank(line))) {
    warn(
      'content-before-first-sentence',
      t('Content before the first sentence separator was ignored.'),
    );
  }

  const sentences = [];
  chunks.forEach((chunk) => {
    // A file may end with a separator and nothing after it (the Chinese
    // corpus does); that is not a sentence.
    if (!chunk.some((line) => !isBlank(line))) return;
    currentSentence = sentences.length + 1;
    sentences.push(parseSentence(chunk, currentSentence, warn, error));
  });
  currentSentence = null;

  return { sentences, warnings, errors };
}

function splitBlocks(chunk, warn) {
  const bounds = {};
  chunk.forEach((line, index) => {
    if (!line.trimStart().startsWith('#')) return;
    for (const header of BLOCK_HEADERS) {
      if (bounds[header.key] !== undefined) continue;
      if (header.re.test(line.trim())) {
        if (line.trim() !== header.canonical) {
          warn(
            'nonstandard-block-header',
            t("Block header ''{found}'' is not ''{header}''.", {
              found: line.trim(),
              header: header.canonical,
            }),
          );
        }
        bounds[header.key] = index;
      }
    }
  });
  for (const header of BLOCK_HEADERS) {
    if (bounds[header.key] === undefined) {
      warn(
        'missing-block-header',
        t("Missing the ''{header}'' header.", { header: header.canonical }),
      );
    }
  }
  const at = (key, fallback) => (bounds[key] === undefined ? fallback : bounds[key]);
  const graphAt = at('graph', chunk.length);
  const alignAt = at('alignment', graphAt);
  const docAt = at('doc', alignAt);
  return {
    tokens: chunk.slice(0, graphAt),
    graph: chunk.slice(Math.min(graphAt + 1, chunk.length), alignAt),
    alignment: chunk.slice(Math.min(alignAt + 1, chunk.length), docAt),
    doc: chunk.slice(Math.min(docAt + 1, chunk.length)),
  };
}

function parseSentence(chunk, index, warn, error) {
  const blocks = splitBlocks(chunk, warn);

  let snt = null;
  let sentenceText = '';
  let idLineText = '';
  let sentenceLine = null;
  const meta = [];
  const ilg = [];
  for (const line of blocks.tokens) {
    if (isBlank(line)) continue;
    const trimmed = line.trimEnd();
    if (trimmed.trimStart().startsWith('#')) {
      const match = SENT_ID.exec(trimmed.trim());
      if (match) {
        if (snt !== null) {
          warn('multiple-sent-id', t('More than one sentence id in the token block.'));
        }
        snt = Number(match[1]);
        idLineText = (match[2] ?? '').trim();
        sentenceText = idLineText;
        continue;
      }
      meta.push(trimmed);
      continue;
    }
    const colon = trimmed.indexOf(':');
    if (colon === -1) {
      warn(
        'invalid-ilg',
        t("Token-block line without a header: ''{line}''.", { line: trimmed.trim() }),
      );
      continue;
    }
    const header = trimmed.slice(0, colon);
    const kind = classifyHeader(header);
    if (kind.obsolete) {
      warn(
        'obsolete-ilg',
        t("Obsolete interlinear glossing header ''{header}''.", { header: header.trim() }),
      );
    } else if (kind.key === 'other') {
      warn(
        'unknown-ilg',
        t("Unknown interlinear glossing header ''{header}''.", { header: header.trim() }),
      );
    }
    const value = trimmed.slice(colon + 1).trim();
    // The untokenized text, where an export writes it (ruled 2026-09-28): it
    // wins over text after the sentence id, which validate.py rejects once a
    // Words line follows.
    if (kind.key === 'sentence' && value && !sentenceLine) sentenceLine = value;
    ilg.push({
      header: header.trim(),
      key: kind.key,
      lang: kind.lang,
      items: value === '' ? [] : value.split(/\s+/),
    });
  }
  if (sentenceLine !== null) sentenceText = sentenceLine;
  if (snt === null) {
    warn('missing-sent-id', t('No sentence id line. The position in the file is used instead.'));
    snt = index;
  }
  // Without a Words line, the tokens are those after the sentence id, as the
  // official validator reads them. The space between them, lined up in
  // columns in some files, is then no text of the sentence's own.
  let words = ilg.find((line) => line.key === 'words')?.items ?? [];
  if (!words.length && idLineText) {
    words = idLineText.split(/\s+/);
    if (sentenceLine === null) sentenceText = words.join(' ');
    warn('words-from-sent-id', t('No Words line. The words after the sentence id are used.'));
  } else if (!words.length) warn('missing-words', t('No Words line in the token block.'));

  const graphText = trimBlankEnds(blocks.graph).join('\n');
  let graph = null;
  if (graphText.trim() !== '') {
    graph = parsePenman(graphText);
    graph.errors.forEach((e) =>
      error(
        'sentence-graph',
        t('{error} (line {line}, column {col})', { error: e.message, line: e.line, col: e.col }),
      ),
    );
  }

  const alignment = readAlignment(blocks.alignment, warn);

  const docText = trimBlankEnds(blocks.doc.filter((line) => !line.trim().startsWith('#'))).join(
    '\n',
  );
  const docGraph = docText.trim() === '' ? null : parseDocGraph(docText, warn);

  return {
    index,
    snt,
    sentenceText,
    meta,
    ilg,
    words,
    graph,
    alignment,
    docGraph,
    raw: {
      tokens: trimBlankEnds(blocks.tokens).join('\n'),
      graph: graphText,
      alignment: trimBlankEnds(blocks.alignment).join('\n'),
      doc: docText,
    },
  };
}

// The `Sentence:` line an export adds for the sentence's text, or null. Only
// where the text is not the Words joined by spaces (ruled 2026-09-28), so a
// file shaped like the released samples is written as they are, and never
// beside a Sentence line the sentence already has. Not either when the text
// has more items than the Words line: validate.py fails that
// (`sentence-word-mismatch`), and it happens only where a word holds a space,
// which the Words line writes as `_`.
function sentenceTextLine(sentence, lines) {
  const text = nfc(oneLine(sentence.sentenceText).trim());
  if (!text || lines.some((line) => line.key === 'sentence')) return null;
  const words = lines.find((line) => line.key === 'words')?.items ?? [];
  if (text === nfc(words.join(' '))) return null;
  if (text.split(/\s+/).length > words.length) return null;
  return { key: 'sentence', lang: null, header: 'Sentence', items: [text] };
}

function ilgLinesToWrite(sentence) {
  const given = sentence.ilg ?? [];
  const words = sentence.words ?? [];
  const index = given.find((line) => line.key === 'index') ?? {
    key: 'index',
    lang: null,
    header: 'Index',
    items: words.map((_, i) => String(i + 1)),
  };
  const wordsLine = given.find((line) => line.key === 'words') ?? {
    key: 'words',
    lang: null,
    header: 'Words',
    items: words,
  };
  const rest = given.filter((line) => line.key !== 'index' && line.key !== 'words');
  // A line with nothing on it is dropped: the standard's grammar requires at
  // least one item after the header, and an empty gloss carries no annotation.
  // So is a Sentence line (a sentence field mapped to it) with more items than
  // the Words line, which validate.py fails (`sentence-word-mismatch`), as
  // `sentenceTextLine` leaves out the text in that case.
  const wordCount = (wordsLine.items ?? []).length;
  const lines = [index, wordsLine, ...rest].filter(
    (line) =>
      (line.items ?? []).length > 0 && !(line.key === 'sentence' && line.items.length > wordCount),
  );
  // The text goes before the sentence's translations, where the standard's
  // example has it.
  const text = sentenceTextLine(sentence, lines);
  if (text) {
    const at = lines.findIndex((line) => line.key === 'sentence-gloss');
    lines.splice(at === -1 ? lines.length : at, 0, text);
  }
  return lines;
}

const formatSpans = (spans) =>
  !spans || !spans.length ? '0-0' : spans.map(([begin, end]) => `${begin}-${end}`).join(',');

// One line a node, in the order the graph above writes them out, as the
// released files list them: an export imported and exported again lists them
// the same way. A node the graph does not write follows, then a variable only
// the alignment names.
function serializeAlignment(sentence) {
  const alignment = sentence.alignment ?? new Map();
  const lines = [];
  const written = new Set();
  const nodes = sentence.graph?.nodes;
  if (nodes) {
    for (const variable of [...penmanOrder(sentence.graph), ...nodes.keys()]) {
      if (written.has(variable)) continue;
      written.add(variable);
      lines.push(`${variable}: ${formatSpans(alignment.get(variable))}`);
    }
  }
  for (const [variable, spans] of alignment) {
    if (written.has(variable)) continue;
    lines.push(`${variable}: ${formatSpans(spans)}`);
  }
  return lines;
}

function serializeDocGraph(docGraph) {
  if (!docGraph) return [];
  const groups = ['temporal', 'modal', 'coref'].filter((name) => (docGraph[name] ?? []).length);
  const variable = docGraph.var ?? 's0s0';
  if (!groups.length) return [`(${variable} / sentence)`];
  const lines = [`(${variable} / sentence`];
  groups.forEach((name, groupIndex) => {
    const triples = docGraph[name].map(([a, rel, b]) => `(${a} ${rel} ${b})`);
    const last = groupIndex === groups.length - 1;
    triples.forEach((triple, i) => {
      const head = i === 0 ? `    :${name} (${triple}` : `        ${triple}`;
      const closing = i === triples.length - 1 ? (last ? '))' : ')') : '';
      lines.push(head + closing);
    });
  });
  return lines;
}

// Text the file holds on one line: a line break in it would start a line the
// reader takes for something else (a separator, a block header, a phantom
// sentence). Written as a space, which loses nothing structural.
// U+2028 and U+2029 count: the sentence id line is read with `.`, which stops
// at them, and the whole line was then taken for metadata.
const oneLine = (text) => String(text ?? '').replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ');

// A line the reader takes as structure rather than as the text around it.
const isStructural = (line) =>
  /^#{3,}\s*$/.test(line) ||
  SENT_ID.test(line.trim()) ||
  BLOCK_HEADERS.some((header) => header.re.test(line.trim()));

/**
 * Everything in `sentences` that `serializeUmrFile` cannot write so that the
 * file reads back as the same graphs: each sentence's graph (see
 * `penmanProblems`), a document-level relation or end the block cannot hold,
 * a metadata line that is not a comment or reads as structure, and a graph
 * kept as text that holds a separator or block header.
 *
 * @returns {Array<{sentence: number, var: string|null, message: string}>}
 */
export function umrFileProblems(sentences) {
  const problems = [];
  (sentences ?? []).forEach((sentence) => {
    const number = sentence.snt ?? sentence.index;
    // Written as `# :: snt<number>`, read back only when it is digits.
    const readable = /^[0-9]+$/.test(String(number));
    const place = readable ? number : sentence.index;
    const at = (variable, message) => problems.push({ sentence: place, var: variable, message });
    if (!readable) {
      at(null, t('A sentence number cannot be written as it is: {n}', { n: oneLine(number) }));
    }
    // Shapes only the API can store, which the writer below would crash on.
    if (sentence.meta != null && !Array.isArray(sentence.meta)) {
      at(null, t('The metadata lines cannot be written as they are.'));
      return;
    }
    const lines = sentence.ilg ?? [];
    if (!Array.isArray(lines) || lines.some((line) => !Array.isArray(line?.items))) {
      at(null, t('A gloss line cannot be written as it is.'));
      return;
    }
    (sentence.meta ?? []).forEach((line) => {
      const text = oneLine(line);
      if (!text.trimStart().startsWith('#') || isStructural(text)) {
        at(null, t('A metadata line cannot be written as it is: {line}', { line: text }));
      }
    });
    if (typeof sentence.rawGraph === 'string') {
      const raw = [sentence.rawGraph, sentence.rawAlignment ?? ''].join('\n');
      if (raw.split('\n').some(isStructural)) {
        at(null, t('The graph stored as text holds a sentence separator or a block header.'));
      }
    } else if (sentence.graph) {
      penmanProblems(sentence.graph).forEach((p) => at(p.var, p.message));
      // A quoted value may run over several lines (a released corpus has
      // one), but the file is split into blocks by line before PENMAN reads
      // it, so no line of one may read as structure.
      for (const [variable, node] of sentence.graph.nodes ?? []) {
        for (const child of node.children) {
          if (child.kind !== 'node' && String(child.value).split('\n').some(isStructural)) {
            at(
              variable,
              t('A value holds a line that starts a new block: {rel}', { rel: child.rel }),
            );
          }
        }
      }
    }
    const doc = sentence.docGraph;
    ['temporal', 'modal', 'coref'].forEach((group) => {
      (doc?.[group] ?? []).forEach(([a, rel, b]) => {
        const token = /^[^\s()]+$/;
        if (!token.test(String(a)) || !token.test(String(b))) {
          at(
            null,
            t('A document-level relation cannot be written as it is: {a} {rel} {b}', { a, rel, b }),
          );
        } else if (!/^:[-A-Za-z0-9]+$/.test(String(rel))) {
          at(a, relationProblem(rel) ?? t('A relation starts with a colon: {rel}', { rel }));
        }
      });
    });
  });
  return problems;
}

/** Where a problem is, as a person reads it: "Lunch, sentence 3, s3b". */
export const problemPlace = (p) => {
  const n = p.sentence;
  if (!p.document) {
    return p.var ? t('Sentence {n}, {v}', { n, v: p.var }) : t('Sentence {n}', { n });
  }
  // The name starts the line, so it starts with a capital.
  const document = String(p.document).replace(/^./, (c) => c.toUpperCase());
  return p.var
    ? t('{document}, sentence {n}, {v}', { document, n, v: p.var })
    : t('{document}, sentence {n}', { document, n });
};

/**
 * The export refused: `problems` lists each place that cannot be written,
 * with `document` (its name) where the export was of several.
 */
export class UnwritableUmrError extends Error {
  constructor(problems) {
    super(
      problems
        .map((p) => t('{label}: {error}', { label: problemPlace(p), error: p.message }))
        .join('\n'),
    );
    this.name = 'UnwritableUmrError';
    this.problems = problems;
  }
}

/**
 * Write sentences back as a .umr file, in the shape the standard prescribes:
 * 80 hashes, the four blocks in order with their header comments, one empty
 * line after each block and two after the last, all of it in Unicode NFC.
 *
 * Throws UnwritableUmrError when anything cannot be written as it is stored
 * (`umrFileProblems`): the file would not match the graphs.
 *
 * @param {{sentences: Array<object>}} document
 * @returns {string}
 */
export function serializeUmrFile({ sentences }) {
  const problems = umrFileProblems(sentences);
  if (problems.length) throw new UnwritableUmrError(problems);
  const out = [];
  (sentences ?? []).forEach((sentence) => {
    out.push(SEPARATOR);
    (sentence.meta ?? []).forEach((line) => out.push(oneLine(line)));
    // Bare: validate.py rejects tokens on this line once a Words line
    // follows, and one always does. The text has its own line below.
    out.push(`# :: snt${sentence.snt ?? sentence.index}`);
    const ilg = ilgLinesToWrite(sentence);
    // Headers padded to one column by display width, so a header with an
    // accent or a wide character lines up as well.
    const width = Math.max(0, ...ilg.map((line) => displayWidth(modernHeader(line)) + 1));
    ilg.forEach((line) => {
      const items = line.items.map(oneLine).join(' ');
      out.push(`${padToWidth(`${oneLine(modernHeader(line))}:`, width + 1)}${items}`);
    });
    out.push('');

    // A graph kept as text (one the parser could not read) is written back
    // as it was, alignment block included.
    out.push('# sentence level graph:');
    if (typeof sentence.rawGraph === 'string') {
      if (sentence.rawGraph) out.push(...sentence.rawGraph.split('\n'));
    } else {
      const graph = sentence.graph ? serializePenman(sentence.graph) : '';
      if (graph) out.push(...graph.split('\n'));
    }
    out.push('');

    out.push('# alignment:');
    if (typeof sentence.rawGraph === 'string') {
      if (sentence.rawAlignment) out.push(...sentence.rawAlignment.split('\n'));
    } else {
      out.push(...serializeAlignment(sentence));
    }
    out.push('');

    out.push('# document level annotation:');
    out.push(...serializeDocGraph(sentence.docGraph));
    out.push('');
    out.push('');
  });
  // In Unicode NFC, as the format requires of the whole file (ruled
  // 2026-09-28): a word IGT stores with a combining accent is written as the
  // one character. The Validation tab still names a graph string that is not.
  return out.length ? nfc(`${out.join('\n')}\n`) : '';
}
