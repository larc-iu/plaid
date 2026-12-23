import { describe, expect, it } from 'vitest';
import { acceptedClaim } from './noteMarks.js';
import { checkOf, reviewOf } from './noteReview.js';

const search = (n, pattern) => ({ id: `s${n}`, handle: `q${n}`, pattern });
const claim = {
  claim: 'A.',
  argument: '',
  searches: [search(1, 'a'), search(2, 'b')],
  examples: [],
};
const checked = { ...claim, checked: checkOf(claim, 'ann') };
const [a, b] = checked.searches;
const changesAfter = (edit) => reviewOf({ ...checked, ...edit }).changes;

describe('the check of a claim', () => {
  it('keeps who, when, the text, and each search with no count', () => {
    expect(checked.checked).toEqual({
      by: 'ann',
      at: expect.any(String),
      snapshot: {
        claim: 'A.',
        searches: [
          { id: 's1', handle: 'q1', pattern: 'a' },
          { id: 's2', handle: 'q2', pattern: 'b' },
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

  it('goes stale by a search’s pattern or what it expects, and by one added or deleted', () => {
    expect(changesAfter({ searches: [{ ...a, pattern: 'c' }, b] })).toEqual([
      { kind: 'pattern', handle: 'q1' },
    ]);
    expect(changesAfter({ searches: [a, { ...b, expectNone: true }] })).toEqual([
      { kind: 'expectNone', handle: 'q2' },
    ]);
    const none = { ...claim, searches: [{ ...a, expectNone: true }, b] };
    const was = { ...none, checked: checkOf(none, 'ann') };
    expect(reviewOf(was).state).toBe('checked');
    expect(reviewOf({ ...was, searches: [a, b] }).changes).toEqual([
      { kind: 'expectNone', handle: 'q1' },
    ]);
    expect(changesAfter({ searches: [a, b, search(3, 'c')] })).toEqual([
      { kind: 'added', handle: 'q3' },
    ]);
    expect(changesAfter({ searches: [a] })).toEqual([{ kind: 'deleted', handle: 'q2' }]);
  });

  it('goes stale by an argument or example of the assistant, until it is accepted', () => {
    const mark = { prov: 'inferred', provSource: 'service:s' };
    const example = { doc: 'd', sentence: 's', ...mark };
    const added = { ...checked, argument: 'x', argumentProv: mark, examples: [example] };
    expect(reviewOf(added)).toEqual({
      state: 'changed',
      changes: [{ kind: 'argument' }, { kind: 'example' }],
    });
    expect(reviewOf(acceptedClaim(added)).state).toBe('checked');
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
