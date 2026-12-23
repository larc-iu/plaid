import { describe, expect, it } from 'vitest';
import { putInNote } from './addToNote.js';
import { newNote } from './noteModel.js';

const search = { pattern: 'w[]', label: 'All words' };
const example = { doc: 'd', sentence: 's', pattern: 'w[]' };

describe('putInNote', () => {
  it('makes a note and a claim for a search, and pins a hit of it there', () => {
    const made = putInNote(
      newNote(),
      { title: 'Words', claimId: 'c', newClaim: 'There are words.' },
      { search },
    );
    expect(made.title).toBe('Words');
    expect(made.claims).toHaveLength(1);
    expect(made.claims[0]).toMatchObject({
      id: 'c',
      claim: 'There are words.',
      searches: [{ handle: 'q1', ...search }],
    });
    const pinned = putInNote(made, { claimId: 'c' }, { example });
    expect(pinned.claims[0].examples).toEqual([
      { doc: 'd', sentence: 's', search: made.claims[0].searches[0].id },
    ]);
    expect(() => putInNote(pinned, { claimId: 'c' }, { example })).toThrow(/pinned already/);
    // A hit of another search names none.
    const other = putInNote(made, { claimId: 'c' }, { example: { ...example, pattern: 'm[]' } });
    expect(other.claims[0].examples[0].search).toBeUndefined();
  });

  it('puts nothing under a claim deleted meanwhile', () => {
    expect(() => putInNote(newNote(), { claimId: 'gone' }, { search })).toThrow(/no longer exists/);
  });
});
