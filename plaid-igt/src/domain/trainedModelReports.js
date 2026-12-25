// A training's held-out report (the channel's `report` answer): the pages read,
// their tab-separated copies, and where a model's text differs from the
// checked one. What it takes is untrusted, as in trainedModels.js.
//
// Pure.

import { cell, count, isObject, list, SPEECH_TASK, str, TAG_TASK } from './trainedModels.js';

const text = (v) => (typeof v === 'string' ? v : '');
const analysis = (a) =>
  isObject(a) ? { morphemes: text(a.morphemes), glosses: text(a.glosses) } : null;

/**
 * A report page's sentences, read: words with their analyses, nothing
 * malformed. `position` is the sentence's number in its document, or null
 * where the report does not give it.
 */
export const reportSentences = (page) =>
  list(page?.sentences)
    .filter(isObject)
    .map((s) => ({
      documentId: str(s.documentId),
      sentenceId: str(s.sentenceId),
      position: Number.isInteger(s.position) && s.position > 0 ? s.position : null,
      words: list(s.words)
        .filter(isObject)
        .map((w) => ({
          form: text(w.form),
          expected: analysis(w.expected),
          predicted: analysis(w.predicted),
          correct: w.correct === true,
        })),
    }));

/** A report page's mix-ups, read. */
export const reportMixUps = (page) =>
  list(page?.mixUps)
    .filter((m) => isObject(m) && count(m.count) !== null)
    .map((m) => ({
      expected: analysis(m.expected),
      predicted: analysis(m.predicted),
      count: m.count,
    }));

/**
 * The tab-separated copy of a report's sentences, one line per word after a
 * header row: document name, sentence number (its number in its document,
 * or in a report written before the trainer gave that, its place in the
 * list, from 1), form, checked morphemes, checked glosses, the model's morphemes, the
 * model's glosses, and `wrong` or nothing. The header stays English in every
 * interface language, as every file the app writes does.
 */
const REPORT_TSV_HEADER = [
  'document',
  'sentence',
  'form',
  'correct morphemes',
  'correct glosses',
  'model morphemes',
  'model glosses',
  'wrong',
];

export const reportTsv = (sentences, documentName) => {
  const lines = [REPORT_TSV_HEADER.join('\t')];
  sentences.forEach((s, i) => {
    for (const w of s.words)
      lines.push(
        [
          documentName(s.documentId),
          s.position ?? i + 1,
          w.form,
          w.expected?.morphemes,
          w.expected?.glosses,
          w.predicted?.morphemes,
          w.predicted?.glosses,
          w.correct ? '' : 'wrong',
        ]
          .map(cell)
          .join('\t'),
      );
  });
  return `${lines.join('\n')}\n`;
};

/** Whether a report page is a tag model's (the channel says so by `task`). */
export const isTagReport = (page) => page?.task === TAG_TASK;

/**
 * A tag report page's sentences, read as a gloss report's are, each word's
 * `expected` and `predicted` its value, '' for no value.
 */
export const tagSentences = (page) =>
  list(page?.sentences)
    .filter(isObject)
    .map((s) => ({
      documentId: str(s.documentId),
      sentenceId: str(s.sentenceId),
      position: Number.isInteger(s.position) && s.position > 0 ? s.position : null,
      words: list(s.words)
        .filter(isObject)
        .map((w) => ({
          form: text(w.form),
          expected: text(w.expected),
          predicted: text(w.predicted),
          correct: w.correct === true,
        })),
    }));

/** A tag report page's mix-ups, read: `{expected, predicted, count}`, values '' for none. */
export const tagMixUps = (page) =>
  list(page?.mixUps)
    .filter((m) => isObject(m) && count(m.count) !== null)
    .map((m) => ({ expected: text(m.expected), predicted: text(m.predicted), count: m.count }));

/**
 * The tab-separated copy of a tag report's sentences, one line per word or
 * morpheme after a header row: document name, sentence number (as a gloss
 * report's), form, the correct value, the model's, and `wrong` or nothing.
 * The header stays English in every interface language.
 */
const TAG_TSV_HEADER = ['document', 'sentence', 'form', 'correct value', 'model value', 'wrong'];

export const tagTsv = (sentences, documentName) => {
  const lines = [TAG_TSV_HEADER.join('\t')];
  sentences.forEach((s, i) => {
    for (const w of s.words)
      lines.push(
        [
          documentName(s.documentId),
          s.position ?? i + 1,
          w.form,
          w.expected,
          w.predicted,
          w.correct ? '' : 'wrong',
        ]
          .map(cell)
          .join('\t'),
      );
  });
  return `${lines.join('\n')}\n`;
};

/** Whether a report page is a translation's (the channel says so by `task`). */
export const isTranslationReport = (page) => page?.task === 'translation';

const sentenceScore = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * A translation report's sentence and its glosses as word columns,
 * `[{word, gloss}]`, or null where they do not pair up. The trainer writes
 * both with one space-separated token per word and `?` for a word with no
 * gloss, which shows as an empty gloss. Where the counts differ (a word or a
 * gloss holding a space) or there are no glosses, nothing is repaired: null.
 */
export const alignedGlosses = (source, glosses) => {
  if (!source || !glosses) return null;
  const words = source.split(' ');
  const gs = glosses.split(' ');
  if (words.length !== gs.length) return null;
  return words.map((word, i) => ({ word, gloss: gs[i] === '?' ? '' : gs[i] }));
};

/**
 * A translation report page's sentences, read: `{documentId, sentenceId,
 * position, source, glosses, reference, prediction, chrf}`. `glosses` is null
 * for a sentence with no gloss line, `prediction` '' where the model gave
 * nothing, `position` the sentence's number in its document or null.
 */
export const translationSentences = (page) =>
  list(page?.sentences)
    .filter(isObject)
    .map((s) => ({
      documentId: str(s.documentId),
      sentenceId: str(s.sentenceId),
      position: Number.isInteger(s.position) && s.position > 0 ? s.position : null,
      source: text(s.source),
      glosses: str(s.glosses),
      reference: text(s.reference),
      prediction: text(s.prediction),
      chrf: sentenceScore(s.chrf),
    }));

/**
 * The tab-separated copy of a translation report's sentences, one line per
 * sentence after a header row: document name, the sentence's number in its
 * document, source, glosses, the checked translation, the model's, and the
 * sentence's chrF to one decimal place. The header stays English, as every
 * file the app writes does.
 */
const TRANSLATION_TSV_HEADER = [
  'document',
  'sentence',
  'source',
  'glosses',
  'correct translation',
  'model translation',
  'chrF',
];

export const translationTsv = (sentences, documentName) => {
  const lines = [TRANSLATION_TSV_HEADER.join('\t')];
  for (const s of sentences)
    lines.push(
      [
        documentName(s.documentId),
        s.position,
        s.source,
        s.glosses,
        s.reference,
        s.prediction,
        s.chrf === null ? '' : s.chrf.toFixed(1),
      ]
        .map(cell)
        .join('\t'),
    );
  return `${lines.join('\n')}\n`;
};

/** Whether a report page is a speech-to-text model's (the channel says so by `task`). */
export const isSpeechReport = (page) => page?.task === SPEECH_TASK;

const seconds = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * A speech-to-text report page's segments, read: `{documentId, segmentId,
 * start, end, reference, prediction, cer, cerIgnoringCase}`. `start` and
 * `end` are seconds or null, `prediction` '' where the model gave nothing,
 * `cer` the segment's character error rate (a fraction) or null, and
 * `cerIgnoringCase` the same with case ignored, or null where the report
 * has none.
 */
export const speechSegments = (page) =>
  list(page?.segments)
    .filter(isObject)
    .map((s) => ({
      documentId: str(s.documentId),
      segmentId: str(s.segmentId),
      start: seconds(s.start),
      end: seconds(s.end),
      reference: text(s.reference),
      prediction: text(s.prediction),
      cer: sentenceScore(s.cer),
      cerIgnoringCase: sentenceScore(s.cerIgnoringCase),
    }));

/**
 * The tab-separated copy of a speech-to-text report's segments, one line per
 * segment after a header row: document name, start and end in seconds, the
 * checked transcription, the model's, and the segment's CER as a percentage
 * to one decimal place, with case ignored when `ignoreCase` says so. The
 * header stays English, as every file the app writes does.
 */
const SPEECH_TSV_HEADER = [
  'document',
  'start',
  'end',
  'correct transcription',
  'model transcription',
  'CER',
];

export const speechTsv = (segments, documentName, ignoreCase = false) => {
  const lines = [SPEECH_TSV_HEADER.join('\t')];
  for (const s of segments) {
    const cer = ignoreCase ? s.cerIgnoringCase : s.cer;
    lines.push(
      [
        documentName(s.documentId),
        s.start === null ? '' : s.start.toFixed(2),
        s.end === null ? '' : s.end.toFixed(2),
        s.reference,
        s.prediction,
        cer === null ? '' : (cer * 100).toFixed(1),
      ]
        .map(cell)
        .join('\t'),
    );
  }
  return `${lines.join('\n')}\n`;
};

// Past this many cells the character table is not drawn: the texts are shown
// plain. A segment is at most 30 seconds, so a real one never comes near it.
const DIFF_CELLS = 250000;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * A character as the CER with case ignored compares it: Python's
 * `str.casefold()`, which the model server folds both texts with. Upper then
 * lower case gives it, ß as ss and a final sigma as σ included, but for the
 * dotless ı, which casefold keeps apart from i, and the capital ẞ, which it
 * folds to ss.
 */
const caseFold = (c) => (c === 'ı' ? c : c === 'ẞ' ? 'ss' : c.toUpperCase().toLowerCase());

/**
 * Where a model's text differs from the checked text, by character (code
 * point): `{reference, prediction}`, each a list of runs `{text, changed}`
 * that join back to its text. A run of `reference` is changed where the model
 * left out or replaced those characters, a run of `prediction` where it added
 * or replaced them. One edit distance alignment (the one the error rate
 * counts), ties broken by a fixed order: keep, replace, leave out, add, then
 * widened to whole graphemes (a letter and its combining marks). Null
 * when the texts are too long to compare.
 *
 * With `ignoreCase`, the texts are compared case folded as the CER with case
 * ignored compares them, so a difference of case alone is not marked, and a
 * character is changed where any of what it folds to is. The runs keep the
 * texts as they are.
 */
export const characterDiff = (reference, prediction, ignoreCase = false) => {
  // A text's characters, the code points compared, and whose each is.
  const unfold = (text) => {
    const chars = Array.from(text);
    const points = [];
    const owner = [];
    chars.forEach((c, k) => {
      for (const p of ignoreCase ? Array.from(caseFold(c)) : [c]) {
        points.push(p);
        owner.push(k);
      }
    });
    return { chars, points, owner };
  };
  const ra = unfold(reference);
  const rb = unfold(prediction);
  const a = ra.points;
  const b = rb.points;
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > DIFF_CELLS) return null;
  const width = m + 1;
  const d = new Uint32Array((n + 1) * width);
  for (let i = 0; i <= n; i++) d[i * width] = i;
  for (let j = 0; j <= m; j++) d[j] = j;
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      d[i * width + j] = Math.min(
        d[(i - 1) * width + (j - 1)] + (a[i - 1] === b[j - 1] ? 0 : 1),
        d[(i - 1) * width + j] + 1,
        d[i * width + (j - 1)] + 1,
      );
  const fa = new Array(n).fill(false);
  const fb = new Array(m).fill(false);
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const here = d[i * width + j];
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && here === d[(i - 1) * width + (j - 1)]) {
      i--;
      j--;
    } else if (i > 0 && j > 0 && here === d[(i - 1) * width + (j - 1)] + 1) {
      fa[--i] = true;
      fb[--j] = true;
    } else if (i > 0 && here === d[(i - 1) * width + j] + 1) {
      fa[--i] = true;
    } else {
      fb[--j] = true;
    }
  }
  // Runs by whole grapheme: a letter with a changed combining mark is marked
  // whole, so no mark is drawn apart from the letter it sits on.
  const runs = ({ chars, owner }, pointFlags) => {
    const flags = chars.map(() => false);
    pointFlags.forEach((changed, p) => {
      if (changed) flags[owner[p]] = true;
    });
    const out = [];
    let k = 0;
    for (const { segment } of GRAPHEMES.segment(chars.join(''))) {
      const size = Array.from(segment).length;
      const changed = flags.slice(k, k + size).some(Boolean);
      k += size;
      const last = out[out.length - 1];
      if (last && last.changed === changed) last.text += segment;
      else out.push({ text: segment, changed });
    }
    return out;
  };
  return { reference: runs(ra, fa), prediction: runs(rb, fb) };
};
