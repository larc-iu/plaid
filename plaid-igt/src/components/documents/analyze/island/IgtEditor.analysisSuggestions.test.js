import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { IgtEditor } from './IgtEditor.js';
import { ANALYSIS_COPY_SOURCE } from '@/domain/analysisMemory.js';
import { builtinDetail } from '@/domain/builtinVersion.js';
import { BUILTIN_ANALYSIS_COPY, BUILTIN_LINK_PRECEDENT } from '@/domain/serviceDefaults.js';

// Analysis suggestions in the grid (editor/analysisSuggestions.js): the whole
// analysis a word's form was given elsewhere, gray in the word's own cells,
// accepted whole by Enter or Ctrl+Enter, replaced by typing, and written by
// the toolbar's "Accept suggestions" with the link suggestions.

const notifySuccess = vi.fn();
vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
  notifySuccess: (...a) => notifySuccess(...a),
}));

const ITEMS = [
  { id: 'i-dog', form: 'dog', metadata: {} },
  { id: 'i-kai', form: 'kai', metadata: {} },
];

let host;
let editor;
let logins = 0;

// A word of the given extent analyzed dog-s: dog linked and glossed DOG, -s
// glossed PL. Its morphemes have the word's extent and keep their forms.
const analyzed = (raw, wordId, begin, end) => {
  const layer = raw.textLayers[0].tokenLayers.find((l) => l.id === 'morphL');
  layer.tokens = layer.tokens.filter((m) => !(m.begin === begin && m.end === end));
  const ids = [`${wordId}-a`, `${wordId}-b`];
  layer.tokens.push(
    { id: ids[0], text: 'text-1', begin, end, precedence: 1, metadata: { form: 'dog' } },
    {
      id: ids[1],
      text: 'text-1',
      begin,
      end,
      precedence: 2,
      metadata: { form: 's', morphType: 'suffix' },
    },
  );
  layer.spanLayers[0].spans.push(
    { id: `${wordId}-g1`, tokens: [ids[0]], value: 'DOG', metadata: {} },
    { id: `${wordId}-g2`, tokens: [ids[1]], value: 'PL', metadata: {} },
  );
  return { id: `${wordId}-l`, tokens: [ids[0]], vocabItem: ITEMS[0] };
};

// "dogs kai dogs": w-1 analyzed dog-s, w-3 not, kai the only entry of its
// form. `remote`: the rows the project's other documents give (the profiles
// read) instead of w-1's analysis. `failRead`: that read fails.
// `hold`: the read waits until the returned release is called. `tagset`: the
// gloss field's list. `marked`: w-1's suffix is glossed "-PL", with its own
// boundary mark.
function mount({
  local = true,
  remote = null,
  failRead = false,
  hold = false,
  tagset = null,
  marked = false,
  sentences = undefined,
} = {}) {
  const raw = buildRawDoc({
    body: 'dogs kai dogs',
    words: [
      { id: 'w-1', begin: 0, end: 4 },
      { id: 'w-2', begin: 5, end: 8 },
      { id: 'w-3', begin: 9, end: 13 },
    ],
    ...(sentences ? { sentences } : {}),
  });
  const vocabLinks = local ? [analyzed(raw, 'w-1', 0, 4)] : [];
  const gloss = raw.textLayers[0].tokenLayers.find((l) => l.id === 'morphL').spanLayers[0];
  if (marked) gloss.spans.forEach((sp) => sp.value === 'PL' && (sp.value = '-PL'));
  if (tagset) gloss.config.igt.tagset = 'T';
  const vocabularies = { v1: { id: 'v1', name: 'Lex', items: ITEMS, vocabLinks } };
  const client = makeFakeClient({ vocabularies: structuredClone(vocabularies) });
  client.baseUrl = 'http://core';
  client.token = `analysis-${++logins}`;
  let release = () => {};
  const gate = hold ? new Promise((r) => (release = r)) : null;
  client.tokenLayers.profiles = async () => {
    if (gate) await gate;
    if (failRead) throw new Error('gone');
    return { profiles: remote ?? [], truncated: false };
  };
  const doc = makeIgtDoc({
    raw,
    project: {
      id: 'proj-a',
      vocabs: [{ id: 'v1' }],
      config: { plaid: {}, ...(tagset ? { igt: { tagsets: { T: tagset } } } : {}) },
    },
    projectId: 'proj-a',
    vocabularies,
    client,
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc, { canAutoAnalyze: true }));
  return { doc, client, release };
}

// A morpheme of a word `length` long in a profiles row, glossed `gloss`.
const child = (length, metadata, gloss) => ({
  layer: 'morphL',
  begin: 0,
  end: length,
  metadata,
  spans: [{ layer: 'msl-0', value: gloss, metadata: {} }],
  links: [],
});
const row = (value, children) => ({
  value,
  count: 1,
  profile: { metadata: {}, spans: [], links: [], children },
});

// Another document's "dogs", analyzed dog-s.
const remoteDoc = () => [
  row('dogs', [
    child(4, { form: 'dog' }, 'DOG'),
    child(4, { form: 's', morphType: 'suffix' }, 'PL'),
  ]),
];

// Another document's "kai", glossed KAI by a person and nothing else.
const remoteKai = () => [row('kai', [child(3, {}, 'KAI')])];

const cell = (key) => host.querySelector(`[data-cell-key="${key}"]`);
const chip = (id) => host.querySelector(`[data-vocab-opener="${id}"]`);
const acceptButton = () => host.querySelector('.igt-toolbar__accept');
const key = (el, k, init = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
};
const w3 = (doc) => doc.sentences[0].tokens[2];
const glosses = (word) => word.morphemes.map((m) => m.annotations?.Gloss?.value ?? null);

// The rules' versions hash their sources, read from a bundle of their text the
// first time a rule stamps. Under a full parallel run that first read outlasts
// a waitFor, so it is made once here: Accept suggestions still awaits it.
beforeAll(async () => {
  await builtinDetail(BUILTIN_LINK_PRECEDENT);
  await builtinDetail(BUILTIN_ANALYSIS_COPY);
});

beforeEach(() => {
  resetIds();
  notifySuccess.mockReset();
});
afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('an analysis suggestion', () => {
  it('draws the analysis joined in the word’s one column, gray, with no guess or link chip', async () => {
    mount();
    await settle(6);
    const form = cell('mf:m-3');
    expect(form.value).toBe('');
    expect(form.placeholder).toBe('dog-s');
    expect(form.classList.contains('igt-field--guess')).toBe(true);
    expect(form.title).toMatch(/^Suggested analysis: dog-s, given most often in this project\./);
    const gloss = cell('ma:m-3:Gloss');
    expect(gloss.value).toBe('');
    expect(gloss.placeholder).toBe('DOG-PL');
    // Read by no guess path: Enter accepts the analysis, not this cell.
    expect(gloss.dataset.guessValue).toBeUndefined();
    const c = chip('m-3');
    expect(c.classList.contains('igt-vocab__hint--guess')).toBe(true);
    expect(c.textContent.trim()).toBe('dog-');
    // The analyzed word and kai show what they showed before.
    expect(cell('mf:w-1-a').value).toBe('dog');
    expect(chip('m-2').textContent.trim()).toBe('kai');
  });

  it('a refused form typed over it waits in its cell, and is no one else’s change', async () => {
    const { doc, client } = mount();
    await settle(6);
    const stored = structuredClone(doc.raw);
    client.documents.get = async () => structuredClone(stored);
    client.tokens.patchMetadata = async () => {
      throw Object.assign(new Error('HTTP 500 refused'), { status: 500 });
    };
    const form = cell('mf:m-3');
    form.focus();
    expect(form.value).toBe('');
    form.value = 'dogz';
    form.dispatchEvent(new Event('input', { bubbles: true }));
    cell('ma:m-2:Gloss').focus();
    await settle(20);
    expect(w3(doc).morphemes[0].metadata.form).toBeUndefined();
    expect(host.querySelector('.igt-field-conflict')).toBeNull();
    expect(cell('mf:m-3').value).toBe('dogz');
    expect(cell('mf:m-3').classList.contains('igt-field--unsent')).toBe(true);
    // Escape lets it go, and the suggestion is back.
    cell('mf:m-3').focus();
    key(cell('mf:m-3'), 'Escape');
    await settle(6);
    expect(cell('mf:m-3').value).toBe('');
    expect(cell('mf:m-3').placeholder).toBe('dog-s');
  });

  it('Enter in a gray cell writes the whole analysis as an adopted guess, and moves on', async () => {
    const { doc, client } = mount({ local: false, remote: remoteDoc() });
    await settle(6);
    const gloss = cell('ma:m-1:Gloss');
    gloss.focus();
    const e = key(gloss, 'Enter');
    expect(e.defaultPrevented).toBe(true);
    await settle(10);
    const word = doc.sentences[0].tokens[0];
    expect(word.morphemes.map((m) => m.metadata.form)).toEqual(['dog', 's']);
    expect(glosses(word)).toEqual(['DOG', 'PL']);
    expect(word.morphemes[0].annotations.Gloss.metadata).toMatchObject({
      prov: 'inferred',
      provSource: ANALYSIS_COPY_SOURCE,
      provConfirmed: true,
    });
    const ops = client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(ops).toContainEqual(['Accept word analysis', { kind: 'guess-adoption' }]);
    expect(cell('mf:m-1').value).toBe('dog');
    // On to the same row of the next word, after the beat.
    editor._flushBeat();
    await settle(4);
    expect(document.activeElement?.dataset.cellKey).toBe('ma:m-2:Gloss');
  });

  it('Ctrl+Enter on the word, and Enter on its chip, do the same', async () => {
    let { doc } = mount();
    await settle(6);
    const form = cell('mf:m-3');
    form.focus();
    key(form, 'Enter', { ctrlKey: true });
    await settle(10);
    expect(glosses(w3(doc))).toEqual(['DOG', 'PL']);
    editor.destroy();
    host.remove();
    ({ doc } = mount());
    await settle(6);
    chip('m-3').focus();
    key(chip('m-3'), 'Enter');
    await settle(10);
    expect(glosses(w3(doc))).toEqual(['DOG', 'PL']);
  });

  it('Ctrl+Enter on its chip writes it too', async () => {
    const { doc } = mount();
    await settle(6);
    chip('m-3').focus();
    key(chip('m-3'), 'Enter', { ctrlKey: true });
    await settle(10);
    expect(glosses(w3(doc))).toEqual(['DOG', 'PL']);
  });

  it('names its gloss cell by the word’s whole form', async () => {
    mount();
    await settle(6);
    const gloss = cell('ma:m-3:Gloss');
    expect(gloss.placeholder).toBe('DOG-PL');
    expect(gloss.getAttribute('aria-label')).toBe('Gloss for morpheme dogs');
  });

  it('typing in a gray cell writes only what is typed, and the suggestion is gone', async () => {
    const { doc } = mount();
    await settle(6);
    const gloss = cell('ma:m-3:Gloss');
    gloss.focus();
    gloss.value = 'hound';
    gloss.dispatchEvent(new Event('input', { bubbles: true }));
    gloss.blur();
    await settle(10);
    expect(glosses(w3(doc))).toEqual(['hound']);
    expect(w3(doc).morphemes[0].vocabItem).toBeFalsy();
    expect(host.querySelector('[data-word-col="w-3"] .igt-field--guess')).toBe(null);
  });

  it('Ctrl+Enter over a cell typed into writes no suggestion under what was typed', async () => {
    const { doc } = mount({ local: false, remote: remoteDoc() });
    await settle(6);
    const gloss = cell('ma:m-1:Gloss');
    gloss.focus();
    gloss.value = 'hound';
    gloss.dispatchEvent(new Event('input', { bubbles: true }));
    key(gloss, 'Enter', { ctrlKey: true });
    await settle(10);
    gloss.blur();
    await settle(10);
    const word = doc.sentences[0].tokens[0];
    expect(word.morphemes).toHaveLength(1);
    expect(glosses(word)).toEqual(['hound']);
    expect(word.morphemes[0].vocabItem).toBeFalsy();
  });

  it('comes from another document of the project', async () => {
    mount({ local: false, remote: remoteDoc() });
    await settle(6);
    expect(cell('mf:m-1').placeholder).toBe('dog-s');
    expect(cell('mf:m-3').placeholder).toBe('dog-s');
  });

  it('joins a piece that carries its own boundary mark without a second one', async () => {
    mount({ marked: true });
    await settle(6);
    expect(cell('ma:m-3:Gloss').placeholder).toBe('DOG-PL');
  });

  it('is not suggested when nothing of it can be written, and the word shows what it would without it', async () => {
    // kai's only analysis elsewhere is a gloss its field's closed list now
    // refuses: an accept would write nothing, so kai shows its link
    // suggestion.
    mount({
      local: false,
      remote: remoteKai(),
      tagset: { mode: 'closed', delimiters: '.', values: [{ value: 'PL' }] },
    });
    await settle(6);
    expect(cell('ma:m-2:Gloss').placeholder).toBe('');
    expect(chip('m-2').classList.contains('igt-vocab__hint--guess')).toBe(true);
    expect(chip('m-2').textContent.trim()).toBe('kai');
  });

  it('shows nothing until the other documents are read, nor when one cannot be', async () => {
    const { release } = mount({ local: false, remote: remoteDoc(), hold: true });
    await settle(6);
    expect(cell('mf:m-3').placeholder).toBe('');
    // No link chip on kai either while the read is out.
    expect(chip('m-2').classList.contains('igt-vocab__hint--guess')).toBe(false);
    release();
    await settle(6);
    expect(cell('mf:m-3').placeholder).toBe('dog-s');
    expect(chip('m-2').textContent.trim()).toBe('kai');
    editor.destroy();
    host.remove();
    mount({ local: false, remote: remoteDoc(), failRead: true });
    await settle(6);
    expect(cell('mf:m-3').placeholder).toBe('');
    expect(chip('m-2').textContent.trim()).toBe('kai');
  });
});

describe('Accept suggestions with both kinds', () => {
  it('writes the analyses and the links, unconfirmed, in one operation, and counts both', async () => {
    const { doc, client } = mount();
    await settle(6);
    expect(acceptButton().disabled).toBe(false);
    acceptButton().click();
    await vi.waitFor(() => expect(glosses(w3(doc))).toEqual(['DOG', 'PL']));
    await settle(6);
    expect(w3(doc).morphemes[0].annotations.Gloss.metadata).toMatchObject({
      prov: 'inferred',
      provSource: ANALYSIS_COPY_SOURCE,
    });
    expect(w3(doc).morphemes[0].annotations.Gloss.metadata.provConfirmed).toBeUndefined();
    expect(doc.sentences[0].tokens[1].morphemes[0].vocabItem?.id).toBe('i-kai');
    const ops = client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(ops).toEqual([
      ['Accept suggestions', { kind: 'service-run', ref: 'builtin:analysis-copy' }],
    ]);
    expect(notifySuccess).toHaveBeenCalledWith(
      'Analyzed 1 word and linked 1 word or morpheme, unconfirmed.',
      'Suggestions written',
    );
    expect(acceptButton().disabled).toBe(true);
  });

  it('is enabled by an analysis suggestion alone', async () => {
    mount({ local: false, remote: remoteDoc() });
    await settle(6);
    // kai's link is suggested too; take it first.
    chip('m-2').focus();
    key(chip('m-2'), 'Enter');
    await settle(10);
    expect(acceptButton().disabled).toBe(false);
  });
});

// H-ANALYZE-4: accepted on a page's last word, the focus stayed there, while a
// typed value and Enter from the same cell went on to the next page.
describe("an analysis suggestion on a page's last word", () => {
  const PAGE_SIZE = IgtEditor.PAGE_SIZE;
  afterEach(() => {
    IgtEditor.PAGE_SIZE = PAGE_SIZE;
  });
  const TWO = [
    { id: 's-1', begin: 0, end: 4 },
    { id: 's-2', begin: 4, end: 13 },
  ];

  for (const init of [{}, { ctrlKey: true }]) {
    it(`${init.ctrlKey ? 'Ctrl+Enter' : 'Enter'} goes on to the first word of the next page`, async () => {
      IgtEditor.PAGE_SIZE = 1;
      mount({ local: false, remote: remoteDoc(), sentences: TWO });
      await settle(6);
      const gloss = cell('ma:m-1:Gloss');
      gloss.focus();
      key(gloss, 'Enter', init);
      await settle(10);
      editor._flushBeat();
      await settle(4);
      expect(editor._page).toBe(1);
      expect(document.activeElement?.dataset.cellKey).toBe('ma:m-2:Gloss');
    });
  }

  it('accepted on its chip, the page stays', async () => {
    IgtEditor.PAGE_SIZE = 1;
    mount({ local: false, remote: remoteDoc(), sentences: TWO });
    await settle(6);
    chip('m-1').focus();
    key(chip('m-1'), 'Enter');
    await settle(10);
    editor._flushBeat();
    await settle(4);
    expect(editor._page).toBe(0);
  });
});

// An analysis with a morpheme in several pieces (metadata.pieceGaps): "dogs"
// as d_s around og, from the project's other documents.
describe('a suggested analysis with a morpheme in several pieces', () => {
  it('is shown as it is said, and accepted with its gap list', async () => {
    const { doc } = mount({
      local: false,
      remote: [
        row('dogs', [
          child(4, { form: 'd_s', pieceGaps: [1] }, 'CIRC'),
          child(4, { form: 'og' }, 'stem'),
        ]),
      ],
    });
    await settle(8);
    const word = doc.sentences[0].tokens[0];
    const form = host.querySelector('.igt-morph-field[data-word="w-1"][data-at="0"]');
    expect(form.placeholder).toBe('d-og-s');
    expect(
      host.querySelector(`[data-cell-key="ma:${word.morphemes[0].id}:Gloss"]`).placeholder,
    ).toBe('CIRC-stem-CIRC');
    form.focus();
    form.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await settle(8);
    const now = doc.sentences[0].tokens[0].morphemes;
    expect(now.map((m) => [m.metadata.form, m.metadata.pieceGaps ?? null])).toEqual([
      ['d_s', [1]],
      ['og', null],
    ]);
    expect(
      [...host.querySelectorAll('.igt-morph-field[data-word="w-1"][data-at]')].map((c) => c.value),
    ).toEqual(['d', 'og', 's']);
  });
});
