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

// The two rows of the link popover that change a word's morphemes: the split
// of an unsplit word into two lexicon entries, and "Clear morphemes".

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

  // Luke 2027-01-01: the "=" is the proclitic's, so `freg` is no enclitic.
  it.each([
    [
      'picked in the popover',
      async (doc) => {
        await open(word(doc, 0).morphemes[0].id);
        click(
          [...pop().querySelectorAll('.igt-vocab-pop__item')].find((b) =>
            b.textContent.includes('ruk'),
          ),
        );
      },
    ],
    [
      'accepted from the gray suggestion',
      async () => {
        host.querySelector('[data-word-col="w-1"] .igt-vocab__hint--guess').focus();
        key('Enter');
      },
    ],
  ])('a proclitic entry %s takes the enclitic type off the piece after it', async (_, link) => {
    const { doc } = mount();
    await open(unsplit(doc));
    click(row('Split: ruk=freg'));
    await settle(8);
    await link(doc);
    await settle(8);
    const [ruk, freg] = word(doc, 0).morphemes;
    expect([ruk.vocabItem?.id, ruk.morphType]).toEqual(['i-ruk', 'proclitic']);
    expect(freg.metadata).toEqual({ form: 'freg', equalsBefore: true });
    // The "=" still shows.
    expect(host.querySelector('[data-word-col="w-1"] .igt-morphemes').textContent).toContain('=');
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

describe('Clear morphemes', () => {
  const LABEL = 'Clear morphemes';
  const button = (text) =>
    [...(pop()?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === text);
  const question = () => pop()?.querySelector('[role="alert"]')?.textContent.trim() ?? null;
  // Pressed, and the question answered: a person glossed the second `a`.
  const make = () => {
    click(row(LABEL));
    click(button('Clear'));
  };

  it('asks first where a person glossed or linked a morpheme, and names what goes', async () => {
    const { doc, client } = mount();
    await open('w-2');
    expect(question()).toBeNull();
    client.calls.length = 0;
    click(row(LABEL));
    expect(question()).toBe(
      'Clearing the morphemes deletes the link to “a”, Gloss “3”, Gloss “x”.',
    );
    expect(client.calls).toEqual([]);
    expect(word(doc, 1).morphemes).toHaveLength(2);
    // Closed unanswered, it asks anew.
    key('Escape');
    await open('w-2');
    expect(question()).toBeNull();
    make();
    expect(cells('w-2')).toEqual(['aa']);
  });

  it('asks from the keyboard: Enter twice on the row deletes nothing', async () => {
    mount();
    await open('w-2');
    for (let i = 0; i < 20; i++) key('ArrowDown');
    expect(row(LABEL).className).toContain('is-active');
    key('Enter');
    key('Enter');
    expect(question()).toContain('Clearing the morphemes deletes');
    expect(row(LABEL).className).toContain('is-active');
    key('ArrowDown');
    expect(button('Clear').className).toContain('is-active');
    key('Enter');
    await settle(8);
    expect(cells('w-2')).toEqual(['aa']);
  });

  const MACHINE = { prov: 'inferred', provSource: 'service:x' };
  it.each([
    ['a machine’s link and values', MACHINE, MACHINE, false],
    ['a machine’s value somebody confirmed', { ...MACHINE, provConfirmed: true }, MACHINE, true],
    ['a contributor’s value', { prov: 'contributed', provSource: 'user:u' }, MACHINE, true],
    ['a person’s link', MACHINE, {}, true],
  ])('on %s', async (_, value, link, asks) => {
    const { doc } = mount();
    doc._applyRawPatch((next, info, vocabs) => {
      info.spanLayers.morpheme[0].spans.forEach((s) => (s.metadata = value));
      vocabs.v1.vocabLinks.forEach((l) => (l.metadata = link));
    });
    await settle(4);
    await open('w-2');
    click(row(LABEL));
    await settle(8);
    expect(question() !== null).toBe(asks);
    expect(cells('w-2')).toEqual(asks ? ['a', 'a'] : ['aa']);
  });

  it('leaves one morpheme spelled as the word, with no link and no values', async () => {
    const { doc, client } = mount();
    await open('w-2');
    client.calls.length = 0;
    make();
    // At once, before the server has answered.
    expect(cells('w-2')).toEqual(['aa']);
    await settle(8);
    const aa = word(doc, 1);
    expect(aa.morphemes.map((m) => [m.id, m.metadata, m.vocabItem])).toEqual([
      ['m-2', { form: 'aa' }, null],
    ]);
    expect(Object.values(aa.morphemes[0].annotations || {}).filter(Boolean)).toEqual([]);
    // The word's own value stays.
    expect(aa.annotations.POS.value).toBe('INTJ');
    // The gray suggestion is the whole word's entry.
    const gray = [...host.querySelectorAll('[data-word-col="w-2"] .igt-vocab__hint--guess')];
    expect(gray.map((el) => el.igtSuggest.vocabItemId)).toEqual(['i-aa']);
  });

  it('keeps the word’s own link', async () => {
    const { doc } = mount();
    await doc.linkVocab('w-2', 'i-aa');
    await settle(4);
    await open('w-2');
    make();
    await settle(8);
    expect(word(doc, 1).vocabItem.id).toBe('i-aa');
    expect(cells('w-2')).toEqual(['aa']);
  });

  it('is offered on a split word alone, and not where nothing can be written', async () => {
    mount();
    await open('w-1');
    expect(row('Respell')).toBeTruthy();
    expect(row(LABEL)).toBeUndefined();
    await open('m-2');
    expect(row(LABEL)).toBeUndefined();
    editor.destroy();
    host.remove();
    mount({ readOnly: true });
    expect(editor._oneMorphemeRows('w-2')).toEqual([]);
  });

  it('is not offered where the morphemes are hidden', () => {
    mount();
    editor._morphemesShown = () => false;
    expect(editor._oneMorphemeRows('w-2')).toEqual([]);
  });

  it('is offered in a project with no lexicon', async () => {
    mount({ vocab: false });
    await open('w-2');
    make();
    await settle(8);
    expect(cells('w-2')).toEqual(['aa']);
  });

  it('goes to a cell that is not saved, and joins nothing', async () => {
    mount();
    const cell = host.querySelector('.igt-morph-field[data-word="w-2"]');
    host.querySelector('[data-word-col="w-1"] .igt-field').focus();
    const ticket = editor._cells.sending(cell.dataset.cellKey, { saved: 'a', typed: 'typed' });
    editor._cells.settle(ticket, { landed: false, status: 500, readBack: true });
    await settle(2);
    expect(editor._cells.unsentOf(cell.dataset.cellKey)).toBeTruthy();
    await open('w-2');
    click(row(LABEL));
    await settle(4);
    expect(cells('w-2')).toHaveLength(2);
    expect(document.activeElement).toBe(cell);
    expect(notifyWarning).toHaveBeenCalledWith(
      'A cell of this word is not saved',
      'Nothing changed',
    );
  });
});
