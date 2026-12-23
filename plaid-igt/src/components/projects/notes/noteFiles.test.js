import { describe, expect, it } from 'vitest';
import { fakeUserData } from '@/test/fakeUserData.js';
import { NoteBook } from './noteBook.js';
import { notesStore } from './notesStore.js';
import { downloadOf, readFile } from './noteFiles.js';

const bytes = (...parts) =>
  new Uint8Array(
    parts.flatMap((p) => (typeof p === 'string' ? [...new TextEncoder().encode(p)] : p)),
  );
const BOM = [0xef, 0xbb, 0xbf];

const kept = async (name, content, budget) => {
  const book = new NoteBook(notesStore(fakeUserData().client, 'ann', 'p1'));
  await book.load();
  const id = book.create();
  await book.attach(id, await readFile(new File([content], name), budget));
  const [file] = book.note(id).files;
  return downloadOf(file, await book.readFile(id, file));
};

describe('a file of a note, downloaded again', () => {
  it.each([
    ['notes.txt', bytes('Who came?\r\nNobody.\n')],
    ['words.csv', bytes('form,gloss\nẹ𐐷,"a/b"\n')],
    ['excel.csv', bytes(BOM, 'form,gloss\n')],
    ['empty.md', bytes('')],
    ['long.txt', bytes('\u0101/"\\ '.repeat(500))],
  ])('%s has the bytes it had', async (name, content) => {
    const { blob, name: as } = await kept(name, content, 900);
    expect(as).toBe(name);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(content);
  });

  it('keeps how many lines it has, which the assistant is told', async () => {
    const file = await readFile(new File(['Who came?\nNobody.\n'], 'notes.txt'));
    expect(file.lines).toBe(2);
  });

  it('is named as the text it is when it was a PDF', () => {
    expect(downloadOf({ name: 'Paper.PDF' }, 'text').name).toBe('Paper.PDF.txt');
  });
});
