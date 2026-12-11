// What a token carries through a SPLIT or a MERGE.
//
// The server splits a row and leaves its metadata alone: the surviving half
// keeps everything, the new half gets only what its layer names under
// `config.plaid.preserveOnSplit` (IGT names the provenance keys), and a merge
// keeps whatever the survivor had. That is right for a generic layer, which has no business
// knowing that `prov` means something and `form` means something else. Deciding
// what those keys mean when a token is reshaped is this app's job, and this is
// where it is decided.
//
// TWO RULES.
//
// Provenance follows the material, by the rule the writer's policy states
// for words and sentences (`reshapeStamp`, plaid-client): word and sentence
// tokens a person makes, splits or merges carry no mark, so an unmarked one
// gets nothing, and one that already carries a mark gets the writer's edit
// stamp (a verifier's reshape confirms it, a contributor's marks it
// contributed). Both halves of a split get it, so one word never renders as
// two different kinds of thing, and the survivor of a merge gets it too.
// Where merged tokens disagree, the one that most needs review wins
// (`survivingProvenance`), because the whole point of the mark is that
// unreviewed machine work gets seen rather than absorbed into a neighbour.
// A segment is no word or sentence: its split and merge pass `editStamp`.
//
// Nothing else is touched. Orthographies, forms and every other key are the
// USER'S content: after a reshape one of them may describe text that no longer
// exists, but the person who reshaped the token knows that, and a stale value
// they can edit down beats a deleted one they must retype. We cannot write
// the new value for them, so we leave theirs alone. (This was briefly the other
// way round, clearing the orthography keys; the user's call, and the right one.)

import { PROVENANCE_KEYS, mergeMetadata, metadataOps, provenanceOf } from '@larc-iu/plaid-client';

// The rule's pieces live in plaid-client, so every app and the assistant
// apply the same one.
export { provenanceOf, survivingProvenance, survivorPatch } from '@larc-iu/plaid-client';

/**
 * The provenance a token BORN of a split (the right half) holds, the same
 * the left half ends with (survivorPatch), so one word never renders as two
 * kinds of thing and a contributor's split stamps both halves. It gets the
 * provenance and nothing else: an orthography or a `form` copied onto it
 * would describe text it does not cover. Null when it holds none.
 */
export const newHalfMetadata = (original, stamp) => {
  const provenance = provenanceOf(mergeMetadata(provenanceOf(original), stamp(original)));
  return Object.keys(provenance).length ? provenance : null;
};

/**
 * The ops that give the new half `metadata` (newHalfMetadata, and whatever
 * else the caller adds). The server has already copied the original's
 * provenance onto it (`config.plaid.preserveOnSplit`), so each provenance key
 * the original held that `metadata` lacks is deleted: a contributor's split
 * of a confirmed token must not leave the new half confirmed.
 */
export const newHalfOps = (original, metadata) => {
  const ops = metadataOps(metadata);
  for (const key of PROVENANCE_KEYS) {
    if (original?.[key] !== undefined && metadata?.[key] === undefined) {
      ops.push({ op: 'delete', path: [key] });
    }
  }
  return ops;
};
