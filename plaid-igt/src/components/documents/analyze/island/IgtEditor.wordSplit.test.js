import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { notifyWarning } from '@/utils/feedback';

// The split of an unsplit word into two lexicon entries, from the link popover.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;

const ITEMS = [
  { id: 'i-ruk', form: 'ruk', metadata: { morphType: 'proclitic' } },
  { id: 'i-f1', form: 'freg', metadata: { morphType: 'stem' } },
  { id: 'i-f2', form: 'freg', metadata: {} },
  { id: 'i-aa', form: 'aa', metadata: { morphType: 'stem', gloss: 'yes' } },
  { id: 'i-a', form: 'a', metadata: { morphType: 'proclitic' } },
  { id: 'i-a2', form: 'a', metadata: {} },
];

// "rukfreg aa": w-1 in one morpheme, w-2 as a=a, a machine's first `a` linked
// and glossed and a person's second.
function mount({ readOnly = false, items = ITEMS, vocab = true, rights = true, config = {} } = {}) {
  const raw = buildRawDoc({
    body: 'rukfreg aa',
    words: [
      { id: 'w-1', begin: 0, end: 7 },
      { id: 'w-2', begin: 8, end: 10 },
    ],
    morphemes: [
      {
        id: 'm-2',
        text: 'text-1',
        begin: 8,
        end: 10,
        precedence: 1,
        metadata: { form: 'a', prov: 'inferred', provSource: 'service:x' },
      },
      {
        id: 'm-3',
        text: 'text-1',
        begin: 8,
        end: 10,
        precedence: 2,
        metadata: {
          form: 'a',
          equalsBefore: true,
          morphType: 'enclitic',
          morphTypeFromEquals: 'enclitic',
        },
      },
    ],
  });
  const layers = raw.textLayers[0].tokenLayers;
  const layerOf = (id) => layers.find((l) => l.tokens?.some((x) => x.id === id));
  layerOf('m-2').spanLayers[0].spans = [
    { id: 'g-2', tokens: ['m-2'], value: '3' },
    { id: 'g-3', tokens: ['m-3'], value: 'x' },
  ];
  layerOf('w-2').spanLayers[0].spans = [{ id: 'p-2', tokens: ['w-2'], value: 'INTJ' }];
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({
    raw,
    project: {
      id: 'proj-1',
      vocabs: vocab ? [{ id: 'v1' }] : [],
      config: { plaid: {}, ...config },
    },
    vocabularies: vocab
      ? {
          v1: {
            id: 'v1',
            name: 'Lexicon',
            items,
            vocabLinks: [
              { id: 'l-2', tokens: ['m-2'], vocabItem: { id: 'i-a', form: 'a', metadata: {} } },
            ],
          },
        }
      : {},
    client,
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc, { readOnly, canEditEntries: () => rights }));
  return { doc, client };
}

const click = (el) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const key = (k) =>
  document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
  );
const pop = () => host.querySelector('.igt-vocab-pop');
const open = async (id) => {
  click(host.querySelector(`[data-vocab-opener="${id}"]`));
  await settle(4);
};
const row = (text) =>
  [...(pop()?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim().startsWith(text));
const word = (doc, i) => doc.sentences[0].tokens[i];
const cells = (id) =>
  [...host.querySelectorAll(`.igt-morph-field[data-word="${id}"]`)].map((el) => el.value);

beforeEach(() => {
  resetIds();
  notifyWarning.mockReset();
});
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('the split into two entries', () => {
  const unsplit = (doc) => word(doc, 0).morphemes[0].id;

  it('splits as typing the boundary does, and links nothing', async () => {
    const { doc, client } = mount();
    await open(unsplit(doc));
    expect(pop().textContent).not.toContain('No matches');
    const split = vi.spyOn(doc, 'splitMorphemeMulti');
    click(row('Split: ruk=freg'));
    await settle(8);
    expect(split).toHaveBeenCalledWith(expect.any(String), ['ruk', 'freg'], { joiners: ['='] });
    const [ruk, freg] = word(doc, 0).morphemes;
    expect(ruk.metadata).toEqual({ form: 'ruk' });
    // What a typed "=" stores on the piece after it (R47).
    expect(freg.metadata).toEqual({
      form: 'freg',
      equalsBefore: true,
      morphType: 'enclitic',
      morphTypeFromEquals: 'enclitic',
    });
    expect([ruk.vocabItem, freg.vocabItem]).toEqual([null, null]);
    expect(client.calls.filter((c) => /vocabLinks/.test(c.kind))).toEqual([]);
    expect(cells('w-1')).toEqual(['ruk', 'freg']);
    expect(pop()).toBeNull();
    // The gray suggestion, on the one entry `ruk` and not on the two `freg`.
    const gray = [...host.querySelectorAll('[data-word-col="w-1"] .igt-vocab__hint--guess')];
    expect(gray.map((el) => el.igtSuggest.vocabItemId)).toEqual(['i-ruk']);
  });

  it('is reached with the arrows, and Enter still starts on the new entry', async () => {
    const { doc } = mount();
    await open(unsplit(doc));
    expect(pop().querySelector('.igt-vocab-pop__create').className).toContain('is-active');
    key('ArrowUp');
    expect(row('Split:').className).toContain('is-active');
    key('Enter');
    await settle(8);
    expect(cells('w-1')).toEqual(['ruk', 'freg']);
  });

  it('starts on no row where no entry can be added', async () => {
    const { doc } = mount({ rights: false });
    await open(unsplit(doc));
    expect(row('Split:')).toBeTruthy();
    expect(pop().querySelector('.is-active')).toBeNull();
    key('Enter');
    await settle(4);
    expect(cells('w-1')).toEqual(['rukfreg']);
  });

  it('goes away while something is searched for', async () => {
    const { doc } = mount();
    await open(unsplit(doc));
    const box = pop().querySelector('.igt-vocab-pop__search');
    box.value = 'zzz';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(row('Split:')).toBeUndefined();
    expect(pop().textContent).toContain('No matches');
  });

  it('is not offered on a word with its own entry, a linked one, or a split one', async () => {
    const own = [...ITEMS, { id: 'i-own', form: 'Rukfreg', metadata: {} }];
    const { doc } = mount({ items: own });
    await open(unsplit(doc));
    expect(row('Split:')).toBeUndefined();
    editor.destroy();
    host.remove();

    const other = mount().doc;
    await other.linkVocab(unsplit(other), 'i-aa');
    await settle(4);
    expect(editor._splitRow(unsplit(other))).toBeNull();
    expect(editor._splitRow('m-2')).toBeNull();
  });

  it('is not offered where nothing can be written', () => {
    const { doc } = mount({ readOnly: true });
    expect(editor._splitRow(unsplit(doc))).toBeNull();
  });
});
