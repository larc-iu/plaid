import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { sameFormUnlinked } from '@/domain/linkEverywhere.js';

// With morphemes off, a word whose only (stored) morpheme carries a link and
// which has none of its own shows that link on its word chip (shownWordLink),
// and every action on the chip acts on it where it sits. The built-in
// auto-link puts a word's link there, so this is most links of a project
// that ran Auto-analyze. With morphemes on nothing changes.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

const MACHINE = { prov: 'inferred', provSource: 'builtin:autolink' };
const ITEMS = [
  { id: 'i-kai', form: 'kai', metadata: { gloss: 'go' } },
  { id: 'i-kei', form: 'kei', metadata: { gloss: 'walk' } },
];
const item = (id) => ITEMS.find((it) => it.id === id);

let host;
let editor;

// "kai kai": w-1's only morpheme m-1 is linked to kai (by a machine when
// `machine`), w-2 has no morpheme stored and no link. `links` replaces the
// default links, `morphemes` the stored morphemes, `wordGloss` gives w-1 a
// Gloss value.
function mount({ hidden = true, machine = false, links, morphemes, wordGloss } = {}) {
  const raw = buildRawDoc({
    body: 'kai kai',
    morphFields: [],
    wordFields: ['Gloss'],
    lexiconFields: { 'Word:Gloss': 'gloss' },
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
    ],
    morphemes: morphemes ?? [
      { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: {} },
    ],
  });
  const morphLayer = raw.textLayers[0].tokenLayers.find((tl) => tl.id === 'morphL');
  if (hidden) morphLayer.config = { ...morphLayer.config, igt: { showInAnalyze: false } };
  if (wordGloss) {
    const wordLayer = raw.textLayers[0].tokenLayers.find((tl) => tl.id === 'wordL');
    wordLayer.spanLayers[0].spans.push({ id: 'sp-1', tokens: ['w-1'], value: wordGloss });
  }
  const vocabularies = {
    v1: {
      id: 'v1',
      name: 'Lex',
      items: ITEMS,
      vocabLinks: links ?? [
        {
          id: 'l-1',
          tokens: ['m-1'],
          vocabItem: { id: 'i-kai', layer: 'v1', form: 'kai' },
          metadata: machine ? MACHINE : {},
        },
      ],
    },
  };
  // The vocabulary read answers as stored, for a reload after a refusal.
  const client = makeFakeClient({ vocabularies: structuredClone(vocabularies) });
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({
    raw,
    project: {
      id: 'proj-1',
      vocabs: [{ id: 'v1' }],
      config: { plaid: {} },
      maintainers: ['lead@x.com'],
    },
    vocabularies,
    client,
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc));
  return { doc, client };
}

const chip = (id) => host.querySelector(`[data-vocab-opener="${id}"]`);
const cell = (k) => host.querySelector(`[data-cell-key="${k}"]`);
const key = (el, k, init = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
};
const w = (doc, i) => doc.sentences[0].tokens[i];
// Every link in the document, as [token, entry].
const links = (doc) =>
  (doc.vocabularies.v1.vocabLinks || []).map((l) => [l.tokens.join('+'), l.vocabItem.id]);

beforeEach(() => resetIds());
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('morphemes off: a word shows its only morpheme’s link', () => {
  it('the word chip shows the link, and nothing is written by showing it', () => {
    const { doc, client } = mount();
    const writes = vi.spyOn(client, 'batched');
    expect(editor._morphemesShown()).toBe(false);
    expect(chip('w-1').textContent.trim()).toBe('kai');
    expect(chip('w-1').classList.contains('igt-vocab__hint')).toBe(true);
    expect(chip('w-2').textContent.trim()).toBe('link');
    expect(editor._linkTokenOf('w-1')).toBe('m-1');
    expect(editor._linkTokenOf('w-2')).toBe('w-2');
    expect(w(doc, 0).vocabItem).toBeNull();
    expect(writes).not.toHaveBeenCalled();
  });

  it('unlink removes the morpheme’s link', async () => {
    const { doc } = mount();
    await editor._toggleVocab('w-1', item('i-kai'), true);
    await settle(6);
    expect(links(doc)).toEqual([]);
    // Unlinked, the form shows its suggestion: the data cannot tell a link
    // removed on purpose from one never made.
    expect(chip('w-1').textContent.trim()).toBe('kai');
    expect(chip('w-1').classList.contains('igt-vocab__hint--guess')).toBe(true);
  });

  it('relink replaces the morpheme’s link and adds none to the word', async () => {
    const { doc } = mount();
    await editor._toggleVocab('w-1', item('i-kei'), false);
    await settle(6);
    expect(links(doc)).toEqual([['m-1', 'i-kei']]);
    expect(w(doc, 0).vocabItem).toBeNull();
    expect(chip('w-1').textContent.trim()).toBe('kei');
  });

  it('a new entry made from the chip replaces the morpheme’s link', async () => {
    const { doc } = mount();
    await editor._createVocab('w-1', 'v1', 'kaii');
    await settle(6);
    const all = links(doc);
    expect(all).toHaveLength(1);
    expect(all[0][0]).toBe('m-1');
    expect(w(doc, 0).vocabItem).toBeNull();
  });

  it('“all” on the chip leaves the shown link and links the others', async () => {
    const { doc } = mount();
    editor._linkAll('w-1', 'kai', item('i-kai'), ['w-2'], false, 1);
    await settle(6);
    expect(links(doc).sort()).toEqual([
      ['m-1', 'i-kai'],
      ['w-2', 'i-kai'],
    ]);
    expect(w(doc, 0).vocabItem).toBeNull();
  });

  it('a machine link shows as a proposal and the review sweep stops on it', () => {
    mount({ machine: true });
    expect(chip('w-1').className).toMatch(/igt-vocab__hint--/);
    expect(editor._inferredChips().map((c) => c.dataset.vocabOpener)).toEqual(['w-1']);
    expect(editor._unverifiedWordAnchors().map((a) => a.wordId)).toEqual(['w-1']);
  });

  it('Ctrl+Enter on the word accepts the morpheme’s link', async () => {
    const { doc } = mount({ machine: true });
    const c = cell('wa:w-1:Gloss');
    c.focus();
    key(c, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(w(doc, 0).morphemes[0].vocabItem.prov).toBe('verified');
    expect(doc.vocabularies.v1.vocabLinks[0].metadata.provConfirmed).toBe(true);
  });

  it('Enter on the chip accepts it, Backspace removes it', async () => {
    const { doc } = mount({ machine: true });
    chip('w-1').focus();
    key(chip('w-1'), 'Enter');
    await settle(6);
    expect(doc.vocabularies.v1.vocabLinks[0].metadata.provConfirmed).toBe(true);

    editor.destroy();
    host.remove();
    const again = mount({ machine: true });
    chip('w-1').focus();
    key(chip('w-1'), 'Backspace');
    await settle(6);
    expect(links(again.doc)).toEqual([]);
  });

  it('Ctrl+Backspace on the word discards the morpheme’s machine link and keeps the morpheme', async () => {
    const { doc } = mount({ machine: true });
    const c = cell('wa:w-1:Gloss');
    c.focus();
    key(c, 'Backspace', { ctrlKey: true });
    await settle(6);
    expect(links(doc)).toEqual([]);
    expect(w(doc, 0).morphemes.map((m) => m.id)).toEqual(['m-1']);
  });

  it('the gloss guess comes from the shown link’s entry', () => {
    mount();
    expect(cell('wa:w-1:Gloss').dataset.guessValue).toBe('go');
  });

  it('“Link every other” counts the word as linked and links the rest', async () => {
    const { doc } = mount();
    expect(sameFormUnlinked(doc.sentences, 'word', 'kai', 'w-1')).toEqual(['w-2']);
    expect(sameFormUnlinked(doc.sentences, 'word', 'kai', 'w-2')).toEqual([]);
    editor._linkEverywhere('w-1', 'word', 'kai', w(doc, 0).morphemes[0].vocabItem);
    await settle(6);
    expect(links(doc).sort()).toEqual([
      ['m-1', 'i-kai'],
      ['w-2', 'i-kai'],
    ]);
  });

  it('the popover opens on the shown link and offers “Link every”', () => {
    mount();
    chip('w-1').click();
    const pop = host.querySelector('[data-igt-pop]');
    expect(pop).not.toBeNull();
    expect(pop.querySelector('.igt-vocab-pop__item.is-linked')?.textContent).toContain('kai');
    expect(pop.textContent).toContain('Link every “kai” in this text');
  });

  it('the word’s own link wins over its morpheme’s', () => {
    mount({
      links: [
        { id: 'l-1', tokens: ['m-1'], vocabItem: { id: 'i-kai', layer: 'v1', form: 'kai' } },
        { id: 'l-2', tokens: ['w-1'], vocabItem: { id: 'i-kei', layer: 'v1', form: 'kei' } },
      ],
    });
    expect(chip('w-1').textContent.trim()).toBe('kei');
    expect(editor._linkTokenOf('w-1')).toBe('w-1');
  });

  it('a word of two morphemes keeps their links hidden', () => {
    mount({
      morphemes: [
        { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'ka' } },
        { id: 'm-1b', text: 'text-1', begin: 0, end: 3, precedence: 2, metadata: { form: 'i' } },
      ],
    });
    expect(chip('w-1').textContent.trim()).toBe('link');
    expect(editor._linkTokenOf('w-1')).toBe('w-1');
  });
});

// The auto-link makes a word's sole morpheme in the same batch as its link and
// stamps both machine (pending.js). Hidden, the chip's link vouches for that
// morpheme: accept confirms it and discard resets it, as with morphemes shown,
// so nothing is left to review when they come back (REV2-LINKS SHOULD-1).
describe('morphemes off: the shown link’s morpheme is reviewed with it', () => {
  const machineMorph = () => [
    { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: { ...MACHINE } },
  ];
  const m1 = (doc) => doc.layerInfo.morphemeTokenLayer.tokens.find((m) => m.id === 'm-1');

  it('Ctrl+Enter on the word confirms the morpheme as well as its link', async () => {
    const { doc } = mount({ machine: true, morphemes: machineMorph() });
    const c = cell('wa:w-1:Gloss');
    c.focus();
    key(c, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(doc.vocabularies.v1.vocabLinks[0].metadata.provConfirmed).toBe(true);
    expect(m1(doc).metadata.provConfirmed).toBe(true);
    expect(doc.reviewable(m1(doc).metadata)).toBe(false);
  });

  it('Enter on the chip, and the popover’s accept, confirm the morpheme too', async () => {
    let { doc } = mount({ machine: true, morphemes: machineMorph() });
    chip('w-1').focus();
    key(chip('w-1'), 'Enter');
    await settle(6);
    expect(doc.vocabularies.v1.vocabLinks[0].metadata.provConfirmed).toBe(true);
    expect(m1(doc).metadata.provConfirmed).toBe(true);

    editor.destroy();
    host.remove();
    ({ doc } = mount({ machine: true, morphemes: machineMorph() }));
    editor._confirmLink('w-1');
    await settle(6);
    expect(doc.vocabularies.v1.vocabLinks[0].metadata.provConfirmed).toBe(true);
    expect(m1(doc).metadata.provConfirmed).toBe(true);
  });

  it('Ctrl+Backspace on the word resets the morpheme as a discard does with morphemes on', async () => {
    const { doc } = mount({ machine: true, morphemes: machineMorph() });
    const c = cell('wa:w-1:Gloss');
    c.focus();
    key(c, 'Backspace', { ctrlKey: true });
    await settle(6);
    expect(links(doc)).toEqual([]);
    expect(m1(doc).metadata).toEqual({});

    editor.destroy();
    host.remove();
    const shown = mount({ hidden: false, machine: true, morphemes: machineMorph() });
    await shown.doc.discardWordAnalysis('w-1', { morphemes: true });
    await settle(6);
    expect(m1(shown.doc).metadata).toEqual({});
  });

  it('a person’s morpheme under a machine link is left as it is', async () => {
    const { doc } = mount({ machine: true });
    await doc.discardWordAnalysis('w-1', { morphemes: false });
    await settle(6);
    expect(links(doc)).toEqual([]);
    expect(m1(doc).metadata).toEqual({});
  });
});

// REV2-LINKS MUST-1: "Analyze every ‹kai› like this" carries the shown link,
// as a word link on the other words.
describe('morphemes off: “Analyze every” carries the shown link', () => {
  it('gives the other words the link as their own, with the word’s values', async () => {
    const { doc } = mount({ wordGloss: 'go' });
    const like = editor._sameFormUnanalyzed('w-1');
    expect(like.analysis).toEqual({
      word: { vocabItemId: 'i-kai', fields: { Gloss: 'go' } },
      morphemes: [],
    });
    await editor._analyzeEverywhere('w-1', like);
    await settle(8);
    expect(links(doc).sort()).toEqual([
      ['m-1', 'i-kai'],
      ['w-2', 'i-kai'],
    ]);
    expect(w(doc, 1).annotations.Gloss.value).toBe('go');
  });

  it('is offered when the shown link is all the word holds', () => {
    mount();
    expect(editor._sameFormUnanalyzed('w-1')?.analysis.word.vocabItemId).toBe('i-kai');
  });
});

describe('morphemes off: a refused write on the shown link', () => {
  it('a refused relink puts the shown link back', async () => {
    const { doc, client } = mount();
    const real = client.batched.bind(client);
    let once = true;
    client.batched = async (...a) => {
      if (once) {
        once = false;
        throw Object.assign(new Error('HTTP 409'), { status: 409, responseData: {} });
      }
      return real(...a);
    };
    const pending = editor._toggleVocab('w-1', item('i-kei'), false);
    expect(chip('w-1').textContent.trim()).toBe('kei');
    await pending;
    await settle(10);
    expect(links(doc)).toEqual([['m-1', 'i-kai']]);
    expect(chip('w-1').textContent.trim()).toBe('kai');
  });
});

describe('morphemes on: nothing changes', () => {
  it('the word chip shows only the word’s own link and acts on the word', async () => {
    const { doc } = mount({ hidden: false, machine: true });
    expect(editor._morphemesShown()).toBe(true);
    expect(chip('w-1').textContent.trim()).toBe('link');
    expect(chip('m-1').textContent.trim()).toBe('kai');
    expect(editor._linkTokenOf('w-1')).toBe('w-1');
    expect(cell('wa:w-1:Gloss').dataset.guessValue ?? null).not.toBe('go');
    await editor._toggleVocab('w-1', item('i-kei'), false);
    await settle(6);
    expect(links(doc).sort()).toEqual([
      ['m-1', 'i-kai'],
      ['w-1', 'i-kei'],
    ]);
  });

  it('accept and discard with morphemes on reach the morpheme’s link as before', async () => {
    const { doc } = mount({ hidden: false, machine: true });
    await doc.confirmWordAnalysis('w-1', [], { morphemes: true });
    await settle(6);
    expect(doc.vocabularies.v1.vocabLinks[0].metadata.provConfirmed).toBe(true);
  });
});
