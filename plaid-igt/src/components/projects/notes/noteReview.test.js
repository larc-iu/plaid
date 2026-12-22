import { describe, expect, it } from 'vitest';
import { checkOf, reviewOf } from './noteReview.js';

const search = (n, pattern) => ({ id: `s${n}`, handle: `q${n}`, role: 'evidence', pattern });
const claim = {
  claim: 'A.',
  argument: '',
  searches: [search(1, 'a'), search(2, 'b')],
  examples: [],
};
const countFor = (pattern) => (pattern === 'a' ? { state: 'ok', total: 27 } : { state: 'loading' });
const checked = { ...claim, checked: checkOf(claim, countFor, 'ann') };
const [a, b] = checked.searches;
const changesAfter = (edit) => reviewOf({ ...checked, ...edit }).changes;

describe('the check of a claim', () => {
  it('keeps who, when, the text, and each search with its count where it is known', () => {
    expect(checked.checked).toEqual({
      by: 'ann',
      at: expect.any(String),
      snapshot: {
        claim: 'A.',
        searches: [
          { id: 's1', handle: 'q1', role: 'evidence', pattern: 'a', count: 27 },
          { id: 's2', handle: 'q2', role: 'evidence', pattern: 'b' },
        ],
      },
    });
    expect(Date.parse(checked.checked.at)).not.toBeNaN();
    expect(reviewOf(claim)).toEqual({ state: 'unchecked', changes: [] });
    expect(reviewOf(checked)).toEqual({ state: 'checked', changes: [] });
  });

  it('goes stale by an edit of the claim’s text, a space included, until it is undone', () => {
    expect(reviewOf({ ...checked, claim: 'B.' })).toEqual({
      state: 'changed',
      changes: [{ kind: 'claim' }],
    });
    expect(changesAfter({ claim: 'A. ' })).toEqual([{ kind: 'claim' }]);
    expect(reviewOf({ ...checked, claim: 'A.' }).state).toBe('checked');
  });

  it('goes stale by a search’s pattern or role, and by one added or deleted', () => {
    expect(changesAfter({ searches: [{ ...a, pattern: 'c' }, b] })).toEqual([
      { kind: 'pattern', handle: 'q1' },
    ]);
    expect(changesAfter({ searches: [a, { ...b, role: 'counter' }] })).toEqual([
      { kind: 'role', handle: 'q2' },
    ]);
    expect(changesAfter({ searches: [a, b, search(3, 'c')] })).toEqual([
      { kind: 'added', handle: 'q3' },
    ]);
    expect(changesAfter({ searches: [a] })).toEqual([{ kind: 'deleted', handle: 'q2' }]);
  });

  it('takes no notice of an argument, a label, an example or the order', () => {
    const edited = {
      ...checked,
      argument: 'x',
      searches: [b, { ...a, label: 'x' }],
      examples: [{ doc: 'd', sentence: 's' }],
    };
    expect(reviewOf(edited).state).toBe('checked');
  });
});
