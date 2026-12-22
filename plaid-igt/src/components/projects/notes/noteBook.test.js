import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { notifyError } from '@ui/lib/notify.js';
import { fakeUserData } from '@/test/fakeUserData.js';
import { NoteBook } from './noteBook.js';
import { notesStore } from './notesStore.js';

vi.mock('@ui/lib/notify.js', async (orig) => ({ ...(await orig()), notifyError: vi.fn() }));

const setup = async () => {
  const fake = fakeUserData();
  const store = notesStore(fake.client, 'ann', 'p1');
  const book = new NoteBook(store);
  await book.load();
  return { ...fake, store, book };
};
const stored = ({ held }) => [...held.values()].map((n) => n.title);
const title = (text) => (n) => ({ ...n, title: text });

const leavingAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

beforeEach(() => {
  vi.useFakeTimers();
  notifyError.mockClear();
});
afterEach(() => vi.useRealTimers());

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

  it('deletes a note changed a moment before', async () => {
    const at = await setup();
    const id = at.book.create();
    at.book.change(id, title('Gone'));
    at.book.remove(id);
    expect(at.book.notes).toEqual([]);
    await vi.runAllTimersAsync();
    expect(at.held.size).toBe(0);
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
