// Whether a claim is as it was when the person checked it: a snapshot of its
// text and its searches, compared with the present. Nothing decides whether a
// difference matters.

import { SearchPatternError } from '@/search/index.js';

// What a count is now: its number, null for a pattern that cannot be read, or
// undefined while it is not known, on its way or failed for another reason.
const numberOf = (count) => {
  if (count.state === 'ok') return count.total;
  return count.error instanceof SearchPatternError ? null : undefined;
};

/** The `checked` value of a claim checked now, or null while a count is not
 * known. */
export const checkOf = (claim, countFor, by) => {
  const searches = claim.searches.map(({ id, handle, pattern }) => ({
    id,
    handle,
    pattern,
    count: numberOf(countFor(pattern)),
  }));
  if (searches.some((s) => s.count === undefined)) return null;
  return {
    by,
    at: new Date().toISOString(),
    snapshot: { claim: claim.claim, searches },
  };
};

/**
 * What differs from the check of a claim, in the order of its searches:
 * [{ kind, handle, was, now }], the kinds 'claim', 'added', 'deleted',
 * 'pattern' and 'count'.
 */
const changesOf = (claim, countFor) => {
  const { snapshot } = claim.checked;
  const changes = [];
  if (claim.claim !== snapshot.claim) changes.push({ kind: 'claim' });
  for (const { id, handle, pattern } of claim.searches) {
    const was = snapshot.searches.find((s) => s.id === id);
    if (!was) {
      changes.push({ kind: 'added', handle });
      continue;
    }
    if (pattern !== was.pattern) changes.push({ kind: 'pattern', handle });
    const now = numberOf(countFor(pattern));
    if (now !== undefined && now !== was.count) {
      changes.push({ kind: 'count', handle, was: was.count, now });
    }
  }
  for (const { id, handle } of snapshot.searches) {
    if (!claim.searches.some((s) => s.id === id)) changes.push({ kind: 'deleted', handle });
  }
  return changes;
};

/**
 * Where a claim stands: { state, changes }, the states 'unchecked', 'checked',
 * 'changed', and for one that shows no change yet while a count of it is not
 * known, 'counting' or 'failed'.
 */
export const reviewOf = (claim, countFor) => {
  if (!claim.checked) return { state: 'unchecked', changes: [] };
  const changes = changesOf(claim, countFor);
  if (changes.length) return { state: 'changed', changes };
  const unknown = claim.searches
    .map((s) => countFor(s.pattern))
    .filter((c) => numberOf(c) === undefined);
  if (unknown.some((c) => c.state === 'loading')) return { state: 'counting', changes };
  return { state: unknown.length ? 'failed' : 'checked', changes };
};
