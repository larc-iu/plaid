import { describe, expect, it, vi } from 'vitest';
import { NoteBook } from '../notes/noteBook.js';
import {
  acceptTitle,
  addClaim,
  changeClaim,
  changeSearch,
  bodyOf,
  changeText,
  changeTitle,
  newNote,
} from '../notes/noteModel.js';
import { acceptedClaim, machineMade } from '../notes/noteMarks.js';
import { checkOf, reviewOf } from '../notes/noteReview.js';
import { IGT_ASSISTANT } from './adapter.js';
import { isNotePlan, markOf, withPlan } from './notePlan.js';

const SERVICE = 'igt:assist:m';
const MARK = markOf(SERVICE);
const pair = (q, c) => [
  { id: 's-e', handle: q, label: 'L', pattern: 'w[a]', found: { hits: 3 } },
  { id: 's-c', handle: c, expectNone: true, pattern: 'w[b]', found: { hits: 1 } },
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
    expect(claim.searches.map((s) => [s.handle, machineMade(s)])).toEqual([
      ['q1', true],
      ['q2', true],
    ]);
    const own = ({ handle, label, expectNone, pattern }) => ({
      handle,
      label,
      expectNone,
      pattern,
    });
    expect(claim.searches[0]).toEqual({
      id: 's-e',
      handle: 'q1',
      label: 'L',
      pattern: 'w[a]',
      ...MARK,
    });
    expect(own(claim.searches[1])).toEqual({ handle: 'q2', expectNone: true, pattern: 'w[b]' });
    expect(next.nextHandle).toBe(3);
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
    // The reason alone, as a message: the assistant is told it in English, and
    // the card shows it in the reader's language.
    let error;
    try {
      withPlan(edited, [op], MARK);
    } catch (e) {
      error = e;
    }
    expect(error).toMatchObject({
      message: 'The argument was edited since this plan was made. Nothing was written.',
      outOfDate: { message: 'The argument was edited since this plan was made.', values: {} },
    });
  });

  it('puts text blocks in their place, and refuses one edited or gone', () => {
    const op = (kind, more) => ({ kind, id: `op-${kind}`, ...more });
    const top = op('note_text', { block: 't1', text: 'First.', after: null });
    const under = { ...top, id: 'u', block: 't2', text: '{q1} so far.', after: 'c-new' };
    const start = { ...newNote(), nextHandle: 5 };
    const note = withPlan(start, [top, claimOp(pair('q1', 'q2')), under], MARK);
    expect(bodyOf(note).map(({ claim, block }) => claim?.claim ?? block.text)).toEqual([
      'First.',
      'New claim.',
      '{q5} so far.',
    ]);
    expect(note.texts.every(machineMade)).toBe(true);
    const change = op('note_change_text', { block: 't1', text: 'Now.', was: 'First.' });
    const remove = op('note_remove', { part: 'text', block: 't1', was: 'First.' });
    expect(withPlan(note, [change], MARK).texts[0].text).toBe('Now.');
    expect(withPlan(note, [remove], MARK).texts.map((b) => b.id)).toEqual(['t2']);
    const mine = changeText(note, 't1', 'Mine.');
    for (const o of [change, remove]) {
      expect(() => withPlan(mine, [o], MARK)).toThrow('edited since');
      expect(() => withPlan(newNote(), [o], MARK)).toThrow('no longer exists');
    }
  });

  it('gives each link of a text the handle it gets in the note', () => {
    const was = { text: 'a', gloss: '', document: 'T', number: 1 };
    const to = (token, handle) => ({ handle, doc: 'd', sentence: 's', token, was });
    const start = { ...newNote(), nextLink: 4, links: [{ ...to('w1', 'r2') }] };
    const add = (id, text, links) => ({
      kind: 'note_text',
      id,
      block: id,
      text,
      after: null,
      links,
    });
    // The note took r3 for something else since, and links w1 already.
    const ops = [add('b1', '{r3} {r4} {r2}', [to('w1', 'r3'), to('w2', 'r4')]), add('b2', '{r4}')];
    const next = withPlan(start, ops, MARK);
    expect(next.texts.map((b) => b.text)).toEqual(['{r2} {r4} {r2}', '{r4}']);
    expect(next.links.map((l) => [l.handle, l.token])).toEqual([
      ['r2', 'w1'],
      ['r4', 'w2'],
    ]);
    expect(next.nextLink).toBe(5);
  });

  it('loses the mark on the part a person edits, and all of them once checked', () => {
    const note = withPlan(newNote(), [claimOp(pair('q1', 'q2'))], MARK);
    const { id } = note.claims[0];
    const typed = changeClaim(note, id, { claim: 'Mine.' }).claims[0];
    expect(typed).not.toHaveProperty('prov');
    expect(machineMade(typed.searches[0])).toBe(true);

    const [e] = note.claims[0].searches;
    const save = (pattern) =>
      changeSearch(note, id, e.id, { label: e.label, pattern }).claims[0].searches[0];
    expect(machineMade(save(e.pattern))).toBe(true);
    expect(save('w[z]')).not.toHaveProperty('prov');

    const checked = acceptedClaim(note.claims[0]);
    expect([checked, ...checked.searches].some(machineMade)).toBe(false);
    expect(checked.prov).toBe('inferred');
  });

  it('is written by the page, and goes under its note on the card', () => {
    expect(IGT_ASSISTANT.groupOf('p1', { kind: 'note', noteId: 'n2', created: true }).href).toBe(
      null,
    );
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

describe('changes of the assistant to a note', () => {
  const claim = {
    id: 'c1',
    claim: 'Old.',
    argument: 'See {q1}.',
    searches: [
      { id: 's1', handle: 'q1', label: 'L', pattern: 'w[a]' },
      { id: 's2', handle: 'q2', expectNone: true, pattern: 'w[b]' },
    ],
    examples: [
      { doc: 'd', sentence: 'x1', search: 's1' },
      { doc: 'd', sentence: 'x2' },
    ],
  };
  const kept = { ...claim, id: 'c2', claim: 'Another.' };
  const note = { ...newNote(), id: 'n1', title: 'T', nextHandle: 3, claims: [claim, kept] };
  const S1 = { label: 'L', expectNone: false, pattern: 'w[a]' };
  const S2 = { label: '', expectNone: true, pattern: 'w[b]' };
  const X1 = 'x1';
  const op = (kind, rest) => ({ kind, id: `${kind}-1`, claim: 'c1', ...rest });
  const title = { kind: 'note_change_title', id: 't', text: 'New', was: 'T' };
  const text = op('note_change_claim', { text: 'New.', was: 'Old.' });
  const pattern = op('note_change_search', {
    search: 's1',
    handle: 'q1',
    pattern: 'w[c]',
    searchLabel: 'L',
    expectNone: true,
    was: S1,
  });
  const sentence = op('note_change_example', {
    example: { doc: 'd', sentence: 'x3' },
    was: X1,
  });
  const argument = op('note_argument', { argument: 'New.', was: 'See {q1}.' });
  const remove = (part, rest) => op('note_remove', { part, ...rest });
  const whole = remove('claim', {
    // In another order of keys, as a record may bring them back.
    was: {
      examples: [X1, 'x2'],
      searches: [
        { ...S1, id: 's1' },
        { ...S2, id: 's2' },
      ],
      claim: 'Old.',
      argument: 'See {q1}.',
    },
  });
  const removals = {
    search: remove('search', { search: 's1', handle: 'q1', was: S1 }),
    example: remove('example', { was: X1 }),
    argument: remove('argument', { was: 'See {q1}.' }),
  };
  const first = (ops, from = note) => withPlan(from, ops, MARK).claims[0];

  it('makes a new note with its claims', () => {
    const create = { kind: 'note_create', id: 'op0', text: 'Prefixes' };
    const made = withPlan(newNote(), [create, claimOp(pair('q1', 'q2'))], MARK);
    expect(made).toMatchObject({ title: 'Prefixes', applied: ['op0', 'op1'], nextHandle: 3 });
    expect(machineMade(made.titleProv)).toBe(true);
    expect(machineMade(acceptTitle(made).titleProv)).toBe(false);
    expect(changeTitle(made, 'Mine')).not.toHaveProperty('titleProv');
  });

  it('changes a part in its place and marks that part alone', () => {
    const next = withPlan(note, [title, text, pattern, sentence, argument], MARK);
    expect([next.title, machineMade(next.titleProv)]).toEqual(['New', true]);
    const [c, other] = next.claims;
    expect(other).toBe(kept);
    expect(c.claim).toBe('New.');
    expect(c.searches[0]).toEqual({
      ...claim.searches[0],
      expectNone: true,
      pattern: 'w[c]',
      ...MARK,
    });
    expect(c.searches[1]).toBe(claim.searches[1]);
    expect(c.examples).toEqual([{ doc: 'd', sentence: 'x3', ...MARK }, claim.examples[1]]);
    expect([c.argument, c.argumentProv]).toEqual(['New.', MARK]);
    // The mark goes again over one a person had accepted, whole.
    const accepted = { ...claim, ...MARK, provConfirmed: true };
    expect(machineMade(first([text], { ...note, claims: [accepted] }))).toBe(true);
  });

  it('removes a part and nothing else', () => {
    expect(withPlan(note, [whole], MARK).claims).toEqual([kept]);
    const c = first([removals.search]);
    expect(c.searches).toEqual([claim.searches[1]]);
    // The example pinned from it stays.
    expect(c.examples[0]).toEqual({ doc: 'd', sentence: 'x1' });
    expect(first([removals.example]).examples).toEqual([claim.examples[1]]);
    expect(first([removals.argument]).argument).toBe('');
  });

  it.each([
    ['The title was edited', title, { title: 'Mine' }],
    ['The claim was edited', text, { claim: 'Mine.' }],
    ['Search q1 was edited', pattern, { searches: [{ ...claim.searches[0], label: 'Mine' }] }],
    ['Search q1 was edited', pattern, { searches: [{ ...claim.searches[0], expectNone: true }] }],
    ['Search q1 no longer exists', pattern, { searches: [claim.searches[1]] }],
    ['no longer pinned', sentence, { examples: [] }],
    ['pinned already', sentence, { examples: [claim.examples[0], { doc: 'd', sentence: 'x3' }] }],
    ['The argument was edited', argument, { argument: 'Mine.' }],
    ['The claim was edited', whole, { argument: 'Mine.' }],
    ['The claim was edited', whole, { examples: [claim.examples[0]] }],
    [
      'Search q1 was edited',
      removals.search,
      { searches: [{ ...claim.searches[0], pattern: 'm' }] },
    ],
    ['The argument was edited', removals.argument, { argument: 'Mine.' }],
  ])('refuses the whole plan: %s', (said, change, mine) => {
    const edited = mine.title
      ? { ...note, ...mine }
      : { ...note, claims: [{ ...claim, ...mine }, kept] };
    const other = { ...text, id: 'other', claim: 'c2', was: 'Another.' };
    expect(() => withPlan(edited, [other, change], MARK)).toThrow(said);
    expect(() => withPlan(note, [other, change], MARK)).not.toThrow();
  });

  it('removes a search whatever the others are', () => {
    const second = remove('search', { search: 's2', handle: 'q2', was: S2 });
    expect(first([second]).searches).toEqual([claim.searches[0]]);
  });

  it.each([
    ['its text', text, 'claim'],
    ['a pattern', { ...pattern, expectNone: false }, 'pattern'],
    ['what it expects', { ...pattern, pattern: 'w[a]' }, 'expectNone'],
    ['a label', { ...pattern, pattern: 'w[a]', searchLabel: 'New', expectNone: false }, 'machine'],
    ['an example', sentence, 'example'],
    ['the argument', argument, 'argument'],
    ['a search gone', removals.search, 'deleted'],
    ['an example gone', removals.example, 'exampleRemoved'],
    ['the argument gone', removals.argument, 'argumentRemoved'],
  ])('leaves a checked claim changed since checked: %s', (_what, change, kind) => {
    const checked = { ...claim, checked: checkOf(claim, 'ann') };
    const c = first([change], { ...note, claims: [checked] });
    expect(reviewOf(c)).toMatchObject({ state: 'changed', changes: [{ kind }] });
    expect(reviewOf({ ...acceptedClaim(c), checked: checkOf(c, 'ann') }).state).toBe('checked');
    expect(reviewOf(first([change]))).toMatchObject({ state: 'unchecked' });
  });
});

describe('writing a note now', () => {
  it('makes a note that is not there when it may', async () => {
    const save = vi.fn(async () => 1);
    const book = new NoteBook({ list: async () => [], save });
    const create = { kind: 'note_create', id: 'op0', text: 'Prefixes' };
    await book.writeNow('n9', (n) => withPlan(n, [create], MARK), { create: true });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: 'n9', title: 'Prefixes' }), 0);
    expect(book.notes.map((n) => n.title)).toEqual(['Prefixes']);
  });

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
    await expect(book.writeNow('gone', (n) => n)).rejects.toMatchObject({
      message: 'The note no longer exists. Nothing was written.',
      outOfDate: { message: 'The note no longer exists.', values: {} },
    });
  });
});
