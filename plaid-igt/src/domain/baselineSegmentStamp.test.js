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

// core-text-tokens-r4#1: the segments were compared with their texts from
// before someone else's change, so a save elsewhere stamped the segment that
// person had retyped, and it lost its mark.
describe('a Baseline save moved onto a text someone else changed meanwhile', () => {
  const contributed = { prov: 'contributed', provSource: 'user:ben@x.com' };
  const benRetypes = (server) => {
    server.otherRetypes('a-3', '\u{1d465}e\u0301', 'ben@x.com');
    Object.assign(segMeta(server.stored, 'a-3'), contributed);
    delete segMeta(server.stored, 'a-3').provProb;
  };
  const typeInOne = (doc) =>
    doc.editBaselineText({
      base: doc.body,
      digest: doc.layerInfo.primaryTextLayer.text.digest,
      gaps: [{ start: 1, end: 1, value: '\u{1d465}' }],
    });
  const stored = (server) => {
    const cps = [...server.body];
    return Object.fromEntries(
      server.segments().map((s) => [s.id, cps.slice(s.begin, s.end).join('')]),
    );
  };

  it("leaves the other person's segment with its mark, and stamps the one it retyped", async () => {
    const { server, doc } = setUp(VERA);
    benRetypes(server);
    expect(await typeInOne(doc)).toBe(true);
    expect(server.body).toBe('o\u{1d465}ne two \u{1d465}e\u0301');
    expect(stored(server)).toEqual({
      'a-1': 'o\u{1d465}ne',
      'a-2': 'two',
      'a-3': '\u{1d465}e\u0301',
    });
    expect(segMeta(server.stored, 'a-3')).toEqual({ timeBegin: 2, timeEnd: 3, ...contributed });
    expect(segMeta(server.stored, 'a-1')).toEqual({ timeBegin: 0, timeEnd: 1 });
    expect(segMeta(server.stored, 'a-2')).toMatchObject(MACHINE);
    // The page shows what is stored.
    const page = doc.layerInfo.alignmentTokenLayer.tokens.find((t) => t.id === 'a-3').metadata;
    expect(page).toEqual(segMeta(server.stored, 'a-3'));
  });

  it('still stamps its own segment when its answer was lost and it is sent again', async () => {
    const { server, doc } = setUp(VERA);
    benRetypes(server);
    // The first send is refused as changed, the second stored with its
    // answer lost, and the third answered from it.
    const edit = server.client.texts.edit;
    let sends = 0;
    server.client.texts.edit = async (...a) => {
      sends += 1;
      if (sends === 2) server.loseNext();
      return edit(...a);
    };
    expect(await typeInOne(doc)).toBe(true);
    expect(sends).toBe(3);
    expect(segMeta(server.stored, 'a-1')).toEqual({ timeBegin: 0, timeEnd: 1 });
    expect(segMeta(server.stored, 'a-3')).toEqual({ timeBegin: 2, timeEnd: 3, ...contributed });
  });
});
