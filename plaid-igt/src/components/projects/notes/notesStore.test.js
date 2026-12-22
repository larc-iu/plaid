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
});
