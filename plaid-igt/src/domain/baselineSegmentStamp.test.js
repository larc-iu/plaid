// A Baseline save that retypes a segment's words stamps the segment as an
// edit in its Media row does (PROVAUDIT B2): a verifier's makes a
// transcriber's segment theirs, a contributor's marks it contributed. A
// segment whose words the save did not change keeps its mark. The page shows
// the stamp before the server answers, and it is what the server stores.
import { beforeEach, describe, expect, it } from 'vitest';
import { PROVENANCE_KEYS } from '@larc-iu/plaid-client';
import { buildRawDoc, resetIds, makeIgtDoc } from './test-helpers.js';
import { segmentServer } from '../test/segmentServer.js';

const ANN = { id: 'ann@x.com', isAdmin: false };
const VERA = { id: 'vera@x.com', isAdmin: false };
const MACHINE = { prov: 'inferred', provSource: 'service:igt:transcribe', provProb: 0.7 };

const seg = (id, begin, end, timeBegin, timeEnd) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { timeBegin, timeEnd, ...MACHINE },
});

beforeEach(() => resetIds());

const setUp = (user) => {
  const raw = buildRawDoc({
    body: 'one two three',
    words: [],
    morphemes: [],
    alignmentTokens: [seg('a-1', 0, 3, 0, 1), seg('a-2', 4, 7, 1, 2), seg('a-3', 8, 13, 2, 3)],
  });
  raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL').config.igt.tokenizeNewText = false;
  const server = segmentServer(raw);
  const doc = makeIgtDoc({
    raw: structuredClone(server.stored),
    client: server.client,
    user,
    project: {
      id: 'proj-1',
      vocabs: [],
      config: { plaid: { review: { users: [ANN.id] } }, igt: {} },
      maintainers: [],
      writers: [ANN.id, VERA.id],
    },
  });
  doc._writes._retryDelay = () => 5;
  return { server, doc };
};

const segMeta = (raw, id) =>
  raw.textLayers[0].tokenLayers
    .find((l) => l.id === 'alignL' || l.tokens?.some((t) => t.id === id))
    .tokens.find((t) => t.id === id).metadata;

const save = (doc) =>
  doc.editBaselineText({
    base: doc.body,
    digest: doc.layerInfo.primaryTextLayer.text.digest,
    gaps: [{ start: 4, end: 7, value: 'TWO' }],
  });

describe('a Baseline save over a segment', () => {
  it("a verifier's retype makes the segment theirs, on the page and on the server", async () => {
    const { server, doc } = setUp(VERA);
    expect(await save(doc)).toBe(true);
    const page = (id) => doc.layerInfo.alignmentTokenLayer.tokens.find((t) => t.id === id).metadata;
    for (const key of PROVENANCE_KEYS) expect(page('a-2')).not.toHaveProperty(key);
    expect(page('a-1')).toMatchObject(MACHINE);
    expect(page('a-3')).toMatchObject(MACHINE);
    expect(segMeta(server.stored, 'a-2')).toEqual(page('a-2'));
    expect(segMeta(server.stored, 'a-1')).toEqual(page('a-1'));
  });

  it("a contributor's retype marks the segment contributed, on the page and on the server", async () => {
    const { server, doc } = setUp(ANN);
    let shown = null;
    const send = server.client.tokens.bulkUpdate;
    server.client.tokens.bulkUpdate = async (...a) => {
      shown = structuredClone(
        doc.layerInfo.alignmentTokenLayer.tokens.find((t) => t.id === 'a-2').metadata,
      );
      return send(...a);
    };
    expect(await save(doc)).toBe(true);
    const page = doc.layerInfo.alignmentTokenLayer.tokens.find((t) => t.id === 'a-2').metadata;
    expect(page).toMatchObject({ prov: 'contributed', provSource: 'user:ann@x.com' });
    expect(page).not.toHaveProperty('provProb');
    expect(shown).toEqual(page);
    expect(segMeta(server.stored, 'a-2')).toEqual(page);
  });
});
