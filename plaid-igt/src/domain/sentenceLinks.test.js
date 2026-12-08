import { describe, it, expect, beforeEach, vi } from 'vitest';
import { buildRawDoc, makeFakeClient, makeIgtDoc, resetIds, settle } from './test-helpers.js';
import { getIgtLayerInfo } from './layerInfo.js';
import { igtFields } from './igtConstraints.js';
import {
  DEFAULT_LINK_LABELS,
  findSentenceLinkLayers,
  linkLabelsOf,
  linkRefusal,
  LINK_REFUSALS,
  FIRST_LINK_MAINTAINER,
  linkLayerIds,
  sentenceLinksOf,
} from './sentenceLinks.js';
import { refusal } from '../../../plaid-client-js/src/testing.js';
import { __test as i18nTest } from '@ui/lib/i18n.js';

// Links between two sentences of one document: how they are found and read,
// the rules a new one keeps, what each action writes, what a sentence merge
// or a reset does to them on screen, and how the LaTeX book groups them.

beforeEach(() => resetIds());

// Three sentences, "a. b. c.", with the link layers.
const BODY = 'a. b. c.';
const SENTENCES = [
  { id: 's-1', begin: 0, end: 3 },
  { id: 's-2', begin: 3, end: 6 },
  { id: 's-3', begin: 6, end: 8 },
];
const WORDS = [
  { id: 'w-1', begin: 0, end: 1 },
  { id: 'w-2', begin: 3, end: 4 },
  { id: 'w-3', begin: 6, end: 7 },
];
const raw = (links = {}) =>
  buildRawDoc({ body: BODY, sentences: SENTENCES, words: WORDS, links: { ...links } });

// The writes a client was asked for, by kind, without the operation bookkeeping.
const writes = (client) =>
  client.calls.map((c) => c.kind).filter((k) => k !== 'beginOperation' && k !== 'batch.submit');
const callOf = (client, kind) => client.calls.find((c) => c.kind === kind);

describe('finding the link layers', () => {
  it('finds both by their mark, whatever they are called, and neither is a field', () => {
    const doc = raw();
    const sentenceLayer = doc.textLayers[0].tokenLayers[0];
    sentenceLayer.spanLayers.at(-1).name = 'Translation';
    sentenceLayer.spanLayers.at(-1).relationLayers[0].name = 'Gloss';
    const info = getIgtLayerInfo(doc);
    expect(info.sentenceLinkEnds.id).toBe('ends-1');
    expect(info.sentenceLinks.id).toBe('links-1');
    expect(igtFields(info).map((l) => l.id)).toEqual(['wsl-0', 'msl-0', 'ssl-0']);
  });

  it('finds none on a layer named like them that carries no mark', () => {
    const doc = buildRawDoc({ sentFields: ['Sentence links'] });
    expect(findSentenceLinkLayers(doc.textLayers[0].tokenLayers[0])).toEqual({
      ends: null,
      links: null,
    });
  });

  it('offers the default labels in a project without the layers, and the stored ones after', () => {
    expect(linkLabelsOf(null)).toEqual([...DEFAULT_LINK_LABELS]);
    const info = getIgtLayerInfo(raw({ labels: ['response to'] }));
    expect(linkLabelsOf(info.sentenceLinks)).toEqual(['response to']);
  });
});

describe('reading the links', () => {
  it('reads each link as its two sentences and its label', () => {
    const info = getIgtLayerInfo(
      raw({
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-3', sentence: 's-3' },
        ],
        relations: [{ id: 'r-1', source: 'e-3', target: 'e-1', value: 'paraphrase of' }],
      }),
    );
    expect(sentenceLinksOf(info)).toEqual([
      { id: 'r-1', source: 's-3', target: 's-1', label: 'paraphrase of', metadata: null },
    ]);
  });

  it('leaves out a link whose end is not on a sentence of the document', () => {
    const info = getIgtLayerInfo(
      raw({
        ends: [{ id: 'e-1', sentence: 's-1' }],
        relations: [{ id: 'r-1', source: 'e-gone', target: 'e-1', value: 'paraphrase of' }],
      }),
    );
    expect(sentenceLinksOf(info)).toEqual([]);
  });
});

describe('the rules a new link keeps', () => {
  const ctx = {
    sentenceIds: new Set(['s-1', 's-2', 's-3']),
    links: [{ id: 'r', source: 's-1', target: 's-2', label: 'variant of' }],
    labels: ['variant of', 'paraphrase of'],
  };
  it('refuses a sentence linked to itself', () => {
    expect(linkRefusal(ctx, 's-3', 's-3', 'variant of')).toBe(LINK_REFUSALS.self);
  });
  it('refuses a second link between two sentences, in either direction, whatever its label', () => {
    expect(linkRefusal(ctx, 's-1', 's-2', 'paraphrase of')).toBe(LINK_REFUSALS.twice);
    expect(linkRefusal(ctx, 's-2', 's-1', 'variant of')).toBe(LINK_REFUSALS.twice);
  });
  it('refuses a label the list does not hold, and a sentence the document does not', () => {
    expect(linkRefusal(ctx, 's-1', 's-3', 'response to')).toBe(LINK_REFUSALS.label);
    expect(linkRefusal(ctx, 's-1', 's-9', 'variant of')).toBe(LINK_REFUSALS.missing);
  });
  it('lets a sentence link to several and be linked from several', () => {
    expect(linkRefusal(ctx, 's-1', 's-3', 'variant of')).toBeNull();
    expect(linkRefusal(ctx, 's-3', 's-2', 'paraphrase of')).toBeNull();
  });
});

describe('linkSentences', () => {
  it('makes an end on each sentence and the link in one batch, shown before the answer', async () => {
    const doc = makeIgtDoc({ raw: raw() });
    const done = doc.linkSentences('s-3', 's-1', 'ungrammatical form of');
    expect(doc.sentenceLinks).toEqual([
      expect.objectContaining({ source: 's-3', target: 's-1', label: 'ungrammatical form of' }),
    ]);
    expect(await done).toBe(true);
    await settle();
    expect(writes(doc.client)).toEqual(['spans.create', 'spans.create', 'relations.create']);
    expect(doc.client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
    const [endA, endB] = doc.client.calls.filter((c) => c.kind === 'spans.create');
    expect(endA.args.slice(0, 3)).toEqual(['ends-1', ['s-3'], null]);
    expect(endB.args.slice(0, 3)).toEqual(['ends-1', ['s-1'], null]);
    const rel = callOf(doc.client, 'relations.create');
    expect(rel.args[0]).toBe('links-1');
    expect(rel.args[1]).toBe(endA.args[5].id);
    expect(rel.args[2]).toBe(endB.args[5].id);
    expect(rel.args[3]).toBe('ungrammatical form of');
    // A person's link: no metadata, so no provenance stamp.
    expect(rel.args[4]).toBeUndefined();
    expect(doc.client.operations.map((o) => o.message)).toEqual(['Link sentences']);
  });

  it('uses the end a sentence has already', async () => {
    const doc = makeIgtDoc({
      raw: raw({
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-2', sentence: 's-2' },
        ],
        relations: [{ id: 'r-1', source: 'e-2', target: 'e-1', value: 'paraphrase of' }],
      }),
    });
    expect(await doc.linkSentences('s-3', 's-1', 'paraphrase of')).toBe(true);
    await settle();
    expect(writes(doc.client)).toEqual(['spans.create', 'relations.create']);
    expect(callOf(doc.client, 'relations.create').args[2]).toBe('e-1');
    expect(doc.sentenceLinks.map((l) => [l.source, l.target])).toEqual([
      ['s-2', 's-1'],
      ['s-3', 's-1'],
    ]);
  });

  it('stamps nothing for a contributor either', async () => {
    const doc = makeIgtDoc({
      raw: raw(),
      user: { id: 'c@x.org' },
      project: { id: 'proj-1', vocabs: [], config: { plaid: { review: { users: ['c@x.org'] } } } },
    });
    expect(doc.isContributor).toBe(true);
    expect(await doc.linkSentences('s-2', 's-1', 'paraphrase of')).toBe(true);
    await settle();
    expect(callOf(doc.client, 'relations.create').args[4]).toBeUndefined();
    for (const c of doc.client.calls.filter((x) => x.kind === 'spans.create')) {
      expect(c.args[3]).toBeUndefined();
    }
  });

  it.each([
    ['itself', 's-1', 's-1', 'paraphrase of', LINK_REFUSALS.self],
    ['a label not listed', 's-1', 's-2', 'response to', LINK_REFUSALS.label],
  ])('refuses a link to %s and writes nothing', async (_what, a, b, label, refusal) => {
    const doc = makeIgtDoc({ raw: raw() });
    const onError = vi.fn();
    doc.onError = onError;
    expect(await doc.linkSentences(a, b, label)).toBe(false);
    expect(writes(doc.client)).toEqual([]);
    expect(doc.sentenceLinks).toEqual([]);
    expect(onError).toHaveBeenCalledWith(refusal);
  });

  it('refuses two sentences linked already in the other direction', async () => {
    const doc = makeIgtDoc({
      raw: raw({
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-2', sentence: 's-2' },
        ],
        relations: [{ id: 'r-1', source: 'e-2', target: 'e-1', value: 'paraphrase of' }],
      }),
    });
    expect(await doc.linkSentences('s-1', 's-2', 'ungrammatical form of')).toBe(false);
    expect(writes(doc.client)).toEqual([]);
  });

  it('writes nothing through a past state of the document', async () => {
    const client = makeFakeClient();
    const doc = makeIgtDoc({ raw: raw(), client, asOf: '2026-10-01T00:00:00Z' });
    expect(await doc.linkSentences('s-2', 's-1', 'paraphrase of')).toBe(false);
    expect(writes(client)).toEqual([]);
  });

  const bare = (user, client = makeFakeClient()) =>
    makeIgtDoc({
      raw: buildRawDoc({ body: BODY, sentences: SENTENCES, words: WORDS }),
      client,
      user,
      project: {
        id: 'proj-1',
        vocabs: [],
        config: {},
        maintainers: ['m@x.org'],
        writers: ['w@x.org'],
      },
    });

  it('makes the layers with a maintainer’s first link, in the same batch, shown at once', async () => {
    const doc = bare({ id: 'm@x.org' });
    const done = doc.linkSentences('s-2', 's-1', 'ungrammatical form of');
    expect(doc.layerInfo.sentenceLinks).toBeTruthy();
    expect(doc.sentenceLinks).toEqual([
      expect.objectContaining({ source: 's-2', target: 's-1', label: 'ungrammatical form of' }),
    ]);
    expect(await done).toBe(true);
    await settle();
    expect(writes(doc.client)).toEqual([
      'spanLayers.create',
      'spanLayers.setConfig',
      'spanLayers.setConstraints',
      'relationLayers.create',
      'relationLayers.setConfig',
      'relationLayers.setConfig',
      'relationLayers.setConstraints',
      'spans.create',
      'spans.create',
      'relations.create',
    ]);
    expect(doc.client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
    expect(doc.client.operations.map((o) => o.message)).toEqual(['Link sentences']);
    const endsLayer = callOf(doc.client, 'spanLayers.create').args[3].id;
    expect(callOf(doc.client, 'spans.create').args[0]).toBe(endsLayer);
  });

  it('gives the layers the default labels in the app’s language, French here, stored as such', async () => {
    await i18nTest.switchLanguage('fr', {});
    try {
      const doc = bare({ id: 'm@x.org' });
      expect(linkLabelsOf(null)).toEqual([
        'forme agrammaticale de',
        'variante de',
        'paraphrase de',
        'réponse à',
        'correction de',
      ]);
      expect(await doc.linkSentences('s-2', 's-1', 'variante de')).toBe(true);
      await settle();
      const labels = doc.client.calls.find(
        (c) => c.kind === 'relationLayers.setConfig' && c.args[2] === 'labels',
      );
      expect(labels.args[3][0]).toBe('forme agrammaticale de');
    } finally {
      await i18nTest.switchLanguage('en');
    }
    // Stored data: read back in English, they stay French.
    expect(linkLabelsOf({ config: { igt: { labels: ['variante de'] } } })).toEqual(['variante de']);
  });

  it('refuses a writer who is not a maintainer, with the plain sentence, and writes nothing', async () => {
    const doc = bare({ id: 'w@x.org' });
    const onError = vi.fn();
    doc.onError = onError;
    expect(await doc.linkSentences('s-2', 's-1', 'paraphrase of')).toBe(false);
    expect(writes(doc.client)).toEqual([]);
    expect(onError).toHaveBeenCalledWith(FIRST_LINK_MAINTAINER);
  });
});

describe('two first links on one sentence at once', () => {
  it('says the other person linked it, from the refusal’s structured violations, as a notice', async () => {
    const client = makeFakeClient();
    const doc = makeIgtDoc({ raw: raw(), client });
    const onError = vi.fn();
    doc.onError = onError;
    // Core refuses the second end on the sentence (single-span).
    client.batched = async () => {
      throw refusal(422, {
        error: 'A token has 2 values in "Sentence link ends" (at most 1 is allowed).',
        violations: [{ constraint: 'single-span', layer: 'ends-1' }],
        'violation-count': 1,
      });
    };
    await doc.linkSentences('s-2', 's-1', 'paraphrase of');
    await settle(3);
    const said = onError.mock.calls.map((c) => c[0]);
    expect(said).toContain('Someone else just linked this sentence. Try again.');
    expect(said.join(' ')).not.toMatch(/values in/);
  });
});

describe('a first link that finds the layers made meanwhile', () => {
  it('links once onto the layers that exist, and reads the page again', async () => {
    const client = makeFakeClient();
    // The server holds the layers already, under the derived ids, and an end
    // on sentence 1 from another page's link.
    const stored = raw({
      ends: [{ id: 'e-stored', sentence: 's-1' }],
      relations: [],
    });
    client.documents.get = async () => stored;
    const doc = makeIgtDoc({
      raw: buildRawDoc({ body: BODY, sentences: SENTENCES, words: WORDS }),
      client,
      user: { id: 'm@x.org' },
      project: { id: 'proj-1', vocabs: [], config: {}, maintainers: ['m@x.org'] },
    });
    const { endsId } = linkLayerIds('sentL');
    const real = client.batched.bind(client);
    let first = true;
    client.batched = async (fn) => {
      if (first) {
        first = false;
        throw refusal(409, { error: 'id-taken', 'id-taken': true, id: endsId });
      }
      return real(fn);
    };
    expect(await doc.linkSentences('s-2', 's-1', 'paraphrase of')).toBe(true);
    await settle(3);
    const made = doc.client.calls.filter((c) => c.kind === 'spans.create');
    expect(made.map((c) => c.args.slice(0, 2))).toEqual([['ends-1', ['s-2']]]);
    const rel = callOf(doc.client, 'relations.create');
    expect(rel.args.slice(0, 4)).toEqual([
      'links-1',
      made[0].args[5].id,
      'e-stored',
      'paraphrase of',
    ]);
    expect(doc.client.calls.some((c) => c.kind === 'spanLayers.create')).toBe(false);
  });
});

describe('relabelSentenceLink and removeSentenceLink', () => {
  const linked = () =>
    raw({
      ends: [
        { id: 'e-1', sentence: 's-1' },
        { id: 'e-2', sentence: 's-2' },
        { id: 'e-3', sentence: 's-3' },
      ],
      relations: [
        { id: 'r-1', source: 'e-2', target: 'e-1', value: 'paraphrase of' },
        { id: 'r-2', source: 'e-3', target: 'e-1', value: 'paraphrase of' },
      ],
    });

  it('relabels with one update, and refuses a label not listed', async () => {
    const doc = makeIgtDoc({ raw: linked() });
    expect(await doc.relabelSentenceLink('r-1', 'ungrammatical form of')).toBe(true);
    await settle();
    expect(writes(doc.client)).toEqual(['relations.update']);
    expect(callOf(doc.client, 'relations.update').args.slice(0, 2)).toEqual([
      'r-1',
      'ungrammatical form of',
    ]);
    expect(doc.sentenceLinks.find((l) => l.id === 'r-1').label).toBe('ungrammatical form of');
    expect(doc.client.operations.map((o) => o.message)).toEqual(['Change the sentence link']);
    expect(await doc.relabelSentenceLink('r-1', 'response to')).toBe(false);
  });

  it('removes the link and the end that held no other, keeping the shared one', async () => {
    const doc = makeIgtDoc({ raw: linked() });
    expect(await doc.removeSentenceLink('r-1')).toBe(true);
    await settle();
    expect(writes(doc.client)).toEqual(['relations.delete', 'spans.bulkDelete']);
    expect(callOf(doc.client, 'spans.bulkDelete').args[0]).toEqual(['e-2']);
    expect(doc.sentenceLinks.map((l) => l.id)).toEqual(['r-2']);
    expect(doc.layerInfo.sentenceLinkEnds.spans.map((s) => s.id)).toEqual(['e-1', 'e-3']);
    expect(doc.client.operations.map((o) => o.message)).toEqual(['Remove the sentence link']);
  });
});

describe('what a sentence merge and a reset show of the links', () => {
  it('moves the merged-away sentence’s end to the survivor when it has none', async () => {
    const doc = makeIgtDoc({
      raw: raw({
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-3', sentence: 's-3' },
        ],
        relations: [{ id: 'r-1', source: 'e-3', target: 'e-1', value: 'paraphrase of' }],
      }),
    });
    expect(await doc.mergeSentence('s-3')).toBe(true);
    expect(doc.sentenceLinks).toEqual([
      expect.objectContaining({ id: 'r-1', source: 's-2', target: 's-1' }),
    ]);
  });

  it('keeps both sentences’ links, moving the merged-away one’s onto the survivor’s end', async () => {
    const doc = makeIgtDoc({
      raw: raw({
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-2', sentence: 's-2' },
          { id: 'e-3', sentence: 's-3' },
        ],
        relations: [
          { id: 'r-1', source: 'e-1', target: 'e-3', value: 'paraphrase of' },
          { id: 'r-2', source: 'e-3', target: 'e-2', value: 'ungrammatical form of' },
        ],
      }),
    });
    expect(await doc.mergeSentence('s-2')).toBe(true);
    expect(doc.sentenceLinks.map((l) => [l.id, l.source, l.target])).toEqual([
      ['r-1', 's-1', 's-3'],
      ['r-2', 's-3', 's-1'],
    ]);
    expect(doc.layerInfo.sentenceLinkEnds.spans.map((s) => s.id)).toEqual(['e-1', 'e-3']);
    await settle();
    // In the merge's own batch, before the merge.
    expect(writes(doc.client)).toEqual(['relations.setTarget', 'spans.delete', 'tokens.merge']);
    expect(callOf(doc.client, 'relations.setTarget').args.slice(0, 2)).toEqual(['r-2', 'e-1']);
    expect(doc.client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
  });

  it('drops a link the move would make a second copy of, same ends and same label', async () => {
    const doc = makeIgtDoc({
      raw: raw({
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-2', sentence: 's-2' },
          { id: 'e-3', sentence: 's-3' },
        ],
        relations: [
          { id: 'r-1', source: 'e-1', target: 'e-3', value: 'paraphrase of' },
          { id: 'r-2', source: 'e-2', target: 'e-3', value: 'paraphrase of' },
          { id: 'r-3', source: 'e-2', target: 'e-3', value: 'variant of' },
        ],
      }),
    });
    expect(await doc.mergeSentence('s-2')).toBe(true);
    expect(doc.sentenceLinks.map((l) => [l.id, l.source, l.target, l.label])).toEqual([
      ['r-1', 's-1', 's-3', 'paraphrase of'],
      ['r-3', 's-1', 's-3', 'variant of'],
    ]);
    await settle();
    expect(callOf(doc.client, 'relations.bulkDelete').args[0]).toEqual(['r-2']);
  });

  it('drops a link between the two merged sentences', async () => {
    const doc = makeIgtDoc({
      raw: raw({
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-2', sentence: 's-2' },
        ],
        relations: [{ id: 'r-1', source: 'e-2', target: 'e-1', value: 'paraphrase of' }],
      }),
    });
    expect(await doc.mergeSentence('s-2')).toBe(true);
    expect(doc.sentenceLinks).toEqual([]);
    await settle();
    expect(callOf(doc.client, 'relations.bulkDelete').args[0]).toEqual(['r-1']);
  });

  it('keeps the links on the first part of a split', async () => {
    const doc = makeIgtDoc({
      raw: raw({
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-3', sentence: 's-3' },
        ],
        relations: [{ id: 'r-1', source: 'e-3', target: 'e-1', value: 'paraphrase of' }],
      }),
    });
    expect(await doc.splitSentence(2)).toBe(true);
    expect(doc.sentenceLinks).toEqual([expect.objectContaining({ source: 's-3', target: 's-1' })]);
  });

  it('deletes every link with Reset to single sentence', async () => {
    const doc = makeIgtDoc({
      raw: raw({
        ends: [
          { id: 'e-1', sentence: 's-1' },
          { id: 'e-3', sentence: 's-3' },
        ],
        relations: [{ id: 'r-1', source: 'e-3', target: 'e-1', value: 'paraphrase of' }],
      }),
    });
    expect(await doc.clearSentences()).toBe(true);
    await settle();
    expect(doc.sentenceLinks).toEqual([]);
    const deleted = doc.client.calls.find((c) => c.kind === 'spans.bulkDelete').args[0];
    expect(deleted).toEqual(expect.arrayContaining(['e-1', 'e-3']));
  });
});

describe('the layers’ ids', () => {
  // Pinned, and pinned the same in the backfill script's own test
  // (docs/backfills/test_backfill_sentence_link_layers.py).
  const SENTENCE_LAYER = '0195a3af-1c2b-7d3e-8f40-123456789abc';
  it('derives the same two UUIDv7s from a sentence layer’s id every time', () => {
    const ids = linkLayerIds(SENTENCE_LAYER);
    expect(ids).toEqual(linkLayerIds(SENTENCE_LAYER));
    expect(ids).toMatchInlineSnapshot(`
      {
        "endsId": "0195a3af-1c2b-7b1e-8190-e896b22d0b88",
        "linksId": "0195a3af-1c2b-7d13-b57b-1b286ce030ea",
      }
    `);
    for (const id of Object.values(ids)) {
      expect(id).toMatch(/^0195a3af-1c2b-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect(ids.endsId).not.toBe(ids.linksId);
  });
  it('stamps an id that is not a v7 from 2020 on with 2020-01-02', () => {
    const { endsId } = linkLayerIds('6f1c2d3e-4b5a-4c6d-8e7f-0123456789ab');
    expect(endsId.slice(0, 13)).toBe('016f638d-4400');
  });
});
