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
  return { view, onClose, anchor };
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

  it('finds an accented letter typed as a letter and a separate mark', async () => {
    const doc = makeIgtDoc({
      raw: buildRawDoc({
        body: 'one fish. \u00e1ka fish.',
        sentences: [
          { id: 's-1', begin: 0, end: 10 },
          { id: 's-2', begin: 10, end: 19 },
        ],
        words: [],
        links: { labels: ['paraphrase of'], ends: [], relations: [] },
      }),
    });
    const { view } = await open(doc, { mode: 'create', sentenceId: 's-1' });
    await view.step(() => type(search(), 'A' + String.fromCharCode(0x301) + 'k'));
    expect(choices()).toHaveLength(1);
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

describe('finding the sentence', () => {
  // Sentence 3 holds the digit 5 in its text.
  const many = () => {
    // 60 sentences: 50 to 59 begin with 5, 15 holds it inside its number.
    const words = Array.from({ length: 60 }, (_, i) => (i === 2 ? 'kai 5 pele.' : `w${i + 1}x.`));
    let at = 0;
    const sentences = words.map((w, i) => {
      const s = { id: `s-${i + 1}`, begin: at, end: at + w.length + 1 };
      at += w.length + 1;
      return s;
    });
    return makeIgtDoc({
      raw: buildRawDoc({
        body: words.join(' ') + ' ',
        sentences,
        words: sentences.map((s, i) => ({ id: `w-${i + 1}`, begin: s.begin, end: s.begin + 2 })),
        links: { labels: ['variant of'] },
      }),
    });
  };

  it('lists the sentence numbered as typed first, then numbers beginning so, then text holding it', async () => {
    const doc = many();
    const spy = vi.spyOn(doc, 'linkSentences');
    const { view } = await open(doc, { mode: 'create', sentenceId: 's-1' });
    await view.step(() => type(search(), '5'));
    expect(choices().map((c) => c.split(' ')[0])).toEqual([
      '5',
      ...Array.from({ length: 10 }, (_, i) => String(50 + i)),
      '3',
      '15',
      '25',
      '35',
      '45',
    ]);
    await view.step(() => key(search(), 'Enter'));
    expect(spy).toHaveBeenCalledWith('s-1', 's-5', 'variant of');
    await view.step(() => {});
  });
});

describe('a project without the link layers', () => {
  const bare = (user) =>
    makeIgtDoc({
      raw: buildRawDoc({ body: BODY, sentences: SENTENCES, words: WORDS }),
      user,
      project: {
        id: 'proj-1',
        vocabs: [],
        config: {},
        maintainers: ['m@x.org'],
        writers: ['w@x.org'],
      },
    });

  it('tells a writer, plainly, that a maintainer makes the first link', async () => {
    await open(bare({ id: 'w@x.org' }), { mode: 'create', sentenceId: 's-1' });
    const said = panel().querySelector('[data-first-link-maintainer]');
    expect(said.textContent).toBe(
      'A project maintainer has to make the first sentence link in this project.',
    );
    expect(said.className).not.toMatch(/destructive|warning/);
    expect(panel().querySelector('[role="option"]')).toBeNull();
  });

  it('offers a maintainer the default labels and the sentences', async () => {
    await open(bare({ id: 'm@x.org' }), { mode: 'create', sentenceId: 's-1' });
    expect(panel().querySelector('select').value).toBe('ungrammatical form of');
    expect(choices().length).toBe(3);
  });
});

describe('changing a link', () => {
  it('shows the link and its labels, and gives it the label pressed', async () => {
    const doc = docWith();
    const spy = vi.spyOn(doc, 'relabelSentenceLink');
    const { view } = await open(doc, { mode: 'edit', sentenceId: 's-1', linkId: 'r-1' });
    expect(panel().textContent).toContain('Sentence 4 → sentence 1');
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

describe('closing it', () => {
  it('gives the focus back to the control that opened it, on Escape', async () => {
    const { view, onClose, anchor } = await open(docWith(), { mode: 'create', sentenceId: 's-1' });
    await view.step(() => key(search(), 'Escape'));
    expect(onClose).toHaveBeenCalled();
    expect(document.activeElement).toBe(anchor);
  });
});
