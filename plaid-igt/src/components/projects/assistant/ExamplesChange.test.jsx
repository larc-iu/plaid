import { expect, it } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { IGT_ASSISTANT } from './adapter.js';

const examples = {
  document: 'Ex',
  lexicon: 'Words',
  into: false,
  sentences: 1380,
  translations: 1200,
  links: 1380,
  examples: 1380,
  chosen: 1,
  left: [['unsettled', 20]],
  later: 7,
  sample: [
    { text: '𐐀a kaila ni', begin: 3, end: 8, entry: 'kai', translation: 'He ate', chosen: true },
    { text: 'kai po', begin: 0, end: 3, entry: 'kai', translation: '', chosen: false },
  ],
};

it('says what a document of examples writes, what it leaves out, and which words link', async () => {
  const { ChangeDetail } = IGT_ASSISTANT;
  const v = await renderComponent(<ChangeDetail detail={{ examples }} projectId="p1" />);
  const text = v.container.textContent;
  expect(text).toContain('New document Ex of examples of Words');
  expect(text).toMatch(/1,380Sentences1,200Translations1,380Links/);
  expect(v.container.querySelector('[data-testid="examples-left"]').textContent).toBe(
    '20Still text examples, no word matches the entry7Over the limit of one plan',
  );
  const words = [...v.container.querySelectorAll('[data-testid="examples-sample"] strong')];
  expect(words.map((w) => w.textContent)).toEqual(['kaila', 'kai']);
  expect(text).toContain('Words picked by the assistant: 1 of 1');
  // A translation runs in its own direction, whatever the sentence's.
  expect(v.container.querySelector('[dir="auto"]').textContent).toBe('He ate');
});
