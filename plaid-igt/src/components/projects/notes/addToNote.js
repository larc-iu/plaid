// A search or a sentence of the Search tab put in a grammar note, under a claim
// of it that is there or a new one.

import { t } from '@ui/lib/i18n.js';
import { addClaim, addSearch, changeClaim, changeTitle, holds, pin } from './noteModel.js';

/** The address of a note, at one of its claims. */
export const notePath = (projectId, noteId, claimId) =>
  `/projects/${projectId}?tab=notes&note=${noteId}&claim=${claimId}`;

/**
 * The note with `what` in it, { search: { pattern, label } } or
 * { example: { doc, sentence, pattern } }, `pattern` the search that found the
 * sentence. `to` is { claimId }, with `newClaim`, its text, for a claim to be
 * made under that id, and `title` for a new note. Throws to change nothing.
 */
export const putInNote = (note, { title, claimId, newClaim }, { search, example }) => {
  let next = title === undefined ? note : changeTitle(note, title);
  if (newClaim !== undefined) {
    next = changeClaim(addClaim(next, null, claimId), claimId, { claim: newClaim });
  }
  const claim = next.claims.find((c) => c.id === claimId);
  if (!claim) throw new Error(t('The claim no longer exists.'));
  // As the note's own form keeps a pattern.
  if (search) return addSearch(next, claimId, { ...search, pattern: search.pattern.trim() });
  const { doc, sentence, pattern } = example;
  if (holds(claim, sentence)) throw new Error(t('The sentence is pinned already.'));
  // In the colours of its search, where the claim has that one.
  const from = claim.searches.find((s) => s.pattern === pattern.trim());
  return pin(next, claimId, { doc, sentence, search: from?.id });
};
