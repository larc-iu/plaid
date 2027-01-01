// The "=" rule (R47): which side of a "=" is the clitic, its records and its
// reading over a word's chain. This reads a morpheme's stored metadata, which
// is why it sits beside the writers: what the rule may move is decided by what is
// stored, never by the type a morpheme goes by.
//
// Two records, both flat keys on the morpheme:
// - EQUALS_BEFORE_KEY (true) on the morpheme after a typed "=": the boundary
//   itself. It goes wherever that morpheme goes, so a split keeps it on the
//   left piece's boundary (the piece it is on keeps its metadata), a "=" typed
//   in the split puts it on the new piece after it, and a merge or a delete of
//   that morpheme takes it away with the boundary. An interior or blocked "="
//   stays recorded, and types its clitic once a change makes it outer or
//   frees its side.
// - EQUALS_TYPE_KEY (the type) beside a type the rule wrote: the type is the
//   rule's to move or clear only while the record names it, so a type a
//   person chose, an import, a model or another writer gave, or a linked
//   entry carries, is never touched.
//
// A "=" names a BOUNDARY (Leipzig rule 2: clitic boundary), but Plaid stores
// cliticness on the morpheme, so a fixed rule decides which side is the
// clitic: by position only, the first piece a proclitic, the last an
// enclitic, a two-piece word's last piece an enclitic, an interior boundary
// neither. The rule is read again over the whole word whenever its pieces
// change (a split, a merge, a delete, a "=" typed), so the outcome depends
// only on the chain, never on the order it was typed in. PolyGloss's writer
// in the Python client (workflows/igt/interlinear.py) applies the same rule.
//
// Position is where a piece is said: in ge-sag=ni-t, ni is the last morpheme
// stored and does not end the word. A morpheme in several pieces
// (ui/domain/pieces.js) is never the clitic, whichever of its pieces stands
// beside the "=".
//
// A "=" right after a morpheme linked to a proclitic entry is that
// proclitic's own, so it makes no enclitic of the piece after it: in ruk=freg
// with ruk linked to a proclitic, freg has no type. Only a link says so, never
// a type stored on the morpheme (Luke 2027-01-01). A link made after the "="
// takes the enclitic type off (encliticAfter, mutations/vocab.js).

// The key on the morpheme after a typed "=", and its reading, are plaid-ui's:
// every app's joiner reads them (morphemeJoiner). By relative path, so this
// file still loads under plain node.
import { EQUALS_BEFORE_KEY, equalsBefore } from '../../../ui/domain/morphemes.js';
import { layoutPieces, pieceGapsOf } from '../../../ui/domain/pieces.js';

export { EQUALS_BEFORE_KEY };

/**
 * Which side of the "=" boundary after piece `leftIdx` (0-based, in a word of
 * `count` pieces) is the clitic: 'left' | 'right' | null.
 */
export const cliticSideOfBoundary = ({ leftIdx, count }) => {
  const leftIsFirst = leftIdx === 0;
  const rightIsLast = leftIdx + 1 === count - 1;
  if (rightIsLast) return 'right';
  return leftIsFirst ? 'left' : null;
};

/** The type the rule gives the clitic on each side. */
const CLITIC_TYPE_BY_SIDE = Object.freeze({ left: 'proclitic', right: 'enclitic' });

/** The key that records a type the rule wrote, holding that type. */
export const EQUALS_TYPE_KEY = 'morphTypeFromEquals';

const isType = (t) => typeof t === 'string' && t !== '';

/**
 * Did "=" set the type this morpheme goes by? `entryType` is its linked
 * entry's type (null when it is linked to none or the entry has none): a
 * morpheme goes by that one, which the rule never sets.
 */
export const typedByEquals = (metadata, entryType = null) =>
  !isType(entryType) &&
  isType(metadata?.[EQUALS_TYPE_KEY]) &&
  metadata[EQUALS_TYPE_KEY] === metadata.morphType;

/**
 * The typed "=" boundaries of a word's chain, read off the keys: a set of
 * boundary indices (boundary b lies between pieces b and b + 1). `pieces` are
 * the word's morphemes in order, each `{ metadata, entryType }`. A key on the
 * first piece stands before nothing.
 */
export const equalsBoundaries = (pieces) => {
  const out = new Set();
  pieces.forEach((p, k) => {
    if (k > 0 && equalsBefore(p.metadata)) out.add(k - 1);
  });
  return out;
};

/**
 * A reader of a word's boundaries: for boundary `b`, `{ k, side, left }`, the
 * morpheme the rule types, the side of the "=" it is on and the morpheme said
 * before the "=" (-1 for one in several pieces), or null. The boundary is in
 * front of the first piece of morpheme `b + 1`, after whatever is said before
 * it.
 */
const cliticReader = (pieces) => {
  const said = layoutPieces(
    pieces.map(({ metadata }) => ({ form: metadata?.form, gaps: pieceGapsOf(metadata) })),
  );
  const several = (p) => p.gapBefore || p.gapAfter;
  return (b) => {
    const right = said.findIndex((p) => p.morpheme === b + 1);
    const side = cliticSideOfBoundary({ leftIdx: right - 1, count: said.length });
    const clitic = side && said[side === 'left' ? right - 1 : right];
    if (!clitic || several(clitic)) return null;
    const before = said[right - 1];
    return { k: clitic.morpheme, side, left: several(before) ? -1 : before.morpheme };
  };
};

/** Is a boundary's "=" the own one of a proclitic entry's morpheme? */
const ownedByProclitic = (pieces, { side, left }) =>
  side === 'right' && pieces[left]?.entryType === 'proclitic';

/**
 * What the rule writes on each piece of a chain, from the "=" boundaries its
 * keys record: per piece, null for no change, or the metadata to merge (a null
 * value takes the key away). A piece that goes by a type the rule did not set
 * is left as it is, and the side it would have taken stays untyped. A key on
 * the first piece is taken away.
 */
export const rereadEquals = (pieces) => {
  const want = pieces.map(() => null);
  const cliticOf = cliticReader(pieces);
  equalsBoundaries(pieces).forEach((b) => {
    const clitic = cliticOf(b);
    if (clitic && !ownedByProclitic(pieces, clitic))
      want[clitic.k] = CLITIC_TYPE_BY_SIDE[clitic.side];
  });
  return pieces.map((p, k) => {
    const change = k === 0 && equalsBefore(p.metadata) ? { [EQUALS_BEFORE_KEY]: null } : {};
    const own = p.metadata?.morphType;
    const byRule = typedByEquals(p.metadata, p.entryType);
    const free = byRule || (!isType(own) && !isType(p.entryType));
    if (free && (byRule ? own : null) !== want[k]) {
      Object.assign(
        change,
        want[k]
          ? { morphType: want[k], [EQUALS_TYPE_KEY]: want[k] }
          : { morphType: null, [EQUALS_TYPE_KEY]: null },
      );
    }
    return Object.keys(change).length ? change : null;
  });
};

/**
 * The piece a link of piece `k` to a proclitic entry takes the enclitic type
 * off: the one right after it, where "=" alone made it an enclitic. -1 when
 * there is none.
 */
export const encliticAfter = (pieces, k) => {
  const cliticOf = cliticReader(pieces);
  for (const b of equalsBoundaries(pieces)) {
    const clitic = cliticOf(b);
    if (clitic?.side === 'right' && clitic.left === k)
      return typedByEquals(pieces[clitic.k].metadata, pieces[clitic.k].entryType) ? clitic.k : -1;
  }
  return -1;
};

/**
 * The typed "=" boundaries whose clitic is piece `k` of the chain, as the keys
 * that record them: `[pieceIndex]` of each morpheme to take the key from.
 * Clearing a clitic's type takes back the "=" that typed it.
 */
export const equalsOfClitic = (pieces, k) => {
  const cliticOf = cliticReader(pieces);
  return [...equalsBoundaries(pieces)].filter((b) => cliticOf(b)?.k === k).map((b) => b + 1);
};

/**
 * The records an analysis copy carries with a morpheme's type: the key before
 * it, and the rule's record while it names the type the morpheme holds.
 */
export const equalsRecords = (metadata) => ({
  ...(equalsBefore(metadata) ? { [EQUALS_BEFORE_KEY]: true } : {}),
  ...(typedByEquals(metadata) ? { [EQUALS_TYPE_KEY]: metadata[EQUALS_TYPE_KEY] } : {}),
});

/**
 * A chain written whole by a writer that reads "=" boundaries (an importer):
 * `befores` says, per piece, whether a "=" stands before it. Per piece, the
 * type the rule gives (or null) and the records typing it in the grid leaves
 * (`equals`, absent when there are none).
 */
export const equalsChain = (befores) => {
  const pieces = befores.map((b) => ({ metadata: b ? { [EQUALS_BEFORE_KEY]: true } : {} }));
  return rereadEquals(pieces).map((change, k) => {
    const equals = {
      ...(k > 0 && befores[k] ? { [EQUALS_BEFORE_KEY]: true } : {}),
      ...(change?.morphType ? { [EQUALS_TYPE_KEY]: change.morphType } : {}),
    };
    return {
      morphType: change?.morphType ?? null,
      ...(Object.keys(equals).length ? { equals } : {}),
    };
  });
};
