// FLEx interlinear XML (.flextext) → the FLEx IR that buildDocuments reads.
//
// A .flextext is what FieldWorks writes from its Interlinear view (File →
// Export Interlinear), and what ELAN, SayMore and Paratext write for FLEx to
// read. It holds texts and their analyses and no lexicon: a morph names its
// entry only by form (`cf`, `hn`), and nothing is built from that here. What
// the IR has a place for is read. Everything else is COUNTED in `unread`, so
// the review screen can say what stays behind instead of dropping it quietly.
//
// The running text is not in the file. FieldWorks writes a phrase's words and
// punctuation, not the string they came from, so the baseline is rebuilt from
// them by FieldWorks' own rule (see joinPhrase), which is the text FLEx itself
// makes when it imports the same file. A phrase that carries its text
// (`<item type="txt">` on the phrase) keeps it as written, as in FLEx.
//
// Every string is NFC, like the .fwdata parser's, and offsets are UTF-16 units
// into a paragraph, which buildDocuments turns into code points.
//
// Structure, per FieldWorks' FlexInterlinear.xsd and InterlinearExporter.cs:
//   document > interlinear-text[guid] > item[title|title-abbreviation|source|
//   comment|genre], paragraphs > paragraph > phrases > phrase > item[txt|gls|
//   lit|note|segnum], words > word > item[txt|punct|gls|pos], morphemes >
//   morph[type] > item[txt|cf|hn|gls|msa]; interlinear-text > languages >
//   language[lang, vernacular]. An <item> may hold <run> elements in place of
//   text, one per writing system or style.

import { SaxesParser } from 'saxes';
import { readAffixMarkers } from '../../domain/affixMarkers.js';
import { byCodePoint, byFolded } from '../../view/order.js';
import { pickEn } from './fwdataParser.js';
import { FormatError, message, messageOf } from '../../../messages.js';

const nfc = (s) => String(s ?? '').normalize('NFC');

// --- tree ---------------------------------------------------------------------

function parseTree(xml) {
  const parser = new SaxesParser();
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  parser.on('error', (e) => {
    throw new FormatError(message('not readable XML ({reason})', { reason: e.message }));
  });
  parser.on('opentag', (node) => {
    const n = { tag: node.name, attrs: node.attributes, children: [], text: '' };
    stack[stack.length - 1].children.push(n);
    stack.push(n);
  });
  const onText = (t) => {
    stack[stack.length - 1].text += t;
  };
  parser.on('text', onText);
  parser.on('cdata', onText);
  parser.on('closetag', () => {
    stack.pop();
  });
  parser.write(String(xml ?? '').replace(/^\uFEFF/, '')).close();
  return root;
}

const kids = (n, tag) => n?.children.filter((c) => c.tag === tag) ?? [];
const kid = (n, tag) => n?.children.find((c) => c.tag === tag) ?? null;

// An item's text: its runs joined when it has any, since the whitespace an
// indenting writer puts between them is not part of the value.
const valueOf = (item) => {
  const runs = kids(item, 'run');
  return nfc(runs.length ? runs.map((r) => r.text).join('') : item.text);
};

// --- rebuilding a phrase's text ----------------------------------------------

// Characters after which "other" punctuation takes a space.
const ENDING = [',', '.', ';', ':', '?', '!', '"'];

// One punctuation character's spacing, the way FieldWorks decides it
// (AdjustPunctStringForCharacter in LinguaLinksImport.cs): closing and final
// punctuation takes a space after, opening and initial punctuation a space
// before, and other punctuation a space after when the piece ends in one of
// ENDING (a lone '"' excepted, which takes a space BEFORE when it follows a
// word). An inverted '¡' or '¿' after a word takes a space in front of it.
function spacePunctChar(s, c, index, followsWord) {
  let before = false;
  let after = false;
  let here = false;
  if (/\p{Pe}|\p{Pf}/u.test(c)) after = true;
  else if (/\p{Ps}|\p{Pi}/u.test(c)) before = true;
  else if (/\p{Po}/u.test(c)) {
    if (ENDING.includes(s.at(-1))) after = c !== '"' || s.length > 1;
    if (c === '\u00A1' || c === '\u00BF') here = true;
    if (c === '"' && s.length === 1) before = followsWord;
  }
  let out = s;
  if (before) out = ` ${out}`;
  if (here && followsWord && !(index > 0 && [' ', '"'].includes(out[index - 1]))) {
    out = `${out.slice(0, index)} ${out.slice(index)}`;
  }
  if (after) out = `${out} `;
  return out;
}

// A punctuation piece is spaced by its first character and then its last.
const spacePunct = (s, followsWord) => {
  const chars = [...s];
  if (!chars.length) return s;
  let out = spacePunctChar(s, chars[0], 0, followsWord);
  if (chars.length > 1) {
    out = spacePunctChar(out, chars[chars.length - 1], s.length - 1, followsWord);
  }
  return out;
};

/**
 * A phrase's text from its pieces, [{kind: 'word'|'punct', text}], by
 * FieldWorks' rule (UpdatePhraseTextForWordItems in
 * BIRDInterlinearImporter.cs): two words are joined by a space, a punctuation
 * piece is spaced by spacePunct, and the first piece is written as it is.
 * Where the source had other spacing, this is FLEx's text rather than the
 * author's, and it is exactly what a FLEx import of the file would show.
 */
export function joinPhrase(pieces) {
  let text = null;
  let lastWasWord = false;
  for (const p of pieces) {
    const isWord = p.kind === 'word';
    if (text == null) text = p.text;
    else if (isWord) text += `${lastWasWord ? ' ' : ''}${p.text}`;
    else text += spacePunct(p.text, lastWasWord);
    lastWasWord = isWord;
  }
  return text ?? '';
}

// --- one file -----------------------------------------------------------------

// Text-level items FieldWorks writes for its own bookkeeping, which are not
// anything a person wrote about the text.
const SILENT_TEXT_ITEMS = new Set(['date-created', 'date-modified']);

/** A tally of what a file holds that this import does not bring in. */
function makeCensus() {
  const unread = new Map();
  const langs = {
    wordFirst: new Map(), // lang of the txt item a word's text comes from
    phraseText: new Map(), // lang of the txt item a phrase's own line comes from
    wordForms: new Map(),
    wordGloss: new Map(),
    morphGloss: new Map(),
    pos: new Map(),
    freeTranslation: new Map(),
    literalTranslation: new Map(),
    note: new Map(),
  };
  return {
    unread,
    langs,
    // By what the label says: each label is a message made anew.
    skip: (label, n = 1) => {
      const key = JSON.stringify(label);
      unread.set(key, { label, count: (unread.get(key)?.count ?? 0) + n });
    },
    use: (kind, lang) => {
      if (lang) langs[kind].set(lang, (langs[kind].get(lang) ?? 0) + 1);
    },
  };
}

function readMorph(m, census) {
  let raw = null;
  let formLang = null;
  const gloss = {};
  const pos = {};
  let lexical = false;
  let guessed = null;
  for (const item of kids(m, 'item')) {
    const { type, lang } = item.attrs;
    const v = valueOf(item).trim();
    const status = item.attrs.analysisStatus;
    if (status && status !== 'humanApproved') guessed = status;
    if (type === 'txt') {
      if (raw == null && v) {
        raw = v;
        formLang = lang ?? null;
      } else if (v && (lang ?? null) !== formLang) {
        // A morpheme has one form: the one in another writing system is left.
        census.skip(message('Morpheme forms in another writing system'));
      }
    } else if (type === 'gls') {
      if (v) {
        gloss[lang] = v;
        census.use('morphGloss', lang);
      }
    } else if (type === 'msa') {
      if (!v) continue;
      // Each writing system's name for the one category, as on words.
      if (Object.keys(pos).length)
        census.skip(message('Parts of speech in another writing system'));
      if (pos[lang] == null) {
        pos[lang] = v;
        census.use('pos', lang);
      }
    } else if (type === 'cf' || type === 'hn') lexical = true;
    else if (type === 'variantTypes') census.skip(message('Variant Types'));
    else census.skip(message('“{type}” on morphemes', { type }));
  }
  if (lexical) census.skip(message('Lex. Entries'));
  // The entry's own form, with its homograph number, which is all a .flextext
  // says of the entry: the pieces of a circumfix are known by it
  // (joinPieces.js).
  const citation = kids(m, 'item')
    .filter((item) => item.attrs.type === 'cf' && valueOf(item).trim())
    .map((item) => valueOf(item).trim());
  const homographs = kids(m, 'item')
    .filter((item) => item.attrs.type === 'hn')
    .map((item) => valueOf(item).trim());
  const { form, morphType } = readAffixMarkers(m.attrs.type, raw);
  return {
    morph: {
      forms: form ? { [formLang ?? '']: form } : null,
      gloss: Object.keys(gloss).length ? gloss : null,
      pos: Object.keys(pos).length ? pos : null,
      morphType,
      senseGuid: null,
      entryGuid: null,
      ...(citation.length && { citation: { form: citation[0], homograph: homographs[0] ?? '' } }),
    },
    guessed,
  };
}

/**
 * One <word> as a piece of text and an analysis, or null when it has neither
 * a word form nor punctuation. Its text is the form in the first writing
 * system the text declares as vernacular, and its first txt item otherwise:
 * a word given in an orthographic AND a phonetic line used to take whichever
 * came first, so a file that writes the phonetic one first put that spelling
 * in the baseline and dropped the form the rest of the text is written in.
 */
function readWord(w, census, vernaculars = []) {
  let first = null;
  let firstLang = null;
  const forms = {};
  const gloss = {};
  const pos = {};
  const guesses = new Set();
  for (const item of kids(w, 'item')) {
    const { type, lang } = item.attrs;
    const v = valueOf(item).trim();
    const status = item.attrs.analysisStatus;
    if (status && status !== 'humanApproved' && (type === 'gls' || type === 'pos')) {
      guesses.add(status);
    }
    if (type === 'txt') {
      if (!v) continue;
      if (!first) {
        first = { kind: 'word', text: v };
        firstLang = lang;
      }
      if (forms[lang] == null) {
        forms[lang] = v;
        census.use('wordForms', lang);
      }
    } else if (type === 'punct') {
      if (v && !first) first = { kind: 'punct', text: v };
    } else if (type === 'gls') {
      if (v) {
        gloss[lang] = v;
        census.use('wordGloss', lang);
      }
    } else if (type === 'pos') {
      if (!v) continue;
      // One part of speech a word. A second item is another writing system's
      // name for the same FLEx category, so each is kept under its own tag
      // and the import reads whichever the review screen was set to. The
      // ones it leaves are counted as unread.
      if (Object.keys(pos).length)
        census.skip(message('Parts of speech in another writing system'));
      if (pos[lang] == null) {
        pos[lang] = v;
        census.use('pos', lang);
      }
    } else census.skip(message('“{type}” on words', { type }));
  }
  if (!first) return null;
  // The word reads in the text's own baseline where it offers it, and in the
  // writing system of its first txt item otherwise: a word given in an
  // orthographic AND a phonetic line took whichever came first, so a file
  // that writes the phonetic one first put that spelling in the baseline.
  // Counted under the writing system it ends up reading in, which is what
  // decides the project's baseline.
  let ws = null;
  if (first.kind === 'word') {
    const preferred = vernaculars.find((tag) => forms[tag] != null) ?? firstLang;
    ws = preferred ?? null;
    if (preferred != null && forms[preferred] != null)
      first = { kind: 'word', text: forms[preferred] };
    if (preferred != null) census.use('wordFirst', preferred);
  }
  if (first.kind === 'punct') {
    return { ws: null, piece: first, analysis: { kind: 'punct', form: first.text } };
  }
  // A word that is nothing but punctuation is spaced as punctuation, which is
  // where this parts from FieldWorks: Plaid's own export writes a punctuation
  // token as a word, and FLEx's rule would put "Cuomo ( born" back together
  // with a space on every side. It still comes in as a word.
  const piece = /^\p{P}+$/u.test(first.text) ? { kind: 'punct', text: first.text } : first;

  const morphemesEl = kid(w, 'morphemes');
  const status = morphemesEl?.attrs.analysisStatus;
  if (status && status !== 'humanApproved') guesses.add(status);
  let morphemes = morphemesEl
    ? kids(morphemesEl, 'morph').map((m) => {
        const r = readMorph(m, census);
        if (r.guessed) guesses.add(r.guessed);
        return r.morph;
      })
    : null;
  // One morph that is only the word again, with no gloss, category or type,
  // is no segmentation: Plaid's own export writes one for every word nobody
  // segmented, and an unsegmented word has no morpheme of its own here
  // (domain/virtualMorpheme.js).
  const [only] = morphemes ?? [];
  if (
    morphemes?.length === 1 &&
    !only.gloss &&
    !only.pos &&
    !only.morphType &&
    Object.values(only.forms ?? {}).every((f) => f === first.text)
  ) {
    morphemes = null;
  }
  // FLEx marks an analysis it guessed and nobody approved (analysisStatus
  // "guess", or one of the two finer kinds another tool may write), which is
  // machine work. The status names the kind of guess, and stands where the
  // .fwbackup import names the parser (flexSource in config.js). A
  // guessed word without a morpheme breakdown still has an analysis, which is
  // what an empty list says, as it does for a .fwbackup.
  const machineAgents = [...guesses].sort(byCodePoint);
  return {
    ws,
    piece,
    analysis: {
      kind: 'word',
      surface: first.text,
      forms,
      gloss: Object.keys(gloss).length ? gloss : null,
      pos: Object.keys(pos).length ? pos : null,
      approved: machineAgents.length === 0,
      machineAgents,
      morphemes: morphemes ?? (machineAgents.length ? [] : null),
    },
  };
}

function readPhrase(ph, census, vernaculars = []) {
  let given = null;
  let givenLang = null;
  const givenByLang = {};
  let segnum = '';
  const freeTranslation = {};
  const literalTranslation = {};
  const notes = [];
  const noteGroups = new Map();
  for (const item of kids(ph, 'item')) {
    const { type, lang } = item.attrs;
    const v = valueOf(item).trim();
    // A phrase given in two writing systems (an orthographic line and a
    // phonetic one, which is what ELAN and SayMore write from two
    // transcription tiers) used to take the LAST as the sentence's text, so
    // its words no longer lined up with it and were dropped. It reads in the
    // text's own baseline where it offers it, and in the writing system of
    // its first txt item otherwise, which is what its words do too.
    if (type === 'txt') {
      // An empty line gives no text: the next one does, or the words.
      if (!v) continue;
      if (givenByLang[lang ?? ''] == null) givenByLang[lang ?? ''] = valueOf(item);
      if (given == null) {
        given = valueOf(item);
        givenLang = lang;
        census.use('phraseText', lang);
      }
    } else if (type === 'gls' || type === 'lit') {
      // One translation a writing system. FLEx tags an item by the writing
      // system of its first run, so a second line in one writing system can
      // be another language's: the first is kept and the other counted.
      const kept = type === 'gls' ? freeTranslation : literalTranslation;
      if (!v) continue;
      if (kept[lang] != null) {
        census.skip(message('Translations repeated in one writing system'));
        continue;
      }
      kept[lang] = v;
      census.use(type === 'gls' ? 'freeTranslation' : 'literalTranslation', lang);
    } else if (type === 'note') {
      if (!v) continue;
      census.use('note', lang);
      // Items sharing a groupid are one note in several writing systems.
      const group = item.attrs.groupid;
      let note = group != null ? noteGroups.get(group) : null;
      if (!note) {
        note = {};
        notes.push(note);
        if (group != null) noteGroups.set(group, note);
      }
      note[lang] = v;
    } else if (type === 'segnum') segnum = v;
    else census.skip(message('“{type}” on sentences', { type }));
  }
  if (ph.attrs['begin-time-offset'] != null || ph.attrs['end-time-offset'] != null) {
    census.skip(message('Time alignment'));
  }
  if (ph.attrs.speaker) census.skip(message('Speakers'));

  const wordsEl = kid(ph, 'words');
  const milestones = kids(wordsEl, 'scrMilestone').length;
  if (milestones) census.skip(message('Chapter and verse numbers'), milestones);
  const lineLang = vernaculars.find((ws) => givenByLang[ws] != null) ?? givenLang;
  const line = lineLang != null ? givenByLang[lineLang] : given;
  // The words read as the line does, to be found in it.
  const order = lineLang != null ? [lineLang, ...vernaculars] : vernaculars;
  const pieces = [];
  const analyses = [];
  // The writing systems the phrase is written in: its line's, or else its words'.
  const wss = [];
  let empty = 0;
  for (const w of kids(wordsEl, 'word')) {
    const r = readWord(w, census, order);
    if (!r) {
      empty += 1;
      continue;
    }
    pieces.push(r.piece);
    analyses.push(r.analysis);
    if (r.ws) wss.push(lineLang ?? r.ws);
  }
  if (!wss.length && lineLang) wss.push(lineLang);
  const text = (line != null ? line : joinPhrase(pieces)).trim();
  return {
    text,
    wss,
    segnum,
    empty,
    segment: {
      guid: ph.attrs.guid ?? null,
      freeTranslation: Object.keys(freeTranslation).length ? freeTranslation : null,
      literalTranslation: Object.keys(literalTranslation).length ? literalTranslation : null,
      notes,
      analyses,
    },
  };
}

const byLang = (items) => {
  const out = {};
  for (const item of items) {
    const v = valueOf(item).trim();
    if (!v) continue;
    const lang = item.attrs.lang ?? '';
    out[lang] = out[lang] ? `${out[lang]}\n${v}` : v;
  }
  return Object.keys(out).length ? out : null;
};

function readText(it, census, warnings, fileLabel, vernaculars = []) {
  const items = kids(it, 'item');
  const ofType = (...types) => items.filter((i) => types.includes(i.attrs.type));
  const names = byLang(ofType('title'));
  const label = Object.values(names ?? {})[0] ?? fileLabel;
  const known = new Set([
    'title',
    'title-abbreviation',
    'source',
    'comment',
    'description',
    'genre',
  ]);
  for (const item of items) {
    const type = item.attrs.type;
    if (known.has(type) || SILENT_TEXT_ITEMS.has(type)) continue;
    census.skip(
      type === 'notebook-record'
        ? message('Notebook records')
        : message('“{type}” on texts', { type }),
    );
  }
  // FLEx names a genre once per writing system, so reading every item made a
  // genre per language rather than per genre ("Narrative" and "Récit" as two).
  // One language's list is the list, and the first one seen is that language.
  const genreItems = ofType('genre').filter((i) => valueOf(i).trim());
  const genreLang = genreItems[0]?.attrs?.lang ?? null;
  const genres = genreItems
    .filter((i) => (i.attrs.lang ?? null) === genreLang)
    .map((i) => valueOf(i).trim());
  const media = kids(kid(it, 'media-files'), 'media').length;
  if (media) census.skip(message('Media files'), media);

  const paragraphs = [];
  let sentence = 0;
  for (const p of kids(kid(it, 'paragraphs'), 'paragraph')) {
    let content = '';
    const segments = [];
    const wss = new Map(); // writing system → how many words are written in it
    for (const ph of kids(kid(p, 'phrases'), 'phrase')) {
      sentence += 1;
      const r = readPhrase(ph, census, vernaculars);
      const where = r.segnum || sentence;
      if (r.empty) {
        warnings.push(
          message(
            '{label}: {n, plural, one {# word} other {# words}} with no text left out of sentence {sentence}',
            { label, n: r.empty, sentence: where },
          ),
        );
      }
      if (!r.text) {
        const { freeTranslation, literalTranslation, notes } = r.segment;
        if (freeTranslation || literalTranslation || notes.length) {
          warnings.push(
            message(
              '{label}: sentence {sentence} has no text and was left out with its translation',
              {
                label,
                sentence: where,
              },
            ),
          );
        }
        continue;
      }
      if (content) content += ' ';
      segments.push({ ...r.segment, beginOffset: content.length });
      content += r.text;
      for (const ws of r.wss) wss.set(ws, (wss.get(ws) ?? 0) + 1);
    }
    paragraphs.push({ guid: p.attrs.guid ?? null, ws: byCount(wss)[0] ?? null, content, segments });
  }

  return {
    names,
    abbreviations: byLang(ofType('title-abbreviation')),
    source: byLang(ofType('source')),
    description: byLang(ofType('comment', 'description')),
    genres,
    notebook: null,
    paragraphs,
  };
}

/**
 * Parse one .flextext. Returns { texts, languages, vernaculars, census, warnings }, where
 * each text is in the IR's shape (see parseFwdata) with `guid` its FLEx guid
 * or null, and `languages` is [{lang, vernacular}] in the order declared.
 * A text reads in `baseline`, one of its vernaculars, where given, else in the
 * one it declares first.
 */
export function parseFlextext(xml, fileName = '', census = makeCensus(), baseline = null) {
  const root = parseTree(xml);
  const doc = kid(root, 'document');
  if (!doc)
    throw new FormatError(
      message('not a .flextext (no {element} element)', { element: '<document>' }),
    );
  const warnings = [];
  const languages = [];
  const orders = [];
  const texts = kids(doc, 'interlinear-text').map((it, i, all) => {
    // This text's own declared writing systems, read before its phrases: the
    // vernacular ones, in the order the file declares them, are which line a
    // phrase and its words are read in when they offer several.
    const vernaculars = [];
    for (const l of kids(kid(it, 'languages'), 'language')) {
      if (l.attrs.lang) {
        const vernacular = l.attrs.vernacular === 'true';
        languages.push({ lang: l.attrs.lang, vernacular });
        if (!vernacular) continue;
        if (l.attrs.lang === baseline) vernaculars.unshift(baseline);
        else vernaculars.push(l.attrs.lang);
      }
    }
    orders.push(vernaculars);
    const label =
      all.length > 1 ? message('{file} (text {n})', { file: fileName, n: i + 1 }) : fileName;
    return {
      guid: it.attrs.guid ?? null,
      ...readText(it, census, warnings, label, vernaculars),
    };
  });
  return { texts, languages, vernaculars: orders, census, warnings };
}

// --- a set of files -----------------------------------------------------------

const stemOf = (name) => String(name ?? '').replace(/\.[^.]*$/, '') || 'Untitled';
const byCount = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([lang]) => lang);

/**
 * Parse a set of .flextext files, [{name, xml}], into ONE IR in the shape
 * parseFwdata returns, so buildDocuments and the FLEx import engine take it
 * as they take a backup. It has no lexicon. On top of that shape:
 *   text.guid          the FLEx guid, or "<file>#<n>" for a text without one
 *   text.fallbackName  the file's name, for a text with no title
 *   posWs              the writing system the categories are written in
 *   unread             [{label, count}]: what the files hold that is not read
 * A text found in two files (the same guid) is read once, from the first by
 * name, and the warning names that file and says whether the copies differ.
 * The texts of a project share one baseline. Where every paragraph is written
 * in one writing system, a set whose texts declare their vernaculars in
 * different orders is read again with that one first (`baseline`), and the
 * other spellings stay orthographies. Where the paragraphs are in several, the
 * main one is a person's to say: the IR keeps the `files`, to be read again in
 * the one chosen (buildFlexDocuments).
 * A file given with no `xml` is one that is no .flextext, and is named as not read.
 */
export function parseFlextextFiles(files, baseline = null) {
  const census = makeCensus();
  const warnings = [];
  const declared = new Map(); // lang → vernacular?
  const orders = []; // each text's vernaculars, as it reads
  const texts = [];
  const seen = new Map(); // guid → file it was first read from
  // Texts read twice, said once the baseline is known, so each is named as
  // its document will be.
  const twice = [];
  const sorted = [...files].sort((a, b) => byFolded(a.name, b.name));
  for (const { name, xml } of sorted) {
    if (xml == null)
      warnings.push(message('{file} is not a .flextext file. Not read.', { file: name }));
  }
  for (const file of sorted.filter((f) => f.xml != null)) {
    let parsed;
    try {
      parsed = parseFlextext(file.xml, file.name, census, baseline);
    } catch (e) {
      throw new FormatError(
        message('{file}: {reason}', { file: file.name, reason: messageOf(e) }),
        {
          cause: e,
        },
      );
    }
    for (const w of parsed.warnings) warnings.push(w);
    for (const vernaculars of parsed.vernaculars) orders.push(vernaculars);
    for (const l of parsed.languages) {
      declared.set(l.lang, (declared.get(l.lang) ?? false) || l.vernacular);
    }
    parsed.texts.forEach((t, i) => {
      const fallbackName =
        parsed.texts.length > 1 ? `${stemOf(file.name)} ${i + 1}` : stemOf(file.name);
      if (t.guid) {
        const first = seen.get(t.guid);
        if (first) {
          twice.push({
            names: t.names,
            fallbackName,
            files: [first.file, file.name],
            differ: JSON.stringify(first.text) !== JSON.stringify(t),
          });
          return;
        }
        seen.set(t.guid, { file: file.name, text: t });
      }
      let key = t.guid ?? `${file.name}#${i + 1}`;
      for (let n = 2; !t.guid && texts.some((x) => x.guid === key); n += 1) {
        key = `${file.name}#${i + 1} (${n})`;
      }
      texts.push({ ...t, guid: key, fallbackName });
    });
  }

  const { langs } = census;
  const anyVernacular = [...declared.values()].some(Boolean);
  const isVernacular = (l) => !anyVernacular || declared.get(l) === true;
  // The writing systems the paragraphs are in, by how many are in each.
  const inParagraphs = new Map();
  for (const { ws, content } of texts.flatMap((t) => t.paragraphs)) {
    if (ws && content && isVernacular(ws)) inParagraphs.set(ws, (inParagraphs.get(ws) ?? 0) + 1);
  }
  const written = byCount(inParagraphs);
  const [agreed] = written;
  if (
    baseline == null &&
    written.length === 1 &&
    orders.some((order) => order.indexOf(agreed) > 0)
  ) {
    return parseFlextextFiles(files, agreed);
  }
  // Paragraphs in no writing system declared vernacular: the one of the words.
  const first = baseline ?? agreed ?? byCount(langs.wordFirst)[0];
  const vernacular = [
    ...new Set([
      ...(first ? [first] : []),
      ...written,
      ...byCount(langs.wordForms).filter(isVernacular),
      ...[...declared].filter(([, v]) => v).map(([l]) => l),
    ]),
  ];
  // As buildDocuments names the document: the baseline's title, then English.
  // The file read is named, and whether the copies differ (H2-13-2).
  for (const { names, fallbackName, files, differ } of twice) {
    const name = names?.[vernacular[0]] ?? pickEn(names) ?? fallbackName;
    const values = { name, first: files[0], second: files[1] };
    warnings.push(
      differ
        ? message(
            '“{name}” is in both {first} and {second}, which differ. Read from {first}.',
            values,
          )
        : message('“{name}” is in both {first} and {second}. Read from {first}.', values),
    );
  }
  // Analysis writing systems, the most used first: the first is the one a
  // project's glosses are taken to be in when there is only one.
  const analysisUse = new Map();
  for (const kind of [
    'wordGloss',
    'morphGloss',
    'freeTranslation',
    'literalTranslation',
    'note',
    'pos',
  ]) {
    for (const [l, n] of langs[kind]) analysisUse.set(l, (analysisUse.get(l) ?? 0) + n);
  }
  const analysis = [
    ...new Set([
      ...byCount(analysisUse).filter((l) => !vernacular.includes(l)),
      ...[...declared].filter(([l, v]) => !v && !vernacular.includes(l)).map(([l]) => l),
    ]),
  ];
  const keys = (m) => [...m.keys()];

  return {
    version: null,
    writingSystems: { vernacular, analysis },
    wsUsage: {
      wordForms: keys(langs.wordForms),
      wordGloss: keys(langs.wordGloss),
      morphGloss: keys(langs.morphGloss),
      freeTranslation: keys(langs.freeTranslation),
      literalTranslation: keys(langs.literalTranslation),
      note: keys(langs.note),
      lexGloss: [],
      lexDefinition: [],
    },
    texts,
    ...(written.length > 1 ? { files } : {}),
    lexicon: [],
    lexiconFields: [],
    customFields: [],
    // The writing systems the file names its categories in, most used first,
    // and the one the import reads unless the review screen is set otherwise.
    posWss: byCount(langs.pos),
    posWs: byCount(langs.pos)[0] ?? null,
    unread: [...census.unread.values()],
    warnings,
  };
}
