// The pieces of a word as the app draws them. A morpheme in several pieces
// (metadata.pieceGaps, @ui/domain/pieces.js) is drawn once for every piece, in
// the order the pieces are said, and every line on screen that prints a word's
// morphemes in order reads them here.

import { piecesInOrder } from './igtExport.js';
import { cliticSideOfJoint, shownMorphemeJoiner } from './affixMarkers.js';

export { piecesInOrder };

// A side that faces a gap of its own morpheme is inside the morpheme, where
// its type says nothing.
const typeOnSide = (piece, facesGap) => (facesGap ? null : piece.morphType);

/**
 * The joint drawn between two pieces that stand side by side: `{ glyph, side
 * }`, `side` the clitic's side of a "=" (null for none). `prev` null stands
 * before the word's first piece, and answers null.
 */
export const jointBetween = (prev, piece) => {
  if (!prev) return null;
  const left = typeOnSide(prev, prev.gapAfter);
  const right = typeOnSide(piece, piece.gapBefore);
  return {
    glyph: shownMorphemeJoiner(left, right, piece.equalsBefore && !piece.gapBefore),
    side: cliticSideOfJoint(left, right),
  };
};

/**
 * The lines that tie the pieces of a morpheme, for the pieces `piecesInOrder`
 * answers: `{ lanes, at }`, `lanes` how many lines lie above one another and
 * `at[position]` what is drawn over that piece, `{ morpheme, lane, part }`
 * each. `part` is 'start', 'middle' or 'end' over a piece of the morpheme and
 * 'pass' over what stands in its gap. A longer line lies above a shorter one.
 */
export const tieLines = (pieces) => {
  const spans = new Map();
  pieces.forEach((p, position) => {
    if (!p.gapBefore && !p.gapAfter) return;
    const span = spans.get(p.morpheme);
    if (span) span.last = position;
    else spans.set(p.morpheme, { morpheme: p.morpheme, first: position, last: position });
  });
  const at = pieces.map(() => []);
  const lanes = [];
  [...spans.values()]
    .sort((a, b) => b.last - b.first - (a.last - a.first) || a.first - b.first)
    .forEach(({ morpheme, first, last }) => {
      let lane = lanes.findIndex((taken) => taken.every((s) => s.last < first || last < s.first));
      if (lane < 0) lane = lanes.push([]) - 1;
      lanes[lane].push({ first, last });
      for (let position = first; position <= last; position++) {
        const part =
          pieces[position].morpheme !== morpheme
            ? 'pass'
            : position === first
              ? 'start'
              : position === last
                ? 'end'
                : 'middle';
        at[position].push({ morpheme, lane, part });
      }
    });
  return { lanes: lanes.length, at };
};
