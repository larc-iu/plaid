// Whether a claim is as it was when the person checked it: a snapshot of its
// text and its searches, compared with the present. Only an edit makes a
// difference, or what the assistant wrote since, which nobody has checked, until
// it is accepted or taken out. What the assistant removed since leaves nothing
// to accept, so the check keeps it (`removed`) until the next one.

import { machineMade } from './noteMarks.js';

/** The `checked` value of a claim checked now. */
export const checkOf = (claim, by) => ({
  by,
  at: new Date().toISOString(),
  snapshot: {
    claim: claim.claim,
    searches: claim.searches.map(({ id, handle, expectNone, pattern }) => ({
      id,
      handle,
      ...(expectNone ? { expectNone } : {}),
      pattern,
    })),
  },
});

/** A claim the assistant removed a `part` of, 'argument' or 'example', which its
 * check then no longer stands for. */
export const removedSince = (claim, part) =>
  claim.checked
    ? {
        ...claim,
        checked: {
          ...claim.checked,
          removed: [...new Set([...(claim.checked.removed ?? []), part])],
        },
      }
    : claim;

/**
 * What was edited since the check of a claim, in the order of its searches:
 * [{ kind, handle }], the kinds 'claim', 'added', 'deleted', 'pattern',
 * 'expectNone' and 'machine' (another edit by the assistant, of the label), then 'argument'
 * and 'example' for a machine-made one and 'argumentRemoved' and
 * 'exampleRemoved' for one the assistant removed.
 */
const changesOf = (claim) => {
  const { snapshot } = claim.checked;
  const changes = [];
  if (claim.claim !== snapshot.claim || machineMade(claim)) changes.push({ kind: 'claim' });
  for (const search of claim.searches) {
    const { id, handle, pattern } = search;
    const was = snapshot.searches.find((s) => s.id === id);
    if (!was) {
      changes.push({ kind: 'added', handle });
      continue;
    }
    const expected = !!search.expectNone === !!was.expectNone;
    if (pattern !== was.pattern) changes.push({ kind: 'pattern', handle });
    if (!expected) changes.push({ kind: 'expectNone', handle });
    if (pattern === was.pattern && expected && machineMade(search)) {
      changes.push({ kind: 'machine', handle });
    }
  }
  for (const { id, handle } of snapshot.searches) {
    if (!claim.searches.some((s) => s.id === id)) changes.push({ kind: 'deleted', handle });
  }
  if (machineMade(claim.argumentProv)) changes.push({ kind: 'argument' });
  if (claim.examples.some(machineMade)) changes.push({ kind: 'example' });
  for (const part of claim.checked.removed ?? []) changes.push({ kind: `${part}Removed` });
  return changes;
};

/** Where a claim stands: { state, changes }, the states 'unchecked', 'checked'
 * and 'changed'. */
export const reviewOf = (claim) => {
  if (!claim.checked) return { state: 'unchecked', changes: [] };
  const changes = changesOf(claim);
  return { state: changes.length ? 'changed' : 'checked', changes };
};
