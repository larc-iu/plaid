import { describe, expect, it, vi } from 'vitest';
import { NoteBook } from '../notes/noteBook.js';
import { addClaim, changeClaim, changeSearch, newNote } from '../notes/noteModel.js';
import { acceptedClaim, machineMade } from '../notes/noteMarks.js';
import { IGT_ASSISTANT } from './adapter.js';
import { isNotePlan, markOf, withPlan } from './notePlan.js';

const SERVICE = 'igt:assist:m';
const MARK = markOf(SERVICE);
const pair = (q, c) => [
  { id: 's-e', handle: q, role: 'evidence', pattern: 'w[a]', counter: 's-c', found: { hits: 3 } },
  { id: 's-c', handle: c, role: 'counter', pattern: 'w[b]', found: { hits: 1 } },
];
const claimOp = (searches) => ({
  kind: 'note_claim',
  id: 'op1',
  claim: 'c-new',
  text: 'New claim.',
  searches,
});

describe('additions of the assistant to a note', () => {
  it('adds a claim with its pair, each part marked as machine-made', () => {
    const next = withPlan(newNote(), [claimOp(pair('q1', 'q2'))], MARK);
    const [claim] = next.claims;
    expect(claim).toMatchObject({
      claim: 'New claim.',
      prov: 'inferred',
      provSource: `service:${SERVICE}`,
    });
    expect(claim.searches.map((s) => [s.handle, s.role, machineMade(s)])).toEqual([
      ['q1', 'evidence', true],
      ['q2', 'counter', true],
    ]);
    expect(claim.searches[0]).not.toHaveProperty('counter');
    expect(claim.searches[0]).not.toHaveProperty('found');
    expect(next.nextHandle).toBe(3);
  });

  it('refuses an evidence search without its counterexample', () => {
    const [evidence] = pair('q1', 'q2');
    expect(() => withPlan(newNote(), [claimOp([evidence])], MARK)).toThrow(
      'no counterexample search',
    );
  });

  it('adds nothing twice', () => {
    const once = withPlan(newNote(), [claimOp()], MARK);
    expect(withPlan(once, [claimOp()], MARK)).toBe(once);
  });

  it('names a search by the handle it got, in the argument too', () => {
    const note = { ...newNote(), nextHandle: 5 };
    const argument = {
      kind: 'note_argument',
      id: 'op2',
      claim: 'c-new',
      argument: '{q1} of {q4}',
      was: '',
    };
    const next = withPlan(note, [claimOp(pair('q1', 'q2')), argument], MARK);
    expect(next.claims[0].argument).toBe('{q5} of {q4}');
    expect(machineMade(next.claims[0].argumentProv)).toBe(true);
  });

  it('names it so too where the argument comes before the searches in the plan', () => {
    const note = { ...addClaim(newNote()), nextHandle: 5 };
    const claim = note.claims[0].id;
    const argument = { kind: 'note_argument', id: 'op1', claim, argument: '{q4}', was: '' };
    const searches = { kind: 'note_search', id: 'op2', claim, searches: pair('q4', 'q5') };
    expect(withPlan(note, [argument, searches], MARK).claims[0].argument).toBe('{q5}');
  });

  it('refuses an argument edited since, and a claim that is gone', () => {
    const note = addClaim(newNote());
    const { id } = note.claims[0];
    const op = { kind: 'note_argument', id: 'op2', claim: id, argument: 'New', was: '' };
    const edited = changeClaim(note, id, { argument: 'Mine' });
    expect(() => withPlan(edited, [op], MARK)).toThrow('edited since');
    expect(() => withPlan(newNote(), [op], MARK)).toThrow('no longer exists');
  });

  it('loses the mark on the part a person edits, and all of them once checked', () => {
    const note = withPlan(newNote(), [claimOp(pair('q1', 'q2'))], MARK);
    const { id } = note.claims[0];
    const typed = changeClaim(note, id, { claim: 'Mine.' }).claims[0];
    expect(typed).not.toHaveProperty('prov');
    expect(machineMade(typed.searches[0])).toBe(true);

    const [e] = note.claims[0].searches;
    const save = (pattern) =>
      changeSearch(note, id, e.id, { role: e.role, pattern }).claims[0].searches[0];
    expect(machineMade(save(e.pattern))).toBe(true);
    expect(save('w[z]')).not.toHaveProperty('prov');

    const checked = acceptedClaim(note.claims[0]);
    expect([checked, ...checked.searches].some(machineMade)).toBe(false);
    expect(checked.prov).toBe('inferred');
  });

  it('is written by the page, and goes under its note on the card', () => {
    const plan = { ops: [claimOp()] };
    expect(isNotePlan(plan)).toBe(true);
    expect(IGT_ASSISTANT.writesFirst(plan)).toBe(true);
    const where = { kind: 'note', noteId: 'n1', title: 'Prefixes' };
    expect(IGT_ASSISTANT.groupOf('p1', where)).toEqual({
      key: 'note:n1',
      title: 'Grammar note: Prefixes',
      href: '#/projects/p1?tab=notes&note=n1',
    });
  });
});

describe('writing a note now', () => {
  const bookOf = (save) => {
    const note = { ...newNote(), id: 'n1', title: 'T' };
    return new NoteBook({ list: async () => [{ note, version: 1 }], save });
  };

  it('stores the note, on the version read just before', async () => {
    const save = vi.fn(async () => 2);
    const book = bookOf(save);
    await book.writeNow('n1', (n) => withPlan(n, [claimOp()], MARK));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][1]).toBe(1);
    expect(book.note('n1').claims).toHaveLength(1);
  });

  it('keeps what is typed while it is stored, and leaves nothing when it is not', async () => {
    let settle;
    const save = vi.fn(() => new Promise((resolve, reject) => (settle = { resolve, reject })));
    const book = bookOf(save);
    const typed = (title) => book.change('n1', (n) => ({ ...n, title }));
    const write = () => {
      const done = book.writeNow('n1', (n) => withPlan(n, [claimOp()], MARK));
      done.catch(() => {});
      return done;
    };

    let done = write();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    typed('T, typed');
    settle.reject(Object.assign(new Error('large'), { status: 413 }));
    await expect(done).rejects.toThrow('too large');
    expect(book.note('n1')).toMatchObject({ title: 'T, typed', claims: [] });
    expect(book.problemOf('n1')).toBeNull();

    // Again: the typed title goes first, then the plan, more typed meanwhile.
    done = write();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    settle.resolve(2);
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(3));
    typed('T, typed twice');
    settle.resolve(3);
    await done;
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(4));
    const [last, version] = save.mock.calls[3];
    expect([last.title, last.claims.length, last.applied, version]).toEqual([
      'T, typed twice',
      1,
      ['op1'],
      3,
    ]);
    settle.resolve(4);
  });

  it('leaves the note as it was and says why when it was not stored', async () => {
    const book = bookOf(async () => {
      throw Object.assign(new Error('refused'), { status: 409 });
    });
    await expect(book.writeNow('n1', (n) => withPlan(n, [claimOp()], MARK))).rejects.toThrow(
      'changed or deleted in another tab',
    );
    expect(book.note('n1').claims).toHaveLength(0);
    expect(book.holdsUnsaved).toBe(false);
    await expect(book.writeNow('gone', (n) => n)).rejects.toThrow('The note no longer exists.');
  });
});
