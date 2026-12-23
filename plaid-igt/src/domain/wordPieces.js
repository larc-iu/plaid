// The pieces of a word as the app draws them. A morpheme in several pieces
// (metadata.pieceGaps, @ui/domain/pieces.js) is drawn once for every piece, in
// the order the pieces are said, and every line on screen that prints a word's
// morphemes in order reads them here.

import { piecesInOrder } from './igtExport.js';
import { layoutPieces } from '../../../plaid-ui/src/domain/pieces.js';
import { cliticSideOfJoint, equalsBefore, shownMorphemeJoiner } from './affixMarkers.js';

export { piecesInOrder };

// A side that faces a gap of its own morpheme is inside the morpheme, where
// its type says nothing.
const typeOnSide = (piece, facesGap) => (facesGap ? null : piece?.morphType);

/**
 * What the joiners of domain/affixMarkers.js ask about the joint between two
 * pieces side by side: `[left, right, equals]`, the morph type on either side
 * and whether a "=" was typed there.
 */
export const jointTypes = (prev, piece) => [
  typeOnSide(prev, prev?.gapAfter),
  typeOnSide(piece, piece?.gapBefore),
  !!piece?.equalsBefore && !piece.gapBefore,
];

/** The clitic's side of the "=" between two pieces, null for none. */
export const jointSide = (prev, piece) => {
  const [left, right] = jointTypes(prev, piece);
  return cliticSideOfJoint(left, right);
};

/**
 * The joint drawn between two pieces that stand side by side: `{ glyph, side
 * }`, `side` as jointSide. `prev` null stands before the word's first piece,
 * and answers null.
 */
export const jointBetween = (prev, piece) =>
  prev && { glyph: shownMorphemeJoiner(...jointTypes(prev, piece)), side: jointSide(prev, piece) };

/**
 * The pieces of an analysis not in the document (extractAnalysis's
 * `morphemes`, analysisMemory.js), as piecesInOrder answers a word's: `m` the
 * slot. A slot with no form of its own reads `word`.
 */
export const slotPieces = (slots, word = '') =>
  layoutPieces(slots.map((m) => ({ form: m.form ?? word, gaps: m.gaps }))).map((p) => {
    const m = slots[p.morpheme];
    return {
      ...p,
      m,
      morphType: m.goesBy ?? m.morphType,
      equalsBefore: equalsBefore(m.equals),
    };
  });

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
