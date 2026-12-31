import { expect, it } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ExportContext } from '@ui/components/assistant/exportContext.js';
import { PlanCard } from '@ui/components/assistant/PlanCard.jsx';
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

// 120 words picked by the assistant after one the spelling settled, 50 of them
// in the card's sample, as the service stages them (igt/examples.py).
const rows = Array.from({ length: 120 }, (_, i) => ({
  text: `𐐀a kaila${i} ni`,
  translation: `He ate ${i}`,
  item_id: 'v1',
  begin: 3,
  word: `kaila${i}`,
  entry: 'kai',
}));
const sample = [
  ...rows.slice(0, 50).map(({ text, translation, begin, word, entry }) => ({
    ...{ text, translation, begin, entry },
    end: begin + word.length,
    chosen: true,
  })),
  { text: 'kai po', begin: 0, end: 3, entry: 'kai', translation: '', chosen: false },
];
const long = {
  id: 'p1',
  summary: '1 document of examples',
  ops: [
    {
      kind: 'make_examples',
      rows: [{ text: 'kai po', item_id: 'v1', begin: 0, word: 'kai' }, ...rows],
    },
  ],
  changes: [
    { label: 'New document', detail: { examples: { ...examples, chosen: 120, sample } }, count: 1 },
  ],
};
const card = (plan, status) => (
  <PlanCard
    plan={plan}
    status={status}
    canWrite
    projectId="p1"
    adapter={IGT_ASSISTANT}
    onApprove={() => {}}
    onDiscard={() => {}}
  />
);
const marked = (v) =>
  [...v.container.querySelectorAll('[data-testid="examples-sample"] strong')].map(
    (w) => w.textContent,
  );
const showAll = (v) =>
  [...v.container.querySelectorAll('button')].find((b) => b.textContent.includes('Show all'));
const picks = rows.map((r) => r.word);

it('shows 50 words picked by the assistant, and every one after Show all', async () => {
  const v = await renderComponent(card(long, null));
  expect(marked(v)).toEqual([...picks.slice(0, 50), 'kai']);
  expect(v.container.textContent).toContain('Words picked by the assistant: 50 of 120');
  expect(showAll(v).textContent.trim()).toBe('Show all 120');
  await v.step(() => showAll(v).click());
  // The words the spelling settled keep their sample.
  expect(marked(v)).toEqual([...picks, 'kai']);
  expect(v.container.textContent).toContain('Words picked by the assistant: 120 of 120');
  expect(v.container.querySelectorAll('[dir="auto"]')).toHaveLength(120);
  expect(showAll(v)).toBeUndefined();
});

it('shows a settled plan its 50 and the total, with nothing to press', async () => {
  const { ops, ...settled } = long;
  const v = await renderComponent(card({ ...settled, opCount: ops.length }, 'applied'));
  expect(marked(v)).toEqual([...picks.slice(0, 50), 'kai']);
  expect(v.container.textContent).toContain('Words picked by the assistant: 50 of 120');
  expect(showAll(v)).toBeUndefined();
});

it('lists every word in the web page export, which has no button', async () => {
  const v = await renderComponent(
    <ExportContext.Provider value={{}}>{card(long, null)}</ExportContext.Provider>,
  );
  expect(marked(v)).toEqual([...picks, 'kai']);
  expect(showAll(v)).toBeUndefined();
});
