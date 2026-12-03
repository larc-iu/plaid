// The gloss lines under a sentence and in the file's token block, and where
// each one comes from: a project's own layers (IGT's morphemes and its
// Word-, Morpheme- and Sentence-scoped fields), or lines an imported file
// carried that no layer holds.
//
// `config.umr.ilg` is an ordered list of `{ header, lang, source }`:
//   header  one of HEADERS' keys ('morpheme-gloss', 'word-gloss', ...)
//   lang    an ISO code for the headers that carry one, else null
//   source  'morphemes' (the morpheme token layer), 'layer:<spanLayerId>', or
//           'stored' (every imported line no other entry covers)
// Index and Words are always written and never configured.

// By its real path rather than through `@ui`: the node suite, which runs
// this file, has no alias (see sentenceGraph.js).
import { morphemeJoiner } from '../../../plaid-ui/src/domain/morphemes.js';

// `header` is the .umr file format's own name for the line, as the file
// writes it and the Settings screen names it.
export const HEADERS = [
  { key: 'morphemes', header: 'Morphemes', scope: 'morpheme', lang: false },
  { key: 'morpheme-gloss', header: 'Morpheme Gloss', scope: 'morpheme', lang: true }, // i18n-ignore: a file header
  { key: 'morpheme-category', header: 'Morpheme Category', scope: 'morpheme', lang: false }, // i18n-ignore: a file header
  { key: 'word-gloss', header: 'Word Gloss', scope: 'word', lang: true }, // i18n-ignore: a file header
  { key: 'pos', header: 'Part of Speech', scope: 'word', lang: false }, // i18n-ignore: a file header
  { key: 'sentence-gloss', header: 'Sentence Gloss', scope: 'sentence', lang: true }, // i18n-ignore: a file header
  { key: 'sentence', header: 'Sentence', scope: 'sentence', lang: false },
];

const headerOf = (key) => HEADERS.find((h) => h.key === key) || null;

// Word lines, then morpheme lines, then sentence lines, whatever order a
// mapping was written in. That is the order an interlinear text is read in,
// and it is what lets a word's morpheme lines share their columns: the canvas
// lays them out as one grid, which wants them together.
//
// STABLE within a scope, so the Settings screen's arrows still order the lines
// of one scope against each other. The `stored` entry names no header and
// keeps its place at the end.
const SCOPE_RANK = { word: 0, morpheme: 1, sentence: 2 };
const scopeRank = (entry) => {
  const h = headerOf(entry?.header);
  if (!h) return 4;
  return SCOPE_RANK[h.scope] ?? 3;
};

/** Whether two mapping lines are in the same scope, so may trade places. */
export const sameScope = (a, b) => scopeRank(a) === scopeRank(b);

export const sortIlg = (mapping) =>
  (mapping || [])
    .map((entry, i) => [entry, i])
    .sort(([a, ai], [b, bi]) => scopeRank(a) - scopeRank(b) || ai - bi)
    .map(([entry]) => entry);

// A layer's name says what it holds, often enough to propose a mapping. Only
// where a person sets the lines up (project setup, adopting a substrate, the
// Settings screen's Propose button) and a backfill: a mapping is never read
// from names.
const looksLike = (name, re) => re.test(String(name || ''));

/**
 * A mapping proposed from the project's layers: the morpheme layer as
 * Morphemes, a morpheme-scoped field named like a gloss as Morpheme Gloss,
 * a word-scoped one as Word Gloss, the sentence field whose stored role is
 * the translation as Sentence Gloss, and whatever an import stored after
 * those. For setting the lines up, never for reading them (resolveIlg).
 */
export function proposeIlg(layerInfo) {
  const out = [];
  if (layerInfo?.morphemeTokenLayer)
    out.push({ header: 'morphemes', lang: null, source: 'morphemes' });
  (layerInfo?.glossLayers || []).forEach(({ layer, scope, lang, sentenceRole }) => {
    const name = layer.name;
    let header = null;
    if (scope === 'morpheme') {
      // name-ok: proposal at creation, never read back
      if (looksLike(name, /gloss|meaning/i)) header = 'morpheme-gloss';
      else if (looksLike(name, /cat|pos|part|type|class/i)) header = 'morpheme-category';
    } else if (scope === 'word') {
      // name-ok: proposal at creation, never read back
      if (looksLike(name, /gloss|meaning/i)) header = 'word-gloss';
      else if (looksLike(name, /pos|part|tag|class/i)) header = 'pos';
    } else if (scope === 'sentence') {
      if (sentenceRole === 'translation') header = 'sentence-gloss';
    }
    if (!header) return;
    const h = headerOf(header);
    out.push({ header, lang: h.lang ? languageCode(lang) : null, source: `layer:${layer.id}` });
  });
  out.push({ header: null, lang: null, source: 'stored' });
  return sortIlg(out);
}

/**
 * The project's mapping in reading order, and no lines when it has none.
 * Setup and adopting a substrate write one, so a project without one has had
 * its lines removed or predates them (a backfill sets those). A line whose
 * layer is gone stays as it is: it draws nothing, and the Settings screen
 * says its layer is gone.
 */
export function resolveIlg(config) {
  return Array.isArray(config) ? sortIlg(config) : [];
}

/** Whether a mapping line names a layer `layerInfo` does not hold. */
export const layerGone = (entry, layerInfo) => {
  const source = String(entry?.source ?? '');
  if (!source.startsWith('layer:')) return false;
  const id = source.slice('layer:'.length);
  return !(layerInfo?.glossLayers || []).some((g) => g.layer.id === id);
};

// ISO 639-1 codes by their ISO 639-3 equivalent, for the languages glosses are
// most often written in, so a stored line compares with a layer's.
const ISO_639_3 = {
  en: 'eng',
  es: 'spa',
  pt: 'por',
  fr: 'fra',
  de: 'deu',
  zh: 'zho',
  ru: 'rus',
  ar: 'ara',
  id: 'ind',
  it: 'ita',
  ja: 'jpn',
  nl: 'nld',
};
const sameLanguage = (lang) => {
  if (!lang) return '';
  const code = languageCode(lang);
  return ISO_639_3[code] ?? code;
};

// The stored key of a line an import kept, as umrFile.js normalizes headers.
const STORED_KEYS = new Set(HEADERS.map((h) => h.key));

/**
 * What `ilgLinesFor` reads beyond the sentence, as a list of values that are
 * the same while its answers are: the mapping and, for each gloss layer, its
 * id, scope and list of spans. buildDocumentGraph keeps a sentence's lines
 * while these and the sentence are as they were.
 */
export const ilgInputs = (layerInfo, mapping) => [
  JSON.stringify(mapping),
  ...(layerInfo?.glossLayers || []).flatMap((g) => [g.layer.id, g.scope, g.layer.spans]),
];

/**
 * The lines of one sentence, in the mapping's order. Each line is
 * `{ header, key, lang, items, perWord }`: `items` is what the file writes
 * (whitespace-joined, so a space inside a value is written `_`), `perWord`
 * groups the values under the words for the canvas, spaces kept (null for a
 * sentence-level line).
 *
 * @param {object} sentence from buildDocumentGraph, with words, morphemes and
 *   the stored lines in `storedIlg`
 * @param {object} layerInfo
 * @param {Array} mapping the resolved config
 */
export function ilgLinesFor(sentence, layerInfo, mapping) {
  const words = sentence.words;
  const morphemesByWord = morphemesPerWord(sentence);
  const glossLayers = new Map((layerInfo?.glossLayers || []).map((g) => [g.layer.id, g]));
  // What the layers produced, by header and language, so a stored line the
  // layers cover is not written twice while one they do not is kept.
  const produced = new Set();
  const lines = [];
  const stored = sentence.storedIlg || [];
  // One language under either code: IGT tags its fields "eng", a .umr file's
  // "Morphemes(English)" reads as "en", and both lines are the same line.
  const slot = (key, lang) => `${key}|${sameLanguage(lang)}`;
  // A line is a line only with something in it: an empty layer (a document
  // imported into a glossed project, not yet glossed) must not push out the
  // stored line and must not be written as `_ _ _`.
  const push = (line) => {
    if (!line.items.length || line.items.every((x) => x === '_')) return;
    lines.push(line);
    produced.add(slot(line.key, line.lang));
  };

  mapping.forEach((entry) => {
    if (entry.source === 'stored') return;
    const h = headerOf(entry.header);
    if (!h) return;
    const base = { header: h.header, key: h.key, lang: h.lang ? languageCode(entry.lang) : null };
    if (entry.source === 'morphemes') {
      // A word nobody has segmented is its own one morpheme, as IGT shows it
      // and its exporters write it (IGT's virtual morpheme, ruled 2026-09-28).
      // Its gloss lines keep `_`. A sentence where no morpheme has a form has
      // no line: it would only repeat the Words.
      if (!morphemesByWord.flat().some((m) => shown(m.text) !== '_')) return;
      const perWord = morphemesByWord.map((ms, i) =>
        ms.length ? ms.map((m) => shown(m.text)) : [shown(words[i]?.text)],
      );
      push({ ...base, items: joinedItems(perWord, morphemesByWord), perWord });
      return;
    }
    const id = String(entry.source).replace(/^layer:/, '');
    const g = glossLayers.get(id);
    if (!g) return;
    const valueOf = valueByToken(g.layer);
    if (g.scope === 'morpheme') {
      const perWord = morphemesByWord.map((ms) =>
        ms.length ? ms.map((m) => shown(valueOf(m.id))) : ['_'],
      );
      push({ ...base, items: fileItems(perWord), perWord });
    } else if (g.scope === 'word') {
      const perWord = words.map((w) => [shown(valueOf(w.id))]);
      push({ ...base, items: fileItems(perWord), perWord });
    } else {
      const text = valueOf(sentence.tokenId) ?? '';
      const items = String(text).split(/\s+/).filter(Boolean);
      push({ ...base, items, perWord: null });
    }
  });

  if (mapping.some((e) => e.source === 'stored')) {
    perWordStored(stored, words.length).forEach((line) => {
      if (STORED_KEYS.has(line.key) && produced.has(slot(line.key, line.lang))) return;
      lines.push(line);
    });
  }
  // Sorted here as well as in the mapping, so a line an IMPORT carried obeys
  // the reading order too: a stored word gloss belongs beside the other word
  // lines, not under the sentence. Stable, so a stored line still follows the
  // produced line of its own scope.
  return sortLines(lines);
}

// The rendered lines in reading order. Keyed on the line rather than a mapping
// entry, since a stored line has no entry.
const sortLines = (lines) =>
  lines
    .map((line, i) => [line, i])
    .sort(
      ([a, ai], [b, bi]) => scopeRank({ header: a.key }) - scopeRank({ header: b.key }) || ai - bi,
    )
    .map(([line]) => line);

// Whether an item of a line joins the one after it (a prefix or proclitic,
// `neseihiin-`, `ma=`) or the one before it (a suffix or enclitic, `-3i'`,
// `=go`): the Leipzig convention that writes the morphemes of one word
// joined by hyphens, and a clitic by an equals sign.
const joinsNext = (item) => item.length > 1 && /[-=]$/.test(item);
const joinsPrevious = (item) => item.length > 1 && /^[-=]/.test(item);

/** A line's item indexes grouped into words by those joiners. */
export const wordGroups = (items) => {
  const groups = [];
  items.forEach((item, i) => {
    if (i > 0 && (joinsPrevious(item) || joinsNext(items[i - 1]))) {
      groups[groups.length - 1].push(i);
    } else groups.push([i]);
  });
  return groups;
};

const SENTENCE_KEYS = new Set(['sentence-gloss', 'sentence']);

/**
 * The lines an imported file carried, laid under the words wherever the
 * file lets that be told: a line with one item per word; a line whose own
 * joiners group it into as many words as there are (`’a- ní- dz- oo- d- záa
 * =go` is one word); or a line paired item for item with the Morphemes line
 * when that one groups into the words (its glosses). Whitespace alone cannot
 * say which word a morpheme belongs to, and a file's column alignment is not
 * a reliable guide (Sanapaná's corpus aligns its lines item by item). Any
 * other line, and a translation always, runs as a row of its own.
 */
export function perWordStored(lines, wordCount) {
  const morphemes = lines.find((l) => l.key === 'morphemes');
  const morphemeGroups = morphemes ? wordGroups(morphemes.items) : null;
  const fits = (groups) => !!groups && groups.length === wordCount;
  return lines.map((line) => {
    const { items } = line;
    let groups = null;
    if (wordCount && items.length && !SENTENCE_KEYS.has(line.key)) {
      const own = wordGroups(items);
      if (items.length === wordCount) groups = items.map((_, i) => [i]);
      else if (fits(own)) groups = own;
      else if (fits(morphemeGroups) && items.length === morphemes.items.length) {
        groups = morphemeGroups;
      }
    }
    return { ...line, perWord: groups ? groups.map((g) => g.map((i) => items[i])) : null };
  });
}

// One item of a gloss line: the file has no quoting, so a value with a
// space in it (`give birth`) is one item with the spaces made visible.
// The morphemes of each word, in their order within it: one storing no
// precedence after those that store one, as core orders them, then by id.
const morphemesPerWord = (sentence) =>
  (sentence.words || []).map((w) =>
    (sentence.morphemes || [])
      .filter((m) => m.begin >= w.begin && m.end <= w.end)
      .sort(
        (a, b) =>
          a.begin - b.begin ||
          (a.precedence == null) - (b.precedence == null) ||
          (a.precedence ?? 0) - (b.precedence ?? 0) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      ),
  );

/**
 * The joint to draw BEFORE each morpheme of each word, '' for the first of a
 * word: `[['', '-'], ['', '=', '-']]`. The canvas draws it between the forms,
 * and an exported file writes it on the items (`joinedItems`).
 */
export const morphemeJoinersFor = (sentence) =>
  morphemesPerWord(sentence).map((ms) =>
    ms.map((m, i) =>
      i === 0 ? '' : morphemeJoiner(ms[i - 1]?.morphType, m.morphType, m.equalsBefore === true),
    ),
  );

// A value as the canvas shows it: its spaces are spaces (`its blood`), and
// only the file needs them made visible.
const shown = (value) => {
  const v = value == null ? '' : String(value).trim().replace(/\s+/g, ' ');
  return v || '_';
};

const item = (value) => shown(value).replace(/ /g, '_');

// What the file writes for a line laid out word by word.
const fileItems = (perWord) => perWord.flat().map(item);

// A morpheme or one of its glosses comes before the joint when it is a
// prefix or a proclitic (`ts-`, `ma=`), and after it otherwise (`-ra`, `=go`).
const leansForward = (morphType) => /prefix|proclitic/i.test(String(morphType || ''));

// What the file writes for the Morphemes line: the forms of each word joined
// as IGT draws them, `ts- ɨmɨntsara -ra`, so the line reads back word by word
// (`wordGroups`), and its glosses pair with it item for item. Ruled
// 2026-10-16. A word nobody segmented is one item with no joint, and a form
// that already carries one at a joint (an imported `-s`) gets no second.
const joinedItems = (perWord, morphemesByWord) =>
  perWord.flatMap((values, w) => {
    const ms = morphemesByWord[w] || [];
    const out = values.map(item);
    if (ms.length !== values.length) return out;
    for (let i = 1; i < out.length; i += 1) {
      if (/[-=]$/.test(out[i - 1]) || /^[-=]/.test(out[i])) continue;
      const joint = morphemeJoiner(
        ms[i - 1]?.morphType,
        ms[i]?.morphType,
        ms[i]?.equalsBefore === true,
      );
      if (leansForward(ms[i - 1]?.morphType)) out[i - 1] = `${out[i - 1]}${joint}`;
      else out[i] = `${joint}${out[i]}`;
    }
    return out;
  });

// The two- or three-letter code a gloss header takes, from whatever a
// layer or a person wrote (`en`, `pt-BR`, `qaa-x-eng`): `und` when there is
// none to be had.
export const languageCode = (lang) => {
  const base = String(lang || '')
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
  return /^[a-z]{2,3}$/.test(base) ? base : 'und';
};

// A span layer's value by the first token of each span. Two spans on one
// token (another app's merge moved a sentence's translation onto the one
// before) are joined with ` | `, their distinct values in span order, which is
// what IGT heals them into when it next opens the document
// (igtReconcile.js planLayerSpanDedup). Keeping the last hid the others, and
// the two apps showed different glosses until IGT had run.
//
// Made once per list of spans, which is asked for every sentence, and stays
// the same object across versions of the document while it reads the same.
const VALUES = new WeakMap();
function valueByToken(layer) {
  const spans = layer.spans || [];
  let read = VALUES.get(spans);
  if (!read) {
    read = valuesOf(spans);
    VALUES.set(spans, read);
  }
  return read;
}

function valuesOf(spans) {
  const map = new Map();
  spans.forEach((span) => {
    const first = span.tokens?.[0];
    if (first == null || span.value == null || span.value === '') return;
    const values = map.get(first) ?? [];
    const value = String(span.value);
    if (!values.includes(value)) values.push(value);
    map.set(first, values);
  });
  return (tokenId) => map.get(tokenId)?.join(' | ') ?? null;
}
