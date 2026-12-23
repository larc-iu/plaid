import { describe, expect, it } from 'vitest';
import {
  LOOSE,
  addClaim,
  addLink,
  addSearch,
  addText,
  bodyOf,
  changeClaim,
  changeText,
  changeSearch,
  dropEmptyText,
  hasUnexpectedHits,
  moveItem,
  moveExample,
  moveExampleBy,
  moveSearch,
  newNote,
  pin,
  placeItem,
  removeClaim,
  removeLink,
  removeSearch,
  searchesOf,
  unpin,
} from './noteModel.js';

const search = (pattern, label, expectNone) => ({ pattern, label, expectNone });
const oneClaim = () => {
  const note = addClaim(newNote());
  return { note, at: note.claims[0].id };
};
const claimOf = (note) => note.claims[0];

describe('a grammar note', () => {
  it('gives each search the next handle and never one again', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, at, search('w[]'));
    note = addSearch(note, LOOSE, search('m[]'));
    expect(searchesOf(note).map((s) => s.handle)).toEqual(['q1', 'q2']);
    note = removeSearch(note, LOOSE, note.loose.searches[0].id);
    note = addSearch(note, at, search('s[]'));
    expect(searchesOf(note).map((s) => s.handle)).toEqual(['q1', 'q3']);
  });

  it('puts a claim or a text at any place of the note, in one change', () => {
    let note = { ...newNote(), claims: [{ id: 'a' }, { id: 'b' }] };
    note = addText(note, null, 't');
    const ids = (n) => bodyOf(n).map(({ claim, block }) => (claim ?? block).id);
    expect(ids(note)).toEqual(['a', 'b', 't']);
    expect(ids(placeItem(note, 't', 0))).toEqual(['t', 'a', 'b']);
    expect(ids(placeItem(note, 't', 1))).toEqual(['a', 't', 'b']);
    expect(ids(placeItem(note, 'a', 2))).toEqual(['b', 'a', 't']);
    expect(ids(placeItem(note, 'a', 3))).toEqual(['b', 't', 'a']);
    // Let go where it was.
    expect(placeItem(note, 'b', 1)).toBe(note);
    expect(placeItem(note, 'b', 2)).toBe(note);
  });

  it('is the same note where an edit changes nothing', () => {
    let { note, at } = oneClaim();
    note = addText(note, null, 't1');
    expect(changeClaim(note, at, { claim: '' })).toBe(note);
    expect(changeClaim(note, at, { argument: '' })).toBe(note);
    expect(changeText(note, 't1', '')).toBe(note);
    const machine = { ...note, texts: [{ ...note.texts[0], prov: 'machine' }] };
    expect(changeText(machine, 't1', '')).toBe(machine);
  });

  it('leaves out an empty label and an unticked box', () => {
    const note = addSearch(newNote(), LOOSE, search('w[]', '', false));
    expect(Object.keys(note.loose.searches[0]).sort()).toEqual(['handle', 'id', 'pattern']);
  });

  it('says which search finds something where none is expected', () => {
    const ok = (total) => ({ state: 'ok', total });
    const none = { expectNone: true };
    expect(hasUnexpectedHits(none, ok(3))).toBe(true);
    expect(hasUnexpectedHits(none, ok(0))).toBe(false);
    expect(hasUnexpectedHits({}, ok(3))).toBe(false);
    for (const state of ['loading', 'error'])
      expect(hasUnexpectedHits(none, { state })).toBe(false);
  });

  it('keeps the handle when a search is edited, and drops a label emptied', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, at, search('w[]', 'all', true));
    note = changeSearch(note, at, claimOf(note).searches[0].id, search('m[]', ''));
    const { id: _id, ...edited } = claimOf(note).searches[0];
    expect(edited).toEqual({ handle: 'q1', pattern: 'm[]' });
  });

  it('moves a loose search into a claim with its pinned examples', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, LOOSE, search('w[]', '', true));
    const { id } = note.loose.searches[0];
    note = pin(note, LOOSE, { doc: 'd', sentence: 's1', search: id });
    note = moveSearch(note, id, at);
    expect(note.loose).toEqual({ searches: [], examples: [] });
    expect(claimOf(note).searches).toMatchObject([{ handle: 'q1', expectNone: true }]);
    expect(claimOf(note).examples).toEqual([{ doc: 'd', sentence: 's1', search: id }]);
  });

  it('moves a loose example into a claim by itself', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, LOOSE, search('w[]'));
    note = pin(note, LOOSE, { doc: 'd', sentence: 's1', search: note.loose.searches[0].id });
    note = moveExample(note, 's1', at);
    expect(note.loose.searches).toHaveLength(1);
    expect(claimOf(note).examples).toEqual([{ doc: 'd', sentence: 's1' }]);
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

  it('keeps an example when its search is deleted', () => {
    let { note, at } = oneClaim();
    note = addSearch(note, at, search('w[]'));
    const { id } = claimOf(note).searches[0];
    note = pin(note, at, { doc: 'd', sentence: 'a', search: id });
    note = removeSearch(note, at, id);
    expect(claimOf(note).examples).toEqual([{ doc: 'd', sentence: 'a' }]);
  });

  it('reorders claims and stops at the ends', () => {
    let note = addClaim(addClaim(newNote()));
    const [a, b] = note.claims.map((c) => c.id);
    note = moveItem(note, b, -1);
    expect(note.claims.map((c) => c.id)).toEqual([b, a]);
    expect(moveItem(note, a, 1).claims.map((c) => c.id)).toEqual([b, a]);
  });

  it('holds text blocks before, between and after the claims, and moves them among them', () => {
    let note = addClaim(addClaim(newNote()));
    const [a, b] = note.claims.map((c) => c.id);
    const names = { [a]: 'a', [b]: 'b' };
    const add = (name, above) => {
      note = addText(note, above);
      const { id } = note.texts.find((x) => !(x.id in names));
      names[id] = name;
      return id;
    };
    const order = () => bodyOf(note).map(({ claim, block }) => names[(claim ?? block).id]);
    add('end', null);
    const mid = add('mid', b);
    add('top', a);
    expect(order().join(' ')).toBe('top a mid b end');
    note = moveItem(note, mid, -1);
    expect(order().join(' ')).toBe('top mid a b end');
    note = moveItem(note, b, 1);
    expect(order().join(' ')).toBe('top mid a end b');
    // A claim that goes leaves the text after it in its place.
    note = removeClaim(note, a);
    expect(order().join(' ')).toBe('top mid end b');
    note = addClaim(note);
    expect(bodyOf(note).at(-1).claim).toBeDefined();
  });

  it('shows a text block whose claim is gone at the end', () => {
    const note = addClaim(addText(newNote(), null, 't1'), null, 'c1');
    const lost = { ...note, texts: [...note.texts, { id: 't2', text: 'x', after: 'c0' }] };
    expect(bodyOf(lost).map(({ claim, block }) => (claim ?? block).id)).toEqual(['t1', 'c1', 't2']);
  });

  it('links a target once, and gives no handle again', () => {
    const { links: _, nextLink: __, ...stored } = newNote();
    const word = { doc: 'd', sentence: 's', token: 'w', was: {} };
    const first = addLink(stored, word);
    expect(first.handle).toBe('r1');
    expect(addLink(first.note, { ...word, was: { text: 'x' } })).toEqual(first);
    const second = addLink(first.note, { doc: 'd', sentence: 's', was: {} });
    expect(second.handle).toBe('r2');
    expect(addLink(removeLink(second.note, 'r2'), { ...word, token: 'm' }).handle).toBe('r3');
  });

  it('gives a new link no handle a text names already', () => {
    const word = { doc: 'd', sentence: 's', token: 'w', was: {} };
    const claimed = addClaim(newNote());
    const typed = changeClaim(claimed, claimed.claims[0].id, { argument: 'As in { R1 }.' });
    expect(addLink(typed, word).handle).toBe('r2');
    const note = addText(newNote());
    expect(addLink(changeText(note, note.texts[0].id, '{r1} {r2}'), word).handle).toBe('r3');
  });

  it('puts a claim above another piece, and deletes a text block left empty', () => {
    const one = addClaim(newNote(), null, 'one');
    const two = addClaim(addText(one, 'one', 'text'), 'text', 'two');
    expect(bodyOf(two).map(({ claim, block }) => (claim ?? block).id)).toEqual([
      'two',
      'text',
      'one',
    ]);
    expect(dropEmptyText(changeText(two, 'text', 'x'), 'text').texts).toHaveLength(1);
    expect(dropEmptyText(changeText(two, 'text', ' \n'), 'text').texts).toEqual([]);
    expect(dropEmptyText(two, 'one')).toBe(two);
    expect(dropEmptyText(two, undefined)).toBe(two);
  });

  it('opens a note stored without text blocks, and makes one the person edits theirs', () => {
    const { texts: _, ...stored } = addClaim(newNote());
    expect(bodyOf(stored)).toHaveLength(1);
    const note = addText(stored);
    const [block] = note.texts;
    const made = { ...note, texts: [{ ...block, text: 'x', prov: 'inferred' }] };
    expect(changeText(made, block.id, 'x').texts[0].prov).toBe('inferred');
    expect(changeText(made, block.id, 'y').texts[0]).toEqual({ ...block, text: 'y' });
  });
});
