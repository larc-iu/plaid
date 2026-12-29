// The space between two words deleted makes one word (Luke, 2026-12-29). What
// igt says and writes about it beside the Baseline tab's question
// (useBaselineOperations.confirm.test.jsx): a transcript row's edit counts the
// same, and a contributor's save marks a value it joined as their merge does.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildRawDoc, makeIgtDoc, resetIds } from './test-helpers.js';
import { wordValues } from './mutations/document.js';

const ANN = { id: 'ann@x.com', isAdmin: false };
const VERA = { id: 'vera@x.com', isAdmin: false };

beforeEach(() => resetIds());

const open = (user, client = {}) => {
  const raw = buildRawDoc({
    body: 'im er da',
    words: [
      { id: 'w-1', begin: 0, end: 2 },
      { id: 'w-2', begin: 3, end: 5 },
      { id: 'w-3', begin: 6, end: 8 },
    ],
    alignmentTokens: [
      { id: 'a-1', text: 'text-1', begin: 0, end: 8, metadata: { timeBegin: 0, timeEnd: 1 } },
    ],
  });
  const layers = raw.textLayers[0].tokenLayers;
  const words = layers.find((l) => l.tokens?.some((t) => t.id === 'w-1'));
  words.config.plaid = { ...words.config.plaid, splitOnSpace: true };
  words.spanLayers[0].spans = [
    { id: 'pos-1', tokens: ['w-1'], value: 'N' },
    { id: 'pos-2', tokens: ['w-2'], value: 'V' },
    { id: 'pos-3', tokens: ['w-3'], value: 'V' },
  ];
  const morphemes = layers.find((l) => l.tokens?.some((t) => t.id === 'm-1'));
  morphemes.parentTokenLayer = words.id;
  morphemes.spanLayers[0].spans = [
    { id: 'gl-1', tokens: ['m-1'], value: 'in' },
    { id: 'gl-3', tokens: ['m-3'], value: 'there' },
  ];
  return makeIgtDoc({
    raw,
    client,
    user,
    project: {
      id: 'proj-1',
      vocabs: [],
      config: { plaid: { review: { users: [ANN.id] } }, igt: {} },
      maintainers: [],
      writers: [ANN.id, VERA.id],
    },
  });
};

describe('a transcript row edited so that two words join', () => {
  it('counts what lies under both words, and names them', () => {
    const { joined, loss } = open(VERA).segmentEditLoss('a-1', { text: 'imer da' });
    expect(joined.map((g) => g.map((w) => w.id))).toEqual([['w-1', 'w-2']]);
    expect(loss).toMatchObject({ annotations: 1, links: 0 });
  });

  it('counts nothing for an edit that joins none', () => {
    const { joined, loss } = open(VERA).segmentEditLoss('a-1', { text: 'im e da' });
    expect(joined).toEqual([]);
    expect(loss).toMatchObject({ annotations: 0, links: 0 });
  });
});

describe('a value a save joined with another', () => {
  const run = async (user) => {
    const sent = [];
    const client = {
      batched: async (send) =>
        send({
          spans: { patchMetadata: (id, ops) => sent.push([id, ops.map((op) => op.path[0])]) },
        }),
    };
    const doc = open(user, client);
    const before = wordValues(doc.layerInfo);
    doc._applyRawPatch((next, info) => {
      const [layer] = info.spanLayers.word;
      layer.spans[0].value = 'N | V';
      layer.spans = layer.spans.filter((s) => s.id !== 'pos-2');
      // Changed by someone else meanwhile.
      layer.spans.find((s) => s.id === 'pos-3').value = 'ADV';
    });
    await doc._stampJoinedValues(before);
    return { sent, spans: doc.layerInfo.spanLayers.word[0].spans };
  };

  it("is marked contributed by a contributor's save, and the others are left", async () => {
    const { sent, spans } = await run(ANN);
    expect(sent.map(([id]) => id)).toEqual(['pos-1']);
    expect(spans[0].metadata).toMatchObject({ prov: 'contributed', provSource: 'user:ann@x.com' });
    expect(spans[1].metadata?.prov).toBeUndefined();
  });

  it("is left as the server marks it by a verifier's", async () => {
    expect((await run(VERA)).sent).toEqual([]);
  });
});
