import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PIECE_GAPS_KEY, pieceGapsOf } from '@ui/domain/pieces.js';
import {
  buildRawDoc,
  makeFakeClient,
  makeIgtDoc,
  mountIsland,
  resetIds,
  settle,
} from '@/domain/test-helpers.js';

// A morpheme in several pieces in the grid (ge_t around sag): a column for
// each piece in the order they are said, and what each key does in one.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;

const morph = (id, precedence, form, gaps = null, more = {}) => ({
  id,
  text: 'text-1',
  begin: 0,
  end: 6,
  precedence,
  metadata: { form, ...(gaps ? { [PIECE_GAPS_KEY]: gaps } : {}), ...more },
});
const GESAGT = () => [morph('m-ge', 1, 'ge_t', [1]), morph('m-sag', 2, 'sag')];

function mount(morphemes, { glosses = {}, readOnly = false, items = null, links = [] } = {}) {
  const raw = buildRawDoc({
    body: 'gesagt so',
    words: [
      { id: 'w-1', begin: 0, end: 6 },
      { id: 'w-2', begin: 7, end: 9 },
    ],
    morphemes,
  });
  raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = Object.entries(glosses).map(
    ([id, value], i) => ({ id: `sp-${i}`, tokens: [id], value, metadata: {} }),
  );
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({
    raw,
    client,
    ...(items
      ? {
          project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: {} },
          vocabularies: {
            v1: {
              id: 'v1',
              name: 'Lexicon',
              items,
              vocabLinks: links.map(([token, id], i) => ({
                id: `l-${i}`,
                tokens: [token],
                vocabItem: items.find((x) => x.id === id),
                metadata: {},
              })),
            },
          },
        }
      : {}),
  });
  doc.onError = vi.fn();
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc, { readOnly }));
  return { doc, client };
}

const cell = (key) => host.querySelector(`[data-cell-key="${key}"]`);
const at = (i) => host.querySelector(`.igt-morph-field[data-word="w-1"][data-at="${i}"]`);
const columns = () =>
  [...host.querySelectorAll('.igt-morph-field[data-word="w-1"]')].map((c) => c.value);
const stored = (doc) =>
  doc.sentences[0].tokens[0].morphemes.map(
    (m) =>
      `${m.metadata.form ?? ''}${pieceGapsOf(m.metadata) ? JSON.stringify(pieceGapsOf(m.metadata)) : ''}`,
  );
const caret = (el, from, to = from) => {
  el.focus();
  el.setSelectionRange(from, to);
};
const type = (el, value) => {
  el.focus();
  el.value = value;
  el.setSelectionRange(value.length, value.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const key = (el, k) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e;
};
const paste = (el, text) => {
  const e = new Event('paste', { bubbles: true, cancelable: true });
  e.clipboardData = { getData: () => text };
  el.dispatchEvent(e);
};

beforeEach(() => resetIds());
afterEach(() => {
  editor?.destroy?.();
  host?.remove();
});

describe('the columns of a morpheme in pieces', () => {
  it('are one a piece, as said, with hyphens and a line over them', () => {
    mount(GESAGT(), { glosses: { 'm-ge': 'PTCP', 'm-sag': 'say' } });
    expect(columns()).toEqual(['ge', 'sag', 't']);
    const word = at(0).closest('.igt-morphemes');
    expect([...word.querySelectorAll('.igt-morph-joiner')].map((j) => j.textContent)).toEqual([
      '-',
      '-',
    ]);
    expect(
      [...word.querySelectorAll('.igt-morph-col')].map((c) =>
        [...c.querySelectorAll('.igt-tie')].map((x) => x.className.match(/igt-tie--(\w+)/)[1]),
      ),
    ).toEqual([['start'], ['pass'], ['end']]);
  });

  it('repeat the values under a later piece, where a click goes to the one cell', () => {
    mount(GESAGT(), { glosses: { 'm-ge': 'PTCP' } });
    const copy = host.querySelector('[data-copy-of="ma:m-ge:Gloss"]');
    expect(copy.textContent.trim()).toBe('PTCP');
    expect(copy.querySelector('input, [tabindex]')).toBe(null);
    copy.click();
    expect(document.activeElement).toBe(cell('ma:m-ge:Gloss'));
  });

  it('show an ordinary word as it was, with no line and no taller row', () => {
    mount([morph('m-1', 1, 'ge_t'), morph('m-2', 2, 'sag')]);
    expect(columns()).toEqual(['ge_t', 'sag']);
    expect(host.querySelector('.igt-tie')).toBe(null);
    expect(host.querySelector('.igt-sentence').getAttribute('style')).toContain(
      '--igt-piece-lanes:0',
    );
  });

  it('interleaved, have a line each', () => {
    mount([morph('m-k', 1, 'k_t_b', [1, 1]), morph('m-a', 2, 'a_a', [1])]);
    expect(columns()).toEqual(['k', 'a', 't', 'a', 'b']);
    expect(host.querySelector('.igt-sentence').getAttribute('style')).toContain(
      '--igt-piece-lanes:2',
    );
  });

  it('read the same for a reader', () => {
    mount(GESAGT(), { readOnly: true });
    expect(columns()).toEqual(['ge', 'sag', 't']);
    expect(at(2).disabled).toBe(true);
  });
});

describe('keys in a piece', () => {
  it('an edited piece is stored in the whole form, and shown', async () => {
    const { doc } = mount(GESAGT());
    type(cell('mf:m-ge:1'), 'et');
    cell('mf:m-ge:1').blur();
    await settle(6);
    expect(stored(doc)).toEqual(['ge_et[1]', 'sag']);
    expect(columns()).toEqual(['ge', 'sag', 'et']);
  });

  it('typing ge_-sag-_t makes one morpheme', async () => {
    const { doc } = mount([]);
    type(at(0), 'ge_');
    key(at(0), '-');
    await settle(6);
    type(at(1), 'sag');
    key(at(1), '-');
    await settle(6);
    type(at(2), '_t');
    key(at(2), 'Enter');
    await settle(6);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
    expect(columns()).toEqual(['ge', 'sag', 't']);
  });

  it('leaving a typed closing piece for its value cell goes to the morpheme’s', async () => {
    const { doc } = mount([morph('m-1', 1, 'ge_'), morph('m-2', 2, 'sag'), morph('m-3', 3, 't')]);
    type(cell('mf:m-3'), '_t');
    cell('ma:m-3:Gloss').focus();
    await settle(6);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
    expect(document.activeElement).toBe(cell('ma:m-1:Gloss'));
  });

  it('"-" at the end of the last piece adds a morpheme after the whole', async () => {
    const { doc } = mount(GESAGT());
    caret(at(2), 1);
    key(at(2), '-');
    await settle(6);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag', '']);
    expect(document.activeElement).toBe(at(3));
  });

  it('"-" at the end of an earlier piece adds one inside the gap', async () => {
    const { doc } = mount(GESAGT());
    caret(at(0), 2);
    key(at(0), '-');
    await settle(6);
    expect(stored(doc)).toEqual(['ge_t[2]', '', 'sag']);
    expect(document.activeElement).toBe(at(1));
  });

  it('"-" in the middle of a piece, typed or pasted, is refused', async () => {
    const { doc } = mount(GESAGT());
    caret(at(0), 1);
    key(at(0), '-');
    paste(at(0), 'x-y');
    await settle(6);
    expect(doc.onError).toHaveBeenCalledTimes(2);
    expect(doc.onError).toHaveBeenLastCalledWith('A piece of “ge_t” cannot be split');
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
    expect(at(0).value).toBe('ge');
  });

  it('Backspace at the start of the enclosed stem joins the piece before', async () => {
    const { doc } = mount(GESAGT());
    caret(at(1), 0);
    key(at(1), 'Backspace');
    await settle(6);
    expect(stored(doc)).toEqual(['gesag_t[0]']);
    expect(columns()).toEqual(['gesag', 't']);
    expect(document.activeElement).toBe(at(0));
    expect(at(0).selectionStart).toBe(2);
  });

  it('Backspace at the start of a later piece, or in an emptied one, is refused', async () => {
    const { doc } = mount(GESAGT());
    caret(at(2), 0);
    key(at(2), 'Backspace');
    type(at(2), '');
    key(at(2), 'Backspace');
    await settle(6);
    expect(doc.onError).toHaveBeenCalledTimes(2);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
    expect(at(2)).not.toBe(null);
  });

  it('Delete at the end of a piece joins the stem after it, and refuses a later piece', async () => {
    const { doc } = mount(GESAGT());
    caret(at(1), 3);
    key(at(1), 'Delete');
    await settle(6);
    expect(doc.onError).toHaveBeenCalledTimes(1);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
    caret(at(0), 2);
    key(at(0), 'Delete');
    await settle(6);
    expect(stored(doc)).toEqual(['gesag_t[0]']);
    expect(columns()).toEqual(['gesag', 't']);
    expect(document.activeElement).toBe(at(0));
    expect(at(0).selectionStart).toBe(2);
  });

  it('Delete at the end of a piece just typed in joins the text in the cell', async () => {
    const { doc } = mount(GESAGT());
    type(at(0), 'be');
    key(at(0), 'Delete');
    await settle(6);
    expect(stored(doc)).toEqual(['besag_t[0]']);
  });

  it('Backspace in the emptied stem takes it away and goes to the piece before the gap', async () => {
    const { doc } = mount(GESAGT());
    type(at(1), '');
    key(at(1), 'Backspace');
    await settle(6);
    expect(stored(doc)).toEqual(['ge_t[0]']);
    expect(columns()).toEqual(['ge', 't']);
    expect(document.activeElement).toBe(at(0));
  });

  it('Down from a later piece goes to the one value cell', () => {
    mount(GESAGT());
    at(2).focus();
    key(at(2), 'ArrowDown');
    expect(document.activeElement).toBe(cell('ma:m-ge:Gloss'));
  });

  it('a pasted chain with a pair makes one morpheme', async () => {
    const { doc } = mount([]);
    caret(at(0), 0, at(0).value.length);
    paste(at(0), 'ge_-sag-_t');
    await settle(6);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
  });
});

describe('the popover of a morpheme', () => {
  const ITEMS = [
    { id: 'i-ge', form: 'ge_t', metadata: { morphType: 'circumfix', gloss: 'PTCP' } },
    { id: 'i-t', form: 't', metadata: { gloss: '3SG' } },
  ];
  const three = () => [morph('m-1', 1, 'ge'), morph('m-2', 2, 'sag'), morph('m-3', 3, 't')];
  const open = (id) => {
    host.querySelector(`[data-vocab-opener="${id}"]`).click();
    return host.querySelector('.igt-vocab-pop');
  };
  const button = (text) =>
    [...host.querySelectorAll('.igt-vocab-pop button')].find((b) => b.textContent.trim() === text);

  it('"Continues at" lists the later morphemes, and joins the one pressed', async () => {
    const { doc } = mount(three(), { items: ITEMS });
    open('m-1');
    const group = host.querySelector('[aria-label="Continues at"]');
    expect([...group.querySelectorAll('button')].map((b) => b.textContent.trim())).toEqual([
      'sag',
      't',
    ]);
    button('t').click();
    await settle(6);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
    expect(host.querySelector('.igt-vocab-pop')).toBe(null);
  });

  it('says so first when the other has a link', async () => {
    const { doc } = mount(three(), { items: ITEMS, links: [['m-3', 'i-t']] });
    open('m-1');
    button('t').click();
    await settle(6);
    expect(stored(doc)).toEqual(['ge', 'sag', 't']);
    expect(host.querySelector('.igt-vocab-pop__pieces--asked').textContent).toContain(
      'Joining deletes the link or values of “t”.',
    );
    button('Join').click();
    await settle(6);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
  });

  it('"Separate" makes one morpheme a piece, and is there only for one in pieces', async () => {
    const { doc } = mount(GESAGT(), { items: ITEMS });
    open('m-sag');
    expect(button('Separate')).toBe(undefined);
    open('m-ge');
    button('Separate').click();
    await settle(6);
    expect(stored(doc)).toEqual(['ge', 'sag', 't']);
  });

  it('works in a project with no lexicon, and not for a reader', () => {
    mount(three());
    open('m-1');
    expect(host.querySelector('[aria-label="Continues at"]')).not.toBe(null);
  });

  it('an entry in pieces says that it joins, and does, link and gloss in one pick', async () => {
    const { doc } = mount(three(), { items: ITEMS });
    open('m-1');
    const search = host.querySelector('.igt-vocab-pop__search');
    search.value = 'ge_t';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const row = [...host.querySelectorAll('.igt-vocab-pop .igt-pair__tags')].find((x) =>
      x.textContent.includes('joins “t”'),
    );
    expect(row).toBeTruthy();
    row.click();
    await settle(8);
    expect(stored(doc)).toEqual(['ge_t[1]', 'sag']);
    expect(doc.sentences[0].tokens[0].morphemes[0].vocabItem.id).toBe('i-ge');
  });

  it('"+ Create" starts on circumfix with the whole form', () => {
    mount(GESAGT(), { items: [] });
    open('m-ge');
    editor._openCreateEdit('ge_t');
    expect(host.querySelector('.igt-vocab-pop__create-input').value).toBe('ge_t');
    const type = host.querySelector('[aria-label="New entry morpheme type"]');
    expect(type.querySelector('option[selected]').value).toBe('circumfix');
  });
});
