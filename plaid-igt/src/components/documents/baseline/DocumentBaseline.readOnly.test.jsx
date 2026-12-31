import { expect, it } from 'vitest';
import { hasUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { all } from '@ui/test/renderComponent.jsx';
import { typeOver } from '@/test/sentenceTextPage.jsx';
import { fakeDocument, mountDocumentHook } from '../../../test/mountDocumentHook.jsx';
import { DocumentBaseline } from './DocumentBaseline.jsx';

// A page that turns read-only while the Baseline editor is open (access lost,
// the document deleted) keeps the draft on screen, but the box takes no more
// typing and Save is off: a save would only be refused again.
it('a page turned read-only keeps the draft, with the box read-only and Save off', async () => {
  const doc = fakeDocument({ body: 'uno dos' });
  const m = await mountDocumentHook(() => null, { doc, render: () => <DocumentBaseline /> });
  const button = (label) => all(m.container, 'button').find((b) => b.textContent.includes(label));
  await m.step(async () => button('Edit text').click());
  const box = () => m.container.querySelector('#baseline-text');
  expect(box().readOnly).toBe(false);
  expect(button('Save changes').disabled).toBe(false);

  await m.setInputs({ ctx: { readOnly: true, canWrite: false } });
  expect(box().value).toBe('uno dos');
  expect(box().readOnly).toBe(true);
  expect(button('Save changes').disabled).toBe(true);
  await m.unmount();
});

// igt-baseline-text-r4#3: a past version was shown with the box still open
// over the current text.
it('a past version shows its own text, and the box with nothing typed is there again after it', async () => {
  const doc = fakeDocument({ body: 'uno dos' });
  const past = fakeDocument({ body: 'uno' });
  const m = await mountDocumentHook(() => null, { doc, render: () => <DocumentBaseline /> });
  const button = (label) => all(m.container, 'button').find((b) => b.textContent.includes(label));
  await m.step(async () => button('Edit text').click());
  const box = () => m.container.querySelector('#baseline-text');

  await m.setInputs({ doc: past, ctx: { readOnly: true, canWrite: false, asOf: '2026-01-01' } });
  expect(box()).toBeNull();
  expect(m.container.querySelector('p[dir="auto"]').textContent).toBe('uno');
  expect(button('Edit text')).toBeUndefined();

  await m.setInputs({ doc, ctx: { readOnly: false, canWrite: true, asOf: null } });
  expect(box().value).toBe('uno dos');
  await m.unmount();
});

// The question before a History entry says that leaving loses the text.
it('a past version drops typed text, as the question before it says', async () => {
  const doc = fakeDocument({ body: 'uno dos' });
  const past = fakeDocument({ body: 'uno' });
  const m = await mountDocumentHook(() => null, { doc, render: () => <DocumentBaseline /> });
  const button = (label) => all(m.container, 'button').find((b) => b.textContent.includes(label));
  await m.step(async () => button('Edit text').click());
  const box = () => m.container.querySelector('#baseline-text');
  await m.step(async () => typeOver(box(), 7, 7, ' tres'));
  expect(box().value).toBe('uno dos tres');
  expect(hasUnsavedDraft()).not.toBe(null);

  await m.setInputs({ doc: past, ctx: { readOnly: true, canWrite: false, asOf: '2026-01-01' } });
  expect(hasUnsavedDraft()).toBe(null);
  await m.setInputs({ doc, ctx: { readOnly: false, canWrite: true, asOf: null } });
  expect(box()).toBeNull();
  await m.step(async () => button('Edit text').click());
  expect(box().value).toBe('uno dos');
  await m.unmount();
});

it('drops typed text from the answer, before the past version lands', async () => {
  const doc = fakeDocument({ body: 'uno dos' });
  const m = await mountDocumentHook(() => null, { doc, render: () => <DocumentBaseline /> });
  const button = (label) => all(m.container, 'button').find((b) => b.textContent.includes(label));
  await m.step(async () => button('Edit text').click());
  const box = () => m.container.querySelector('#baseline-text');
  await m.step(async () => typeOver(box(), 7, 7, ' tres'));
  expect(hasUnsavedDraft()).not.toBe(null);
  await m.setInputs({ ctx: { readOnly: true, canWrite: false, leftForPast: true } });
  expect(hasUnsavedDraft()).toBe(null);
  await m.unmount();
});
