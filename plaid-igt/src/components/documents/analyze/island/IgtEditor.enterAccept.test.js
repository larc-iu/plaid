import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { notifyError } from '@/utils/feedback';

// Plain Enter on a cell holding a written value that awaits review accepts
// that one cell and moves on as Enter always does (Luke, 2026-12-07). The
// rest of the word stays as it was, and Ctrl+Enter still takes the word.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

const MACHINE = { prov: 'inferred', provSource: 'service:x' };
const ANN = { id: 'ann@x.com', isAdmin: false };
const CONTRIBUTED = { prov: 'contributed', provSource: 'user:ann@x.com' };
const LEIPZIG = {
  delimiters: '.',
  mode: 'closed',
  values: [{ value: 'PL' }, { value: '1SG' }, { value: 'NOM' }],
};

let host;
let editor;

const layer = (raw, id) =>
  raw.textLayers[0].tokenLayers.flatMap((tl) => tl.spanLayers || []).find((sl) => sl.id === id);

// "the cat": w-1 carries a POS and its morpheme m-1 a gloss and a form, all
// with `meta`, and sentence s-1 a translation with `sentMeta`.
function mount({
  meta = MACHINE,
  formMeta = meta,
  sentMeta = meta,
  gloss = 'DEF',
  contributor = false,
  tagset = null,
} = {}) {
  const raw = buildRawDoc({
    morphemes: [
      {
        id: 'm-1',
        text: 'text-1',
        begin: 0,
        end: 3,
        precedence: 1,
        metadata: { form: 'the', ...(formMeta ?? {}) },
      },
      { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} },
    ],
  });
  const with_ = (m) => (m ? { metadata: { ...m } } : {});
  layer(raw, 'wsl-0').spans.push({ id: 'pos-1', tokens: ['w-1'], value: 'DET', ...with_(meta) });
  layer(raw, 'msl-0').spans.push({ id: 'gl-1', tokens: ['m-1'], value: gloss, ...with_(meta) });
  layer(raw, 'ssl-0').spans.push({
    id: 'tr-1',
    tokens: ['s-1'],
    value: 'the cat',
    ...with_(sentMeta),
  });
  const igt = tagset ? { tagsets: { Leipzig: tagset } } : {};
  if (tagset) layer(raw, 'msl-0').config.igt.tagset = 'Leipzig';
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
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
  ({ host, editor } = mountIsland(doc));
  return { doc, client };
}

const cell = (key) => host.querySelector(`[data-cell-key="${key}"]`);
const translation = () => host.querySelector('textarea[data-cell-key^="sa:s-1:"]');
const key = (el, k, init = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
};
const type = (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const patches = (client) =>
  client.calls.filter((c) => c.kind === 'spans.patchMetadata' || c.kind === 'tokens.patchMetadata');

const word = (doc) => doc.sentences[0].tokens[0];
const stamps = (doc) => ({
  pos: word(doc).annotations.POS.metadata,
  gloss: word(doc).morphemes[0].annotations.Gloss.metadata,
  form: word(doc).morphemes[0].metadata,
  translation: doc.sentences[0].annotations.Translation.metadata,
});

beforeEach(() => {
  resetIds();
  vi.mocked(notifyError).mockClear();
});
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('plain Enter on an unchanged machine value', () => {
  // Each cell kind: its key, the entity the confirm patches, and the stamp
  // that must come out confirmed while the others stay as they were.
  const kinds = {
    gloss: { el: () => cell('ma:m-1:Gloss'), patch: ['spans.patchMetadata', 'gl-1'] },
    POS: { el: () => cell('wa:w-1:POS'), patch: ['spans.patchMetadata', 'pos-1'] },
    form: { el: () => cell('mf:m-1'), patch: ['tokens.patchMetadata', 'm-1'] },
    translation: { el: translation, patch: ['spans.patchMetadata', 'tr-1'] },
  };
  const stampOf = { gloss: 'gloss', POS: 'pos', form: 'form', translation: 'translation' };

  it.each(Object.keys(kinds))('%s: confirms that one cell only', async (name) => {
    const k = kinds[name];
    const { doc, client } = mount();
    const el = k.el();
    el.focus();
    const e = key(el, 'Enter');
    await settle(6);
    expect(e.defaultPrevented).toBe(true);
    const sent = patches(client);
    expect(sent.map((c) => [c.kind, c.args[0]])).toEqual([k.patch]);
    expect(sent[0].args[1]).toEqual([{ op: 'set', path: ['provConfirmed'], value: true }]);
    const now = stamps(doc);
    for (const [kind, s] of Object.entries(now)) {
      if (kind === stampOf[name]) expect(s).toMatchObject({ ...MACHINE, provConfirmed: true });
      else expect(s.provConfirmed).toBeUndefined();
    }
    // No value write: the value stays as it was.
    expect(client.calls.some((c) => /^spans\.(create|update)$/.test(c.kind))).toBe(false);
  });

  it.each(Object.keys(kinds))('%s: is one review operation', async (name) => {
    const { client } = mount();
    const el = kinds[name].el();
    el.focus();
    key(el, 'Enter');
    await settle(6);
    const begun = client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args[1]);
    expect(begun).toEqual([{ kind: 'review' }]);
  });

  it('moves on as Enter does on a plain cell', async () => {
    for (const meta of [MACHINE, null]) {
      mount({ meta });
      const nav = vi.spyOn(editor, '_navMove');
      const el = cell('ma:m-1:Gloss');
      el.focus();
      key(el, 'Enter');
      expect(nav).toHaveBeenCalledWith(el, 'next');
      nav.mockRestore();
      editor.destroy();
      host.remove();
    }
    editor = null;
    host = null;
  });

  it('leaves a sentence field as Enter does', async () => {
    mount();
    const el = translation();
    el.focus();
    key(el, 'Enter');
    await settle(6);
    expect(document.activeElement).not.toBe(el);
  });

  it('pulses the one cell', async () => {
    mount();
    const el = cell('ma:m-1:Gloss');
    const wrap = el.closest('.igt-morph-cell');
    el.focus();
    key(el, 'Enter');
    expect(wrap.classList.contains('igt-confirmed')).toBe(true);
    expect(host.querySelector('[data-word-col="w-1"]').classList.contains('igt-confirmed')).toBe(
      false,
    );
  });

  it('then Ctrl+Enter accepts the rest of the word', async () => {
    const { doc } = mount();
    const el = cell('ma:m-1:Gloss');
    el.focus();
    key(el, 'Enter');
    await settle(6);
    expect(stamps(doc).pos.provConfirmed).toBeUndefined();
    const pos = cell('wa:w-1:POS');
    pos.focus();
    key(pos, 'Enter', { ctrlKey: true });
    await settle(6);
    const now = stamps(doc);
    expect(now.pos.provConfirmed).toBe(true);
    expect(now.form.provConfirmed).toBe(true);
  });
});

describe('plain Enter that accepts nothing', () => {
  it('commits a changed value, which becomes the person’s, and confirms nothing', async () => {
    const { doc, client } = mount();
    const confirm = vi.spyOn(doc, 'confirmWordCell');
    const el = cell('ma:m-1:Gloss');
    el.focus();
    type(el, 'the');
    key(el, 'Enter');
    await settle(6);
    expect(confirm).not.toHaveBeenCalled();
    const gloss = word(doc).morphemes[0].annotations.Gloss;
    expect(gloss.value).toBe('the');
    expect(gloss.metadata?.prov).toBeUndefined();
    expect(gloss.metadata?.provConfirmed).toBeUndefined();
    expect(client.calls.some((c) => c.kind === 'spans.update')).toBe(true);
  });

  it('commits a changed translation and confirms nothing', async () => {
    const { doc } = mount();
    const confirm = vi.spyOn(doc, 'confirmSentenceSpan');
    const el = translation();
    el.focus();
    type(el, 'that cat');
    key(el, 'Enter');
    await settle(6);
    expect(confirm).not.toHaveBeenCalled();
    expect(doc.sentences[0].annotations.Translation.value).toBe('that cat');
  });

  it.each([
    ['a plain value', null],
    ['a confirmed value', { ...MACHINE, provConfirmed: true }],
  ])('writes nothing on %s', async (_, meta) => {
    const { client } = mount({ meta });
    for (const el of [cell('ma:m-1:Gloss'), cell('wa:w-1:POS'), cell('mf:m-1'), translation()]) {
      el.focus();
      key(el, 'Enter');
    }
    await settle(6);
    expect(patches(client)).toEqual([]);
  });

  it('Shift+Enter accepts nothing', async () => {
    const { client } = mount();
    const el = cell('ma:m-1:Gloss');
    el.focus();
    key(el, 'Enter', { shiftKey: true });
    await settle(6);
    expect(patches(client)).toEqual([]);
  });

  it('does nothing in a read-only grid', async () => {
    const { doc, client } = mount();
    const confirm = vi.spyOn(doc, 'confirmWordCell');
    editor.setReadOnly(true);
    await settle(2);
    for (const el of [cell('ma:m-1:Gloss'), cell('mf:m-1')]) key(el, 'Enter');
    await settle(6);
    expect(confirm).not.toHaveBeenCalled();
    expect(patches(client)).toEqual([]);
  });

  it('names a value its closed list refuses and stays', async () => {
    const { doc, client } = mount({ gloss: '1SG.ABL', tagset: LEIPZIG });
    const confirm = vi.spyOn(doc, 'confirmWordCell');
    const el = cell('ma:m-1:Gloss');
    el.focus();
    const nav = vi.spyOn(editor, '_navMove');
    const e = key(el, 'Enter');
    await settle(6);
    expect(e.defaultPrevented).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(nav).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError.mock.calls[0][0]).toContain('"ABL"');
    expect(notifyError.mock.calls[0][1]).toBe('Nothing accepted in Gloss');
    expect(document.activeElement).toBe(el);
    expect(patches(client)).toEqual([]);
  });
});

describe('plain Enter on a person’s value its closed list refuses', () => {
  // Only a value awaiting review is accepted, so only one is refused: a
  // person's off-list value is no accept, and Enter moves on as it always did.
  it('says nothing, writes nothing and moves on', async () => {
    const { client } = mount({ meta: null, gloss: '1SG.ABL', tagset: LEIPZIG });
    const el = cell('ma:m-1:Gloss');
    const wrap = el.closest('.igt-morph-cell');
    el.focus();
    const nav = vi.spyOn(editor, '_navMove');
    key(el, 'Enter');
    await settle(6);
    expect(notifyError).not.toHaveBeenCalled();
    expect(wrap.classList.contains('igt-confirmed')).toBe(false);
    expect(patches(client)).toEqual([]);
    expect(client.calls.some((c) => /^spans\.(create|update|delete)$/.test(c.kind))).toBe(false);
    expect(nav).toHaveBeenCalledWith(el, 'next');
  });
});

describe('a contributor’s plain Enter', () => {
  it('marks a machine value contributed, as their Ctrl+Enter does', async () => {
    const { doc } = mount({ contributor: true });
    const el = cell('ma:m-1:Gloss');
    el.focus();
    key(el, 'Enter');
    await settle(6);
    const now = stamps(doc);
    expect(now.gloss).toMatchObject(CONTRIBUTED);
    expect(now.gloss.provConfirmed).toBeUndefined();
    expect(now.pos).toMatchObject(MACHINE);
  });

  it('leaves contributed work for a verifier', async () => {
    const { client } = mount({ contributor: true, meta: CONTRIBUTED });
    const el = cell('ma:m-1:Gloss');
    el.focus();
    key(el, 'Enter');
    await settle(6);
    expect(patches(client)).toEqual([]);
  });
});

describe('a verifier’s plain Enter on contributed work', () => {
  it('confirms it', async () => {
    const { doc } = mount({ meta: CONTRIBUTED });
    const el = cell('ma:m-1:Gloss');
    el.focus();
    key(el, 'Enter');
    await settle(6);
    expect(stamps(doc).gloss).toMatchObject({ ...CONTRIBUTED, provConfirmed: true });
    expect(stamps(doc).pos.provConfirmed).toBeUndefined();
  });
});

describe('the tooltip of a reviewable cell', () => {
  it('names Enter for the cell and the accept key for the word', () => {
    mount();
    expect(cell('ma:m-1:Gloss').title).toBe(
      'DEF: machine-made, unverified. Edit to fix, Enter to accept it, Ctrl+Enter to accept the whole word',
    );
    expect(cell('mf:m-1').title).toBe(
      'the: machine-made, unverified. Edit to fix, Enter to accept it, Ctrl+Enter to accept the whole word',
    );
  });

  it('names both keys on a sentence field, each accepting it as is', () => {
    mount();
    expect(translation().title).toBe(
      'the cat: machine-made, unverified. Edit to fix, Enter or Ctrl+Enter to accept it as is',
    );
  });
});
