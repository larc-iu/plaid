import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';

// A project with morphemes off (morphemesEnabled: stored false and no
// morpheme-scope field) gets the grid of a project with no morpheme layer,
// and nothing it does there writes to a morpheme it cannot see. The
// morphemes stay stored as they were. A morpheme field forces them on.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

const MACHINE = { prov: 'inferred', provSource: 'service:x' };

let host;
let editor;

// `hidden` stores the setting off. Morphemes are off only with no morpheme
// field, so a hidden mount has none unless `morphFields` says otherwise.
function mount({ hidden = true, morphFields, ...opts } = {}) {
  const raw = buildRawDoc({ morphFields: morphFields ?? (hidden ? [] : ['Gloss']), ...opts });
  const morphLayer = raw.textLayers[0].tokenLayers.find((tl) => tl.id === 'morphL');
  if (hidden) morphLayer.config = { ...morphLayer.config, igt: { showInAnalyze: false } };
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const doc = makeIgtDoc({
    raw,
    project: { id: 'proj-1', vocabs: [], config: {}, maintainers: ['lead@x.com'], writers: [] },
    client,
    user: null,
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc));
  return { doc, client };
}

// "the" segmented th-e by a service, unconfirmed, and "cat" as it came.
const MACHINE_SEGMENTS = [
  {
    id: 'm-1',
    text: 'text-1',
    begin: 0,
    end: 3,
    precedence: 1,
    metadata: { form: 'th', ...MACHINE },
  },
  {
    id: 'm-1b',
    text: 'text-1',
    begin: 0,
    end: 3,
    precedence: 2,
    metadata: { form: 'e', ...MACHINE },
  },
  { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} },
];

const cell = (key) => host.querySelector(`[data-cell-key="${key}"]`);
const key = (el, k, init = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
};
const click = (el) =>
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const firstWord = (doc) => doc.sentences[0].tokens[0];
const wordPos = (doc) => firstWord(doc).annotations.POS;

beforeEach(() => {
  resetIds();
});
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('morphemes off in Analyze', () => {
  it('draws no morpheme form row and no morpheme field rows', () => {
    mount();
    expect(editor._morphemesShown()).toBe(false);
    expect(cell('wa:w-1:POS')).not.toBeNull();
    expect(host.querySelector('.igt-morph-field')).toBeNull();
    expect(host.querySelector('[data-cell-key^="mf:"]')).toBeNull();
    expect(host.querySelector('.igt-row-label[data-row="morphform"]')).toBeNull();
  });

  it('draws them all again with the setting on', () => {
    mount({ hidden: false });
    expect(host.querySelector('.igt-morph-field')).not.toBeNull();
    expect(cell('ma:m-1:Gloss')).not.toBeNull();
    expect(host.querySelector('.igt-row-label[data-row="morphform"]')).not.toBeNull();
  });

  it('draws them when a morpheme field forces them on, whatever is stored', () => {
    mount({ hidden: true, morphFields: ['Gloss'] });
    expect(editor._morphemesShown()).toBe(true);
    expect(host.querySelector('.igt-morph-field')).not.toBeNull();
    expect(cell('ma:m-1:Gloss')).not.toBeNull();
    expect(host.querySelector('.igt-row-label[data-row="morph:Gloss"]')).not.toBeNull();
  });

  it('leaves them out of the row menu', () => {
    mount();
    click(host.querySelector('.igt-row-label[data-row="word:POS"]'));
    const menu = host.querySelector('.igt-rowmenu');
    expect(menu).not.toBeNull();
    expect(menu.textContent).toContain('POS');
    expect(menu.textContent).toContain('Translation');
    expect(menu.textContent).not.toContain('Morphemes');
    expect(editor._rows(editor._lastCtx).map((r) => r.key)).toEqual([
      'orth:IPA',
      'word:POS',
      'sent:Translation',
    ]);
  });

  it('Ctrl+Enter confirms the word and writes nothing to its morphemes', async () => {
    const { doc } = mount({ morphemes: MACHINE_SEGMENTS });
    await doc.updateTokenSpan('w-1', 'POS', 'N', MACHINE);
    await settle(6);
    const confirm = vi.spyOn(doc, 'confirmWordAnalysis');
    const c = cell('wa:w-1:POS');
    c.focus();
    key(c, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(confirm).toHaveBeenCalledWith('w-1', [], { morphemes: false, links: [] });
    expect(wordPos(doc).metadata.provConfirmed).toBe(true);
    // The hidden segmentation is as the service left it.
    expect(firstWord(doc).morphemes.map((m) => m.metadata)).toEqual([
      { form: 'th', ...MACHINE },
      { form: 'e', ...MACHINE },
    ]);
  });

  it('Ctrl+Enter has nothing to accept on a word whose only proposal is hidden', async () => {
    const { doc } = mount({ morphemes: MACHINE_SEGMENTS });
    const confirm = vi.spyOn(doc, 'confirmWordAnalysis');
    const c = cell('wa:w-1:POS');
    c.focus();
    key(c, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('the accept takes no adoption aimed at a morpheme', async () => {
    // The domain's own guard, on a document that has the field to write.
    const { doc } = mount({ hidden: false });
    await doc.confirmWordAnalysis(
      'w-1',
      [{ targetId: 'm-1', field: 'Gloss', value: 'cat', metadata: {} }],
      { morphemes: false },
    );
    await settle(6);
    expect(firstWord(doc).morphemes[0].annotations.Gloss ?? null).toBeNull();
  });

  it('Ctrl+Backspace discards the word only', async () => {
    const { doc } = mount({ morphemes: MACHINE_SEGMENTS });
    await doc.updateTokenSpan('w-1', 'POS', 'N', MACHINE);
    await settle(6);
    const discard = vi.spyOn(doc, 'discardWordAnalysis');
    const c = cell('wa:w-1:POS');
    c.focus();
    key(c, 'Backspace', { ctrlKey: true });
    await settle(6);
    expect(discard).toHaveBeenCalledWith('w-1', { morphemes: false });
    expect(wordPos(doc) ?? null).toBeNull();
    expect(firstWord(doc).morphemes.map((m) => m.id)).toEqual(['m-1', 'm-1b']);
  });

  it('spreads a word to the words spelled alike without its morphemes', async () => {
    const { doc } = mount({
      body: 'cat cat',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
      ],
      morphemes: [
        { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'ca' } },
        { id: 'm-1b', text: 'text-1', begin: 0, end: 3, precedence: 2, metadata: { form: 't' } },
        { id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} },
      ],
    });
    await doc.updateTokenSpan('w-1', 'POS', 'N');
    await settle(6);
    const like = editor._sameFormUnanalyzed('w-1');
    expect(like.ids).toEqual(['w-2']);
    expect(like.analysis.morphemes).toEqual([]);
    expect(like.analysis.word.fields).toEqual({ POS: 'N' });
    const apply = vi.spyOn(doc, 'applyAnalysisToWords');
    editor._analyzeEverywhere('w-1', like);
    await settle(6);
    expect(apply).toHaveBeenCalledWith(['w-2'], like.analysis, {
      confirm: ['w-1'],
      morphemes: false,
    });
    const w2 = doc.sentences[0].tokens[1];
    expect(w2.annotations.POS.value).toBe('N');
    expect(w2.morphemes.map((m) => m.metadata?.form ?? null)).toEqual([null]);
  });
});
