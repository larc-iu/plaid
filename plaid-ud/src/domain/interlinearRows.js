// The read-only gloss line under the words of each sentence: another app's
// interlinear analysis of the same tokens (IGT's morphemes and the values of
// its word and morpheme fields), as plaid-ui's interlinear.js lays it out for
// plaid-umr too.
//
// Which UD word a column of it goes under is the rule plaid-umr puts its
// lines under its words by: an IGT word is a token of the shared word layer,
// and its morphemes are the morpheme tokens inside its offsets. A UD word
// sits on that same token, so the token's column goes under it when it is
// the token's only word. The words of a multi-word token get nothing, and so
// does a word on no token.
//
// A line keeps its place in every sentence while it has a value in any
// sentence of the document, so the lines stand in the same order under every
// sentence: a sentence the first gloss field leaves empty shows that line
// empty rather than the second field in its place. Only a line empty in
// every sentence is left out.
//
// A morpheme linked to a vocabulary entry joins by the entry's morph type
// (`entryTypes`, read by ConlluDocument.loadEntryTypes), as plaid-igt and
// plaid-umr draw it.
//
// Nothing here writes. A pure function of the rows and the layer info, kept
// per sentence while what it read is the same.
import { cpSlicer } from '@larc-iu/plaid-client';
import { displayWidth } from '../../../plaid-ui/src/lib/displayWidth.js';
import { byPosition, tokensWithin } from './sentenceRows.js';
// By its real path: the `node --test` suite has no `@ui` alias.
import { igtLines, linkedEntries, readMorpheme } from '../../../plaid-ui/src/domain/interlinear.js';

/** What `keptInterlinear` keeps from one reading for the next. */
export const interlinearMemo = () => ({
  body: null,
  slice: null,
  sorted: null,
  entries: null,
  rows: new Map(),
  shown: new Map(),
});

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The gloss line of each row, by row id: `{ lines, joiners, columns }`, or
 * null for a sentence with nothing to show. `lines` and `joiners` are
 * plaid-ui's `igtLines` over the sentence's tokens, each line kept while it
 * has a value in some sentence, and `columns[i]` is the index of the token
 * whose column goes under the row's i-th word, or -1.
 *
 * @param {Map<string, string>|null} entryTypes the morph type each vocabulary
 *   entry goes by, or null when not read
 */
export function keptInterlinear(
  body,
  layerInfo,
  rows,
  memo = interlinearMemo(),
  entryTypes = null,
) {
  const out = new Map();
  const morphemeLayer = layerInfo?.igtMorphemeLayer;
  const morphemeTokens = morphemeLayer?.tokens || [];
  const glossLayers = (layerInfo?.glossLayers || []).filter(
    (g) => g.scope === 'word' || g.scope === 'morpheme',
  );
  if (!body || (!morphemeTokens.length && !glossLayers.length)) return out;
  if (memo.body !== body) Object.assign(memo, interlinearMemo(), { body, slice: cpSlicer(body) });
  if (memo.sorted?.list !== morphemeTokens) {
    memo.sorted = { list: morphemeTokens, sorted: [...morphemeTokens].sort(byPosition) };
  }
  const sorted = memo.sorted.sorted;
  const vocabs = morphemeLayer?.vocabs || null;
  if (memo.entries?.vocabs !== vocabs) {
    memo.entries = { vocabs, entryOf: linkedEntries(vocabs) };
  }
  const { entryOf } = memo.entries;
  const layerInputs = [
    vocabs,
    entryTypes,
    ...glossLayers.flatMap((g) => [g.layer, g.layer.spans, g.scope, g.lang]),
  ];

  // Every line of each sentence, empty ones included.
  const read = rows.map((row) => {
    const tokens = [];
    const columns = row.tokens.map((entry) => {
      const word = entry.word;
      if (!word || entry.wordHasMultipleMorphemes) return -1;
      tokens.push(word);
      return tokens.length - 1;
    });
    const morphemes = tokens.length
      ? tokensWithin(sorted, { begin: tokens[0].begin, end: tokens[tokens.length - 1].end })
      : [];
    const inputs = [...layerInputs, ...tokens, '|', ...morphemes, '|', ...columns];
    const kept = memo.rows.get(row.id);
    if (kept && sameList(kept.inputs, inputs)) return kept.value;
    const words = tokens.map((w) => ({
      id: w.id,
      begin: w.begin,
      end: w.end,
      text: memo.slice(w.begin, w.end),
    }));
    const value = {
      ...igtLines(
        words,
        morphemes.map((m) =>
          readMorpheme(m, memo.slice, entryTypes?.get(entryOf.get(m.id)) ?? null),
        ),
        glossLayers,
        { keepEmpty: true },
      ),
      columns,
    };
    memo.rows.set(row.id, { inputs, value });
    return value;
  });

  // The lines with a value somewhere in the document.
  const live = new Set();
  read.forEach((value) => value.lines.forEach((l) => !l.empty && live.add(l.key)));
  const liveKey = [...live].join('\u0000');

  rows.forEach((row, i) => {
    const value = read[i];
    const kept = memo.shown.get(row.id);
    if (kept && kept.value === value && kept.liveKey === liveKey) {
      out.set(row.id, kept.shown);
      return;
    }
    const lines = value.lines.filter((l) => live.has(l.key));
    const shown = lines.some((l) => !l.empty) ? { ...value, lines } : null;
    memo.shown.set(row.id, { value, liveKey, shown });
    out.set(row.id, shown);
  });
  return out;
}

// The width the line takes under one word, in the grid's estimate of a
// character (SentenceRow): the widest word line, or the morphemes side by
// side with the joints between them, whichever is wider.
export const interlinearChars = (gloss, wordIndex) => {
  if (!gloss || wordIndex < 0) return 0;
  let widest = 0;
  const morphemeLines = gloss.lines.filter((l) => l.kind !== 'word');
  gloss.lines
    .filter((l) => l.kind === 'word')
    .forEach((l) => (widest = Math.max(widest, displayWidth(l.perWord[wordIndex].join(' ')))));
  if (morphemeLines.length) {
    const columns = Math.max(...morphemeLines.map((l) => l.perWord[wordIndex].length));
    let sum = 0;
    for (let ci = 0; ci < columns; ci++) {
      sum += Math.max(...morphemeLines.map((l) => displayWidth(l.perWord[wordIndex][ci])));
      if (ci > 0) sum += Math.max(1, displayWidth(gloss.joiners[wordIndex]?.[ci]));
    }
    widest = Math.max(widest, sum);
  }
  return widest;
};

// One line of the gloss block, in pixels (`.gloss-line` in SentenceRow.css),
// and the block's padding. The block is as tall in every column of a
// sentence, the labels column's included, so the rows under it stay level.
const GLOSS_LINE_HEIGHT = 18;
const GLOSS_PADDING = 6;
const ROW_MIN_HEIGHT = 28;

/** The height of a sentence's gloss block, shown. */
export const glossBlockHeight = (gloss) =>
  Math.max(ROW_MIN_HEIGHT, (gloss?.lines.length ?? 0) * GLOSS_LINE_HEIGHT + GLOSS_PADDING);
