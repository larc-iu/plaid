// A planned import reads as core would serve the project it makes, in core's
// orders: documents by name then id, tokens by begin, precedence (nulls
// last), end and id, spans by id, a span's tokens as written. The parity run
// compares it with core on real imports, and this pins the orders the ELAN
// family's data cannot show (no ties of begin within a layer, no span over
// several tokens).

import { describe, expect, it } from 'vitest';
import { readPlan, readsOfPlan } from './planReads.js';
import { convert } from './convert.js';
import { eaf, wav } from '../test/fixtures.js';

const project = {
  id: 'p',
  name: 'P',
  config: {},
  textLayers: [
    {
      id: 'tl',
      name: 'Main Text',
      config: {},
      tokenLayers: [
        {
          id: 'k',
          name: 'K',
          overlapMode: 'any',
          config: {},
          spanLayers: [{ id: 's', name: 'S', config: {}, relationLayers: [] }],
        },
      ],
    },
  ],
};
const doc = (id, name, extra = {}) => ({
  id,
  name,
  freeName: true,
  textLayers: [{ id: 'tl', text: { id: `x${id}`, body: 'abcdef' }, tokenLayers: [] }],
  ...extra,
});

describe('readsOfPlan', () => {
  it('lists documents by name, then id', async () => {
    const { documents } = await readsOfPlan({
      project,
      documents: [doc('d1', 'zebra'), doc('d2', 'apple'), doc('d0', 'apple')],
    });
    expect(documents.map((d) => d.name)).toEqual(['apple', 'apple (2)', 'zebra']);
    expect(documents.map((d) => d.id)).toEqual(['d2', 'd0', 'd1']);
  });

  it('orders tokens by begin, precedence with nulls last, end and id, and keeps a span’s tokens as written', async () => {
    const tokens = [
      { id: 't5', begin: 0, end: 4 },
      { id: 't4', begin: 0, end: 2 },
      { id: 't3', begin: 0, end: 2, precedence: 2 },
      { id: 't2', begin: 0, end: 6, precedence: 1 },
      { id: 't1', begin: 0, end: 2 },
    ];
    const d = doc('d1', 'one', {
      textLayers: [
        {
          id: 'tl',
          text: { id: 'x1', body: 'abcdef' },
          tokenLayers: [
            {
              id: 'k',
              tokens,
              spanLayers: [
                {
                  id: 's',
                  spans: [
                    { id: 'sq', tokens: ['t2'], value: 'w' },
                    { id: 'sp', tokens: ['t5', 't1', 't3'], value: 'v' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    const {
      documents: [read],
    } = await readsOfPlan({ project, documents: [d] });
    const k = read.textLayers[0].tokenLayers[0];
    expect(k.tokens.map((t) => t.id)).toEqual(['t2', 't3', 't1', 't4', 't5']);
    expect(k.spanLayers[0].spans.map((s) => s.id)).toEqual(['sp', 'sq']);
    expect(k.spanLayers[0].spans[0].tokens).toEqual(['t5', 't1', 't3']);
  });

  it('reads the same plan the same, and changes nothing of it', async () => {
    const plan = {
      project,
      documents: [doc('d1', 'one', { metadata: { b: 1, a: 2 } }), doc('d2', 'two')],
    };
    const before = JSON.stringify(plan);
    const a = await readsOfPlan(plan);
    const b = await readsOfPlan(plan);
    expect(JSON.stringify(plan)).toBe(before);
    expect(a).toEqual(b);
  });

  it('refuses a taken name the plan does not ask to free, as core does', async () => {
    const d = (id) => ({ ...doc(id, 'apple'), freeName: undefined });
    await expect(readsOfPlan({ project, documents: [d('d1'), d('d2')] })).rejects.toThrow(
      /HTTP 422 A document named “apple” already exists/,
    );
  });

  it('refuses what it does not read rather than reading less', async () => {
    await expect(readsOfPlan({ project: { id: 'p' }, documents: [] })).rejects.toThrow(
      /only a new project/,
    );
    await expect(
      readsOfPlan({ project: { ...project, vocabs: [{ id: 'v', link: true }] }, documents: [] }),
    ).rejects.toThrow(/a vocabulary the plan does not make/);
    await expect(readsOfPlan({ project, deletedDocuments: ['d9'], documents: [] })).rejects.toThrow(
      /documents to delete/,
    );
    // A layer the project does not hold, as core would refuse it.
    await expect(
      readsOfPlan({
        project,
        documents: [
          doc('d1', 'one', { textLayers: [{ id: 'tl', tokenLayers: [{ id: 'nope' }] }] }),
        ],
      }),
    ).rejects.toThrow(/token layer the project does not hold/);
  });

  it('refuses a token past its text as core does', async () => {
    const d = doc('d1', 'one', {
      textLayers: [
        {
          id: 'tl',
          text: { id: 'x', body: 'abc' },
          tokenLayers: [{ id: 'k', tokens: [{ id: 't', begin: 0, end: 4 }] }],
        },
      ],
    });
    await expect(readsOfPlan({ project, documents: [d] })).rejects.toThrow(
      'HTTP 400 Token ends beyond the end of its associated text',
    );
  });
});

describe('a plan with a lexicon, links, relations, comments and guidelines', () => {
  const full = () => ({
    project: {
      ...project,
      textLayers: [
        {
          ...project.textLayers[0],
          tokenLayers: [
            {
              ...project.textLayers[0].tokenLayers[0],
              spanLayers: [
                {
                  id: 's',
                  name: 'S',
                  config: {},
                  relationLayers: [{ id: 'r', name: 'R', config: {} }],
                },
              ],
            },
          ],
        },
      ],
      vocabs: [
        {
          id: 'v2',
          name: 'Lexicon',
          config: { igt: { kind: 'lexicon', gone: null } },
          items: [
            { id: 'i1', form: 'ab', metadata: { gloss: 'x' } },
            { id: 'i2', form: 'cd' },
          ],
          setItemMetadata: [{ id: 'i2', metadata: { gloss: 'y' } }],
          comments: [{ id: 'c3', entityType: 'vocab-item', entityId: 'i1', body: 'on an entry' }],
        },
        { id: 'v1', name: 'Other', config: {}, items: [] },
      ],
      guidelines: [
        { id: 'g2', title: 'b', body: 'two' },
        { id: 'g1', title: 'a', body: 'one', pinned: true },
      ],
    },
    documents: [
      doc('d1', 'one', {
        textLayers: [
          {
            id: 'tl',
            text: { id: 'x', body: 'abcdef' },
            tokenLayers: [
              {
                id: 'k',
                tokens: [
                  { id: 't1', begin: 0, end: 2 },
                  { id: 't2', begin: 2, end: 4 },
                ],
                spanLayers: [
                  {
                    id: 's',
                    spans: [
                      { id: 's1', tokens: ['t1'], value: 'A' },
                      { id: 's2', tokens: ['t2'] },
                    ],
                    relationLayers: [
                      {
                        id: 'r',
                        relations: [{ id: 'r1', source: 's2', target: 's1', value: 'dep' }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        vocabLinks: [
          { id: 'l2', vocabItem: 'i2', tokens: ['t2'] },
          { id: 'l1', vocabItem: 'i1', tokens: ['t1'] },
        ],
        comments: [
          { id: 'c2', entityType: 'token', entityId: 't1', body: 'later' },
          { id: 'c1', entityType: 'token', entityId: 't2', body: 'earlier' },
        ],
      }),
    ],
    commentSources: {
      c1: {
        author: { id: 'u1', name: 'Ana' },
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-02T00:00:00Z',
      },
      c2: { author: { id: 'u2', name: 'Bo' }, createdAt: '2026-02-01T00:00:00Z' },
    },
  });

  it('reads each as core serves it', async () => {
    const reads = await readsOfPlan(full());
    expect(reads.project.vocabs.map((v) => v.id)).toEqual(['v1', 'v2']);
    const lexicon = reads.vocabularies.find((v) => v.id === 'v2');
    expect(lexicon.config).toEqual({ igt: { kind: 'lexicon' } });
    expect(lexicon.items).toEqual([
      { id: 'i1', layer: 'v2', form: 'ab', metadata: { gloss: 'x' } },
      { id: 'i2', layer: 'v2', form: 'cd', metadata: { gloss: 'y' } },
    ]);
    const [read] = reads.documents;
    const k = read.textLayers[0].tokenLayers[0];
    expect(k.vocabs).toHaveLength(1);
    expect(k.vocabs[0].vocabLinks.map((l) => l.id)).toEqual(['l1', 'l2']);
    expect(k.vocabs[0].vocabLinks[0].vocabItem).toEqual({ id: 'i1', layer: 'v2', form: 'ab' });
    expect(k.spanLayers[0].spans.map((x) => x.value)).toEqual(['A', null]);
    expect(k.spanLayers[0].relationLayers[0].relations).toEqual([
      { id: 'r1', source: 's2', target: 's1', value: 'dep' },
    ]);
    // The document, its text, its tokens, its spans, its relations, its links.
    expect(read.version).toBe(6);
    expect(reads.guidelines.map((g) => [g.title, g.pinned])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('keeps the authors and times the source gives its comments', async () => {
    const reads = await readsOfPlan(full());
    expect(reads.comments.map((c) => [c.id, c.authorId, c.createdAt, c.updatedAt])).toEqual([
      ['c1', 'u1', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z'],
      ['c2', 'u2', '2026-02-01T00:00:00Z', null],
    ]);
    expect(reads.users).toEqual({ u1: 'Ana', u2: 'Bo' });
    expect(reads.vocabComments.v2.map((c) => [c.id, c.authorId, c.vocabLayerId])).toEqual([
      ['c3', null, 'v2'],
    ]);
    expect(reads.vocabComments.v1).toEqual([]);
  });

  it('counts the write that takes the importing mark off a vocabulary when the import is recorded', async () => {
    const plan = { ...full(), rulesAfter: { other: [] }, media: [{ documentId: 'd9' }] };
    const [read] = (await readsOfPlan(plan)).documents;
    expect(read.version).toBe(7);
  });

  it('puts another app’s rules in force, and does not read one the data breaks', async () => {
    const rule = (kind, layerId, list) => ({
      kind,
      layerId,
      name: layerId.toUpperCase(),
      constraints: { app: list },
      stored: null,
    });
    const plan = {
      ...full(),
      rulesAfter: {
        other: [
          rule('token', 'k', [{ type: 'single-link' }]),
          rule('span', 's', [{ type: 'single-span' }]),
        ],
      },
    };
    const { reads, warnings } = await readPlan(plan);
    const k = reads.project.textLayers[0].tokenLayers[0];
    expect(k.constraints).toEqual({ app: [{ type: 'single-link' }] });
    expect(k.spanLayers[0].constraints).toEqual({ app: [{ type: 'single-span' }] });
    expect(reads.documents[0].textLayers[0].tokenLayers[0].constraints).toEqual(k.constraints);
    expect(warnings).toEqual([]);
    // A second link on t1 breaks the first rule, which core would repair.
    plan.documents[0].vocabLinks.push({ id: 'l3', vocabItem: 'i2', tokens: ['t1'] });
    await expect(readPlan(plan)).rejects.toThrow(/repairs the data/);
  });

  it('refuses a document that breaks a rule its layer holds from the start', async () => {
    const plan = full();
    plan.project.textLayers[0].tokenLayers[0].constraints = { app: [{ type: 'single-link' }] };
    plan.documents[0].vocabLinks.push({ id: 'l3', vocabItem: 'i2', tokens: ['t1'] });
    await expect(readsOfPlan(plan)).rejects.toThrow(
      'HTTP 422 A token of "K" has 2 vocabulary links (at most 1 is allowed).',
    );
  });
});

describe('a recording core would refuse', () => {
  // A WAV coded as MPEG layer 3 (format tag 0x55), which no browser plays.
  const unplayable = () => {
    const w = wav('lake.wav');
    w.bytes[20] = 0x55;
    w.bytes[21] = 0x00;
    return w;
  };

  it('is left out with the app’s warning, and the export goes on', async () => {
    const out = await convert([eaf(), unplayable()], {
      from: 'eaf',
      to: 'textgrid',
      measure: false,
    });
    expect(out.files).toHaveLength(1);
    expect(out.warnings.some((w) => /media upload failed/.test(w))).toBe(true);
  });

  it('is left out of the read, with the app’s warning', async () => {
    const { reads, warnings } = await readPlan({
      project,
      documents: [doc('d1', 'One')],
      media: [{ documentId: 'd1', name: 'One', file: new File([unplayable().bytes], 'lake.wav') }],
    });
    expect(reads.media.size).toBe(0);
    expect(reads.documents[0].mediaUrl).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/"One": media upload failed/);
  });
});

describe('a recording', () => {
  const wavHeader = (coding) => {
    const b = new Uint8Array(64);
    b.set(
      [...'RIFF'].map((c) => c.charCodeAt(0)),
      0,
    );
    b.set(
      [...'WAVEfmt '].map((c) => c.charCodeAt(0)),
      8,
    );
    b[20] = coding;
    b[34] = 16;
    return b;
  };
  const withRecording = (bytes, name) => ({
    project,
    documents: [doc('d1', 'One')],
    media: [{ documentId: 'd1', name: 'One', file: new File([bytes], name) }],
  });

  it('is served with the type core gives it, read from its bytes', async () => {
    const { reads, warnings } = await readPlan(withRecording(wavHeader(1), 'talk.bin'));
    expect(reads.media.get('d1').type).toBe('audio/wav');
    expect(reads.documents[0].mediaUrl).toMatch(/\/documents\/d1\/media/);
    // The document, its text, and its recording.
    expect(reads.documents[0].version).toBe(3);
    expect(warnings).toEqual([]);
  });

  it('whose type the reader cannot tell is a PlanGap, never a guess', async () => {
    await expect(readPlan(withRecording(new Uint8Array(64), 'talk.xyz'))).rejects.toThrow(
      /media type of talk.xyz is not modelled/,
    );
  });
});
