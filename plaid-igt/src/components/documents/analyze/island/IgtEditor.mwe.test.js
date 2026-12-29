import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';

// Multi-word expressions in the interlinear editor: how a linked one draws,
// how words are gathered (Shift+click, Shift+arrows), what the popover does in
// expression mode, and how an existing one is changed. DOM interactions
// against the real IgtDocument and the in-memory fake client.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

let host;
let editor;

// "the cat sat down", one sentence, and a lexicon with a phrase entry.
function mount({
  links = [],
  maintainer = false,
  borrowed = false,
  extraItems = [],
  sentences,
} = {}) {
  const raw = buildRawDoc({
    body: 'the cat sat down',
    ...(sentences ? { sentences } : {}),
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 11 },
      { id: 'w-4', begin: 12, end: 16 },
    ],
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
        items: [
          { id: 'i-cat', form: 'cat', metadata: { morphType: 'stem' } },
          { id: 'i-sit', form: 'sit down', metadata: { morphType: 'phrase' } },
          { id: 'i-the', form: 'the', metadata: { morphType: 'stem' } },
          ...extraItems,
        ],
        vocabLinks: links,
      },
    },
    client,
  });
  client.documents.get = async () => doc.raw;
  // `borrowed`: the lexicon belongs to a project the user holds no role in.
  const rights = borrowed
    ? { canEditEntries: () => false }
    : maintainer
      ? { canEditEntries: () => true }
      : {};
  ({ host, editor } = mountIsland(doc, rights));
  return { doc, client };
}

const linkOver = (id, tokens, item = { id: 'i-sit', form: 'sit down' }, metadata) => ({
  id,
  tokens,
  vocabItem: { ...item, metadata: { morphType: 'phrase' } },
  ...(metadata ? { metadata } : {}),
});

const form = (wordId) => host.querySelector(`[data-word-col="${wordId}"] .igt-token-form`);
const pieces = (key) => [...host.querySelectorAll(`.igt-mwe[data-mwe="${key}"]`)];
const label = (key) => host.querySelector(`button.igt-mwe__label[data-vocab-opener="${key}"]`);
const popover = () => host.querySelector('.igt-vocab-pop');
const lanesOf = () => host.querySelector('.igt-sentence').style.getPropertyValue('--igt-mwe-lanes');
const selectedForms = () =>
  [...host.querySelectorAll('.igt-token-form.is-selected')].map(
    (el) => el.closest('[data-word-col]').dataset.wordCol,
  );

const click = (el, init = {}) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
const key = (el, k, init = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
};

beforeEach(() => resetIds());
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('a linked multi-word expression', () => {
  it('draws one bracket piece per member column, labelled with the entry form', () => {
    mount({ links: [linkOver('lk-1', ['w-3', 'w-4'])] });
    const ps = pieces('mwe:lk-1');
    expect(ps.map((p) => p.className)).toEqual(['igt-mwe igt-mwe--start', 'igt-mwe igt-mwe--end']);
    expect(ps[0].closest('[data-word-col]').dataset.wordCol).toBe('w-3');
    expect(label('mwe:lk-1').textContent.trim()).toBe('sit down');
    expect(lanesOf()).toBe('1');
    // The words' own chip slots are untouched.
    expect(host.querySelector('[data-word-col="w-3"] .igt-vocab__link')).not.toBeNull();
  });

  it('dots a skipped word and stacks an overlapping expression on a second lane', () => {
    mount({
      links: [
        linkOver('lk-1', ['w-1', 'w-3']),
        linkOver('lk-2', ['w-2', 'w-4'], { id: 'i-cat', form: 'cat' }),
      ],
    });
    expect(pieces('mwe:lk-1').map((p) => p.className)).toEqual([
      'igt-mwe igt-mwe--start',
      'igt-mwe igt-mwe--pass',
      'igt-mwe igt-mwe--end',
    ]);
    expect(pieces('mwe:lk-2').map((p) => p.style.getPropertyValue('--igt-lane'))).toEqual([
      '1',
      '1',
      '1',
    ]);
    expect(lanesOf()).toBe('2');
  });

  it('shows an auto-linked one in the machine style, and Enter on its label confirms it', async () => {
    const { doc, client } = mount({
      links: [
        linkOver('lk-1', ['w-3', 'w-4'], undefined, { prov: 'inferred', provSource: 'rule' }),
      ],
    });
    const lbl = label('mwe:lk-1');
    expect(lbl.classList.contains('igt-mwe__label--machine')).toBe(true);
    lbl.focus();
    key(lbl, 'Enter');
    await settle(4);
    expect(client.calls.some((c) => c.kind === 'vocabLinks.patchMetadata')).toBe(true);
    expect(doc.sentences[0].mwes[0].prov).toBe('verified');
    expect(label('mwe:lk-1').classList.contains('igt-mwe__label--verified')).toBe(true);
  });

  // H3-1: the word keys cover a machine expression the word is in, on every
  // member, as they cover the word's own link.
  describe('the word keys on a member of an auto-linked one', () => {
    const machine = () =>
      mount({
        links: [
          linkOver('lk-1', ['w-3', 'w-4'], undefined, { prov: 'inferred', provSource: 'rule' }),
        ],
      });
    const firstCell = (wordId) =>
      host.querySelector(`[data-word-col="${wordId}"] .igt-field[data-confirm-word]`);

    it('Ctrl+Enter accepts it', async () => {
      const feedback = await import('@/utils/feedback');
      feedback.notifyInfo.mockClear();
      const { doc, client } = machine();
      const c = firstCell('w-4');
      c.focus();
      key(c, 'Enter', { ctrlKey: true });
      await settle(4);
      expect(feedback.notifyInfo).not.toHaveBeenCalled();
      expect(client.calls.some((x) => x.kind === 'vocabLinks.patchMetadata')).toBe(true);
      expect(doc.sentences[0].mwes[0].prov).toBe('verified');
    });

    it('Ctrl+Backspace discards it', async () => {
      const { doc, client } = machine();
      const c = firstCell('w-3');
      c.focus();
      key(c, 'Backspace', { ctrlKey: true });
      await settle(4);
      expect(client.calls.map((x) => x.kind)).toContain('vocabLinks.delete');
      expect(doc.sentences[0].mwes).toEqual([]);
    });

    it('the review sweep stops on it', () => {
      machine();
      const c = firstCell('w-1');
      c.focus();
      key(c, 'ArrowDown', { ctrlKey: true, shiftKey: true });
      expect(document.activeElement.closest('[data-word-col]')?.dataset.wordCol).toBe('w-3');
    });
  });

  it('opens from its label with the entry marked linked, and unlink removes it', async () => {
    const { doc, client } = mount({ links: [linkOver('lk-1', ['w-3', 'w-4'])] });
    click(label('mwe:lk-1'));
    const pop = popover();
    expect(pop).not.toBeNull();
    expect(
      [...pop.querySelectorAll('.igt-vocab-pop__member')].map((m) =>
        m.textContent.replace(/\s+/g, ''),
      ),
    ).toEqual(['sat×', 'down×']);
    const linkedRow = pop.querySelector('.igt-vocab-pop__item.is-linked');
    expect(linkedRow.textContent).toContain('sit down');
    click(linkedRow.querySelector('.igt-vocab-pop__x'));
    await settle(4);
    expect(client.calls.map((c) => c.kind)).toContain('vocabLinks.delete');
    expect(doc.sentences[0].mwes).toEqual([]);
    expect(pieces('mwe:lk-1')).toEqual([]);
  });

  it('with + Create open, its Type row is the new entry’s, not the linked one’s (R56)', async () => {
    mount({ links: [linkOver('lk-1', ['w-3', 'w-4'])], maintainer: true });
    click(label('mwe:lk-1'));
    const linkedType = popover().querySelector('.igt-vocab-pop__type');
    expect(linkedType.textContent).toContain('Type (entry)');
    expect(linkedType.querySelector('select').disabled).toBe(false);
    click(popover().querySelector('.igt-vocab-pop__create'));
    await new Promise((r) => setTimeout(r, 300));
    expect(popover().querySelector('.igt-vocab-pop__create-input')).not.toBeNull();
    const row = popover().querySelector('.igt-vocab-pop__type');
    expect(row.textContent).not.toContain('(entry)');
    expect(row.querySelector('select').disabled).toBe(true);
    expect(row.querySelector('option[selected]').value).toBe('phrase');
  });

  it('shows a linked entry’s type, unchangeable, in a lexicon of another project', async () => {
    mount({ links: [linkOver('lk-1', ['w-3', 'w-4'])], borrowed: true });
    click(label('mwe:lk-1'));
    const row = popover().querySelector('.igt-vocab-pop__type');
    expect(row.querySelector('select').disabled).toBe(true);
    expect(row.title).toBe('Type of the linked lexicon entry, from another project');
  });

  it('choosing another entry relinks the same words', async () => {
    const { doc, client } = mount({ links: [linkOver('lk-1', ['w-3', 'w-4'])] });
    click(label('mwe:lk-1'));
    const row = [...popover().querySelectorAll('.igt-vocab-pop__item')].find((r) =>
      r.textContent.includes('cat'),
    );
    click(row);
    await settle(4);
    const create = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(create.args.slice(0, 2)).toEqual(['i-cat', ['w-3', 'w-4']]);
    // A verifier's link carries no stamp.
    expect(create.args[2]).toBeUndefined();
    expect(doc.sentences[0].mwes[0].item.id).toBe('i-cat');
  });
});

describe('gathering words into a multi-word expression', () => {
  it('Shift+click outlines the words and shows a pending bracket; Escape drops them', () => {
    mount();
    click(form('w-2'), { shiftKey: true });
    click(form('w-3'), { shiftKey: true });
    expect(selectedForms()).toEqual(['w-2', 'w-3']);
    expect(pieces('mwe:new').map((p) => p.className)).toEqual([
      'igt-mwe igt-mwe--start igt-mwe--pending',
      'igt-mwe igt-mwe--end igt-mwe--pending',
    ]);
    expect(lanesOf()).toBe('1');
    // The pending label took focus, so Enter can open the popover.
    expect(document.activeElement).toBe(label('mwe:new'));
    key(host, 'Escape');
    expect(selectedForms()).toEqual([]);
    expect(pieces('mwe:new')).toEqual([]);
    expect(lanesOf()).toBe('0');
  });

  it('a click on a gathered word drops it again, and the last one ends the gathering', () => {
    mount();
    click(form('w-1'), { shiftKey: true });
    click(form('w-2'));
    expect(selectedForms()).toEqual(['w-1', 'w-2']);
    click(form('w-1'));
    expect(selectedForms()).toEqual(['w-2']);
    click(form('w-2'));
    expect(selectedForms()).toEqual([]);
  });

  it('Shift+→ from a cell extends the selection, Ctrl+Shift+→ skips a word', () => {
    mount();
    const cell = host.querySelector('[data-cell-key="wa:w-1:POS"]');
    cell.focus();
    key(cell, 'ArrowRight', { shiftKey: true });
    expect(selectedForms()).toEqual(['w-1', 'w-2']);
    key(cell, 'ArrowRight', { shiftKey: true, ctrlKey: true });
    key(cell, 'ArrowRight', { shiftKey: true });
    expect(selectedForms()).toEqual(['w-1', 'w-2', 'w-4']);
    expect(pieces('mwe:new').map((p) => p.className)).toEqual([
      'igt-mwe igt-mwe--start igt-mwe--pending',
      'igt-mwe igt-mwe--mid igt-mwe--pending',
      'igt-mwe igt-mwe--pass igt-mwe--pending',
      'igt-mwe igt-mwe--end igt-mwe--pending',
    ]);
    // Focus stayed in the cell the whole time.
    expect(document.activeElement).toBe(cell);
  });

  // H-ANALYZE-5: the same Esc also put the cell back, so what was typed in it
  // was lost, and focus left the grid.
  it('Esc ends the gathering only, with the text typed in the cell kept', () => {
    mount();
    const cell = host.querySelector('[data-cell-key="wa:w-1:POS"]');
    cell.focus();
    cell.value = 'DOGS';
    cell.dispatchEvent(new Event('input', { bubbles: true }));
    cell.setSelectionRange(4, 4);
    key(cell, 'ArrowRight', { shiftKey: true });
    expect(selectedForms()).toEqual(['w-1', 'w-2']);
    key(cell, 'Escape');
    expect(selectedForms()).toEqual([]);
    expect(cell.value).toBe('DOGS');
    expect(document.activeElement).toBe(cell);
    // The next one is the cell's own.
    key(cell, 'Escape');
    expect(cell.value).toBe('');
    expect(document.activeElement).not.toBe(cell);
  });

  it('Cmd+Shift+→ skips a word too', () => {
    // Ctrl+Arrow is Mission Control on a Mac, so Cmd is the only key that can
    // carry this one there.
    mount();
    const cell = host.querySelector('[data-cell-key="wa:w-1:POS"]');
    cell.focus();
    key(cell, 'ArrowRight', { shiftKey: true });
    key(cell, 'ArrowRight', { shiftKey: true, metaKey: true });
    key(cell, 'ArrowRight', { shiftKey: true });
    expect(selectedForms()).toEqual(['w-1', 'w-2', 'w-4']);
  });

  // H5-6: a filled cell reached by click or Tab has its whole value selected,
  // and Shift+→ did nothing there until End collapsed the caret.
  it('Shift+→ gathers from a filled cell whose whole value is selected', () => {
    mount();
    const cell = host.querySelector('[data-cell-key="wa:w-2:POS"]');
    cell.focus();
    cell.value = 'NOUN';
    cell.setSelectionRange(0, 4);
    const e = key(cell, 'ArrowRight', { shiftKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(selectedForms()).toEqual(['w-2', 'w-3']);
  });

  it('Shift+← gathers from a filled cell whose whole value is selected', () => {
    mount();
    const cell = host.querySelector('[data-cell-key="wa:w-2:POS"]');
    cell.focus();
    cell.value = 'NOUN';
    cell.setSelectionRange(0, 4);
    key(cell, 'ArrowLeft', { shiftKey: true });
    expect(selectedForms()).toEqual(['w-1', 'w-2']);
  });

  it('Shift+→ gathers from a selection that runs to the end of the value', () => {
    mount();
    const cell = host.querySelector('[data-cell-key="wa:w-1:POS"]');
    cell.focus();
    cell.value = 'NOUN';
    cell.setSelectionRange(2, 4, 'forward');
    key(cell, 'ArrowRight', { shiftKey: true });
    expect(selectedForms()).toEqual(['w-1', 'w-2']);
  });

  it('inside a value Shift+→ is still text selection', () => {
    mount();
    const cell = host.querySelector('[data-cell-key="wa:w-1:POS"]');
    cell.focus();
    cell.value = 'NOUN';
    cell.setSelectionRange(1, 1);
    const e = key(cell, 'ArrowRight', { shiftKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(selectedForms()).toEqual([]);
  });

  it('Enter opens the popover in expression mode: members, phrase entries first, the joined form to create', () => {
    mount();
    click(form('w-3'), { shiftKey: true });
    click(form('w-4'), { shiftKey: true });
    key(label('mwe:new'), 'Enter');
    const pop = popover();
    expect(pop).not.toBeNull();
    expect(pop.getAttribute('aria-label')).toBe('Link words to lexicon');
    expect(
      [...pop.querySelectorAll('.igt-vocab-pop__member')].map((m) =>
        m.textContent.replace(/\s+/g, ''),
      ),
    ).toEqual(['sat×', 'down×']);
    const rows = [...pop.querySelectorAll('.igt-vocab-pop__item .igt-vocab-pop__form')].map((r) =>
      r.textContent.trim(),
    );
    expect(rows[0]).toBe('sit down');
    expect(pop.querySelector('.igt-vocab-pop__create').textContent).toContain('“sat down”');
    const type = pop.querySelector('.igt-vocab-pop__type select');
    expect(type.querySelector('option[selected]').value).toBe('phrase');
    expect(type.disabled).toBe(true);
  });

  // H2-14-3: a phrase entry listed first does not take the keyboard from an
  // untyped entry spelled exactly like the gathered words.
  it('starts on an untyped entry spelled like the gathered words, not on + Create', async () => {
    const { client } = mount({ extraItems: [{ id: 'i-satdown', form: 'sat down', metadata: {} }] });
    click(form('w-3'), { shiftKey: true });
    click(form('w-4'), { shiftKey: true });
    key(label('mwe:new'), 'Enter');
    const pop = popover();
    expect(pop.querySelector('.igt-vocab-pop__item.is-active')?.textContent).toContain('sat down');
    expect(pop.querySelector('.igt-vocab-pop__create').classList.contains('is-active')).toBe(false);
    key(pop.querySelector('.igt-vocab-pop__search'), 'Enter');
    await settle(4);
    expect(client.calls.some((c) => c.kind === 'vocabItems.create')).toBe(false);
    const create = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(create.args.slice(0, 2)).toEqual(['i-satdown', ['w-3', 'w-4']]);
  });

  // REV-G4-3: with a search typed, the keyboard starts on the top row drawn,
  // a multi-word expression above the single-word entries.
  it.each([
    ['sat', 'sat down hard'],
    ['down', 'sit down'],
  ])('with "%s" typed it starts on the top row, %s', (typed, top) => {
    mount({
      extraItems: [
        { id: 'i-sat', form: 'sat', metadata: { morphType: 'stem' } },
        { id: 'i-down', form: 'down', metadata: { morphType: 'stem' } },
        { id: 'i-sdh', form: 'sat down hard', metadata: { morphType: 'phrase' } },
      ],
    });
    click(form('w-3'), { shiftKey: true });
    click(form('w-4'), { shiftKey: true });
    key(label('mwe:new'), 'Enter');
    const box = popover().querySelector('.igt-vocab-pop__search');
    box.value = typed;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    const rows = [...popover().querySelectorAll('.igt-vocab-pop__item')];
    const active = popover().querySelector('.igt-vocab-pop__item.is-active');
    expect(active).toBe(rows[0]);
    expect(active.querySelector('.igt-vocab-pop__form').textContent.trim()).toBe(top);
  });

  it('with "kick" typed Enter links the expression entry, not the single word', async () => {
    const { client } = mount({
      extraItems: [
        { id: 'i-kick', form: 'kick', metadata: { morphType: 'stem' } },
        { id: 'i-ktb', form: 'kick the bucket', metadata: { morphType: 'phrase' } },
      ],
    });
    click(form('w-3'), { shiftKey: true });
    click(form('w-4'), { shiftKey: true });
    key(label('mwe:new'), 'Enter');
    const box = popover().querySelector('.igt-vocab-pop__search');
    box.value = 'kick';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    key(popover().querySelector('.igt-vocab-pop__search'), 'Enter');
    await settle(4);
    const create = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(create.args[0]).toBe('i-ktb');
  });

  it('picking an entry links the gathered words to it', async () => {
    const { doc, client } = mount();
    click(form('w-3'), { shiftKey: true });
    click(form('w-4'), { shiftKey: true });
    key(label('mwe:new'), 'Enter');
    const row = [...popover().querySelectorAll('.igt-vocab-pop__item')].find((r) =>
      r.textContent.includes('sit down'),
    );
    click(row);
    await settle(4);
    const create = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(create.args[0]).toBe('i-sit');
    expect(create.args[1]).toEqual(['w-3', 'w-4']);
    expect(doc.sentences[0].mwes[0].item.form).toBe('sit down');
    expect(selectedForms()).toEqual([]);
    expect(pieces('mwe:new')).toEqual([]);
    expect(label(`mwe:${doc.sentences[0].mwes[0].linkId}`).textContent.trim()).toBe('sit down');
  });

  it('creating an entry for skipped words still types it a phrase', async () => {
    const { doc, client } = mount();
    click(form('w-2'), { shiftKey: true });
    click(form('w-4'), { shiftKey: true });
    key(label('mwe:new'), 'Enter');
    click(popover().querySelector('.igt-vocab-pop__create'));
    click(popover().querySelector('.igt-vocab-pop__create-input'));
    await settle(4);
    const item = client.calls.find((c) => c.kind === 'vocabItems.create');
    expect(item.args.slice(0, 3)).toEqual(['v1', 'cat down', { morphType: 'phrase' }]);
    expect(doc.sentences[0].mwes[0].item.form).toBe('cat down');
  });

  it('the single-word popover offers to start an expression and lists the ones the word is in', () => {
    mount({ links: [linkOver('lk-1', ['w-3', 'w-4'])] });
    click(host.querySelector('[data-word-col="w-3"] .igt-vocab__link'));
    const rows = [...popover().querySelectorAll('.igt-vocab-pop__mwe')].map((r) =>
      r.textContent.replace(/\s+/g, ' ').trim(),
    );
    // The word's own Respell and Join rows follow them.
    expect(rows).toEqual([
      'In: sit down',
      'Gather into a multi-word expression',
      'Respell',
      'Join with next word',
    ]);
    click(popover().querySelectorAll('.igt-vocab-pop__mwe')[1]);
    expect(popover()).toBeNull();
    expect(selectedForms()).toEqual(['w-3']);
    expect(pieces('mwe:new')).toEqual([]);
    expect(label('mwe:new').textContent.trim()).toBe('add words…');
  });

  it('Shift+click while an expression is open re-covers it with the new words', async () => {
    const { doc, client } = mount({ links: [linkOver('lk-1', ['w-3', 'w-4'])] });
    click(label('mwe:lk-1'));
    click(form('w-2'), { shiftKey: true });
    await settle(4);
    expect(popover()).toBeNull();
    const create = client.calls.find((c) => c.kind === 'vocabLinks.create');
    expect(create.args[1]).toEqual(['w-2', 'w-3', 'w-4']);
    expect(doc.sentences[0].mwes[0].memberTokenIds).toEqual(['w-2', 'w-3', 'w-4']);
  });

  it('Shift+click on a word of another sentence leaves the open expression as it is and starts a selection there', async () => {
    const { doc, client } = mount({
      links: [linkOver('lk-1', ['w-3', 'w-4'])],
      sentences: [
        { id: 's-1', begin: 0, end: 7 },
        { id: 's-2', begin: 8, end: 16 },
      ],
    });
    click(label('mwe:lk-1'));
    click(form('w-2'), { shiftKey: true });
    await settle(4);
    expect(client.calls.filter((c) => c.kind.startsWith('vocabLinks.'))).toEqual([]);
    expect(doc.sentences[1].mwes[0].memberTokenIds).toEqual(['w-3', 'w-4']);
    expect(popover()).toBeNull();
    expect(selectedForms()).toEqual(['w-2']);
    expect(label('mwe:new')).not.toBeNull();
  });
});

describe('punctuation inside a multi-word expression', () => {
  // "the , cat" with the comma untokenized (a gap column), and "the cat ." with
  // the full stop tokenized but ignored by the project (an inert column).
  function mountWith({ body, words, ignore = false, link }) {
    const raw = buildRawDoc({ body, words });
    if (ignore) {
      const wordLayer = raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL');
      wordLayer.config.plaid.ignoredTokens = { type: 'unicodePunctuation', whitelist: [] };
    }
    const client = makeFakeClient();
    client.query = async () => ({ results: [] });
    const doc = makeIgtDoc({
      raw,
      project: { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      vocabularies: {
        v1: {
          id: 'v1',
          name: 'Lexicon',
          items: [
            { id: 'i-sit', form: 'the cat', metadata: { morphType: 'discontiguous phrase' } },
          ],
          vocabLinks: [link],
        },
      },
      client,
    });
    ({ host, editor } = mountIsland(doc));
    return doc;
  }

  it('a gap column between two members draws the dotted pass-through', () => {
    mountWith({
      body: 'the , cat',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 6, end: 9 },
      ],
      link: linkOver('lk-1', ['w-1', 'w-2']),
    });
    const gap = host.querySelector('.igt-gap-col .igt-mwe');
    expect(gap).not.toBeNull();
    expect(gap.className).toBe('igt-mwe igt-mwe--pass');
    expect(gap.dataset.mwe).toBe('mwe:lk-1');
  });

  it('an ignored punctuation token between two members draws it too', () => {
    mountWith({
      body: 'the , cat',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-p', begin: 4, end: 5 },
        { id: 'w-2', begin: 6, end: 9 },
      ],
      ignore: true,
      link: linkOver('lk-1', ['w-1', 'w-2']),
    });
    expect(host.querySelector('[data-word-col="w-p"]')).toBeNull();
    const gap = host.querySelector('.igt-gap-col .igt-mwe');
    expect(gap.className).toBe('igt-mwe igt-mwe--pass');
  });
});
