import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { buildRawDoc, makeIgtDoc, resetIds } from '@/domain/test-helpers.js';
import { SentenceLinkPopover } from './SentenceLinkPopover.jsx';

// The popover a sentence's Link action and a link chip's change button open:
// a label and a filterable list of the other sentences, by number and first
// words, worked by the keyboard, and for a link made already its labels and
// Remove link.

beforeEach(() => resetIds());

const BODY = 'one fish. two fish. red fish. blue fish.';
const SENTENCES = [
  { id: 's-1', begin: 0, end: 10 },
  { id: 's-2', begin: 10, end: 20 },
  { id: 's-3', begin: 20, end: 30 },
  { id: 's-4', begin: 30, end: 40 },
];
const WORDS = [
  { id: 'w-1', begin: 0, end: 3 },
  { id: 'w-2', begin: 10, end: 13 },
  { id: 'w-3', begin: 20, end: 23 },
  { id: 'w-4', begin: 30, end: 34 },
];
// Sentence 4 is linked to sentence 1 already.
const docWith = (links = {}) =>
  makeIgtDoc({
    raw: buildRawDoc({
      body: BODY,
      sentences: SENTENCES,
      words: WORDS,
      links: {
        labels: ['ungrammatical form of', 'paraphrase of'],
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-4', sentence: 's-4' },
        ],
        relations: [{ id: 'r-1', source: 'e-4', target: 'e-1', value: 'paraphrase of' }],
        ...links,
      },
    }),
  });

const open = async (doc, request) => {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  const onClose = vi.fn();
  const view = await renderComponent(
    <SentenceLinkPopover doc={doc} request={{ ...request, anchor }} onClose={onClose} />,
  );
  return { view, onClose };
};

const panel = () => document.querySelector('[data-sentence-link-popover]');
const choices = () =>
  [...panel().querySelectorAll('[role="option"]')].map((o) =>
    [...o.children].map((c) => c.textContent.trim()).join(' '),
  );
const activeChoice = () =>
  panel().querySelector('[role="option"][aria-selected="true"]')?.dataset.sentenceChoice;
const search = () => panel().querySelector('input[type="search"]');
const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
const type = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('making a link', () => {
  it('lists the other sentences by number and first words, without one linked already', async () => {
    const doc = docWith();
    await open(doc, { mode: 'create', sentenceId: 's-1' });
    expect(panel().textContent).toContain('Link sentence 1');
    // 4 is linked to 1 already.
    expect(choices()).toEqual(['2 two fish.', '3 red fish.']);
    expect(document.activeElement).toBe(search());
  });

  it('narrows by number or by words, and links the one Enter picks, with the label chosen', async () => {
    const doc = docWith();
    const spy = vi.spyOn(doc, 'linkSentences');
    const { view, onClose } = await open(doc, { mode: 'create', sentenceId: 's-2' });
    const select = panel().querySelector('select');
    expect([...select.options].map((o) => o.value)).toEqual([
      'ungrammatical form of',
      'paraphrase of',
    ]);
    await view.step(() => {
      select.value = 'ungrammatical form of';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await view.step(() => type(search(), 'fish'));
    expect(choices()).toEqual(['1 one fish.', '3 red fish.', '4 blue fish.']);
    expect(activeChoice()).toBe('1');
    await view.step(() => key(search(), 'ArrowDown'));
    await view.step(() => key(search(), 'ArrowDown'));
    expect(activeChoice()).toBe('4');
    await view.step(() => key(search(), 'ArrowUp'));
    expect(activeChoice()).toBe('3');
    await view.step(() => type(search(), '4'));
    expect(choices()).toEqual(['4 blue fish.']);
    await view.step(() => key(search(), 'Enter'));
    expect(spy).toHaveBeenCalledWith('s-2', 's-4', 'ungrammatical form of');
    expect(onClose).toHaveBeenCalled();
  });

  it('links the sentence clicked', async () => {
    const doc = docWith();
    const spy = vi.spyOn(doc, 'linkSentences');
    const { view } = await open(doc, { mode: 'create', sentenceId: 's-3' });
    const second = panel().querySelectorAll('[role="option"]')[1];
    await view.step(() => second.click());
    expect(spy).toHaveBeenCalledWith('s-3', 's-2', 'ungrammatical form of');
  });

  it('says when nothing matches', async () => {
    const doc = docWith();
    const { view } = await open(doc, { mode: 'create', sentenceId: 's-3' });
    await view.step(() => type(search(), 'zebra'));
    expect(panel().textContent).toContain('No sentence matches.');
  });
});

describe('changing a link', () => {
  it('shows the link and its labels, and gives it the label pressed', async () => {
    const doc = docWith();
    const spy = vi.spyOn(doc, 'relabelSentenceLink');
    const { view } = await open(doc, { mode: 'edit', sentenceId: 's-1', linkId: 'r-1' });
    expect(panel().textContent).toContain('4 is paraphrase of 1');
    const pressed = [...panel().querySelectorAll('button[aria-pressed]')];
    expect(pressed.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['ungrammatical form of', 'false'],
      ['paraphrase of', 'true'],
    ]);
    expect(document.activeElement).toBe(pressed[1]);
    await view.step(() => pressed[0].click());
    expect(spy).toHaveBeenCalledWith('r-1', 'ungrammatical form of');
  });

  it('removes it', async () => {
    const doc = docWith();
    const spy = vi.spyOn(doc, 'removeSentenceLink');
    const { view } = await open(doc, { mode: 'edit', sentenceId: 's-4', linkId: 'r-1' });
    const remove = [...panel().querySelectorAll('button')].find(
      (b) => b.textContent === 'Remove link',
    );
    await view.step(() => remove.click());
    expect(spy).toHaveBeenCalledWith('r-1');
  });
});
