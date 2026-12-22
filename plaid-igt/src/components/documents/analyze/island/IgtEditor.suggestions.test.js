import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { AUTO_LINK_SOURCE } from '@/domain/autoLink.js';
import { builtinDetail } from '@/domain/builtinVersion.js';
import { BUILTIN_ANALYSIS_COPY, BUILTIN_LINK_PRECEDENT } from '@/domain/serviceDefaults.js';

// Link suggestions in the grid (editor/suggestions.js): a gray chip where
// "+ link" sits, Enter on it, Ctrl+Enter on its word, the popover listing it
// first, and the toolbar's "Accept suggestions".

const notifySuccess = vi.fn();
vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
  notifySuccess: (...a) => notifySuccess(...a),
}));

// "kai kei kei": kai has one entry, kei two.
const ITEMS = [
  { id: 'i-kai', form: 'kai', metadata: { gloss: 'go' } },
  { id: 'i-kei1', form: 'kei', metadata: { gloss: 'walk' } },
  { id: 'i-kei2', form: 'kei', metadata: { gloss: 'run' } },
];

const MACHINE = { prov: 'inferred', provSource: 'service:test' };

let host;
let editor;
let logins = 0;

// `linkRows`: the project's link counts, as the precedent query returns them
// ([entry, word, morpheme form, role, morphType, prov, confirmed, n]).
// `cut`: the server cut the link counts at its cap. `fail`: the read failed.
function mount({ linkRows = [], cut = false, fail = false, readOnly = false, links = [] } = {}) {
  const raw = buildRawDoc({
    body: 'kai kei kei',
    words: [
      { id: 'w-1', begin: 0, end: 3 },
      { id: 'w-2', begin: 4, end: 7 },
      { id: 'w-3', begin: 8, end: 11 },
    ],
  });
  const vocabularies = { v1: { id: 'v1', name: 'Lex', items: ITEMS, vocabLinks: links } };
  const client = makeFakeClient({ vocabularies: structuredClone(vocabularies) });
  client.baseUrl = 'http://core';
  client.token = `suggest-${++logins}`; // counts of its own
  client.query = async (q) => {
    if (fail) throw new Error('offline');
    const isLink = q.return?.group?.includes('?w.value');
    if (!isLink) return { results: [] };
    // This document's own rows: none (the counts are the other documents').
    const own = JSON.stringify(q.where).includes('"doc"');
    return { results: own ? [] : linkRows, truncated: cut };
  };
  const doc = makeIgtDoc({
    raw,
    project: { id: 'proj-s', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
    projectId: 'proj-s',
    vocabularies,
    client,
  });
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc, { canAutoAnalyze: true, readOnly }));
  return { doc, client };
}

const chip = (id) => host.querySelector(`[data-vocab-opener="${id}"]`);
const gray = () =>
  [...host.querySelectorAll('button.igt-vocab__hint--guess')].map((el) => el.dataset.vocabOpener);
const acceptButton = () => host.querySelector('.igt-toolbar__accept');
const key = (el, k, init = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
};
const links = (doc) =>
  (doc.vocabularies.v1.vocabLinks || []).map((l) => [l.tokens.join('+'), l.vocabItem.id]);
const linkOf = (doc, tokenId) =>
  (doc.vocabularies.v1.vocabLinks || []).find((l) => l.tokens.includes(tokenId));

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

describe('a gray link suggestion', () => {
  it('shows the only entry with the form, and nothing for a form with two entries', async () => {
    mount();
    await settle(4);
    expect(gray()).toEqual(['m-1']);
    expect(chip('m-1').textContent.trim()).toBe('kai');
    expect(chip('m-1').title).toMatch(
      /^Suggested link: kai, the only entry with this form\. Enter to accept it, .+ to accept the whole word$/,
    );
    expect(chip('m-1').getAttribute('aria-label')).toBe('Link kai to kai: suggested');
    expect(chip('m-2').textContent.trim()).toBe('link');
  });

  it('shows the entry people linked the form to most, and says how often', async () => {
    mount({
      linkRows: [
        ['i-kei2', null, 'kei', 'morpheme', null, null, null, 3],
        ['i-kei1', null, 'kei', 'morpheme', null, null, null, 1],
      ],
    });
    await settle(4);
    expect(gray()).toEqual(['m-1', 'm-2', 'm-3']);
    expect(chip('m-2').title).toContain('linked 3 times in this project');
  });

  it('gives way to the analysis of a word linked a moment ago', async () => {
    const { doc } = mount();
    await settle(4);
    expect(gray()).toEqual(['m-1']);
    await doc.linkVocab('m-2', 'i-kei2');
    await settle(4);
    // kei is analyzed now, so the other kei shows that whole analysis, its
    // link with it, and no link suggestion of its own.
    expect(gray()).toEqual(['m-1', 'm-3']);
    expect(chip('m-3').title).toMatch(/^Suggested analysis: kei, given most often/);
  });

  it('shows nothing for a tie, and counts no machine link a person never confirmed', async () => {
    mount({
      linkRows: [
        ['i-kei2', null, 'kei', 'morpheme', null, null, null, 2],
        ['i-kei1', null, 'kei', 'morpheme', null, null, null, 2],
        ['i-kei1', null, 'kei', 'morpheme', null, 'inferred', null, 9],
      ],
    });
    await settle(4);
    expect(gray()).toEqual(['m-1']);
  });

  it('goes by no counts at all while they are cut at the server’s cap, or failed', async () => {
    // kei's counts would pick i-kei2. Cut or failed, they are not read, and
    // only kai, the one entry of its form, is suggested (REV-CP-3).
    const linkRows = [['i-kei2', null, 'kei', 'morpheme', null, null, null, 3]];
    mount({ cut: true, linkRows });
    await settle(4);
    expect(gray()).toEqual(['m-1']);
    expect(chip('m-1').title).toContain('the only entry with this form');
    expect(acceptButton().disabled).toBe(false);
    editor.destroy();
    host.remove();
    mount({ fail: true, linkRows });
    await settle(4);
    expect(gray()).toEqual(['m-1']);
  });

  it('shows none while the counts are loading', async () => {
    mount();
    // Before the counts' reads answer.
    expect(gray()).toEqual([]);
    await settle(4);
    expect(gray()).toEqual(['m-1']);
  });

  it('shows none in a read-only view', async () => {
    mount({ readOnly: true });
    await settle(4);
    expect(gray()).toEqual([]);
    expect(acceptButton().disabled).toBe(true);
  });

  it('Enter writes the link stamped as an adopted guess, and focus moves on', async () => {
    const { doc, client } = mount({
      linkRows: [['i-kei2', null, 'kei', 'morpheme', null, null, null, 1]],
    });
    await settle(4);
    chip('m-1').focus();
    const e = key(chip('m-1'), 'Enter');
    expect(e.defaultPrevented).toBe(true);
    await settle(6);
    expect(links(doc)).toEqual([['m-1', 'i-kai']]);
    // As an adopted gloss guess: the rule's, confirmed.
    expect(linkOf(doc, 'm-1').metadata).toMatchObject({
      prov: 'inferred',
      provSource: AUTO_LINK_SOURCE,
      provConfirmed: true,
    });
    expect(document.activeElement?.dataset.vocabOpener).toBe('m-2');
    const ops = client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args[1]);
    expect(ops).toContainEqual(expect.objectContaining({ kind: 'guess-adoption' }));
    // The link stands, so no chip offers it again.
    expect(gray()).toEqual(['m-2', 'm-3']);
  });

  it('Ctrl+Enter on the word writes its gray link with the word', async () => {
    const { doc } = mount();
    await settle(4);
    const cell = host.querySelector('[data-word-col="w-1"] [data-cell-key]');
    cell.focus();
    key(cell, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(links(doc)).toEqual([['m-1', 'i-kai']]);
    expect(linkOf(doc, 'm-1').metadata.provSource).toBe(AUTO_LINK_SOURCE);
  });

  it('Ctrl+Enter on an unanalyzed word makes one morpheme for its guessed gloss and its link', async () => {
    // "kai kai": the second analyzed by a machine (gloss "go", linked to kai),
    // the first unanalyzed, so its morpheme is the one derive synthesizes. A
    // machine's analysis gives a gloss guess and no analysis suggestion,
    // which a person's would (analysisSuggestions.js).
    const raw = buildRawDoc({
      body: 'kai kai',
      words: [
        { id: 'w-1', begin: 0, end: 3 },
        { id: 'w-2', begin: 4, end: 7 },
      ],
      morphemes: [{ id: 'm-2', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} }],
    });
    raw.textLayers[0].tokenLayers[2].spanLayers[0].spans = [
      { id: 'sp-1', tokens: ['m-2'], value: 'go', metadata: MACHINE },
    ];
    const vocabularies = {
      v1: {
        id: 'v1',
        name: 'Lex',
        items: ITEMS,
        vocabLinks: [
          {
            id: 'l-2',
            tokens: ['m-2'],
            vocabItem: { id: 'i-kai', form: 'kai' },
            metadata: MACHINE,
          },
        ],
      },
    };
    const client = makeFakeClient({ vocabularies: structuredClone(vocabularies) });
    client.baseUrl = 'http://core';
    client.token = `suggest-${++logins}`;
    client.query = async () => ({ results: [] });
    const doc = makeIgtDoc({
      raw,
      project: { id: 'proj-s', vocabs: [{ id: 'v1' }], config: { plaid: {} } },
      projectId: 'proj-s',
      vocabularies,
      client,
    });
    client.documents.get = async () => doc.raw;
    ({ host, editor } = mountIsland(doc, { canAutoAnalyze: true }));
    await settle(4);
    expect(gray()).toEqual(['virtual:w-1']);
    const cell = host.querySelector('[data-word-col="w-1"] .igt-field[data-guess-value="go"]');
    expect(cell).toBeTruthy();
    cell.focus();
    key(cell, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(client.calls.filter((c) => c.kind === 'tokens.create')).toHaveLength(1);
    const made = doc.sentences[0].tokens[0].morphemes;
    expect(made).toHaveLength(1);
    expect(made[0].virtual).toBeFalsy();
    expect(made[0].vocabItem?.id).toBe('i-kai');
    // Stamped as an adopted guess, as the gloss beside it.
    expect(linkOf(doc, made[0].id).metadata).toMatchObject({
      provSource: AUTO_LINK_SOURCE,
      provConfirmed: true,
    });
    const glossed = doc.layerInfo.spanLayers.morpheme[0].spans.find(
      (sp) => sp.value === 'go' && sp.id !== 'sp-1',
    );
    expect(glossed?.tokens).toEqual([made[0].id]);
  });

  it('lists the suggested entry first in the popover, picked', async () => {
    mount({
      linkRows: [['i-kei2', null, 'kei', 'morpheme', null, null, null, 1]],
    });
    await settle(4);
    chip('m-2').click();
    const rows = [...host.querySelectorAll('.igt-vocab-pop__item')];
    expect(rows[0].textContent).toContain('run');
  });

  it('starts on the entry whose own gloss is the one typed, before the suggested one', async () => {
    const { doc } = mount({
      linkRows: [['i-kei2', null, 'kei', 'morpheme', null, null, null, 1]],
    });
    await settle(4);
    await doc.setMorphemePair('m-2', { field: 'Gloss', value: 'walk' });
    await settle(4);
    chip('m-2').click();
    const rows = [...host.querySelectorAll('.igt-vocab-pop__item')];
    // The suggested entry is first, and would keep the gloss a person typed.
    expect(rows[0].textContent).toContain('run');
    const active = host.querySelector('.igt-vocab-pop__item.is-active');
    expect(active.textContent).toContain('walk');
    expect(active.textContent).not.toContain('run');
    expect(active.textContent).not.toContain('no entry');
  });
});

describe('Accept suggestions', () => {
  it('writes every suggestion as an unconfirmed machine link naming the rule', async () => {
    const { doc, client } = mount();
    await settle(4);
    expect(acceptButton().disabled).toBe(false);
    expect(acceptButton().textContent.trim()).toBe('Accept suggestions');
    acceptButton().click();
    // The rule's version is a hash of its source, worked out once.
    await vi.waitFor(() => expect(links(doc)).toEqual([['m-1', 'i-kai']]));
    await settle(4);
    expect(linkOf(doc, 'm-1').metadata).toMatchObject({
      prov: 'inferred',
      provSource: AUTO_LINK_SOURCE,
    });
    expect(linkOf(doc, 'm-1').metadata.provConfirmed).toBeUndefined();
    const ops = client.calls.filter((c) => c.kind === 'beginOperation').map((c) => c.args);
    expect(ops).toContainEqual([
      'Accept suggestions',
      expect.objectContaining({ kind: 'service-run', ref: 'builtin:precedent' }),
    ]);
    expect(notifySuccess).toHaveBeenCalledWith(
      'Linked 1 word or morpheme, unconfirmed.',
      'Suggestions accepted',
    );
    // Nothing left to accept.
    expect(acceptButton().disabled).toBe(true);
  });

  it('works out what to write when it writes, not before the rule’s version is read', async () => {
    const { doc, client } = mount();
    await settle(4);
    expect(gray()).toEqual(['m-1']);
    acceptButton().click();
    // kai is split before the version hash lands: m-1 is gone, its pieces
    // are no form with an entry, and the word, now of two morphemes, is
    // suggested kai itself.
    doc.splitMorpheme('m-1', 'k', 'ai');
    await settle(10);
    const sent = client.calls
      .filter((c) => c.kind === 'vocabLinks.bulkCreate')
      .flatMap((c) => c.args[0]);
    expect(sent.some((l) => JSON.stringify(l.tokens ?? []).includes('"m-1"'))).toBe(false);
    expect(links(doc)).toEqual([['w-1', 'i-kai']]);
  });

  it('is not there for a person who cannot run Auto-analyze', async () => {
    mount();
    editor.setCanAutoAnalyze(false);
    await settle(4);
    expect(acceptButton()).toBe(null);
  });

  it('is disabled with nothing to accept', async () => {
    // kai linked already, kei two entries and no counts.
    mount({ links: [{ id: 'l-1', tokens: ['m-1'], vocabItem: { id: 'i-kai', form: 'kai' } }] });
    await settle(4);
    expect(gray()).toEqual([]);
    expect(acceptButton().disabled).toBe(true);
  });
});
