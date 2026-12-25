// FLEx IR → importable document models.
//
// FLEx stores no per-word character offsets: each Segment carries an ORDERED
// list of word/punctuation analyses that lines up with the surface text. This
// module re-derives word token offsets by walking the baseline and matching
// each form case-folded (the surface says "За", the wordform stores "за").
// Mismatches fall back to a bounded forward search and are reported as
// warnings rather than failing the document.
//
// Output offsets are Unicode CODE POINTS in document-body space, ready for
// the plaid API. Sentence spans tile the body exactly (the sentence layer is
// partitioning): each paragraph's last sentence absorbs the trailing newline.

import { pickEn } from './fwdataParser.js';
import { byFolded } from '../../view/order.js';
import { DEFAULT_IGNORED_TOKENS, isTokenIgnored } from '../../domain/igtConfig.js';
import { message } from '../../../messages.js';
import { keepTimeRule } from '../../domain/alignmentTimes.js';
import { matchesAt, makeCpIndexer, composeOnEdges, cutsAWord } from '../align.js';
import { circumfixesOf, joinCircumfixes } from './joinPieces.js';

/**
 * Align one segment's ordered analyses against body[begin, end), each form
 * spelled by `spell` as the body is.
 * Returns {words, warnings}; each word gets UTF-16 begin/end in body space.
 */
function alignSegment(body, begin, end, analyses, baselineWs, spell = (s) => s) {
  const words = [];
  const warnings = [];
  // The word analyses that could not be placed, with all they held.
  const dropped = [];
  let cursor = begin;
  for (const a of analyses) {
    // `surface` is the form a word is written with in the text, where the IR
    // knows it: a .flextext's text is rebuilt from exactly those forms, and a
    // backup's paragraph says the writing system it is in.
    const form = spell(
      a.kind === 'punct' ? a.form : (a.surface ?? a.forms?.[baselineWs] ?? pickEn(a.forms)),
    );
    if (!form) {
      warnings.push(message('word with no form at offset {offset}', { offset: cursor }));
      if (a.kind === 'word') dropped.push(a);
      continue;
    }
    while (cursor < end && /\s/.test(body[cursor])) cursor += 1;
    let at = cursor;
    let matchEnd = matchesAt(body, at, form);
    if (matchEnd === false) {
      // Bounded forward search inside the segment (stale analyses, surface
      // edits FLEx never re-parsed, forms that differ from the text).
      for (at = cursor + 1; at <= end - form.length; at += 1) {
        matchEnd = matchesAt(body, at, form);
        if (matchEnd !== false) break;
      }
      if (matchEnd === false) {
        warnings.push(
          message('could not align {kind} "{form}" after offset {offset}', {
            kind: a.kind,
            form,
            offset: cursor,
          }),
        );
        if (a.kind === 'word') dropped.push(a);
        continue;
      }
      const skipped = body.slice(cursor, at);
      if (/\S/.test(skipped)) {
        warnings.push(
          message('skipped "{skipped}" before "{form}"', { skipped: skipped.trim(), form }),
        );
      }
    }
    // Punctuation analyses are matched for the cursor's sake only, never
    // collected: punctuation stays untokenized baseline text, the same
    // convention the built-in tokenizer follows (utils/tokenizationUtils).
    if (a.kind === 'word') words.push({ ...a, beginU16: at, endU16: matchEnd });
    cursor = matchEnd;
  }
  return { words, warnings, dropped };
}

// A gloss or category as the IR holds it: a string, or one per writing system.
const hasValue = (v) =>
  v != null && (typeof v === 'object' ? Object.values(v).some(hasValue) : String(v) !== '');

const nfd = (s) => (s == null ? s : String(s).normalize('NFD'));

// A paragraph as its words are found in it. Every string the parsers read is
// composed (NFC), so a word that begins or ends inside a character (a tone
// mark that is a word of its own, after the letter it would compose with) is
// in the paragraph only decomposed. When its segments do not all align as
// read and do decomposed, with no letter left outside a word, the paragraph
// is read decomposed: `{ content, segments, spell }`, the segments' offsets
// moved onto it. The body is composed with the words' edges at the end
// (composeOnEdges), which keeps only that character decomposed, as the
// server stores it (Luke, 2026-10-09).
function spelledParagraph(para, baselineWs) {
  const given = { content: para.content, segments: para.segments, spell: (s) => s };
  const aligns = ({ content, segments, spell }) => {
    const spans = [];
    for (let i = 0; i < segments.length; i += 1) {
      const begin = i === 0 ? 0 : segments[i].beginOffset;
      const end = segments[i + 1] ? segments[i + 1].beginOffset : content.length;
      const r = alignSegment(content, begin, end, segments[i].analyses, baselineWs, spell);
      if (r.warnings.length) return null;
      for (const w of r.words) spans.push(w);
    }
    return spans;
  };
  if (!para.segments.length || aligns(given)) return given;
  const content = nfd(para.content);
  if (content === para.content) return given;
  const decomposed = {
    content,
    segments: para.segments.map((seg) => ({
      ...seg,
      beginOffset: nfd(para.content.slice(0, seg.beginOffset)).length,
    })),
    spell: nfd,
  };
  const spans = aligns(decomposed);
  return spans && !cutsAWord(content, spans) ? decomposed : given;
}

/**
 * The vernacular writing systems the texts' paragraphs are written in, in the
 * project's order: `[{ws, paragraphs}]`, `paragraphs` how many. With more than
 * one, which is the main one is a person's to say: nothing here picks it.
 */
export function writtenWss(ir) {
  const counts = new Map();
  for (const text of ir.texts ?? []) {
    for (const p of text.paragraphs) {
      if (p.ws && p.content.trim()) counts.set(p.ws, (counts.get(p.ws) ?? 0) + 1);
    }
  }
  return ir.writingSystems.vernacular
    .filter((ws) => counts.has(ws))
    .map((ws) => ({ ws, paragraphs: counts.get(ws) }));
}

// The baseline when nobody chose one: the writing system every paragraph is
// in, the project's first when the paragraphs name none, and null when they
// are in several.
function agreedBaseline(ir) {
  const written = writtenWss(ir);
  if (written.length > 1) return null;
  return written[0]?.ws ?? ir.writingSystems.vernacular[0];
}

/**
 * Build importable documents from a parsed IR.
 *
 * @param {object} ir — parseFwdata output
 * @param {object} [opts] — {baselineWs}, the main writing system chosen for
 *   texts written in several. Left out for such texts, `baselineWs` is null:
 *   the documents are built for the review screen to list, with no
 *   orthographies, and no plan is made of them.
 * @returns {{documents, baselineWs, orthographyWss, spellingsLeftOut, stats}}
 *   `spellingsLeftOut` is [{ws, count}]: the words of the texts with a
 *   spelling in a writing system that is neither the text's nor an orthography
 *   (one that is not in the project's list of vernaculars, say).
 *   Each document: {guid, name, names, abbreviation, abbreviations, source,
 *   description, genres, notebook, body, tokenEdges (what the text is created
 *   with, see composeOnEdges, null for a body all composed),
 *   sentences: [{begin, end, freeTranslation, literalTranslation, notes}],
 *   words: [{begin, end, forms, gloss, pos, morphemes}], warnings}
 *   All begin/end are code points in body space.
 */
export function buildDocuments(ir, opts = {}) {
  const baselineWs = opts.baselineWs ?? agreedBaseline(ir);
  // The rule the project the import makes starts with.
  const ignored = opts.ignoredTokens ?? DEFAULT_IGNORED_TOKENS;
  const orthographyWss =
    baselineWs === null
      ? []
      : ir.writingSystems.vernacular.filter(
          (ws) => ws !== baselineWs && ir.wsUsage.wordForms.includes(ws),
        );

  const circumfixes = circumfixesOf(ir.lexicon, baselineWs);

  const leftOutByWs = new Map();

  const documents = [];
  // Words of punctuation only, left as text (below).
  let punctuationWords = 0;
  for (const text of ir.texts) {
    const warnings = [];
    const parts = [];
    const sentences = []; // {beginU16, endU16, seg|null}
    let offset = 0;
    // The spelling each sentence's words are found in (see spelledParagraph).
    const spellOf = new Map();
    for (const read of text.paragraphs) {
      const { spell, ...para } = { ...read, ...spelledParagraph(read, baselineWs) };
      for (const seg of para.segments) spellOf.set(seg, spell);
      const paraEnd = offset + para.content.length;
      if (para.segments.length === 0) {
        // Paragraph FLEx never segmented: absorb into the previous sentence,
        // or open a fresh sentence if it's the first content.
        if (sentences.length) sentences[sentences.length - 1].endU16 = paraEnd;
        else if (para.content.length)
          sentences.push({ beginU16: offset, endU16: paraEnd, seg: null });
      } else {
        para.segments.forEach((seg, i) => {
          const next = para.segments[i + 1];
          sentences.push({
            beginU16: offset + (i === 0 ? 0 : seg.beginOffset),
            endU16: next ? offset + next.beginOffset : paraEnd,
            seg,
          });
        });
      }
      parts.push(para.content);
      offset = paraEnd + 1; // the joining '\n'
      // The newline belongs to the paragraph's last sentence.
      if (sentences.length) sentences[sentences.length - 1].endU16 = offset;
    }
    const body = parts.join('\n');
    if (sentences.length) {
      // Partitioning invariants: tile [0, len) exactly, no gaps at the edges
      // (leading empty paragraphs would otherwise leave the first sentence
      // starting past 0).
      sentences[0].beginU16 = 0;
      sentences[sentences.length - 1].endU16 = body.length;
    }

    // One prebuilt converter for the whole document: the client's per-call
    // conversion spreads the entire prefix, which is quadratic across
    // thousands of tokens (see makeCpIndexer).
    const toCp = makeCpIndexer(body);

    const words = [];
    // The word analyses this text does not import, as the parser read them:
    // `unaligned` could not be placed in the text, `punctuation` are words
    // of punctuation only, left as text. Nothing reads these but the
    // fidelity account (e2e/fidelity/flexAccount.mjs), which counts what
    // they held as accounted for and nothing else.
    const leftOut = { unaligned: [], punctuation: [] };
    let leftAsText = 0;
    for (const s of sentences) {
      if (!s.seg) continue;
      const r = alignSegment(
        body,
        s.beginU16,
        s.endU16,
        s.seg.analyses,
        baselineWs,
        spellOf.get(s.seg),
      );
      // A word the new project's punctuation rule leaves as text (FLEx
      // stores a lone "-" as a word when its writing system does not call it
      // punctuation) stays text, as core's tokenizer and the grid leave it.
      // Said only of one that carried an analysis, which is then lost: a
      // gloss or category on the word, or a gloss, category or link on one of
      // its morphemes (a lone "--" morpheme holding nothing more is none).
      for (const w of r.dropped) leftOut.unaligned.push(w);
      for (const w of r.words) {
        if (!isTokenIgnored(body.slice(w.beginU16, w.endU16), ignored)) {
          words.push(w);
          continue;
        }
        punctuationWords += 1;
        leftOut.punctuation.push(w);
        const analyzed =
          hasValue(w.gloss) ||
          hasValue(w.pos) ||
          (w.morphemes || []).some(
            (m) => hasValue(m.gloss) || hasValue(m.pos) || m.senseGuid || m.entryGuid,
          );
        if (analyzed) leftAsText += 1;
      }
      warnings.push(...r.warnings);
    }
    if (leftAsText) {
      warnings.push(
        message(
          '{n, plural, one {# analyzed word of punctuation only stays plain text, without its analysis.} other {# analyzed words of punctuation only stay plain text, without their analysis.}}',
          { n: leftAsText },
        ),
      );
    }

    // The recording the text's sentences point to (FLEx can list a video and
    // its audio, and the sentences say which one they were timed against),
    // and each timed sentence's place in it, in seconds as the editor reads
    // them. A document has one recording, so a sentence timed against another
    // is left untimed, and listed (`otherRecording`) for the review screen.
    const named = new Map();
    for (const s of sentences) {
      const name = s.seg?.mediaName;
      if (name) named.set(name, (named.get(name) ?? 0) + 1);
    }
    const mediaName = [...named].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const timed = sentences
      .map((s, i) => ({ s, n: i + 1 }))
      .filter(
        ({ s }) =>
          s.seg?.timeBeginMs != null && (!s.seg.mediaName || s.seg.mediaName === mediaName),
      );
    const otherRecording = sentences
      .map((s, i) => ({ n: i + 1, mediaName: s.seg?.mediaName }))
      .filter(
        ({ n, mediaName: name }) =>
          name && name !== mediaName && sentences[n - 1].seg.timeBeginMs != null,
      );
    // Two sentences FLEx timed over the same stretch keep only the first's
    // time, as the ELAN importer does: with no speakers to tell them apart
    // the editor cannot hold both.
    const timeWarnings = [];
    const alignments = keepTimeRule(
      timed.map(({ s }) => ({
        begin: toCp(s.beginU16),
        end: toCp(s.endU16),
        timeBegin: s.seg.timeBeginMs / 1000,
        timeEnd: s.seg.timeEndMs / 1000,
      })),
      timed.map(({ n }) => n),
      timeWarnings,
    );

    const cpSentences = sentences.map((s) => ({
      begin: toCp(s.beginU16),
      end: toCp(s.endU16),
      freeTranslation: s.seg?.freeTranslation ?? null,
      literalTranslation: s.seg?.literalTranslation ?? null,
      notes: s.seg?.notes ?? [],
    }));
    for (const w of baselineWs === null ? [] : words) {
      const read = w.surface ?? w.forms?.[baselineWs] ?? pickEn(w.forms);
      for (const [ws, form] of Object.entries(w.forms ?? {})) {
        if (form === read || orthographyWss.includes(ws)) continue;
        leftOutByWs.set(ws, (leftOutByWs.get(ws) ?? 0) + 1);
      }
    }
    // Words with a circumfix whose pieces differ in what they say.
    const differing = [];
    const cpWords = words.map(({ beginU16, endU16, kind: _kind, surface: _surface, ...w }) => ({
      ...w,
      ...(w.morphemes && {
        morphemes: joinCircumfixes(w.morphemes, circumfixes, baselineWs, () =>
          differing.push(body.slice(beginU16, endU16)),
        ),
      }),
      begin: toCp(beginU16),
      end: toCp(endU16),
    }));
    if (differing.length) {
      warnings.push(
        message(
          '{n, plural, one {# circumfix has pieces that differ in sense, gloss or category. The first piece’s are imported and the others’ left out: {words}} other {# circumfixes have pieces that differ in sense, gloss or category. The first piece’s are imported and the others’ left out: {words}}}',
          { n: differing.length, words: [...new Set(differing)].join(', ') },
        ),
      );
    }
    // Composed as the server stores it with these tokens on it: a paragraph
    // read decomposed keeps only the character a word edge falls inside so.
    const composed = composeOnEdges(
      body,
      [...cpSentences, ...cpWords, ...alignments].flatMap((t) => [t.begin, t.end]),
    );
    const moved = (t) => ({ ...t, begin: composed.at(t.begin), end: composed.at(t.end) });

    documents.push({
      guid: text.guid,
      mediaName,
      alignments: alignments.map(moved),
      timeWarnings,
      otherRecording,
      name: text.names?.[baselineWs] ?? pickEn(text.names) ?? text.fallbackName ?? 'Untitled',
      names: text.names ?? {},
      // Every writing system's abbreviation, each distinct one kept under its
      // own tag (documentMetadataOf in config.js), since the name is the only
      // record of the language a document field is in and the writing system
      // it goes back to FLEx in.
      abbreviations: text.abbreviations ?? {},
      source: text.source,
      description: text.description,
      genres: text.genres,
      notebook: text.notebook ?? null,
      body: composed.body,
      tokenEdges: composed.tokenEdges,
      sentences: cpSentences.map(moved),
      words: cpWords.map(moved),
      leftOut,
      warnings,
    });
  }

  // The fixed order of a list a person reads (view/order.js, rule 2): "Text 2"
  // before "Text 10".
  documents.sort((a, b) => byFolded(a.name ?? '', b.name ?? ''));

  const totalAnalyses = ir.texts
    .flatMap((t) => t.paragraphs.flatMap((p) => p.segments.flatMap((s) => s.analyses)))
    .filter((a) => a.kind === 'word').length;
  const stats = {
    documents: documents.length,
    sentences: documents.reduce((n, d) => n + d.sentences.length, 0),
    words: documents.reduce((n, d) => n + d.words.length, 0),
    unalignedWords:
      totalAnalyses - punctuationWords - documents.reduce((n, d) => n + d.words.length, 0),
    punctuationWords,
    morphemes: documents.reduce(
      (n, d) => n + d.words.reduce((m, w) => m + (w.morphemes?.length ?? 0), 0),
      0,
    ),
    lexiconEntries: ir.lexicon.length,
    lexiconSenses: ir.lexicon.reduce((n, e) => n + e.senses.length, 0),
    warnings: documents.reduce((n, d) => n + d.warnings.length, 0),
  };

  const spellingsLeftOut = [...leftOutByWs].map(([ws, count]) => ({ ws, count }));
  return { documents, baselineWs, orthographyWss, spellingsLeftOut, stats };
}
