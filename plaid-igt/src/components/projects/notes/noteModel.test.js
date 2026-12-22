import { describe, expect, it } from 'vitest';
import {
  LOOSE,
  addClaim,
  addSearch,
  changeSearch,
  exampleRole,
  moveClaim,
  moveExample,
  moveExampleBy,
  moveSearch,
  newNote,
  pin,
  removeSearch,
  searchesOf,
  unpin,
} from './noteModel.js';

const search = (role, pattern, label) => ({ role, pattern, label });
const oneClaim = () => {
  const note = addClaim(newNote());
  return { note, at: note.claims[0].id };
};
const claimOf = (note) => note.claims[0];

describe('a grammar note', () => {
  it('gives each search the next handle and never one again', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, at, search('evidence', 'w[]'));
    note = addSearch(note, LOOSE, search(null, 'm[]'));
    expect(searchesOf(note).map((s) => s.handle)).toEqual(['q1', 'q2']);
    note = removeSearch(note, LOOSE, note.loose.searches[0].id);
    note = addSearch(note, at, search('counter', 's[]'));
    expect(searchesOf(note).map((s) => s.handle)).toEqual(['q1', 'q3']);
  });

  it('gives a loose search no role and leaves out an empty label', () => {
    const note = addSearch(newNote(), LOOSE, search('evidence', 'w[]', ''));
    expect(Object.keys(note.loose.searches[0]).sort()).toEqual(['handle', 'id', 'pattern']);
  });

  it('keeps the handle when a search is edited, and drops a label emptied', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, at, search('evidence', 'w[]', 'all'));
    note = changeSearch(note, at, claimOf(note).searches[0].id, search('counter', 'm[]', ''));
    expect(claimOf(note).searches[0]).toMatchObject({
      handle: 'q1',
      role: 'counter',
      pattern: 'm[]',
    });
    expect(claimOf(note).searches[0]).not.toHaveProperty('label');
  });

  it('moves a loose search into a claim with its pinned examples', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, LOOSE, search(null, 'w[]'));
    const { id } = note.loose.searches[0];
    note = pin(note, LOOSE, { doc: 'd', sentence: 's1', search: id });
    note = moveSearch(note, id, at, 'counter');
    expect(note.loose).toEqual({ searches: [], examples: [] });
    expect(claimOf(note).searches).toMatchObject([{ handle: 'q1', role: 'counter' }]);
    expect(exampleRole(claimOf(note), claimOf(note).examples[0])).toBe('counter');
  });

  it('moves a loose example into a claim by itself, with a role of its own', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, LOOSE, search(null, 'w[]'));
    note = pin(note, LOOSE, { doc: 'd', sentence: 's1', search: note.loose.searches[0].id });
    note = moveExample(note, 's1', at, 'unannotated');
    expect(note.loose.searches).toHaveLength(1);
    expect(claimOf(note).examples).toEqual([{ doc: 'd', sentence: 's1', role: 'unannotated' }]);
  });

  it('pins a sentence once in a claim, reorders and unpins', () => {
    let { note, at } = oneClaim();
    for (const sentence of ['a', 'b', 'a']) note = pin(note, at, { doc: 'd', sentence });
    const order = () => claimOf(note).examples.map((e) => e.sentence);
    expect(order()).toEqual(['a', 'b']);
    note = moveExampleBy(note, at, 'b', -1);
    expect(order()).toEqual(['b', 'a']);
    note = moveExampleBy(note, at, 'b', -1);
    expect(order()).toEqual(['b', 'a']);
    note = unpin(note, at, 'b');
    expect(order()).toEqual(['a']);
  });

  it('keeps an example and its role when its search is deleted', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, at, search('counter', 'w[]'));
    const { id } = claimOf(note).searches[0];
    note = pin(note, at, { doc: 'd', sentence: 'a', search: id });
    note = removeSearch(note, at, id);
    expect(claimOf(note).examples).toEqual([{ doc: 'd', sentence: 'a', role: 'counter' }]);
  });

  it('reorders claims and stops at the ends', () => {
    let note = addClaim(addClaim(newNote()));
    const [a, b] = note.claims.map((c) => c.id);
    note = moveClaim(note, b, -1);
    expect(note.claims.map((c) => c.id)).toEqual([b, a]);
    expect(moveClaim(note, a, 1).claims.map((c) => c.id)).toEqual([b, a]);
  });
});
