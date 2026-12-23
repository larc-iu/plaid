import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { hrefOfTarget, targetOf, useNoteLinks } from './noteLinks.js';

const fields = { morphemes: true, morphFields: ['Gloss'], wordFields: ['POS'] };
const morpheme = (id, form, gloss) => ({
  id,
  content: form,
  metadata: { form },
  annotations: { Gloss: { value: gloss } },
});
const word = (id, begin, content, ...morphemes) => ({ id, begin, content, morphemes });
const metola = (gloss = 'NEG') =>
  word('w2', 5, 'metola', morpheme('m1', 'me', gloss), morpheme('m2', 'tola', 'come'));
const karu = word('w1', 0, 'karu', morpheme('m0', 'karu', 'heron'));
const docOf = (...sentences) => ({
  document: { id: 'd1', name: 'Text' },
  sentences: sentences.map((tokens, i) => ({ id: `s${i + 1}`, tokens })),
});
const before = docOf([karu, metola()]);
const row = { doc: before, sentence: before.sentences[0], index: 0 };
const [, verb] = before.sentences[0].tokens;
const LINKS = [
  { handle: 'r1', ...targetOf({ row, word: verb, morpheme: verb.morphemes[0] }, fields) },
  { handle: 'r2', ...targetOf({ row, word: verb }, fields) },
  { handle: 'r3', ...targetOf({ row }, fields) },
];

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
const standing = async (read) => {
  let got;
  const documents = { read };
  const Probe = () => {
    got = useNoteLinks(documents, LINKS, fields);
    return null;
  };
  view = await renderComponent(<Probe />);
  await vi.waitFor(() => expect(got.size).toBe(LINKS.length));
  return [...got.values()].map(({ state, at, reads }) => [
    state,
    reads.text,
    reads.gloss,
    at && hrefOfTarget('p', at),
  ]);
};
const HREF = '#/projects/p/documents/d1?tab=analyze&focusSentence=';

describe('useNoteLinks', () => {
  it('reads a morpheme, a word by its morphemes’ glosses, and a sentence', async () => {
    expect(await standing(async () => before)).toEqual([
      ['ok', 'me', 'NEG', `${HREF}s1&focusWord=5&focusMorpheme=m1`],
      ['ok', 'metola', 'NEG-come', `${HREF}s1&focusWord=5`],
      ['ok', 'karu metola', '', `${HREF}s1`],
    ]);
  });

  it('has a word’s own field for its gloss where the project shows no morphemes', () => {
    const word = { ...karu, annotations: { Meaning: { value: 'heron' } } };
    const shown = { ...fields, morphemes: false, wordFields: ['Meaning'] };
    expect(targetOf({ row, word }, shown).was.gloss).toBe('heron');
  });

  it('follows a token by its id into another sentence, and says it changed', async () => {
    const now = docOf([karu], [metola('not')]);
    expect(await standing(async () => now)).toEqual([
      ['changed', 'me', 'not', `${HREF}s2&focusWord=5&focusMorpheme=m1`],
      ['changed', 'metola', 'not-come', `${HREF}s2&focusWord=5`],
      ['changed', 'karu', '', `${HREF}s1`],
    ]);
  });

  it('keeps what was linked when it is gone, and never takes another of its spelling', async () => {
    const other = word('w9', 5, 'metola', morpheme('m9', 'me', 'NEG'));
    const now = { ...docOf([karu, other]) };
    now.sentences[0].id = 's9';
    const gone = [
      ['gone', 'me', 'NEG', null],
      ['gone', 'metola', 'NEG-come', null],
      ['gone', 'karu metola', '', null],
    ];
    expect(await standing(async () => now)).toEqual(gone);
    await view.unmount();
    expect(await standing(async () => null)).toEqual(gone);
    await view.unmount();
    const failed = await standing(() => Promise.reject(new Error('no')));
    expect(failed.map(([state]) => state)).toEqual(['error', 'error', 'error']);
  });
});
