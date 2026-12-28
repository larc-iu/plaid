// A planned import reads as core would serve the project it makes, in core's
// orders: documents by name then id, tokens by begin, precedence (nulls
// last), end and id, spans by id, a span's tokens as written. The parity run
// compares it with core on real imports, and this pins the orders the ELAN
// family's data cannot show (no ties of begin within a layer, no span over
// several tokens).

import { describe, expect, it, vi } from 'vitest';
import { configAsRead, readPlan, readsOfPlan } from './planReads.js';
import { convert as convertWith } from './convert.js';
import { uuidv7 } from './client/ids.js';
import { answered, eaf, wav } from '../test/fixtures.js';
import { formatMessage } from './messages.js';

// The package takes the ids and the time from its caller: these give
// fresh ids and one fixed time, as the converter's tool gives fresh ids
// and now.
const given = (options) => ({ mint: uuidv7, exportedAt: '2026-12-10T12:00:00.000Z', ...options });
const convert = (inputs, options) => convertWith(inputs, given(options));

// Ids are names here. Core takes only UUIDv7 ids (and so does the reader,
// with checkPlan), so each name is made into one that sorts as the name does
// (its characters' codes, left-aligned), and the reads are given back with
// the names in place of the ids.
const ID = /^(p|tl|k|s|r|t|v|x|nope|sp|sq|[a-z]{1,2}\d+)$/;
const U = (name) =>
  `01900000-0000-7000-8000-${[...name]
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('')
    .padEnd(12, '0')}`;
const UUID = /01900000-0000-7000-8000-([0-9a-f]{12})/g;
const nameOf = (hex) =>
  (hex.match(/../g) || [])
    .filter((h) => h !== '00')
    .map((h) => String.fromCharCode(parseInt(h, 16)))
    .join('');
// What holds no ids: values, names, bodies, metadata, config.
const NO_IDS = new Set(['metadata', 'body', 'value', 'name', 'form', 'title', 'config']);
const isPlain = (x) =>
  x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
const uuided = (x) => {
  if (typeof x === 'string') return ID.test(x) ? U(x) : x;
  if (Array.isArray(x)) return x.map(uuided);
  if (!isPlain(x)) return x;
  return Object.fromEntries(
    Object.entries(x).map(([k, v]) => [ID.test(k) ? U(k) : k, NO_IDS.has(k) ? v : uuided(v)]),
  );
};
const named = (x) => {
  if (typeof x === 'string') return x.replace(UUID, (_, hex) => nameOf(hex));
  if (Array.isArray(x)) return x.map(named);
  if (x instanceof Map) return new Map([...x].map(([k, v]) => [named(k), named(v)]));
  if (!isPlain(x)) return x;
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [named(k), named(v)]));
};
const reading = async (plan) => named(await readsOfPlan(uuided(plan)));
const readingPlan = async (plan) => named(await readPlan(uuided(plan)));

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
    const { documents } = await reading({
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
    } = await reading({ project, documents: [d] });
    const k = read.textLayers[0].tokenLayers[0];
    expect(k.tokens.map((t) => t.id)).toEqual(['t2', 't3', 't1', 't4', 't5']);
    expect(k.spanLayers[0].spans.map((s) => s.id)).toEqual(['sp', 'sq']);
    expect(k.spanLayers[0].spans[0].tokens).toEqual(['t5', 't1', 't3']);
  });

  it('reads the same plan the same, and changes nothing of it', async () => {
    const plan = uuided({
      project,
      documents: [doc('d1', 'one', { metadata: { b: 1, a: 2 } }), doc('d2', 'two')],
    });
    const before = JSON.stringify(plan);
    const a = await readsOfPlan(plan);
    const b = await readsOfPlan(plan);
    expect(JSON.stringify(plan)).toBe(before);
    expect(a).toEqual(b);
  });

  it('refuses a taken name the plan does not ask to free, as core does', async () => {
    const d = (id) => ({ ...doc(id, 'apple'), freeName: undefined });
    await expect(reading({ project, documents: [d('d1'), d('d2')] })).rejects.toThrow(
      /HTTP 422 A document named “apple” already exists/,
    );
  });

  it('refuses what it does not read rather than reading less', async () => {
    await expect(reading({ project: { id: 'p' }, documents: [] })).rejects.toThrow(
      /only a new project/,
    );
    await expect(
      reading({ project: { ...project, vocabs: [{ id: 'v', link: true }] }, documents: [] }),
    ).rejects.toThrow(/a vocabulary the plan does not make/);
    // A new project has no document to delete, as core finds.
    await expect(reading({ project, deletedDocuments: ['d9'], documents: [] })).rejects.toThrow(
      /has no document to delete/,
    );
    // A layer the project does not hold, as core would refuse it.
    await expect(
      reading({
        project,
        documents: [
          doc('d1', 'one', { textLayers: [{ id: 'tl', tokenLayers: [{ id: 'nope' }] }] }),
        ],
      }),
    ).rejects.toThrow(/is not a token layer of the project/);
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
    await expect(reading({ project, documents: [d] })).rejects.toThrow(
      'HTTP 400 Token ends beyond the end of its associated text',
    );
  });
});

describe('a plan core would refuse', () => {
  const tokens = (list) =>
    doc('d1', 'one', {
      textLayers: [
        { id: 'tl', text: { id: 'x', body: 'abcdef' }, tokenLayers: [{ id: 'k', tokens: list }] },
      ],
    });
  const refusedWith = (plan, message) => expect(reading(plan)).rejects.toThrow(message);

  it('is refused for an id named twice', async () => {
    await refusedWith(
      {
        project,
        documents: [
          tokens([
            { id: 't1', begin: 0, end: 1 },
            { id: 't1', begin: 1, end: 2 },
          ]),
        ],
      },
      /HTTP 400 The plan is not well formed: .*tokens\[1\]: The id .* is made twice/,
    );
  });

  it('is refused for an id that is not a UUIDv7', async () => {
    await expect(readsOfPlan({ project: { ...project, id: 'p' }, documents: [] })).rejects.toThrow(
      /HTTP 400 The plan is not well formed: project: p is not a UUIDv7/,
    );
  });

  it('is refused for a key core does not read', async () => {
    const d = tokens([{ id: 't1', begin: 0, end: 1 }]);
    d.textLayers[0].text.tokenEdge = [0, 1];
    await refusedWith({ project, documents: [d] }, /Unknown key “token-edge”/);
  });

  it('is refused for a comment about another document’s row, or a row that is not there', async () => {
    const one = tokens([{ id: 't1', begin: 0, end: 1 }]);
    const two = {
      ...doc('d2', 'two'),
      comments: [{ id: 'c1', entityType: 'token', entityId: 't1', body: 'astray' }],
    };
    await refusedWith(
      { project, documents: [one, two] },
      /documents\[1\]\.comments\[0\]: The token .* is not this document or one of its rows/,
    );
    const three = {
      ...doc('d3', 'three'),
      comments: [{ id: 'c2', entityType: 'token', entityId: 't9', body: 'nowhere' }],
    };
    await refusedWith({ project, documents: [three] }, /is not this document or one of its rows/);
  });

  it('is refused for a nested token layer core would not make', async () => {
    const nested = (parentMode, childMode) => ({
      ...project,
      textLayers: [
        {
          ...project.textLayers[0],
          tokenLayers: [
            { id: 'k', name: 'K', overlapMode: parentMode, config: {} },
            { id: 'k2', name: 'K2', overlapMode: childMode, parentTokenLayer: 'k', config: {} },
          ],
        },
      ],
    });
    await refusedWith(
      { project: nested('partitioning', 'partitioning'), documents: [] },
      'HTTP 400 A nested token layer may not use overlap-mode :partitioning',
    );
    await refusedWith(
      { project: nested('any', 'any'), documents: [] },
      'HTTP 400 Parent token layer must be :non-overlapping or :partitioning',
    );
  });

  it('is refused for a same-ancestor rule over a token layer whose tokens may overlap', async () => {
    const withRule = {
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
                  relationLayers: [
                    {
                      id: 'r',
                      name: 'R',
                      config: {},
                      constraints: { app: [{ type: 'same-ancestor', 'token-layer': U('k') }] },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    await refusedWith(
      { project: withRule, documents: [] },
      /Constraint 1 \(same-ancestor\): token layer .* must be partitioning or non-overlapping/,
    );
  });

  it('is refused for a guideline title past its length', async () => {
    await refusedWith(
      { project: { ...project, guidelines: [{ id: 'g1', title: 'a'.repeat(101), body: '' }] } },
      'HTTP 400 Guideline title exceeds 100 characters',
    );
  });

  it('is refused for values set twice on one entry in one request', async () => {
    const vocab = {
      id: 'v1',
      name: 'Lexicon',
      config: {},
      items: [{ id: 'i1', form: 'ab' }],
      setItemMetadata: [
        { id: 'i1', metadata: { gloss: 'x' } },
        { id: 'i1', metadata: { gloss: 'y' } },
      ],
    };
    await refusedWith(
      { project: { ...project, vocabs: [vocab] } },
      'HTTP 400 A vocab item may appear only once in a bulk update',
    );
  });

  it('is refused for a guideline body past its length', async () => {
    await refusedWith(
      {
        project: {
          ...project,
          guidelines: [{ id: 'g1', title: 'Glosses', body: 'a'.repeat(20001) }],
        },
      },
      'HTTP 400 Guideline body exceeds 20000 characters',
    );
  });

  it('is refused for values set on an entry past the metadata caps', async () => {
    const vocab = {
      id: 'v1',
      name: 'Lexicon',
      config: {},
      items: [{ id: 'i1', form: 'ab' }],
      setItemMetadata: [{ id: 'i1', metadata: { gloss: 'x'.repeat(10 * 1024 + 1) } }],
    };
    await refusedWith(
      { project: { ...project, vocabs: [vocab] } },
      'Metadata string value exceeds max length of 10240 characters',
    );
  });

  it('is refused for a same-ancestor rule naming a token layer of another text layer', async () => {
    const tokenLayer = (id, spanLayers) => ({
      id,
      name: id.toUpperCase(),
      overlapMode: 'non-overlapping',
      config: {},
      spanLayers,
    });
    const withRule = {
      ...project,
      textLayers: [
        {
          ...project.textLayers[0],
          tokenLayers: [
            tokenLayer('k', [
              {
                id: 's',
                name: 'S',
                config: {},
                relationLayers: [
                  {
                    id: 'r',
                    name: 'R',
                    config: {},
                    constraints: { app: [{ type: 'same-ancestor', 'token-layer': U('k2') }] },
                  },
                ],
              },
            ]),
          ],
        },
        { id: 'tl2', name: 'Other Text', config: {}, tokenLayers: [tokenLayer('k2', [])] },
      ],
    };
    await refusedWith(
      { project: withRule, documents: [] },
      /Constraint 1 \(same-ancestor\) needs token-layer, the id of a token layer on the text layer/,
    );
  });

  it('is refused for a comment’s anchor label past 200 code points, and keeps one trimmed', async () => {
    const withLabel = (anchorLabel) => ({
      project,
      documents: [
        {
          ...doc('d1', 'one'),
          comments: [{ id: 'c1', entityType: 'document', entityId: 'd1', body: 'b', anchorLabel }],
        },
      ],
    });
    await refusedWith(
      withLabel('\u{1D538}'.repeat(201)),
      'HTTP 400 Comment anchor label exceeds 200 characters',
    );
    expect((await reading(withLabel('  w  '))).comments[0].anchorLabel).toBe('w');
    expect((await reading(withLabel('   '))).comments[0].anchorLabel).toBeNull();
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
    const reads = await reading(full());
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
    const reads = await reading(full());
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
    const [read] = (await reading(plan)).documents;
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
    const { reads, warnings } = await readingPlan(plan);
    const k = reads.project.textLayers[0].tokenLayers[0];
    expect(k.constraints).toEqual({ app: [{ type: 'single-link' }] });
    expect(k.spanLayers[0].constraints).toEqual({ app: [{ type: 'single-span' }] });
    expect(reads.documents[0].textLayers[0].tokenLayers[0].constraints).toEqual(k.constraints);
    expect(warnings).toEqual([]);
    // A second link on t1 breaks the first rule, which core would repair.
    plan.documents[0].vocabLinks.push({ id: 'l3', vocabItem: 'i2', tokens: ['t1'] });
    await expect(readingPlan(plan)).rejects.toThrow(/repairs the data/);
  });

  it('refuses a document that breaks a rule its layer holds from the start', async () => {
    const plan = full();
    plan.project.textLayers[0].tokenLayers[0].constraints = { app: [{ type: 'single-link' }] };
    plan.documents[0].vocabLinks.push({ id: 'l3', vocabItem: 'i2', tokens: ['t1'] });
    await expect(reading(plan)).rejects.toThrow(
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
      choices: answered('eaf'),
    });
    expect(out.files).toHaveLength(1);
    expect(out.warnings.some((w) => /media upload failed/.test(formatMessage(w)))).toBe(true);
  });

  it('is left out of the read, with the app’s warning', async () => {
    const { reads, warnings } = await readingPlan({
      project,
      documents: [doc('d1', 'One')],
      media: [{ documentId: 'd1', name: 'One', file: new File([unplayable().bytes], 'lake.wav') }],
    });
    expect(reads.media.size).toBe(0);
    expect(reads.documents[0].mediaUrl).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(formatMessage(warnings[0])).toMatch(/"One": media upload failed/);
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
    const { reads, warnings } = await readingPlan(withRecording(wavHeader(1), 'talk.bin'));
    expect(reads.media.get('d1').type).toBe('audio/wav');
    expect(reads.documents[0].mediaUrl).toMatch(/\/documents\/d1\/media/);
    // The document, its text, and its recording.
    expect(reads.documents[0].version).toBe(3);
    expect(warnings).toEqual([]);
  });

  // The sender asks the page whether it plays a recording. The reader asks no
  // player (REV-STANDIN M2), so the same file reads the same on every machine:
  // a reader that asked would make a media element here, and wait on it.
  it('made playable first asks no media element, and is kept as it is', async () => {
    const ogg = new Uint8Array(64);
    ogg.set(
      [...'OggS'].map((c) => c.charCodeAt(0)),
      0,
    );
    const plan = withRecording(ogg, 'talk.ogg');
    plan.media[0].prepare = true;
    const made = vi.spyOn(document, 'createElement');
    try {
      const { reads, warnings } = await readingPlan(plan);
      const tags = made.mock.calls.map(([tag]) => String(tag).toLowerCase());
      expect(tags).not.toContain('audio');
      expect(tags).not.toContain('video');
      expect(reads.media.get('d1').type).toBe('audio/ogg');
      expect(reads.media.get('d1').bytes).toEqual(ogg);
      expect(warnings).toEqual([]);
    } finally {
      made.mockRestore();
    }
  });

  it('has the name it is stored under, the plan’s own or that of its file', async () => {
    const plan = withRecording(wavHeader(1), 'talk.wav');
    expect((await readingPlan(plan)).reads.media.get('d1').name).toBe('talk.wav');
    plan.media[0].storedName = 'Interview';
    expect((await readingPlan(plan)).reads.media.get('d1').name).toBe('Interview');
  });

  it('whose type the reader cannot tell is left out with a warning, never a guess', async () => {
    const { reads, warnings } = await readingPlan(withRecording(new Uint8Array(64), 'talk.wma'));
    expect(reads.media.has('d1')).toBe(false);
    expect(warnings.map((w) => formatMessage(w))).toEqual([
      expect.stringContaining('"One": media upload failed. The type of talk.wma is not known.'),
    ]);
  });
});

describe("the project's files", () => {
  const file = (id, name, text) => ({
    id,
    name,
    type: 'text/plain',
    bytes: new TextEncoder().encode(text),
  });

  it('are served by name, and an empty one is left out with the sender’s warning', async () => {
    const { reads, warnings } = await readingPlan({
      project,
      documents: [doc('d1', 'One')],
      files: [file('f3', 'b.txt', '3'), file('f2', 'a.txt', '2'), file('f1', 'c.txt', '')],
    });
    expect(reads.files.map((f) => [f.id, f.name, f.type])).toEqual([
      ['f2', 'a.txt', 'text/plain'],
      ['f3', 'b.txt', 'text/plain'],
    ]);
    expect(warnings.map((w) => formatMessage(w))).toEqual([
      '"c.txt": file not added. The file is empty.',
    ]);
  });

  it('read later are refused, never left out unsaid', async () => {
    const plan = {
      project,
      documents: [],
      files: [{ id: 'f', name: 'a.txt', type: '', load: () => {} }],
    };
    await expect(readingPlan(plan)).rejects.toThrow(/a file read when its turn comes/);
  });
});

// An archive's settings are whatever its file holds, and a namespace is a key.
describe('settings under a name every object has', () => {
  it.each(['__proto__', 'constructor'])('writes nothing outside the config for %s', (ns) => {
    configAsRead(JSON.parse(`{"${ns}": {"planted": "x"}}`));
    const planted = [{}.planted, Object.planted];
    delete Object.prototype.planted;
    delete Object.planted;
    expect(planted).toEqual([undefined, undefined]);
  });

  it('keeps a namespace named constructor', () => {
    expect(Object.entries(configAsRead({ constructor: { a: 1 } }))).toEqual([
      ['constructor', { a: 1 }],
    ]);
  });
});
