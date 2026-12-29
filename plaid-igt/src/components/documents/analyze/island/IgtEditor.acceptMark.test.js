import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { keys } from '@/lib/keymap.js';
import { notifyError } from '@/utils/feedback';

// The check mark that accepts a word (acceptMark.js): beside the word pointed
// at or worked in while something stored on it awaits review by this writer,
// and a press does what Ctrl+Enter does without moving on. The same mark is
// after a sentence field's value.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

const MACHINE = { prov: 'inferred', provSource: 'service:x' };
const ACCEPTED = { ...MACHINE, provConfirmed: true };
const ANN = { id: 'ann@x.com', isAdmin: false };
const CONTRIBUTED = { prov: 'contributed', provSource: 'user:ann@x.com' };
const CLOSED = { delimiters: '', mode: 'closed', values: [{ value: 'N' }] };

let island;

const layer = (raw, id) =>
  raw.textLayers[0].tokenLayers.flatMap((tl) => tl.spanLayers || []).find((sl) => sl.id === id);

// "the cat": the gloss of "the" is accepted, its part of speech and its
// morpheme carry `meta`, as the sentence's translation does. "cat" is bare.
function mount({
  meta = MACHINE,
  contributor = false,
  tagset = null,
  readOnly = false,
  query = null,
} = {}) {
  const raw = buildRawDoc({
    morphemes: [
      {
        id: 'm-1',
        text: 'text-1',
        begin: 0,
        end: 3,
        precedence: 1,
        metadata: { form: 'the', ...(meta ?? {}) },
      },
      { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} },
    ],
  });
  const with_ = (m) => (m ? { metadata: { ...m } } : {});
  layer(raw, 'wsl-0').spans.push({ id: 'pos-1', tokens: ['w-1'], value: 'DET', ...with_(meta) });
  layer(raw, 'msl-0').spans.push({
    id: 'gl-1',
    tokens: ['m-1'],
    value: 'DEF',
    ...with_(meta && ACCEPTED),
  });
  layer(raw, 'ssl-0').spans.push({
    id: 'tr-1',
    tokens: ['s-1'],
    value: 'the cat',
    ...with_(meta),
  });
  const igt = tagset ? { tagsets: { Tags: tagset } } : {};
  if (tagset) layer(raw, 'wsl-0').config.igt.tagset = 'Tags';
  const client = makeFakeClient();
  client.query = query ?? (async () => ({ results: [] }));
  const doc = makeIgtDoc({
    raw,
    project: {
      id: 'proj-1',
      vocabs: [],
      config: { plaid: contributor ? { review: { users: [ANN.id] } } : {}, igt },
      maintainers: ['lead@x.com'],
      writers: [ANN.id],
    },
    client,
    user: contributor ? ANN : null,
  });
  client.documents.get = async () => doc.raw;
  island = mountIsland(doc, { readOnly });
  return { doc, client, editor: island.editor };
}

const $ = (selector) => island.host.querySelector(selector);
const cell = (key) => $(`[data-cell-key="${key}"]`);
const column = (id) => $(`[data-word-col="${id}"]`);
const marks = () => [...island.host.querySelectorAll('.igt-token-col .igt-accept')];
const markOf = (id) => column(id).querySelector('.igt-accept');
const translation = () => $('textarea[data-confirm-sentence="s-1"]');
const sentenceMark = () => $('.igt-sentence-anno .igt-accept');
const point = (el, pointerType = 'mouse') => {
  const e = new Event('pointerover', { bubbles: true });
  e.pointerType = pointerType;
  el.dispatchEvent(e);
};
// As a browser presses: focus moves only when the mousedown is let through.
const press = (el) => {
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  if (el.dispatchEvent(down)) document.activeElement.blur();
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
};
const acceptKey = (el) =>
  el.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }),
  );
const type = (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const sent = (client) =>
  client.calls.filter((c) => /^(spans|tokens|vocabLinks|batch)/.test(c.kind ?? ''));
const word = (doc) => doc.sentences[0].tokens[0];

beforeEach(() => {
  resetIds();
  vi.mocked(notifyError).mockClear();
});
afterEach(() => {
  island?.destroy();
  island = null;
  keys.setOverrides({});
});

describe('where the mark shows', () => {
  it('on the word pointed at and the word worked in, once when they are one', () => {
    mount();
    expect(marks()).toHaveLength(0);
    point(column('w-1'));
    expect(markOf('w-1')).not.toBeNull();
    point($('.igt-labels'));
    expect(marks()).toHaveLength(0);
    cell('ma:m-1:Gloss').focus();
    expect(markOf('w-1')).not.toBeNull();
    point(cell('wa:w-1:POS'));
    expect(marks()).toHaveLength(1);
    cell('ma:m-1:Gloss').blur();
    expect(marks()).toHaveLength(1);
    point($('.igt-labels'));
    expect(marks()).toHaveLength(0);
  });

  it('stands by the word’s form, before what the grid draws there', () => {
    const { editor } = mount();
    point(column('w-1'));
    const face = column('w-1').querySelector('.igt-vocab__face');
    expect(face.firstChild.contains(markOf('w-1'))).toBe(true);
    editor._render(true);
    expect(face.firstChild.contains(markOf('w-1'))).toBe(true);
    expect(face.textContent.trim()).toBe('the');
  });

  it('leaves no timer and no listener behind', () => {
    vi.useFakeTimers();
    try {
      const { editor } = mount();
      point(column('w-1'));
      const holder = editor._acceptHolders.pointer;
      const box = (left, right) => () => ({ left, right, top: 0, bottom: 100 });
      column('w-1').getBoundingClientRect = box(0, 50);
      holder.getBoundingClientRect = box(50, 70);
      const at = (el, type, clientX) => {
        const e = new Event(type, { bubbles: true });
        el.dispatchEvent(Object.assign(e, { pointerType: 'mouse', clientX, clientY: 50 }));
      };
      // Under the mark, over the next column: still the word's.
      at(column('w-2'), 'pointerover', 60);
      expect(editor._acceptAt.pointer).toBe('w-1');
      vi.advanceTimersByTime(300);
      at(column('w-2'), 'pointermove', 62);
      vi.advanceTimersByTime(300);
      expect(editor._acceptAt.pointer).toBe('w-1');
      vi.advanceTimersByTime(100);
      expect(editor._acceptAt.pointer).toBe('w-2');
      // Past the mark: the next word's at once.
      at(column('w-1'), 'pointerover', 10);
      at(column('w-2'), 'pointerover', 60);
      at(column('w-2'), 'pointermove', 71);
      expect(editor._acceptAt.pointer).toBe('w-2');
      at(column('w-1'), 'pointerover', 10);
      at(column('w-2'), 'pointerover', 60);
      const { host } = island;
      const off = vi.spyOn(editor.container, 'removeEventListener');
      const timers = vi.getTimerCount();
      island.destroy();
      island = null;
      expect(vi.getTimerCount()).toBeLessThan(timers);
      const gone = off.mock.calls.map(([type]) => type);
      for (const type of ['pointerover', 'pointerleave', 'pointermove', 'focusin', 'focusout']) {
        expect(gone).toContain(type);
      }
      expect(host.isConnected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('not on a word with nothing to accept, nor where a finger lands', () => {
    mount();
    point(column('w-2'));
    cell('wa:w-2:POS').focus();
    expect(marks()).toHaveLength(0);
    point(column('w-1'), 'touch');
    expect(marks()).toHaveLength(0);
  });

  it('not for a reader, and gone while a run holds the document', () => {
    const { editor } = mount();
    point(column('w-1'));
    expect(marks()).toHaveLength(1);
    expect(sentenceMark()).not.toBeNull();
    editor.setReadOnly(true);
    expect(marks()).toHaveLength(0);
    expect(sentenceMark()).toBeNull();
    editor.setReadOnly(false);
    expect(marks()).toHaveLength(1);
    expect(sentenceMark()).not.toBeNull();
  });

  it('on contributed work for a verifier, not for the contributor', () => {
    mount({ meta: CONTRIBUTED });
    point(column('w-1'));
    expect(marks()).toHaveLength(1);
    expect(sentenceMark()).not.toBeNull();
    island.destroy();
    mount({ meta: CONTRIBUTED, contributor: true });
    point(column('w-1'));
    expect(marks()).toHaveLength(0);
    expect(sentenceMark()).toBeNull();
  });

  it('names the word, and the key the person has bound', () => {
    keys.setOverrides({ 'analyze.accept': ['Alt+y'] });
    mount();
    point(column('w-1'));
    expect(markOf('w-1').title).toBe('Accept word · Alt+Y');
    expect(markOf('w-1').getAttribute('aria-label')).toBe('Accept the');
    expect(markOf('w-1').tabIndex).toBe(-1);
    expect(sentenceMark().title).toBe('Accept Translation · Alt+Y');
    expect(sentenceMark().getAttribute('aria-label')).toBe('Accept Translation of sentence 1');
  });
});

describe('a press on a word’s mark', () => {
  it.each([
    ['a verifier', {}],
    ['a contributor', { contributor: true }],
  ])('writes what Ctrl+Enter writes, for %s', async (_, opts) => {
    const byKey = mount(opts);
    cell('ma:m-1:Gloss').focus();
    acceptKey(cell('ma:m-1:Gloss'));
    await settle(6);
    const wanted = sent(byKey.client).map((c) => [c.kind, c.args]);
    const stamps = (doc) => [word(doc).annotations.POS.metadata, word(doc).morphemes[0].metadata];
    const now = stamps(byKey.doc);
    expect(wanted.length).toBeGreaterThan(0);
    island.destroy();

    const byMark = mount(opts);
    point(column('w-1'));
    press(markOf('w-1'));
    // Shown before the server answers, and the mark goes with it.
    expect(stamps(byMark.doc)).toEqual(now);
    expect(marks()).toHaveLength(0);
    await settle(6);
    expect(sent(byMark.client).map((c) => [c.kind, c.args])).toEqual(wanted);
  });

  it('leaves focus where it was, past the beat the key moves on after', async () => {
    vi.useFakeTimers();
    try {
      mount();
      cell('ma:m-1:Gloss').focus();
      press(markOf('w-1'));
      vi.advanceTimersByTime(1000);
      expect(document.activeElement).toBe(cell('ma:m-1:Gloss'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves what is typed in a cell of the word, and the caret stays', async () => {
    const { doc } = mount();
    const gloss = cell('ma:m-1:Gloss');
    gloss.focus();
    type(gloss, 'DEFINITE');
    gloss.setSelectionRange(3, 3);
    press(markOf('w-1'));
    await settle(6);
    expect(word(doc).morphemes[0].annotations.Gloss.value).toBe('DEFINITE');
    expect(word(doc).annotations.POS.metadata.provConfirmed).toBe(true);
    expect(document.activeElement).toBe(cell('ma:m-1:Gloss'));
    expect([gloss.value, gloss.selectionStart]).toEqual(['DEFINITE', 3]);
  });

  it('leaves what is typed in another word as it is', async () => {
    const { doc } = mount();
    const other = cell('ma:m-2:Gloss');
    other.focus();
    type(other, 'fel');
    point(column('w-1'));
    press(markOf('w-1'));
    await settle(6);
    expect(document.activeElement).toBe(cell('ma:m-2:Gloss'));
    expect(cell('ma:m-2:Gloss').value).toBe('fel');
    expect(word(doc).annotations.POS.metadata.provConfirmed).toBe(true);
  });

  it('refuses a value off a closed tagset, and goes to its cell', async () => {
    const { client } = mount({ tagset: CLOSED });
    point(column('w-1'));
    press(markOf('w-1'));
    await settle(6);
    expect(sent(client)).toEqual([]);
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notifyError).mock.calls[0][1]).toBe('Nothing accepted on this word');
    expect(document.activeElement).toBe(cell('wa:w-1:POS'));
    expect(marks()).toHaveLength(1);
  });

  it('gives the word focus when the mark itself had it', () => {
    mount();
    cell('wa:w-1:POS').focus();
    markOf('w-1').focus();
    press(markOf('w-1'));
    expect(column('w-1').contains(document.activeElement)).toBe(true);
  });
});

describe('a press on a sentence field’s mark', () => {
  it('accepts the value as it is', async () => {
    const { doc, client } = mount();
    press(sentenceMark());
    expect(doc.sentences[0].annotations.Translation.metadata).toEqual(ACCEPTED);
    expect(sentenceMark()).toBeNull();
    await settle(6);
    expect(sent(client).map((c) => c.args[0])).toEqual(['tr-1']);
  });

  it('saves a value typed over it, which is the person’s then', async () => {
    const { doc } = mount();
    translation().focus();
    type(translation(), 'that cat');
    press(sentenceMark());
    await settle(6);
    const span = doc.sentences[0].annotations.Translation;
    expect(span.value).toBe('that cat');
    expect(span.metadata?.prov).toBeUndefined();
    expect(document.activeElement).toBe(translation());
  });
});
