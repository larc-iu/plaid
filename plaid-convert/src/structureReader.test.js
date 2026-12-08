// The reader of a planned import serves what core serves, in core's orders:
// documents by name then id, tokens by begin, precedence (nulls last), end
// and id, a span's tokens as written. The parity run compares it with core on
// real imports, and this pins the orders the ELAN family's data cannot show
// (no ties of begin within a layer, no span over several tokens).

import { describe, expect, it } from 'vitest';
import { servableMedia, structureClient } from './structureReader.js';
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
  textLayers: [{ id: 'tl', text: { id: `x${id}`, body: 'abcdef' }, tokenLayers: [] }],
  ...extra,
});

describe('structureClient', () => {
  it('lists documents by name, then id', async () => {
    const c = structureClient({
      project,
      documents: [doc('d1', 'zebra'), doc('d2', 'apple'), doc('d0', 'apple')],
    });
    expect((await c.projects.listDocuments('p')).map((d) => d.name)).toEqual([
      'apple',
      'apple (2)',
      'zebra',
    ]);
    expect((await c.projects.listDocuments('p')).map((d) => d.id)).toEqual(['d2', 'd0', 'd1']);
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
                { id: 's', spans: [{ id: 'sp', tokens: ['t5', 't1', 't3'], value: 'v' }] },
              ],
            },
          ],
        },
      ],
    });
    const read = await structureClient({ project, documents: [d] }).documents.get('d1', true);
    const k = read.textLayers[0].tokenLayers[0];
    expect(k.tokens.map((t) => t.id)).toEqual(['t2', 't3', 't1', 't4', 't5']);
    expect(k.spanLayers[0].spans[0].tokens).toEqual(['t5', 't1', 't3']);
  });

  it('refuses relations rather than serving none', () => {
    const d = doc('d1', 'one', {
      textLayers: [
        {
          id: 'tl',
          tokenLayers: [
            {
              id: 'k',
              spanLayers: [{ id: 's', relationLayers: [{ id: 'r', relations: [{ id: 'x' }] }] }],
            },
          ],
        },
      ],
    });
    expect(() => structureClient({ project, documents: [d] })).toThrow(/relations/);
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

  it('is dropped from the plan read, so nothing serves it', async () => {
    const { structure, warnings } = await servableMedia({
      project,
      documents: [],
      media: [{ documentId: 'd1', name: 'One', file: new File([unplayable().bytes], 'lake.wav') }],
    });
    expect(structure.media).toEqual([]);
    expect(warnings).toHaveLength(1);
  });
});
