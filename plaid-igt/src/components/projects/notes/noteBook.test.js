import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { notifyError } from '@ui/lib/notify.js';
import { fakeUserData } from '@/test/fakeUserData.js';
import { NoteBook } from './noteBook.js';
import { notesStore } from './notesStore.js';

vi.mock('@ui/lib/notify.js', async (orig) => ({ ...(await orig()), notifyError: vi.fn() }));

const books = [];
const setup = async () => {
  const fake = fakeUserData();
  const store = notesStore(fake.client, 'ann', 'p1');
  const book = new NoteBook(store);
  await book.load();
  books.push(book);
  return { ...fake, store, book };
};
const stored = ({ held }) => [...held.values()].map((n) => n.title);
const title = (text) => (n) => ({ ...n, title: text });

const leavingAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

beforeEach(() => {
  vi.useFakeTimers();
  notifyError.mockClear();
});
afterEach(() => {
  // A refused note goes on asking before the page is left.
  for (const book of books.splice(0)) for (const { id } of book.notes) book.remove(id);
  vi.useRealTimers();
});

describe('the book of notes', () => {
  it('shows a change at once and writes the last of a run of them', async () => {
    const at = await setup();
    const id = at.book.create();
    const save = vi.spyOn(at.store, 'save');
    for (const text of ['N', 'Ne', 'Neg']) at.book.change(id, title(text));
    expect(at.book.note(id).title).toBe('Neg');
    expect(at.book.isSaving).toBe(true);
    await vi.runAllTimersAsync();
    expect(save).toHaveBeenCalledTimes(1);
    expect(stored(at)).toEqual(['Neg']);
    expect(at.book.isSaving).toBe(false);
  });

  it('keeps a new note out of the list and the store until something is in it', async () => {
    const at = await setup();
    const id = at.book.create();
    await vi.runAllTimersAsync();
    await at.book.load();
    expect(at.book.note(id)).not.toBeNull();
    expect(at.book.notes).toEqual([]);
    expect(at.held.size).toBe(0);
    at.book.change(id, title('N'));
    expect(at.book.notes).toHaveLength(1);
    await vi.runAllTimersAsync();
    expect(stored(at)).toEqual(['N']);
  });

  it('writes while someone types without a pause', async () => {
    const at = await setup();
    const id = at.book.create();
    for (let i = 0; i < 20; i += 1) {
      at.book.change(id, title('x'.repeat(i)));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(stored(at)[0].length).toBeGreaterThan(10);
  });

  it('writes what waits when it is flushed', async () => {
    const at = await setup();
    at.book.change(at.book.create(), title('Tone'));
    at.book.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(stored(at)).toEqual(['Tone']);
  });

  it('keeps a refused change on screen and writes it with the next', async () => {
    const at = await setup();
    const id = at.book.create();
    await vi.runAllTimersAsync();
    at.fail.next = Object.assign(new Error('Too large'), { status: 413 });
    at.book.change(id, title('Long'));
    await vi.runAllTimersAsync();
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(at.book.note(id).title).toBe('Long');
    expect(at.book.holdsUnsaved).toBe(true);
    at.book.change(id, title('Longer'));
    await vi.runAllTimersAsync();
    expect(stored(at)).toEqual(['Longer']);
    expect(at.book.holdsUnsaved).toBe(false);
  });

  it.each([
    [500, 'The server hit an unexpected error. Try again in a moment.'],
    [403, "You don't have permission to do that."],
    [401, 'Your sign-in is no longer valid.'],
    [413, 'This note is too large to save. Move some claims to another note.'],
  ])('says a note refused with %s is not saved until it is', async (status, message) => {
    const at = await setup();
    const id = at.book.create();
    at.book.change(id, title('Before'));
    await vi.runAllTimersAsync();
    expect(at.book.problemOf(id)).toBeNull();
    at.fail.always = Object.assign(new Error('No'), { status });
    for (const text of ['Mine', 'Mine!']) {
      at.book.change(id, title(text));
      await vi.runAllTimersAsync();
    }
    expect(at.book.problemOf(id)).toMatchObject({ message });
    expect(leavingAsks()).toBe(true);
    // Said once, however many tries fail.
    expect(notifyError.mock.calls).toEqual([[message]]);
    at.fail.always = null;
    await vi.runAllTimersAsync();
    expect(stored(at)).toEqual(['Before']);
    at.book.retry();
    await vi.runAllTimersAsync();
    expect(stored(at)).toEqual(['Mine!']);
    expect(at.book.problemOf(id)).toBeNull();
    expect(leavingAsks()).toBe(false);
  });

  it('does not send a refused note again when another one changes', async () => {
    const at = await setup();
    const [a, b] = [at.book.create(), at.book.create()];
    at.book.change(a, title('A'));
    at.fail.next = Object.assign(new Error('Too large'), { status: 413 });
    await vi.runAllTimersAsync();
    const save = vi.spyOn(at.store, 'save');
    at.book.change(b, title('B'));
    await vi.runAllTimersAsync();
    expect(save.mock.calls.map(([n]) => n.title)).toEqual(['B']);
  });

  it('keeps an unsaved change when the notes are read again', async () => {
    const at = await setup();
    const id = at.book.create();
    await vi.runAllTimersAsync();
    at.fail.next = Object.assign(new Error('Too large'), { status: 413 });
    at.book.change(id, title('Mine'));
    await vi.runAllTimersAsync();
    await at.book.load();
    expect(at.book.note(id).title).toBe('Mine');
  });

  describe('a note open in two tabs', () => {
    // Two books over one store, as two browser tabs are, one note in both.
    const twoTabs = async () => {
      const at = await setup();
      const id = at.book.create();
      at.book.change(id, title('Shared'));
      await vi.runAllTimersAsync();
      const old = new NoteBook(at.store);
      await old.load();
      books.push(old);
      return { ...at, id, old };
    };

    it('refuses the older tab, which keeps its words and never sends them', async () => {
      const at = await twoTabs();
      at.book.change(at.id, (n) => ({ ...n, claims: ['an hour of work'] }));
      await vi.runAllTimersAsync();
      at.old.change(at.id, title('Shared.'));
      await vi.runAllTimersAsync();
      expect([...at.held.values()][0]).toMatchObject({
        title: 'Shared',
        claims: ['an hour of work'],
      });
      expect(at.old.note(at.id).title).toBe('Shared.');
      expect(at.old.problemOf(at.id)).toMatchObject({ stale: true });
      expect(notifyError).toHaveBeenCalledTimes(1);
      expect(leavingAsks()).toBe(true);

      const save = vi.spyOn(at.store, 'save');
      at.old.change(at.id, title('Shared..'));
      at.old.retry();
      await vi.runAllTimersAsync();
      await at.old.load();
      expect(save).not.toHaveBeenCalled();
      expect(at.old.note(at.id).title).toBe('Shared..');

      const opened = at.old.openedAt(at.id);
      await at.old.reload(at.id);
      expect(at.old.note(at.id)).toEqual(at.book.note(at.id));
      expect(at.old.openedAt(at.id)).not.toBe(opened);
      expect(at.old.problemOf(at.id)).toBeNull();
      expect(leavingAsks()).toBe(false);
      at.old.change(at.id, title('Now mine'));
      await vi.runAllTimersAsync();
      expect(stored(at)).toEqual(['Now mine']);
    });

    it('does not bring back a note deleted in the other', async () => {
      const at = await twoTabs();
      at.book.remove(at.id);
      await vi.runAllTimersAsync();
      at.old.change(at.id, title('Shared.'));
      await vi.runAllTimersAsync();
      expect(at.held.size).toBe(0);
      expect(at.old.problemOf(at.id)).toMatchObject({ stale: true });
      await at.old.reload(at.id);
      expect(at.old.note(at.id)).toBeNull();
    });

    it('leaves the files of the newer note, and none of its own', async () => {
      const at = await twoTabs();
      const file = (id) => ({ id, name: `${id}.txt`, bytes: 1, parts: ['x'] });
      await at.book.attach(at.id, file('f'));
      await vi.runAllTimersAsync();
      await at.old.load();
      at.book.change(at.id, title('Newer'));
      await vi.runAllTimersAsync();
      at.old.detach(at.id, 'f');
      await vi.runAllTimersAsync();
      expect(at.old.problemOf(at.id)).toMatchObject({ stale: true });
      await at.old.attach(at.id, file('g'));
      expect([...at.held.keys()].filter((k) => k.includes(':file:'))).toHaveLength(2);
      await at.old.reload(at.id);
      await vi.runAllTimersAsync();
      const left = [...at.held.keys()].filter((k) => k.includes(':file:'));
      expect(left).toEqual([expect.stringContaining(':f:part:0')]);
    });

    it('reads what the other wrote when it had nothing of its own', async () => {
      const at = await twoTabs();
      at.book.change(at.id, title('Newer'));
      await vi.runAllTimersAsync();
      const opened = at.old.openedAt(at.id);
      await at.old.load();
      expect(at.old.note(at.id).title).toBe('Newer');
      expect(at.old.openedAt(at.id)).not.toBe(opened);
      at.old.change(at.id, title('Newer still'));
      await vi.runAllTimersAsync();
      expect(stored(at)).toEqual(['Newer still']);
    });
  });

  it('is not refused for its own write when the answer to it was lost', async () => {
    const at = await setup();
    const id = at.book.create();
    const { put } = at.client.userData;
    let lost = 1;
    at.client.userData.put = async (...args) => {
      const answer = await put(...args);
      if (!lost) return answer;
      lost -= 1;
      throw Object.assign(new Error('Bad gateway'), { status: 502, method: 'PUT' });
    };
    at.book.change(id, title('Once'));
    await vi.advanceTimersByTimeAsync(700);
    expect(at.book.isOffline).toBe(true);
    at.book.change(id, title('Twice'));
    await vi.runAllTimersAsync();
    expect(at.book.problemOf(id)).toBeNull();
    expect(stored(at)).toEqual(['Twice']);
  });

  it('deletes a note changed a moment before', async () => {
    const at = await setup();
    const id = at.book.create();
    at.book.change(id, title('Gone'));
    at.book.remove(id);
    expect(at.book.notes).toEqual([]);
    await vi.runAllTimersAsync();
    expect(at.held.size).toBe(0);
  });

  it('shows what a write sent again stored, and not the note read a moment before', async () => {
    const at = await setup();
    const id = at.book.create();
    at.book.change(id, title('Old'));
    await vi.runAllTimersAsync();
    at.fail.next = Object.assign(new Error('down'), { status: 500 });
    at.book.change(id, title('New'));
    await vi.runAllTimersAsync();
    expect(at.book.problemOf(id)).not.toBeNull();
    // The list is read before the write lands and answers after it.
    const { list, save } = at.store;
    at.store.list = async () => {
      const read = await list();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return read;
    };
    at.store.save = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return save(...args);
    };
    const loaded = at.book.load();
    at.book.retry();
    await vi.runAllTimersAsync();
    await loaded;
    expect(at.book.note(id).title).toBe('New');
    at.book.change(id, title('Newer'));
    await vi.runAllTimersAsync();
    expect(stored(at)).toEqual(['Newer']);
  });

  it('is saving while a file is sent', async () => {
    const at = await setup();
    const id = at.book.create();
    at.book.change(id, title('N'));
    await vi.runAllTimersAsync();
    let sent;
    at.store.saveFile = () => new Promise((resolve) => (sent = resolve));
    const attached = at.book.attach(id, { id: 'f1', name: 'a.txt', bytes: 1, parts: ['a'] });
    expect(at.book.isSaving).toBe(true);
    sent();
    await attached;
    await vi.runAllTimersAsync();
    expect(at.book.isSaving).toBe(false);
    at.store.saveFile = async () => Promise.reject(new Error('no'));
    await expect(at.book.attach(id, { id: 'f2', parts: ['a'] })).rejects.toThrow('no');
    expect(at.book.isSaving).toBe(false);
  });

  it('attaches a file and takes it away, text and all', async () => {
    const at = await setup();
    const id = at.book.create();
    await at.book.attach(id, { id: 'f', name: 'a.txt', bytes: 2, parts: ['a', 'b'] });
    await vi.runAllTimersAsync();
    expect(at.book.note(id).files).toEqual([{ id: 'f', name: 'a.txt', bytes: 2, chunks: 2 }]);
    expect(at.held.size).toBe(3);
    at.book.detach(id, 'f');
    await vi.runAllTimersAsync();
    expect(at.book.note(id).files).toEqual([]);
    expect(at.held.size).toBe(1);
  });

  it('keeps no text of a file whose note was deleted meanwhile', async () => {
    const at = await setup();
    const id = at.book.create();
    const attaching = at.book.attach(id, { id: 'f', name: 'a.txt', bytes: 1, parts: ['a'] });
    at.book.remove(id);
    await attaching;
    await vi.runAllTimersAsync();
    expect(at.held.size).toBe(0);
  });
});
