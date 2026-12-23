// Whether a claim is as it was when the person checked it: a snapshot of its
// text and its searches, compared with the present. Only an edit makes a
// difference, or an argument or example the assistant added since, which nobody
// has checked, until it is accepted or taken out.

import { machineMade } from './noteMarks.js';

/** The `checked` value of a claim checked now. */
export const checkOf = (claim, by) => ({
  by,
  at: new Date().toISOString(),
  snapshot: {
    claim: claim.claim,
    searches: claim.searches.map(({ id, handle, role, pattern }) => ({
      id,
      handle,
      role,
      pattern,
    })),
  },
});

/**
 * What was edited since the check of a claim, in the order of its searches:
 * [{ kind, handle }], the kinds 'claim', 'added', 'deleted', 'pattern' and
 * 'role', then 'argument' and 'example' for a machine-made one.
 */
const changesOf = (claim) => {
  const { snapshot } = claim.checked;
  const changes = [];
  if (claim.claim !== snapshot.claim) changes.push({ kind: 'claim' });
  for (const { id, handle, role, pattern } of claim.searches) {
    const was = snapshot.searches.find((s) => s.id === id);
    if (!was) {
      changes.push({ kind: 'added', handle });
      continue;
    }
    if (pattern !== was.pattern) changes.push({ kind: 'pattern', handle });
    if (role !== was.role) changes.push({ kind: 'role', handle });
  }
  for (const { id, handle } of snapshot.searches) {
    if (!claim.searches.some((s) => s.id === id)) changes.push({ kind: 'deleted', handle });
  }
  if (machineMade(claim.argumentProv)) changes.push({ kind: 'argument' });
  if (claim.examples.some(machineMade)) changes.push({ kind: 'example' });
  return changes;
};

/** Where a claim stands: { state, changes }, the states 'unchecked', 'checked'
 * and 'changed'. */
export const reviewOf = (claim) => {
  if (!claim.checked) return { state: 'unchecked', changes: [] };
  const changes = changesOf(claim);
  return { state: changes.length ? 'changed' : 'checked', changes };
};
