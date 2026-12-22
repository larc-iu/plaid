import { describe, expect, it } from 'vitest';
import { fakeUserData } from '@/test/fakeUserData.js';
import { newNote } from './noteModel.js';
import { notesStore } from './notesStore.js';

describe('the store of grammar notes', () => {
  it('keeps one value a note under the project and the note', async () => {
    const { client, held } = fakeUserData();
    const note = { ...newNote(), title: 'Negation' };
    await notesStore(client, 'ann', 'p1').save(note);
    const { id, ...value } = note;
    expect([...held]).toEqual([[`ann igt:grammar-note:p1:${id}`, value]]);
    expect(await notesStore(client, 'ann', 'p1').list()).toEqual([note]);
  });

  it('lists nobody else’s, no other project’s, and no file', async () => {
    const { client, held } = fakeUserData();
    const note = newNote();
    await notesStore(client, 'ann', 'p1').save(note);
    held.set(`ann igt:grammar-note:p1:file:${note.id}:${newNote().id}:part:0`, 'text');
    expect(await notesStore(client, 'bob', 'p1').list()).toEqual([]);
    expect(await notesStore(client, 'ann', 'p2').list()).toEqual([]);
    expect(await notesStore(client, 'ann', 'p1').list()).toHaveLength(1);
  });

  it('deletes a note, and one already gone without complaint', async () => {
    const { client, held } = fakeUserData();
    const store = notesStore(client, 'ann', 'p1');
    const note = newNote();
    await store.save(note);
    await store.remove(note.id);
    await store.remove(note.id);
    expect(held.size).toBe(0);
  });

  it('keeps a file in parts beside its note, and deletes them with it', async () => {
    const { client, held } = fakeUserData();
    const store = notesStore(client, 'ann', 'p1');
    const [note, other] = [newNote(), newNote()];
    for (const n of [note, other]) {
      await store.save(n);
      await store.saveFile(n.id, { id: 'f1', parts: ['a', 'b'] });
    }
    const at = `ann igt:grammar-note:p1:file:${note.id}:f1:part:`;
    expect([held.get(`${at}0`), held.get(`${at}1`)]).toEqual(['a', 'b']);
    await store.remove(note.id);
    expect([...held.keys()].filter((k) => k.includes(note.id))).toEqual([]);
    expect(held.size).toBe(3);
    await store.removeFile(other.id, 'f1');
    expect(held.size).toBe(1);
  });

  it('leaves no part of a file that could not be kept whole', async () => {
    const { client, held } = fakeUserData();
    const put = client.userData.put;
    client.userData.put = async (user, key, value) => {
      if (key.endsWith(':1')) throw new Error('full');
      return put(user, key, value);
    };
    const store = notesStore(client, 'ann', 'p1');
    await expect(store.saveFile('n', { id: 'f', parts: ['a', 'b'] })).rejects.toThrow('full');
    expect(held.size).toBe(0);
  });
});
