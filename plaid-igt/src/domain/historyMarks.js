// What a History entry changed, as places to mark in the Analyze grid while it
// shows the document as of the entry. Read off the sentences History's view of
// the changes is drawn from (historyChanges.js sentenceChanges), so the two
// never say different things.

// The grid's name of a cell that holds a word's value of its row, a morpheme's,
// or a morpheme's form (a piece has the piece's id): the grid's own cell keys
// (island/editor/grid.js). A word itself and a link chip are no cells, and
// have names of their own, by the token they stand on.
const WORD_CELLS = { orth: 'or', word: 'wa' };
export const wordMark = (wordId) => `word:${wordId}`;
export const linkMark = (tokenId) => `link:${tokenId}`;
const mweMark = (linkId) => `mwe:${linkId}`;

const pieceMark = (line, piece) => {
  if (line.kind === 'morphemes') return `mf:${piece.id}`;
  if (line.kind === 'entry') return linkMark(piece.of);
  return `ma:${piece.of}:${line.label}`;
};

const cellMark = (line, wordId) => {
  if (line.kind === 'surface') return wordMark(wordId);
  if (line.kind === 'wordEntry') return linkMark(wordId);
  return `${WORD_CELLS[line.kind]}:${wordId}:${line.label}`;
};

/**
 * The marks of `sentences` (sentenceChanges'): `{keys, ids, steps}`. `keys` is
 * the set of the changed places by the grid's names, `ids` the set of the
 * sentences that changed, and `steps` those sentences in the document's order,
 * `[{id, at}]`. A value the entry took away marks the empty cell it was in.
 * What has no place any more (a word, a morpheme, a link) is marked by its
 * sentence alone, and a sentence that is gone by the one before it.
 */
export function historyMarks(sentences) {
  const keys = new Set();
  const steps = new Map();
  for (const s of sentences) {
    if (!s.place) continue;
    steps.set(s.place.id, s.place);
    if (s.state === 'deleted') continue;
    for (const line of s.lines) {
      line.cells.forEach((cell, i) => {
        for (const piece of cell.pieces ?? []) {
          if (piece.changed && !piece.gone) keys.add(pieceMark(line, piece));
        }
        if (!cell.pieces && cell.changed) keys.add(cellMark(line, s.columns[i].id));
      });
    }
    for (const f of s.fields) if (f.changed) keys.add(`sa:${s.id}:${f.label}`);
    for (const m of s.mwes) keys.add(mweMark(m.id));
  }
  return {
    keys,
    ids: new Set(steps.keys()),
    steps: [...steps.values()].sort((a, b) => a.at - b.at),
  };
}
