// Mutation mixin: a word that holds a morpheme in several pieces
// (@ui/domain/pieces.js), and the edits that make and unmake one. See
// IgtDocument.js for the `this` API.
//
// An edit here is an edit of the word's pieces as they are said: a list of
// `{ row, text }`, `row` the morpheme a piece is of. What is stored (each
// morpheme's form, its gap list, its place in the word) is read off the list
// it leaves, by the shared `gapsOfDisplay`, so no edit reckons a gap of its
// own, and a morpheme added or taken out inside a gap moves the enclosing
// morpheme's number in the same batch. A word with every morpheme in one
// piece goes the ways of morphemes.js.

import {
  createdId,
  mergeMetadata,
  metadataOps,
  provState,
  PROV_STATES,
} from '@larc-iu/plaid-client';
import {
  PIECE_GAPS_KEY,
  PIECE_SEPARATOR,
  gapsOfDisplay,
  joinTypedPieces,
  layoutPieces,
  pieceGapsOf,
  separatorsIn,
} from '@ui/domain/pieces.js';
import { equalsBefore } from '@ui/domain/morphemes.js';
import { pendingId, settledId } from '@ui/domain/pendingIds.js';
import { blankAsEmpty } from '../blankValue.js';
import { sameButForCase } from '../lowerForm.js';
import { removeTokensLocally } from '../textEdits.js';
import { isZeroMorph } from '../zeroMorph.js';
import { recordMade } from '../madeMorphemes.js';
import { virtualMorphemeId } from '../virtualMorpheme.js';
import { EQUALS_BEFORE_KEY } from './equalsRule.js';
import {
  created,
  formOf,
  formStamped,
  morphemesInWord,
  resolveMorpheme,
  sameGaps,
  setsOnly,
  sortByPrecedence,
} from './morphemeRows.js';
import { t, msg } from '@ui/lib/i18n.js';

// The word's pieces as said, each `{ row, text }`. A row is one of its
// morphemes: `{ token, form, gaps, made }`.
const piecesOf = (rows) =>
  layoutPieces(rows).map((p) => ({ row: rows[p.morpheme], piece: p.piece, text: p.text }));

const several = (pieces, row) => pieces.filter((p) => p.row === row).length > 1;

const newRow = (keys = {}) => ({ token: null, id: pendingId(), form: null, gaps: null, keys });

export const pieceMutations = {
  /**
   * The word morpheme `morphemeId` is in: `{ rows, pieces, row, at, word }`,
   * its morphemes in stored order, its pieces as said, the morpheme's row and
   * where its piece `piece` stands. Null when the id names nothing.
   */
  _wordPieces(morphemeId, piece = 0) {
    const resolved = resolveMorpheme(this, morphemeId);
    if (!resolved) return null;
    if (resolved.virtual) {
      const { word } = resolved;
      const row = { ...newRow(), form: formOf({ begin: word.begin, end: word.end }, this.body) };
      row.virtualId = virtualMorphemeId(word.id);
      return { rows: [row], pieces: piecesOf([row]), row, at: 0, word };
    }
    const { token } = resolved;
    const rows = sortByPrecedence(
      morphemesInWord(this.layerInfo.morphemeTokenLayer.tokens, token),
    ).map((m) => ({
      token: m,
      id: m.id,
      form: formOf(m, this.body),
      gaps: pieceGapsOf(m.metadata),
    }));
    const pieces = piecesOf(rows);
    const row = rows.find((r) => r.id === token.id);
    const at = pieces.findIndex((p) => p.row === row && p.piece === piece);
    return { rows, pieces, row, at, word: { begin: token.begin, end: token.end } };
  },

  /** Whether any morpheme of the word `morphemeId` is in is in several pieces. */
  _inPieces(morphemeId) {
    const word = this._wordPieces(morphemeId);
    return !!word && word.pieces.length > word.rows.length;
  },

  /**
   * Close the pieces a person typed: among `pieces`, the ones at `typed` that
   * begin with "_" join the open one before them. Answers the pieces after
   * it, `pieces` itself when nothing closes, or null when it is refused.
   */
  _closeTyped(pieces, typed) {
    const texts = pieces.map((p) => (several(pieces, p.row) ? '' : p.text));
    const groups = (joinTypedPieces(texts, typed) || []).filter((g) => g.at.length > 1);
    if (!groups.length) return pieces;
    const out = [...pieces];
    for (const { form, at } of groups) {
      const [first, ...later] = at;
      if (later.some((i) => equalsBefore(pieces[i].row.token?.metadata ?? pieces[i].row.keys))) {
        this.refuse(t('No “=” before a later piece of a morpheme'));
        return null;
      }
      const kept = later.find((i) => this.morphemeHoldsWork(pieces[i].row.id));
      if (kept !== undefined) {
        this.refuse(
          t('“{form}” has a link or values. Use “Continues at” to join it.', {
            form: pieces[kept].text.replaceAll(PIECE_SEPARATOR, ''),
          }),
        );
        return null;
      }
      const parts = form.split(PIECE_SEPARATOR);
      at.forEach((i, k) => {
        out[i] = { row: pieces[first].row, text: parts[k] };
      });
    }
    return out;
  },

  /**
   * What the word's pieces `pieces` store over `rows`, its morphemes before
   * the edit. `touched`: the rows a person edited, whose form carries their
   * stamp even as it was. A row in `rows` with no piece left is deleted.
   */
  _planPieces({ rows, word }, pieces, touched = []) {
    const stored = gapsOfDisplay(pieces.map((p) => p.row)).map(({ key: row, gaps }) => {
      const form = pieces
        .filter((p) => p.row === row)
        .map((p) => p.text)
        .join(PIECE_SEPARATOR);
      // Numbers past the form's last "_" were not read, and stay as they are.
      const unread =
        row.gaps && separatorsIn(row.form) < row.gaps.length && form === row.form
          ? row.gaps.slice(gaps.length)
          : [];
      return { row, form, gaps: [...gaps, ...unread] };
    });
    const kept = new Set(stored.map((s) => s.row));
    const gone = rows.filter((r) => r.token && !kept.has(r)).map((r) => r.id);
    const gapChange = ({ row, gaps }) =>
      sameGaps(row.gaps, gaps) ? {} : { [PIECE_GAPS_KEY]: gaps.length ? gaps : null };
    // The "=" rule (R47) over the word as the edit leaves it.
    const equals = this._equalsChanges(
      stored.map((s) =>
        s.row.token
          ? {
              ...s.row.token,
              metadata: mergeMetadata(s.row.token.metadata, { form: s.form, ...gapChange(s) }),
            }
          : { metadata: { ...s.row.keys, form: s.form, ...setsOnly(gapChange(s)) }, made: true },
      ),
    );
    const plan = { creates: [], patches: [], moves: [], gone };
    stored.forEach((s, i) => {
      const { row, form } = s;
      const rule = equals[i] || {};
      if (!row.token) {
        plan.creates.push({
          id: row.id,
          begin: word.begin,
          end: word.end,
          precedence: i + 1,
          metadata: created(this, { form, ...row.keys, ...setsOnly({ ...gapChange(s), ...rule }) }),
        });
        if (row.virtualId) recordMade(row.id, row.virtualId);
        return;
      }
      const change = {
        ...(form !== row.form || touched.includes(row) ? formStamped(this, row.token, form) : {}),
        ...gapChange(s),
        ...rule,
      };
      if (Object.keys(change).length) plan.patches.push([row.token, change]);
      if (row.token.precedence !== i + 1) plan.moves.push([row.token, i + 1]);
    });
    // No two morphemes of a word may stand at one place at any time: the ones
    // that move down go first, from the front, then the others from the back.
    const from = ([m]) => m.precedence ?? Infinity;
    const down = plan.moves.filter((m) => m[1] < from(m)).sort((a, b) => a[1] - b[1]);
    const up = plan.moves.filter((m) => m[1] > from(m)).sort((a, b) => b[1] - a[1]);
    plan.moves = [...down, ...up];
    return plan;
  },

  _showPieces(next, info, vocabs, { creates, patches, moves, gone }) {
    const layer = info.morphemeTokenLayer;
    if (!layer) return;
    if (gone.length) removeTokensLocally(next, info.primaryTextLayer?.text?.id, gone, vocabs);
    const byId = new Map((layer.tokens || []).map((m) => [m.id, m]));
    patches.forEach(([{ id }, change]) => {
      const m = byId.get(id);
      if (m) m.metadata = mergeMetadata(m.metadata, change);
    });
    moves.forEach(([{ id }, precedence]) => {
      const m = byId.get(id);
      if (m) m.precedence = precedence;
    });
    this._showMorphemes(info, creates);
  },

  // The plan's writes on batch `b`. Answers what reads the made ids back.
  _queuePieces(b, { creates, patches, moves, gone }) {
    const info = this.layerInfo;
    gone.forEach((id) => b.tokens.delete(settledId(id)));
    patches.forEach(([{ id }, change]) =>
      b.tokens.patchMetadata(settledId(id), metadataOps(change)),
    );
    moves.forEach(([{ id }, precedence]) =>
      b.tokens.update(settledId(id), undefined, undefined, precedence),
    );
    const at = creates.map((c) => {
      b.tokens.create(
        info.morphemeTokenLayer.id,
        info.primaryTextLayer.text.id,
        c.begin,
        c.end,
        c.precedence,
        c.metadata,
        undefined,
        { id: c.id },
      );
      return b.ref().$ref;
    });
    return (results, ids) => creates.forEach((c, i) => ids.set(c.id, createdId(results[at[i]])));
  },

  // Show and send one edit of a word's pieces, in one batch.
  _writePieces(label, word, pieces, touched = []) {
    if (!this._canWrite(label)) return false;
    const plan = this._planPieces(word, pieces, touched);
    this._applyRawPatch((next, info, vocabs) => this._showPieces(next, info, vocabs, plan));
    return this._queueWrite(label, async () => {
      const ids = new Map();
      let read;
      const results = await this._client.batched(async (b) => {
        read = this._queuePieces(b, plan);
      });
      read(results, ids);
      this._settle(ids);
    });
  },

  // splitMorphemeMulti over the word's pieces: the piece keeps segments[0]
  // and the others are new morphemes said right after it.
  _splitPieces(label, morphemeId, segments, joiners, piece) {
    const word = this._wordPieces(morphemeId, piece);
    if (!word || word.at < 0) return this.refuse(t('Morpheme not found'));
    const { row, at } = word;
    const [first, ...rest] = segments;
    const own = this._ownText(word, first);
    if (own === null) return false;
    const typed = [
      ...(own === word.pieces[at].text ? [] : [at]),
      ...rest.map((_, i) => at + 1 + i),
    ];
    const pieces = [...word.pieces];
    pieces.splice(
      at,
      1,
      { row, text: own },
      ...rest.map((text, i) => ({
        row: newRow((joiners[i] ?? '-') === '=' ? { [EQUALS_BEFORE_KEY]: true } : {}),
        text,
      })),
    );
    const closed = this._closeTyped(pieces, typed);
    return closed ? this._writePieces(label, word, closed, [row]) : false;
  },

  // `typed` as the text of the piece at `word.at`, or null when it is refused.
  // A "_" typed on the side of the morpheme's own gap ("_t" for the t of ge_t)
  // says what is there already. Any other would be one more piece.
  _ownText({ pieces, row, at }, typed) {
    if (!several(pieces, row)) return typed;
    let text = typed;
    if (text.startsWith(PIECE_SEPARATOR) && pieces.slice(0, at).some((p) => p.row === row)) {
      text = text.slice(1);
    }
    if (text.endsWith(PIECE_SEPARATOR) && pieces.slice(at + 1).some((p) => p.row === row)) {
      text = text.slice(0, -1);
    }
    if (!separatorsIn(text)) return text;
    this.refuse(t('A piece of “{form}” cannot hold “_”', { form: row.form }));
    return null;
  },

  // mergeMorphemes over the word's pieces: a morpheme's text joins the piece
  // said before it, and its later pieces, when it has any, go along.
  _mergePieces(label, morphemeId, typed, typedBefore = null) {
    const word = this._wordPieces(morphemeId);
    if (!word || word.at < 0) return this.refuse(t('Morpheme not found'));
    const { row, at, pieces } = word;
    if (at === 0) return false;
    const before = { ...pieces[at - 1], text: typedBefore ?? pieces[at - 1].text };
    if (several(pieces, row)) {
      const enclosed = pieces
        .slice(0, at)
        .some((p) => pieces.slice(at + 1).some((q) => q.row === p.row && q.row !== row));
      if (enclosed) {
        return this.refuse(
          t('“{form}” starts between the pieces of another morpheme and cannot be merged', {
            form: row.form,
          }),
        );
      }
    }
    const text = typed ?? pieces[at].text;
    // A zero morph has nothing to add, as in mergeMorphemes.
    const merged = isZeroMorph(before.text)
      ? text
      : isZeroMorph(text)
        ? before.text
        : before.text + text;
    const next = pieces
      .map((p, i) =>
        i === at - 1 ? { ...p, text: merged } : p.row === row ? { ...p, row: before.row } : p,
      )
      .filter((_, i) => i !== at);
    if (separatorsIn(merged) && several(next, before.row)) {
      return this.refuse(t('“{form}” holds a “_” and cannot be joined', { form: merged }));
    }
    return this._writePieces(label, word, next, [before.row]);
  },

  _deletePieces(label, morphemeId) {
    const word = this._wordPieces(morphemeId);
    if (!word) return this.refuse(t('Morpheme not found'));
    return this._writePieces(
      label,
      word,
      word.pieces.filter((p) => p.row !== word.row),
    );
  },

  _appendPieces(label, morphemeId, forms) {
    const word = this._wordPieces(morphemeId);
    return this._writePieces(label, word, [
      ...word.pieces,
      ...forms.map((text) => ({ row: newRow(), text: text ?? '' })),
    ]);
  },

  /**
   * Store the text of one piece, in the whole form. Answers `{ form }` for
   * the caller to write when only the form changes, or `{ result }` of the
   * write that closed a typed pair.
   */
  _pieceTyped(label, morphemeId, typed, piece) {
    const word = this._wordPieces(morphemeId, piece);
    if (!word) return { form: typed };
    if (word.at < 0) return { result: this.refuse(t('Morpheme not found')) };
    const { row, at } = word;
    const text = this._ownText(word, typed);
    if (text === null) return { result: false };
    const pieces = word.pieces.map((p, i) => (i === at ? { ...p, text } : p));
    const closed = text === word.pieces[at].text ? pieces : this._closeTyped(pieces, [at]);
    if (!closed) return { result: false };
    if (closed !== pieces)
      return { result: this._writePieces(label, word, closed, [closed[at].row]) };
    return {
      form: pieces
        .filter((p) => p.row === row)
        .map((p) => p.text)
        .join(PIECE_SEPARATOR),
    };
  },

  // The pieces with those of `others` (morpheme ids) made pieces of
  // `morphemeId`, `{ word, pieces }`, or null when it is refused.
  _joinedPieces(morphemeId, others) {
    const word = this._wordPieces(morphemeId);
    const rows = others.map((id) => word?.rows.find((r) => r.id === settledId(id)));
    if (!word || !rows.length || rows.some((r) => !r || r === word.row)) {
      this.refuse(t('Morpheme not found'));
      return null;
    }
    const literal = word.pieces.find(
      (p) => (p.row === word.row || rows.includes(p.row)) && separatorsIn(p.text),
    );
    if (literal) {
      this.refuse(t('“{form}” holds a “_” and cannot be joined', { form: literal.text }));
      return null;
    }
    const pieces = word.pieces.map((p) => (rows.includes(p.row) ? { ...p, row: word.row } : p));
    return { word, pieces };
  },

  /**
   * "Continues at": `otherId`, a later morpheme of the word, becomes a piece
   * of `morphemeId`, which keeps its link and values. The other is deleted
   * with its own.
   */
  async continueMorphemeAt(morphemeId, otherId) {
    const joined = this._joinedPieces(morphemeId, [otherId]);
    if (!joined) return false;
    return this._writePieces(msg('Failed to join the pieces'), joined.word, joined.pieces, [
      joined.word.row,
    ]);
  },

  /**
   * "Separate": one morpheme a piece. The first keeps the link and the
   * values, and the others have their form alone.
   */
  async separateMorpheme(morphemeId) {
    const word = this._wordPieces(morphemeId);
    if (!word || !several(word.pieces, word.row)) return this.refuse(t('Morpheme not found'));
    const pieces = word.pieces.map((p) =>
      p.row === word.row && p.piece > 0 ? { row: newRow(), text: p.text } : p,
    );
    return this._writePieces(msg('Failed to separate the pieces'), word, pieces, [word.row]);
  },
};

// What the grid asks before such an edit. Reads, so no writes of the mixin.
export const pieceReaders = {
  // Whether a morpheme holds what joining it away would lose: a link, or a
  // value nobody would call an unconfirmed machine's.
  morphemeHoldsWork(morphemeId) {
    const id = this._currentMorphemeId(morphemeId);
    if (!id) return false;
    const linked = Object.values(this._vocabularies || {}).some((v) =>
      (v.vocabLinks || []).some((l) => l.tokens?.includes(id)),
    );
    return (
      linked ||
      (this.layerInfo.spanLayers?.morpheme || []).some((layer) =>
        (layer.spans || []).some(
          (s) =>
            s.tokens?.includes(id) &&
            (s.value ?? '') !== '' &&
            provState(s.metadata) !== PROV_STATES.MACHINE,
        ),
      )
    );
  },

  /**
   * What "Continues at" offers for `morphemeId`: the word's morphemes that
   * start after it does, `[{ id, n, text }]`, `n` the place their first piece
   * has among the word's pieces, from 1.
   */
  morphemesAfter(morphemeId) {
    const word = this._wordPieces(morphemeId);
    if (!word) return [];
    return word.pieces.flatMap((p, i) =>
      i > word.at && p.piece === 0 && p.row !== word.row
        ? [{ id: p.row.id, n: i + 1, text: blankAsEmpty(p.row.form ?? '') }]
        : [],
    );
  },

  /** Whether `morphemeId` is in several pieces. */
  isInPieces(morphemeId) {
    const word = this._wordPieces(morphemeId);
    return !!word && several(word.pieces, word.row);
  },

  /**
   * The later morphemes of the word that picking an entry with the form
   * `entryForm` joins to `morphemeId`: the entry's form has several pieces,
   * this morpheme is the first, and later ones are the others in order, with
   * something between each two. Compared without letter case, as a suggestion
   * is matched. Empty when the pieces are not all there.
   */
  piecesPickedWith(morphemeId, entryForm) {
    const [head, ...tail] = String(entryForm ?? '').split(PIECE_SEPARATOR);
    if (!tail.length || !head || tail.some((x) => !x)) return [];
    const word = this._wordPieces(morphemeId);
    if (!word || several(word.pieces, word.row)) return [];
    const same = (p, text) =>
      !several(word.pieces, p.row) && sameButForCase(blankAsEmpty(p.text), text);
    if (!same(word.pieces[word.at], head)) return [];
    const found = [];
    let from = word.at + 2;
    for (const text of tail) {
      const i = word.pieces.findIndex((p, k) => k >= from && same(p, text));
      if (i < 0) return [];
      found.push(word.pieces[i].row.id);
      from = i + 2;
    }
    return found;
  },
};
