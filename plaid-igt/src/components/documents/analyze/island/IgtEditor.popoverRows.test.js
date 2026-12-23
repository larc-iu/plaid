import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { IgtEditor } from './IgtEditor.js';

// What the rows of the lexicon popover do beyond a plain pick: taking the
// other words along, the "+" row's note, the row the keyboard starts on, the
// type box, and the popover of words being gathered.

const notifyInfo = vi.fn();
vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: (...a) => notifyInfo(...a),
  notifyError: vi.fn(),
}));

let host;
let editor;
const PAGE_SIZE = IgtEditor.PAGE_SIZE;

const MACHINE = { prov: 'inferred', provSource: 'service:m' };

// "kat kat kat s", in one sentence unless told otherwise.
function mount({ links = [], items = [], rights = true, sentences, metadata } = {}) {
  const raw = buildRawDoc({
    body: 'kat kat kat s',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 11 },
      { id: 'w-4', begin: 12, end: 13 },
    ],
    ...(sentences ? { sentences } : {}),
  });
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
    vocabularies: {
      v1: {
        id: 'v1',
        name: 'Lexicon',
        items: [{ id: 'i-kat', form: 'kat', metadata: {} }, ...items],
        vocabLinks: links.map((tokens, i) => ({
          id: `l-${i}`,
          tokens,
          vocabItem: { id: 'i-kat', form: 'kat', metadata: {} },
          metadata,
        })),
      },
    },
    client,
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc, { canEditEntries: () => rights }));
  return { doc, client };
}

const click = (el, init = {}) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
const key = (el, k, init = {}) =>
  el.dispatchEvent(
    new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
  );
const opener = (id) => host.querySelector(`[data-vocab-opener="${id}"]`);
const popover = () => host.querySelector('.igt-vocab-pop');
const search = () => popover().querySelector('.igt-vocab-pop__search, input');
const typeIn = (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const linkedWords = (doc) =>
  doc.sentences.flatMap((s) => s.tokens).filter((w) => w.vocabItem?.id === 'i-kat').length;

beforeEach(() => {
  resetIds();
  notifyInfo.mockReset();
});
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
  IgtEditor.PAGE_SIZE = PAGE_SIZE;
});

describe('taking the other words along from the linked entry', () => {
  it.each([
    ['Shift+Enter', () => key(search(), 'Enter', { shiftKey: true })],
    ['Shift+click', () => click(popover().querySelector('.is-linked'), { shiftKey: true })],
  ])('links them on %s, though the link is a machine’s', async (_, gesture) => {
    const { doc } = mount({ links: [['w-1']], metadata: MACHINE });
    click(opener('w-1'));
    await settle(6);
    gesture();
    await settle(10);
    expect(linkedWords(doc)).toBe(3);
  });

  it('counts the words it links', async () => {
    mount({ links: [['w-1']] });
    click(opener('w-1'));
    await settle(6);
    expect(popover().textContent).toContain('all ×2');
    expect(popover().textContent).not.toContain('all ×3');
  });
});

describe('the "+" row', () => {
  it('numbers a form typed with its affix mark as the entry it would make', async () => {
    mount({ items: [{ id: 'i-s', form: 's', metadata: { morphType: 'suffix' } }] });
    click(opener('m-4'));
    await settle(6);
    click(popover().querySelector('.igt-vocab-pop__create'));
    await new Promise((r) => setTimeout(r, 300));
    const box = popover().querySelector('.igt-vocab-pop__create-input');
    typeIn(box, '-s');
    await settle(4);
    expect(popover().querySelector('.igt-vocab-pop__create sub')?.textContent).toBe('2');
  });
});

describe('a search with no match in a lexicon that takes no new entry', () => {
  it('Enter does nothing', async () => {
    mount({ rights: false });
    click(opener('w-1'));
    await settle(6);
    typeIn(search(), 'zzz');
    await settle(4);
    key(search(), 'Enter');
    await settle(4);
    expect(popover()).not.toBeNull();
    expect(host.querySelector('.is-selected')).toBeNull();
  });
});

describe('the type of a linked sense', () => {
  it('stays its headword’s in the box when "—" is picked', async () => {
    const { doc } = mount({
      links: [['w-1']],
      items: [
        { id: 'h', form: 'kat', metadata: { morphType: 'suffix' } },
        { id: 's1', form: 'kat', metadata: { parent: 'h', senseOrder: 1 } },
      ],
    });
    await doc.linkVocab('m-2', 's1');
    await settle(6);
    click(opener('m-2'));
    await settle(6);
    const box = popover().querySelector('[aria-label="Lexicon entry morpheme type"]');
    expect(box.querySelector('option[selected]').value).toBe('suffix');
    box.value = '';
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(6);
    expect(box.value).toBe('suffix');
  });
});

describe('words gathered for a multi-word expression', () => {
  const form = (id) => host.querySelector(`[data-word-col="${id}"] .igt-token-form`);

  it('close their popover when a click leaves one of them', async () => {
    mount();
    click(form('w-1'), { shiftKey: true });
    click(form('w-2'), { shiftKey: true });
    await settle(4);
    key(document.activeElement, 'Enter');
    await settle(4);
    expect(popover()).not.toBeNull();
    click(form('w-2'), { shiftKey: true });
    await settle(4);
    expect(popover()).toBeNull();
    expect(host.querySelectorAll('.igt-token-form.is-selected')).toHaveLength(1);
  });

  it('are let go when the page is turned', async () => {
    IgtEditor.PAGE_SIZE = 1;
    mount({
      sentences: [
        { id: 's-1', begin: 0, end: 8 },
        { id: 's-2', begin: 8, end: 13 },
      ],
    });
    click(form('w-1'), { shiftKey: true });
    click(form('w-2'), { shiftKey: true });
    await settle(4);
    editor._setPage(1);
    await settle(4);
    expect(editor._mweSel).toBeNull();
    const cell = host.querySelector('[data-cell-key="ma:m-3:Gloss"]');
    cell.focus();
    typeIn(cell, 'CAT');
    key(cell, 'Enter');
    await settle(4);
    expect(document.activeElement).not.toBe(cell);
  });
});
