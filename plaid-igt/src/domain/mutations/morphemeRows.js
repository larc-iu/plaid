// What the morpheme mutations read a word's stored morphemes with, and the
// stamps they write (morphemes.js, morphemePieces.js).

import { cpSlice, sameStoredValue, FORM_PROBS_KEY } from '@larc-iu/plaid-client';
import { PIECE_GAPS_KEY, gapsOfDisplay, layoutPieces, pieceGapsOf } from '@ui/domain/pieces.js';
import { settledId } from '@ui/domain/pendingIds.js';
import { isVirtualMorphemeId, virtualMorphemeWordId } from '../virtualMorpheme.js';

// A person's edit of a morpheme's form carries the writer's value edit stamp
// (provenance write-contract rule 3): a verifier's new form makes a
// machine-made or contributed morpheme theirs, every provenance key gone,
// and a form left as it was confirms it. A contributor's marks it
// contributed, and their new form takes the producer's probability for it
// when it weighed one (provDetail.formProbs), and none when it did not (the
// writer's valueEditStamp). Merged into the same metadata patch; null-safe
// for a verifier's own morphemes. A new morpheme a person makes carries the
// create stamp likewise.
export const formStamped = (doc, morpheme, form) => ({
  form,
  ...(doc.valueEditStamp(morpheme?.metadata, {
    changes: !sameStoredValue(morpheme?.metadata?.form ?? null, form),
    value: form,
    probsKey: FORM_PROBS_KEY,
  }) || {}),
});
export const created = (doc, meta) => {
  const stamp = doc.createStamp;
  if (!stamp) return meta;
  return { ...(meta || {}), ...stamp };
};

export const morphemesInWord = (morphemeTokens, word) =>
  (morphemeTokens || []).filter((m) => m.begin === word.begin && m.end === word.end);

// Resolve a morpheme id to what it names, for the "couldn't resolve this id"
// guard every morpheme mutation opens with. A real id names a token. A virtual
// one (`derive`'s morpheme for an unanalyzed word) has no token yet, so it
// names the WORD, whose morpheme the mutation makes along with its edit; one
// an earlier edit has made already names that token. Null when neither
// resolves, or when the project has no morpheme layer to write into.
export const resolveMorpheme = (doc, morphemeId) => {
  const info = doc.layerInfo;
  if (!info.morphemeTokenLayer?.id || !info.primaryTextLayer?.text?.id) return null;
  const id = doc._currentMorphemeId(morphemeId);
  if (id) {
    const token = (info.morphemeTokenLayer.tokens || []).find((m) => m.id === id);
    return token ? { virtual: false, token } : null;
  }
  if (!isVirtualMorphemeId(morphemeId)) return null;
  const wordId = settledId(virtualMorphemeWordId(morphemeId));
  const word = (info.primaryTokenLayer?.tokens || []).find((tok) => tok.id === wordId);
  return word ? { virtual: true, word } : null;
};

// The server's chain order: precedence, a morpheme storing none after the
// rest (R4-1-2), then id.
export const sortByPrecedence = (ms) =>
  [...ms].sort(
    (a, b) =>
      (a.precedence == null) - (b.precedence == null) ||
      (a.precedence ?? 0) - (b.precedence ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

// A change the "=" rule wants as a create body: its null values (a type taken
// away) have nothing to take away from on a new morpheme.
export const setsOnly = (change) =>
  Object.fromEntries(Object.entries(change || {}).filter(([, v]) => v != null));

export const formOf = (morpheme, body) => {
  const meta = morpheme?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return cpSlice(body, morpheme.begin, morpheme.end);
};

/** Whether two gap lists say the same, null and an empty one alike. */
export const sameGaps = (a, b) =>
  (a?.length ?? 0) === (b?.length ?? 0) && (a || []).every((n, i) => n === b[i]);

/**
 * What the gap lists of a word's morphemes (`{ id, form, metadata }` in stored
 * order) become once only the pieces `stays(id, piece)` names are left:
 * `{ id, change }` for each that differs, `change` a metadata change.
 */
export const gapChangesOf = (morphemes, stays) => {
  const said = layoutPieces(
    morphemes.map((m) => ({ form: m.form, gaps: pieceGapsOf(m.metadata) })),
  );
  const left = said.filter((p) => stays(morphemes[p.morpheme].id, p.piece));
  return gapsOfDisplay(left.map((p) => p.morpheme)).flatMap(({ key, gaps }) => {
    const { id, metadata } = morphemes[key];
    const was = pieceGapsOf(metadata) ?? [];
    // Numbers past the form's last "_" were not read, and stay as they are.
    const read = said.filter((p) => p.morpheme === key).length - 1;
    const now = [...gaps, ...was.slice(read)];
    if (sameGaps(was, now)) return [];
    return [{ id, change: { [PIECE_GAPS_KEY]: now.length ? now : null } }];
  });
};
