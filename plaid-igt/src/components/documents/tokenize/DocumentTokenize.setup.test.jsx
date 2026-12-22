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
    [[], 'No segments. They are made on the Media tab.'],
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
