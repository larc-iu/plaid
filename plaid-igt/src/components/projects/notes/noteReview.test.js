import { describe, expect, it } from 'vitest';
import { SearchPatternError } from '@/search/index.js';
import { checkOf, reviewOf } from './noteReview.js';

const ok = (total) => ({ state: 'ok', total });
const search = (n, pattern) => ({ id: `s${n}`, handle: `q${n}`, role: 'evidence', pattern });
const claim = {
  claim: 'A.',
  argument: '',
  searches: [search(1, 'a'), search(2, 'b')],
  examples: [],
};
const over = (counts) => (pattern) => counts[pattern] ?? { state: 'loading' };
const then = over({ a: ok(27), b: ok(0), c: ok(27) });
const checked = { ...claim, checked: checkOf(claim, then, 'ann') };

describe('the check of a claim', () => {
  it('keeps who, when, the text and each pattern with its count', () => {
    expect(checked.checked).toMatchObject({
      by: 'ann',
      snapshot: {
        claim: 'A.',
        searches: [
          { id: 's1', handle: 'q1', pattern: 'a', count: 27 },
          { id: 's2', handle: 'q2', pattern: 'b', count: 0 },
        ],
      },
    });
    expect(Date.parse(checked.checked.at)).not.toBeNaN();
    expect(reviewOf(claim, then).state).toBe('unchecked');
    expect(reviewOf(checked, then)).toEqual({ state: 'checked', changes: [] });
  });

  it('is not made while a count is on its way', () => {
    expect(checkOf(claim, over({ a: ok(1) }), 'ann')).toBeNull();
  });

  it('shows a count that moved, and one a pattern no longer gives', () => {
    const broken = { state: 'error', error: new SearchPatternError('no field', {}) };
    expect(reviewOf(checked, over({ a: ok(31), b: broken }))).toEqual({
      state: 'changed',
      changes: [
        { kind: 'count', handle: 'q1', was: 27, now: 31 },
        { kind: 'count', handle: 'q2', was: 0, now: null },
      ],
    });
  });

  it('shows an edited claim, an edited pattern, and a search added or deleted', () => {
    const edited = { ...checked, claim: 'B.', searches: [search(1, 'c'), search(3, 'a')] };
    expect(reviewOf(edited, then).changes).toEqual([
      { kind: 'claim' },
      { kind: 'pattern', handle: 'q1' },
      { kind: 'added', handle: 'q3' },
      { kind: 'deleted', handle: 'q2' },
    ]);
  });

  it('takes no notice of an argument, a role, a label, an example or the order', () => {
    const [a, b] = checked.searches;
    const edited = {
      ...checked,
      argument: 'x',
      searches: [
        { ...b, role: 'counter' },
        { ...a, label: 'x' },
      ],
      examples: [{ doc: 'd', sentence: 's' }],
    };
    expect(reviewOf(edited, then).state).toBe('checked');
  });

  it('says neither while a count is not known', () => {
    expect(reviewOf(checked, over({ a: ok(27) })).state).toBe('counting');
    const failed = over({ a: ok(27), b: { state: 'error', error: new Error('timeout') } });
    expect(reviewOf(checked, failed).state).toBe('failed');
  });
});
