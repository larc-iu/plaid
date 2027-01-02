import { describe, it, expect, vi } from 'vitest';
import { writerPolicy } from '@larc-iu/plaid-client';
import {
  applyField,
  applyMerge,
  applyReanalyze,
  applyRespell,
  planField,
  planMerge,
  planReanalyze,
  planRespell,
} from './bulkRunner.js';
import { buildChange, buildReplacer } from './bulkPlan.js';
import { openPrecedent } from '@/domain/precedentCache.js';
import { buildRawDoc, makeFakeClient } from '@/domain/test-helpers.js';
import { getIgtLayerInfo } from '@/domain/layerInfo.js';

const VERIFIER = writerPolicy(null);
// A Bulk Edit writes to documents other than any one open, so a project
// precedent read taken before it (precedentCache.js) holds rows it changed.
// Every apply drops those reads, so the next document opened reads again.

const layerInfo = {
  primaryTokenLayer: { id: 'wordL' },
  morphemeTokenLayer: null,
  spanLayers: { word: [{ id: 'glossL', name: 'Gloss' }], morpheme: [], sentence: [] },
};

// The client's strict mode, as the real one keeps it: the document every write
// is stamped for, and the versions it knows.
const strictMode = () => ({
  documentVersions: {},
  strictModeDocumentId: null,
  enterStrictMode(docId) {
    this.strictModeDocumentId = docId;
  },
  exitStrictMode() {
    this.strictModeDocumentId = null;
  },
});

let logins = 0;
function precedentClient() {
  return {
    ...strictMode(),
    baseUrl: 'http://core',
    token: `bulk-${++logins}`,
    projects: { listDocuments: async () => [{ id: 'a', version: 1 }] },
    documents: { get: async (id) => ({ id, version: 1 }) },
    vocabLayers: { get: async (id) => ({ id, items: [] }) },
    query: vi.fn(async () => ({ results: [] })),
    withOperation: async (_label, fn) => fn(),
    batched: async (fn) => {
      await fn({
        texts: { update: () => {} },
        spans: { bulkUpdate: () => {} },
        tokens: { bulkUpdate: () => {} },
        vocabItems: { bulkUpdate: () => {}, merge: () => {} },
      });
      return [];
    },
    spans: { bulkUpdate: async () => ({}) },
    tokens: { bulkUpdate: async () => ({}) },
    vocabItems: { bulkUpdate: async () => ({}) },
  };
}

const docOf = (client) => ({
  id: 'a',
  raw: { id: 'a', version: 1 },
  projectId: 'p1',
  client,
  layerInfo,
  vocabularies: {},
  dataVersion: 0,
  sentences: [],
});

const projectReads = (client) => client.query.mock.calls.filter(([q]) => !q.where[0][2].doc).length;

const applies = {
  respell: (client) =>
    applyRespell(
      client,
      { rows: [{ docId: 'a', textId: 't', morphemes: [] }], lexiconRows: [], versions: { a: 1 } },
      { label: 'Respell' },
    ),
  field: (client) =>
    applyField(
      client,
      { rows: [{ kind: 'span', id: 's', docId: 'a', new: 'x' }], versions: { a: 1 } },
      { writer: VERIFIER, label: 'Replace' },
    ),
  reanalyze: (client) =>
    applyReanalyze(
      client,
      {
        rows: [{ docId: 'a', id: 'w' }],
        docs: [{ id: 'a', raw: { version: 1 }, bulkReplaceAnalyses: async () => 1 }],
      },
      { analysis: {}, label: 'Re-analyze' },
    ),
  merge: (client) => applyMerge(client, {}, { survivorId: 'k2', loserIds: ['k1'], label: 'Merge' }),
};

describe('Bulk Edit and the project precedent read', () => {
  for (const [name, apply] of Object.entries(applies)) {
    it(`${name} drops the read, so the next document reads the project again`, async () => {
      const client = precedentClient();
      await openPrecedent(docOf(client));
      expect(projectReads(client)).toBe(1);
      await apply(client);
      await openPrecedent(docOf(client));
      expect(projectReads(client)).toBe(2);
    });
  }
});

// The audit log is a study's record: every apply is one operation of kind
// bulk-edit, whose ref names which of the four changes it was.
describe('Bulk Edit in the audit log', () => {
  const actions = { respell: 'respell', field: 'replace', reanalyze: 'reanalyze', merge: 'merge' };
  for (const [name, apply] of Object.entries(applies)) {
    it(`${name} is one bulk-edit operation`, async () => {
      const client = precedentClient();
      const opts = [];
      client.withOperation = async (_label, fn, o) => {
        opts.push(o);
        return fn();
      };
      await apply(client);
      expect(opts).toEqual([{ kind: 'bulk-edit', ref: `action:${actions[name]}` }]);
    });
  }
});

// A merge is the reference updates and the core's merge, in one batch. The
// core moves every link the losers have when it runs, so a link made after
// the preview follows too (it was deleted with the loser when the links were
// harvested at Preview and re-made one by one).
describe('applyMerge', () => {
  const mergeClient = (answer) => {
    const queued = [];
    return {
      queued,
      withOperation: async (_label, fn) => fn(),
      batched: async (fn) => {
        const op =
          (kind) =>
          (...args) =>
            queued.push([kind, ...args]);
        await fn({
          vocabItems: {
            bulkUpdate: op('vocabItems.bulkUpdate'),
            merge: op('vocabItems.merge'),
            bulkDelete: op('vocabItems.bulkDelete'),
          },
          vocabLinks: { bulkCreate: op('vocabLinks.bulkCreate') },
        });
        return queued.map(([kind]) => ({
          status: 200,
          body: kind === 'vocabItems.merge' ? answer : {},
        }));
      },
    };
  };

  it('sends the reference updates and the merge as one batch, and reports what the core did', async () => {
    const client = mergeClient({ moved: 3, duplicates: 1, removed: ['k1'] });
    const refUpdates = [{ id: 'k3', metadata: [{ op: 'set', path: ['parent'], value: 'k2' }] }];
    const out = await applyMerge(
      client,
      { refUpdates },
      { survivorId: 'k2', loserIds: ['k1'], label: 'Merge' },
    );
    expect(client.queued).toEqual([
      ['vocabItems.bulkUpdate', refUpdates],
      ['vocabItems.merge', 'k2', ['k1']],
    ]);
    expect(out).toEqual({
      linksMoved: 3,
      duplicatesRemoved: 1,
      entriesRemoved: 1,
      entriesRepointed: 1,
    });
  });

  it('makes no link of its own and deletes nothing itself', async () => {
    const client = mergeClient({ moved: 0, duplicates: 0, removed: [] });
    await applyMerge(client, {}, { survivorId: 'k2', loserIds: ['k1', 'k4'], label: 'Merge' });
    expect(client.queued).toEqual([['vocabItems.merge', 'k2', ['k1', 'k4']]]);
  });
});

// A text replace names offsets in the text the preview read. Apply again
// after a refusal partway must not respell the documents that already landed.
describe('applyRespell', () => {
  const row = (docId, begin) => ({
    docId,
    textId: `t-${docId}`,
    begin,
    end: begin + 3,
    new: 'kaat',
    morphemes: [],
  });

  const versions = { a: 1, b: 1 };

  it('a retry after a refused document sends only what did not land', async () => {
    const client = Object.assign(makeFakeClient(), strictMode());
    let refuse = true;
    client.batched = async (fn) => {
      const b = client.batch();
      await fn(b);
      if (refuse && client.calls.at(-1).args[0] === 't-b') {
        b.abort();
        throw Object.assign(new Error('HTTP 500'), { status: 500 });
      }
      return b.submit();
    };
    const rows = [row('a', 0), row('b', 4)];
    const opts = {
      writer: writerPolicy(null),
      includeMorphemes: true,
      includeLexicon: false,
      label: 'Respell',
    };
    // It stops at b, having written a, and says so.
    const first = await applyRespell(client, { rows, lexiconRows: [], versions }, opts);
    expect(first.docsChanged).toBe(1);
    expect(first.failed.error.message).toBe('HTTP 500');
    refuse = false;
    const out = await applyRespell(client, { rows, lexiconRows: [], versions }, opts);
    expect(out.docsChanged).toBe(1);
    const texts = client.calls.filter((c) => c.kind === 'texts.update').map((c) => c.args[0]);
    // a once, then b refused, then b again. Never a second time.
    expect(texts).toEqual(['t-a', 't-b', 't-b']);
  });

  it('a respelled word keeps its time, and one out of date stays out of date', async () => {
    const client = Object.assign(makeFakeClient(), strictMode());
    const timed = (id, begin, of) => ({
      ...row('a', begin),
      id,
      old: 'kat',
      metadata: { timing: { begin: 1, end: 2, of } },
    });
    const rows = [timed('w1', 0, 'kat'), timed('w2', 4, 'kit'), { ...row('a', 8), id: 'w3' }];
    await applyRespell(
      client,
      { rows, lexiconRows: [], versions },
      { writer: VERIFIER, label: 'Respell' },
    );
    const sent = client.calls
      .filter((c) => c.kind === 'tokens.bulkUpdate')
      .flatMap((c) => c.args[0]);
    expect(sent.map((u) => u.id)).toEqual(['w1']);
    expect(JSON.stringify(sent[0].metadata)).toContain('"of":"kaat"');
  });

  it('never renames an entry of a vocabulary the person does not maintain', async () => {
    const client = makeFakeClient();
    client.vocabLayers.get = async (id) => ({
      id,
      items: [
        { id: 'i1', form: 'kat' },
        { id: 'i2', form: 'kit' },
      ],
    });
    const lexiconRows = [
      { id: 'i1', kind: 'lexicon', vocabId: 'v1', old: 'kat', new: 'cat' },
      { id: 'i2', kind: 'lexicon', vocabId: 'v1', old: 'kit', new: 'cit', locked: true },
    ];
    const out = await applyRespell(
      client,
      { rows: [], lexiconRows },
      { includeLexicon: true, label: 'Respell' },
    );
    expect(out.entriesChanged).toBe(1);
    const sent = client.calls
      .filter((c) => c.kind === 'vocabItems.bulkUpdate')
      .flatMap((c) => c.args[0].map((u) => u.id));
    expect(sent).toEqual(['i1']);
  });
});

// A preview reads every document a change touches. Each read names only the
// layers the preview looks at, and the entry lists are shared by the run.
describe('the previews read what they need', () => {
  const project = () => {
    const p = buildRawDoc();
    p.id = 'p1';
    p.vocabs = [{ id: 'v1' }];
    // Another app's token layer, whose links a merge must still see.
    p.textLayers[0].tokenLayers.push({ id: 'udL', config: {}, spanLayers: [] });
    return p;
  };
  const readClient = () => {
    const reads = [];
    return {
      reads,
      query: async () => ({
        results: [
          ['d1', 2],
          ['d2', 1],
        ],
      }),
      documents: {
        get: async (id, full, asOf, layers) => {
          reads.push({ id, layers: layers ? [...layers].sort() : null });
          return { ...buildRawDoc({ body: 'ka ta' }), id };
        },
      },
      vocabLayers: {
        get: async () => ({ id: 'v1', name: 'Lexicon', items: [{ id: 'k1', form: 'ka' }] }),
      },
    };
  };
  const substrate = ['alignL', 'morphL', 'sentL', 'tl-1', 'wordL'];
  const replace = buildReplacer('ka', 'exact', 'kaa');

  it('a respell reads the text, the words and the morphemes', async () => {
    const client = readClient();
    const p = project();
    const { docs } = await planRespell(client, p, getIgtLayerInfo(p), {
      find: 'ka',
      matchType: 'exact',
      apply: replace.apply,
    });
    expect(docs.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(client.reads.map((r) => r.layers)).toEqual([substrate, substrate]);
  });

  it('a respell joins a clitic with "=" when its entry gives it the type', async () => {
    const client = readClient();
    const raw = buildRawDoc({
      body: 'kani',
      words: [{ id: 'w-1', begin: 0, end: 4 }],
      morphemes: [
        { id: 'm-1', text: 'text-1', begin: 0, end: 4, precedence: 1, metadata: { form: 'ka' } },
        { id: 'm-2', text: 'text-1', begin: 0, end: 4, precedence: 2, metadata: { form: 'ni' } },
      ],
    });
    const entry = { id: 'k2', form: 'ni', metadata: { morphType: 'enclitic' } };
    raw.textLayers[0].tokenLayers[2].vocabs = [
      { id: 'v-clitic', vocabLinks: [{ id: 'l1', tokens: ['m-2'], vocabItem: entry }] },
    ];
    client.query = async () => ({ results: [['d1', 1]] });
    client.documents.get = async (id) => ({ ...structuredClone(raw), id });
    client.vocabLayers.get = async () => ({ id: 'v-clitic', name: 'Lexicon', items: [entry] });
    const p = { ...project(), vocabs: [{ id: 'v-clitic' }] };
    const { rows, replan } = await planRespell(client, p, getIgtLayerInfo(p), {
      find: 'a',
      matchType: 'contains',
      apply: buildReplacer('a', 'contains', 'e').apply,
    });
    const joiners = (list) => list[0].chain.map((c) => c.joiner);
    expect(joiners(rows)).toEqual(['', '=']);
    expect(joiners((await replan('d1')).rows)).toEqual(['', '=']);
  });

  // Planned without a vocabulary, a re-analysis would take the old links away
  // and write none, and a respell would leave its entries out unsaid.
  it('a preview that cannot read a vocabulary fails, and plans nothing', async () => {
    const client = readClient();
    client.vocabLayers.get = async () => {
      throw Object.assign(new Error('HTTP 502'), { status: 502 });
    };
    const p = { ...project(), vocabs: [{ id: 'v-unread' }] };
    const said = '1 vocabulary could not be read. Preview again.';
    await expect(planReanalyze(client, p, getIgtLayerInfo(p), 'ka')).rejects.toThrow(said);
    await expect(
      planRespell(client, p, getIgtLayerInfo(p), {
        find: 'ka',
        matchType: 'exact',
        apply: replace.apply,
      }),
    ).rejects.toThrow(said);
  });

  // A project the pattern language reads, and the documents it matches in.
  const patternClient = (results) => {
    const client = readClient();
    const queries = [];
    return Object.assign(client, {
      queries,
      server: { limits: async () => ({}) },
      projects: {
        listDocuments: async () =>
          ['d1', 'd2'].map((id) => ({ id, version: buildRawDoc().version })),
      },
      query: async (q) => {
        queries.push(q);
        return { results, truncated: false };
      },
    });
  };
  const change = buildChange({ action: 'replace', find: 'x', matchType: 'exact', repl: 'y' });
  const GLOSS = { kind: 'span', layerId: 'msl-0', scope: 'morpheme', field: 'Gloss' };

  it('a field replace reads its field and the ones its pattern reads, and queries once', async () => {
    const client = patternClient([
      ['d1', 'm-1'],
      ['d1', 'm-1'],
      ['d2', 'm-1'],
    ]);
    const p = project();
    const info = getIgtLayerInfo(p);
    const [pos] = info.spanLayers.word;
    await planField(client, p, info, {
      pattern: `w[${pos.name}="v"]{ m[]@a }`,
      name: 'a',
      target: GLOSS,
      change,
    });
    expect(client.queries).toHaveLength(1);
    expect(client.reads.map((r) => r.id).sort()).toEqual(['d1', 'd2']);
    expect(client.reads[0].layers).toEqual([...substrate, 'msl-0', pos.id].sort());
  });

  it('a change of morpheme forms reads no field its pattern does not', async () => {
    const client = patternClient([['d1', 'm-1']]);
    const p = project();
    await planField(client, p, getIgtLayerInfo(p), {
      pattern: 'm[form="x"]',
      name: null,
      target: { kind: 'morpheme', layerId: 'morphL' },
      change,
    });
    expect(client.reads[0].layers).toEqual(substrate);
  });

  // The pattern is answered first and the documents are read after it, so one
  // saved in between holds matches the pattern may no longer make.
  it('a document saved while the preview was reading refuses the preview', async () => {
    const client = patternClient([['d1', 'm-1']]);
    const p = project();
    const read = client.documents.get;
    client.documents.get = async (...a) => ({ ...(await read(...a)), version: 99 });
    await expect(
      planField(client, p, getIgtLayerInfo(p), {
        pattern: 'm[]',
        name: null,
        target: GLOSS,
        change,
      }),
    ).rejects.toThrow('A document changed during the preview. Preview again.');
  });

  it('a pattern with more matches than core answers with reads no document', async () => {
    const client = patternClient([['d1', 'm-1']]);
    client.query = async () => ({ results: [['d1', 'm-1']], truncated: true });
    const p = project();
    await expect(
      planField(client, p, getIgtLayerInfo(p), {
        pattern: 'm[]',
        name: null,
        target: GLOSS,
        change,
      }),
    ).rejects.toThrow('Over 100,000 matches. Narrow the pattern.');
    expect(client.reads).toEqual([]);
  });

  it('a merge counts the links, as the server counts the ones it moves, and reads no document', async () => {
    const client = readClient();
    // One row per document, link and word: l1 is a multi-word expression
    // over two words, and counts once.
    const answers = {
      k1: [
        ['d1', 'l1', 't1', 1],
        ['d1', 'l1', 't2', 1],
        ['d2', 'l2', 't9', 1],
      ],
      k2: [['d1', 'l3', 't3', 1]],
    };
    client.query = async (q) => ({ results: answers[q.where[1][2]] });
    expect(await planMerge(client, 'v1', ['k1', 'k2'])).toEqual({
      links: 3,
      docs: 2,
      duplicates: 0,
    });
    expect(client.reads).toEqual([]);
  });

  it("a merge counts the links it drops as duplicates, by the server's rule", async () => {
    const client = readClient();
    // The survivor s is on t1+t2 in d1. k1's l1 is on the same two words, so
    // it is dropped. k1's l2 and k2's l3 are both on t3: the first moves and
    // the second is dropped. l4 is on t1 alone, a different set of words.
    const answers = {
      s: [
        ['d1', 'l0', 't2', 1],
        ['d1', 'l0', 't1', 1],
      ],
      k1: [
        ['d1', 'l1', 't1', 1],
        ['d1', 'l1', 't2', 1],
        ['d1', 'l2', 't3', 1],
      ],
      k2: [
        ['d1', 'l3', 't3', 1],
        ['d1', 'l4', 't1', 1],
      ],
    };
    client.query = async (q) => ({ results: answers[q.where[1][2]] });
    expect(await planMerge(client, 'v1', ['k1', 'k2'], 's')).toEqual({
      links: 4,
      docs: 1,
      duplicates: 2,
    });
  });

  it('a re-analyze reads every field, over one shared entry list', async () => {
    const client = readClient();
    const p = project();
    const { docs } = await planReanalyze(client, p, getIgtLayerInfo(p), 'ka');
    expect(client.reads[0].layers).toEqual([...substrate, 'msl-0', 'ssl-0', 'wsl-0'].sort());
    const [a, b] = docs.map((d) => d.vocabularies.v1.items);
    expect(a).toBe(b);
    expect(Object.isFrozen(a)).toBe(true);
  });
});
