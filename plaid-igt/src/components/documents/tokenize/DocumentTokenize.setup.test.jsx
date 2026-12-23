import { act } from 'react';
import { expect, it } from 'vitest';
import { all } from '@ui/test/renderComponent.jsx';
import { fakeDocument, mountDocumentHook } from '../../../test/mountDocumentHook.jsx';
import { DocumentTokenize } from './DocumentTokenize.jsx';

// A project not set up for words is a plain fact, said as information: a red
// or warm banner means something is broken.
it('says a project not set up for words as plain information', async () => {
  const doc = fakeDocument({
    body: 'uno dos',
    sentences: [],
    layerInfo: { primaryTokenLayer: null },
  });
  const m = await mountDocumentHook(() => null, { doc, render: () => <DocumentTokenize /> });
  const line = all(m.container, '[data-tone]').find((n) =>
    n.textContent.includes('This project is not set up for words.'),
  );
  expect(line.getAttribute('data-tone')).toBe('info');
  await m.unmount();
});

const token = (id, begin, end) => ({ id, begin, end, content: 'x', isToken: true });
const layer = (id, tokens) => ({ id, config: {}, tokens, spanLayers: [] });
const twoSentences = (over) => {
  const words = [token('w1', 0, 3), token('w2', 4, 7)];
  return fakeDocument({
    body: 'uno dos',
    sentences: words.map((w, i) => ({
      id: `s${i}`,
      begin: i * 4,
      end: 4 + i * 3,
      tokens: [w],
      pieces: [w],
    })),
    layerInfo: {
      primaryTextLayer: { id: 'tl', tokenLayers: [] },
      primaryTokenLayer: layer('w', words),
      sentenceTokenLayer: layer('s', [token('s0', 0, 4), token('s1', 4, 7)]),
    },
    ...over,
  });
};
const mount = (doc) =>
  mountDocumentHook(() => null, { doc, canWrite: true, render: () => <DocumentTokenize /> });

// T1 LOW 10: the button was gray and nothing said why.
it('says why Split at segments cannot run', async () => {
  for (const [alignmentTokens, said] of [
    [[], 'No segments. Make them on the Media tab.'],
    [[token('a1', 0, 4)], 'No segment starts between two words of a sentence.'],
  ]) {
    const m = await mount(twoSentences({ alignmentTokens }));
    const button = all(m.container, 'button').find((b) =>
      b.textContent.includes('Split at segments'),
    );
    expect(button.disabled).toBe(true);
    expect(button.parentElement.title).toBe(said);
    await m.unmount();
  }
});

// T3 M3: a student confirmed "Clear all tokens?" and nothing said who can
// bring the words back.
it('says in both clear questions that a maintainer can restore the document', async () => {
  const m = await mount(twoSentences());
  for (const label of ['Clear tokens', 'Reset sentences']) {
    const button = all(m.container, 'button').find((b) => b.textContent.trim() === label);
    await act(async () => button.click());
    const dialog = document.querySelector('[role=alertdialog]');
    expect(dialog.textContent, label).toContain(
      'A project maintainer can restore the document from History.',
    );
    const cancel = all(dialog, 'button').find((b) => b.textContent.trim() === 'Cancel');
    await act(async () => cancel.click());
  }
  await m.unmount();
});

// igt-baseline-text-r2#1: each segment of a transcription starts one space
// into its own sentence. The button cut that space off as a sentence.
it('offers no split where only a space lies before each segment', async () => {
  const segments = [token('a1', 0, 3), token('a2', 4, 7)];
  const doc = twoSentences({ alignmentTokens: segments });
  const [one, two] = doc.sentences;
  Object.assign(one, { end: 3 });
  Object.assign(two, { begin: 3 });
  const m = await mount(doc);
  const button = all(m.container, 'button').find((b) =>
    b.textContent.includes('Split at segments'),
  );
  expect(button.disabled).toBe(true);
  await m.unmount();
});

// x-permissions-reader-r2#2: a Reader saw an empty card.
it('says a document is empty to a Reader too, without telling them to add text', async () => {
  const said = async (text, readOnly) => {
    const doc = fakeDocument({ body: text, sentences: [], document: { text: { body: text } } });
    const m = await mountDocumentHook(() => null, {
      doc,
      ctx: { readOnly, canWrite: !readOnly },
      render: () => <DocumentTokenize />,
    });
    const line = m.container.querySelector('.sentence-container').textContent;
    await m.unmount();
    return line;
  };
  expect(await said('', true)).toBe('No text.');
  expect(await said('uno', true)).toBe('No sentences.');
  expect(await said('', false)).toBe('No text. Add it on the Baseline tab.');
  expect(await said('uno', false)).toContain('Save it again on the Baseline tab.');
});
