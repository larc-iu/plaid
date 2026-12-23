// Morphemes in several pieces: a circumfix (German ge-sag-t), a root under a
// pattern (katab), a stem around an infix.
//
// One morpheme token stands for the whole of it. Its form holds every piece
// with "_" between them ("ge_t"), and `metadata.pieceGaps` one number a gap:
// how many positions of the word lie between that piece and the next. Only
// that list makes a form several pieces. A form with "_" and no list is an
// ordinary form, whatever its type says.
//
// A word's morphemes are stored in the order of their FIRST pieces
// (`precedence`). Every reader that writes or draws a word in the order it is
// said lays it out with `layoutPieces`, and every writer that moves something
// takes the new gaps from `gapsOfDisplay` or the two functions on it, so
// nobody else does gap arithmetic.
//
// pieces.conformance.json holds the cases every port of these functions is
// held to, pieces.test.js runs them.

/** The key of a morpheme's gap list in its metadata. */
export const PIECE_GAPS_KEY = 'pieceGaps';

/** What stands between two pieces in a form. */
export const PIECE_SEPARATOR = '_';

/**
 * A morpheme's gap list, or null when it is in one piece. Anything but a
 * list of non-negative integers with at least one in it is no list.
 */
export const pieceGapsOf = (metadata) => {
  const gaps = metadata?.[PIECE_GAPS_KEY];
  return Array.isArray(gaps) && gaps.length > 0 && gaps.every((n) => Number.isInteger(n) && n >= 0)
    ? gaps
    : null;
};

/** How many "_" a form holds. */
export const separatorsIn = (form) => String(form ?? '').split(PIECE_SEPARATOR).length - 1;

/**
 * The pieces of a form under its gap list, one string each, at least one.
 * Where the list and the "_" disagree the shorter is read: with a list of one
 * gap "a_b_c" is "a" and "b_c", and a second gap of "a_b" is not read.
 */
export const piecesOfForm = (form, gaps) => {
  const parts = String(form ?? '').split(PIECE_SEPARATOR);
  const n = Math.min(parts.length - 1, gaps?.length ?? 0);
  return [...parts.slice(0, n), parts.slice(n).join(PIECE_SEPARATOR)];
};

/**
 * The pieces of a word in the order they are said. `morphemes` are the word's
 * morphemes in stored order, each `{ form, gaps }` (`gaps` what `pieceGapsOf`
 * answers). Each entry of the answer is one piece:
 *
 *   { morpheme, piece, text, gapBefore, gapAfter }
 *
 * `morpheme` the morpheme's index in `morphemes`, `piece` the piece's index
 * in it, `gapBefore` and `gapAfter` whether that side of the piece faces one
 * of the morpheme's own gaps (true also of a gap of 0).
 *
 * Each morpheme in turn puts its first piece in the first free position, and
 * each later one its gap plus one after the piece before it, or in the first
 * free position from there. A position nothing fills closes up.
 */
export const layoutPieces = (morphemes) => {
  const at = new Map(); // position -> piece
  let free = 0;
  morphemes.forEach(({ form, gaps }, morpheme) => {
    const texts = piecesOfForm(form, gaps);
    while (at.has(free)) free += 1;
    let position = free;
    texts.forEach((text, piece) => {
      if (piece > 0) position += gaps[piece - 1] + 1;
      while (at.has(position)) position += 1;
      at.set(position, {
        morpheme,
        piece,
        text,
        gapBefore: piece > 0,
        gapAfter: piece < texts.length - 1,
      });
    });
  });
  return [...at].sort(([a], [b]) => a - b).map(([, entry]) => entry);
};

/**
 * The inverse of `layoutPieces`: `keys` names the morpheme of each piece in
 * the order they are said, and the answer is the morphemes in the order they
 * are stored, each `{ key, gaps }`, `gaps` empty for one in one piece.
 */
export const gapsOfDisplay = (keys) => {
  const byKey = new Map();
  keys.forEach((key, position) => {
    const seen = byKey.get(key);
    if (!seen) byKey.set(key, { key, gaps: [], last: position });
    else {
      seen.gaps.push(position - seen.last - 1);
      seen.last = position;
    }
  });
  return [...byKey.values()].map(({ key, gaps }) => ({ key, gaps }));
};

// Each morpheme's list as the display `keys` has it (keys are indices into
// `morphemes`), null for one with no list. A number past the form's last "_"
// stays as it is: it was not read, and nothing here repairs it.
const remeasured = (morphemes, keys) => {
  const measured = new Map(gapsOfDisplay(keys).map(({ key, gaps }) => [key, gaps]));
  return morphemes.map(({ gaps }, i) => {
    const now = measured.get(i);
    return gaps && now ? [...now, ...gaps.slice(now.length)] : null;
  });
};

const displayKeys = (morphemes) => layoutPieces(morphemes).map((p) => p.morpheme);

/**
 * A new morpheme of one piece shown at position `at` of the word (0 before
 * everything, the number of pieces after everything). Answers
 * `{ index, gaps }`: its index among the stored morphemes, and the gap list
 * each morpheme of `morphemes` has then, null for one with none. Every list
 * is measured anew, so one whose gap ran past the word's end does not
 * swallow a morpheme added after it.
 */
export const gapsAfterInsert = (morphemes, at) => {
  const NEW = -1;
  const keys = displayKeys(morphemes);
  keys.splice(at, 0, NEW);
  return {
    index: gapsOfDisplay(keys).findIndex(({ key }) => key === NEW),
    gaps: remeasured(morphemes, keys),
  };
};

/**
 * The gap list each morpheme has once morpheme `index` is gone with all its
 * pieces: null for that one and for one with none. A gap left empty is 0.
 */
export const gapsAfterRemove = (morphemes, index) =>
  remeasured(
    morphemes,
    displayKeys(morphemes).filter((key) => key !== index),
  );

/**
 * The typed spelling of a morpheme in pieces, "ge_-sag-_t" cut at its joints:
 * a form that ends in "_" is open, and a later one that begins with "_"
 * closes the nearest open one. One that does both ("_t_") does both.
 *
 * `forms` are the word's forms in the order they are typed. Answers the
 * morphemes they make, in stored order, each `{ form, gaps, at }` (`gaps`
 * null for one in one piece, `at` the indices in `forms` it is made of), or
 * null when nothing closes. A "_" with no partner stays part of an ordinary
 * form, and so does every "_" of a form that holds one inside it.
 *
 * With `typed`, the indices a person has just typed, only a closing piece
 * among them makes a morpheme: forms already stored are not joined by
 * reading them again.
 */
export const joinTypedPieces = (forms, typed = null) => {
  const open = [];
  const closed = [];
  forms.forEach((form, i) => {
    const [, before, text, after] = /^(_?)([^_]+)(_?)$/.exec(form ?? '') ?? [];
    if (!before && !after) return;
    const group = before ? open.pop() : { at: [], texts: [] };
    if (!group) return;
    group.at.push(i);
    group.texts.push(text);
    if (after) open.push(group);
    else if (!typed || typed.includes(i)) closed.push(group);
  });
  if (!closed.length) return null;
  const groupAt = new Map(closed.flatMap((group) => group.at.map((i) => [i, group])));
  return gapsOfDisplay(forms.map((_, i) => groupAt.get(i) ?? i)).map(({ key, gaps }) =>
    typeof key === 'number'
      ? { form: forms[key], gaps: null, at: [key] }
      : { form: key.texts.join(PIECE_SEPARATOR), gaps, at: key.at },
  );
};
