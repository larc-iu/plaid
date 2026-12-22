// A new segment's text is a sentence of its own (Luke, 2026-12-11): the
// sentence the new text lands in is cut around it, in the same batch as the
// text and the segment. What is left of the old sentence on either side stays
// a sentence, the piece holding its own text keeping its id and translation
// (the cut machine transcription makes, plaid-client-py
// `_update_sentence_partitioning`). Against a server that keeps what it
// stores (test/segmentServer.js), whose raw insert moves the sentences as the
// core does (probed on a core, SEGSENT round).
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from './test-helpers.js';
import { segmentServer } from '../test/segmentServer.js';
import { newSegmentSentenceCuts, sentenceOfSegment } from './segments.js';
import { PROV, PROVENANCE_KEYS } from '@larc-iu/plaid-client';

beforeEach(() => resetIds());

const seg = (id, begin, end, timeBegin, timeEnd, speaker) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { timeBegin, timeEnd, ...(speaker ? { speaker } : {}) },
});
const wordsOf = (body) =>
  [...body.matchAll(/\S+/g)].map((m, i) => ({
    id: `w-${i + 1}`,
    begin: m.index,
    end: m.index + m[0].length,
  }));

// `Alpha one. Beta two.`: two sentences with a translation each, a segment
// over each sentence's text, at 1 to 2 s and 5 to 6 s.
const BODY = 'Alpha one. Beta two.';
const twoSentences = () => {
  const raw = buildRawDoc({
    body: BODY,
    words: wordsOf(BODY),
    morphemes: [],
    sentences: [
      { id: 's-1', begin: 0, end: 11 },
      { id: 's-2', begin: 11, end: 20 },
    ],
    alignmentTokens: [seg('a-1', 0, 10, 1, 2), seg('a-2', 11, 20, 5, 6)],
  });
  sentL(raw).spanLayers[0].spans = [
    { id: 'tr-1', tokens: ['s-1'], value: 'T-one' },
    { id: 'tr-2', tokens: ['s-2'], value: 'T-two' },
  ];
  return raw;
};

const sentL = (raw) => raw.textLayers[0].tokenLayers.find((l) => l.id === 'sentL');
const alignL = (raw) => raw.textLayers[0].tokenLayers.find((l) => l.id === 'alignL');

const open = (server, client = server.client, user = 'a') => {
  const doc = makeIgtDoc({ raw: structuredClone(server.stored), client, user: { id: user } });
  doc._writes._retryDelay = () => 2;
  doc.onError = () => {};
  return doc;
};
const idle = async (doc) => {
  while (doc.isSaving) await settle();
};

// The sentences of a raw document: their text and translation.
const sentencesOf = (raw) => {
  const body = [...raw.textLayers[0].text.body];
  const layer = sentL(raw);
  return [...layer.tokens]
    .sort((a, b) => a.begin - b.begin)
    .map((s) => ({
      text: body.slice(s.begin, s.end).join(''),
      tr: layer.spanLayers[0].spans.filter((sp) => sp.tokens.includes(s.id)).map((sp) => sp.value),
    }));
};

// The partition holds: a gapless cover of the body, no sentence of
// whitespace alone, every word inside one sentence. And the page shows what
// the server stores, ids included.
const consistent = (server, ...docs) => {
  const raw = server.stored;
  const body = [...raw.textLayers[0].text.body];
  const sentences = [...sentL(raw).tokens].sort((a, b) => a.begin - b.begin);
  expect(sentences[0].begin).toBe(0);
  expect(sentences.at(-1).end).toBe(body.length);
  sentences.forEach((s, i) => {
    if (i) expect(s.begin).toBe(sentences[i - 1].end);
    expect(body.slice(s.begin, s.end).join('').trim()).not.toBe('');
  });
  for (const w of raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL').tokens) {
    expect(sentences.some((s) => s.begin <= w.begin && w.end <= s.end)).toBe(true);
  }
  const shape = (r) =>
    [...sentL(r).tokens].sort((a, b) => a.begin - b.begin).map((t) => [t.id, t.begin, t.end]);
  for (const doc of docs) {
    expect(doc.body).toBe(raw.textLayers[0].text.body);
    expect(shape(doc._raw)).toEqual(shape(raw));
    // The integrity check that runs on open finds nothing.
    expect(doc.validateOnOpen().findings).toEqual([]);
  }
};

// Each segment of the document is exactly one sentence.
const eachSegmentItsSentence = (doc) => {
  for (const a of doc.alignmentTokens) {
    expect(sentenceOfSegment(doc.layerInfo.sentenceTokenLayer.tokens, doc.body, a)).not.toBeNull();
  }
};

describe('a new segment on a document with sentences', () => {
  it('after the last segment: the last sentence keeps its text and translation, the new text is a sentence', async () => {
    const server = segmentServer(twoSentences());
    const doc = open(server);
    expect(await doc.createAlignment({ text: 'Gamma', timeBegin: 8, timeEnd: 9 })).toBe(true);
    // Shown at once, before the server answers.
    expect(sentencesOf(doc._raw)).toEqual([
      { text: 'Alpha one. ', tr: ['T-one'] },
      { text: 'Beta two.\n', tr: ['T-two'] },
      { text: 'Gamma', tr: [] },
    ]);
    await idle(doc);
    expect(sentencesOf(server.stored)).toEqual(sentencesOf(doc._raw));
    // One request: the text, the segment, the cut.
    expect(server.sent.map((r) => r.ops.map((o) => o.kind))).toEqual([
      ['texts.update', 'tokens.create', 'tokens.split'],
    ]);
    const cut = server.sent[0].ops[2].args;
    expect(cut.slice(0, 2)).toEqual(['s-2', 21]);
    expect(cut[3].keep).toBeUndefined();
    consistent(server, doc);
    eachSegmentItsSentence(doc);
    // The Analyze tab shows one sentence per segment.
    expect(doc.sentences.map((s) => s.tokens.map((w) => doc.body.slice(w.begin, w.end)))).toEqual([
      ['Alpha', 'one.'],
      ['Beta', 'two.'],
      ['Gamma'],
    ]);
  });

  it('between two segments in one sentence: older text on both sides, so the sentences are left as they are', async () => {
    const raw = twoSentences();
    // One sentence over both segments.
    sentL(raw).tokens = [{ id: 's-1', text: 'text-1', begin: 0, end: 20 }];
    sentL(raw).spanLayers[0].spans = [{ id: 'tr-1', tokens: ['s-1'], value: 'T-both' }];
    const server = segmentServer(raw);
    const doc = open(server);
    expect(await doc.createAlignment({ text: 'Mid', timeBegin: 3, timeEnd: 4 })).toBe(true);
    await idle(doc);
    expect(server.body).toBe('Alpha one. Mid Beta two.');
    expect(sentencesOf(server.stored)).toEqual([
      { text: 'Alpha one. Mid Beta two.', tr: ['T-both'] },
    ]);
    expect(server.sent[0].ops.map((o) => o.kind)).toEqual(['texts.update', 'tokens.create']);
    consistent(server, doc);
  });

  it('between two sentences: the earlier one is cut, the later one left as it was', async () => {
    const server = segmentServer(twoSentences());
    const doc = open(server);
    expect(await doc.createAlignment({ text: 'Mid', timeBegin: 3, timeEnd: 4 })).toBe(true);
    await idle(doc);
    expect(sentencesOf(server.stored)).toEqual([
      { text: 'Alpha one.\n', tr: ['T-one'] },
      { text: 'Mid ', tr: [] },
      { text: 'Beta two.', tr: ['T-two'] },
    ]);
    expect(sentL(server.stored).tokens.find((s) => s.id === 's-2')).toMatchObject({ begin: 15 });
    consistent(server, doc);
    eachSegmentItsSentence(doc);
  });

  it('before every segment: the first sentence keeps its own text and translation, cut on its right', async () => {
    const server = segmentServer(twoSentences());
    const doc = open(server);
    expect(await doc.createAlignment({ text: 'Zero', timeBegin: 0, timeEnd: 0.5 })).toBe(true);
    expect(sentencesOf(doc._raw)).toEqual([
      { text: 'Zero\n', tr: [] },
      { text: 'Alpha one. ', tr: ['T-one'] },
      { text: 'Beta two.', tr: ['T-two'] },
    ]);
    await idle(doc);
    expect(server.body).toBe('Zero\nAlpha one. Beta two.');
    expect(sentencesOf(server.stored)).toEqual(sentencesOf(doc._raw));
    const [cut] = server.sent[0].ops.filter((o) => o.kind === 'tokens.split').map((o) => o.args);
    expect(cut.slice(0, 2)).toEqual(['s-1', 5]);
    expect(cut[3].keep).toBe('right');
    expect(sentL(server.stored).tokens.find((s) => s.id === 's-1')).toMatchObject({
      begin: 5,
      end: 16,
    });
    consistent(server, doc);
    eachSegmentItsSentence(doc);
  });

  // Provenance follows the material: the new text's sentence is wholly what
  // the person typed, so it is theirs, whatever the sentence it was cut from
  // carries. The sentence holding the older text keeps its own stamp.
  const machineSecond = () => {
    const raw = twoSentences();
    const layer = sentL(raw);
    layer.config.plaid.preserveOnSplit = [PROV.key];
    layer.tokens[1].metadata = { [PROV.key]: PROV.INFERRED, note: 'kept' };
    return raw;
  };

  it('a new sentence cut from a machine-made one is the person’s, and the old one keeps its stamp', async () => {
    const server = segmentServer(machineSecond());
    const doc = open(server);
    await doc.createAlignment({ text: 'Gamma', timeBegin: 8, timeEnd: 9 });
    const shown = [...sentL(doc._raw).tokens].map((t) => t.metadata ?? {});
    await idle(doc);
    const stored = (raw) =>
      [...sentL(raw).tokens].sort((a, b) => a.begin - b.begin).map((t) => t.metadata ?? {});
    expect(stored(server.stored)).toEqual(stored(doc._raw));
    expect(shown.at(-1)).toEqual({});
    expect(stored(server.stored).at(-1)).toEqual({});
    expect(sentL(server.stored).tokens.find((s) => s.id === 's-2').metadata).toEqual({
      [PROV.key]: PROV.INFERRED,
      note: 'kept',
    });
    // The stamp is written in the same batch as the cut.
    expect(server.sent).toHaveLength(1);
    expect(server.sent[0].ops.map((o) => o.kind)).toEqual([
      'texts.update',
      'tokens.create',
      'tokens.split',
      'tokens.patchMetadata',
    ]);
  });

  it("for a contributor, the new sentence carries no mark, as a person's sentence never does", async () => {
    const server = segmentServer(machineSecond());
    const doc = makeIgtDoc({
      raw: structuredClone(server.stored),
      client: server.client,
      user: { id: 'c@x.org' },
      project: { id: 'proj-1', vocabs: [], config: { plaid: { review: { users: ['c@x.org'] } } } },
    });
    doc._writes._retryDelay = () => 2;
    expect(doc.isContributor).toBe(true);
    await doc.createAlignment({ text: 'Gamma', timeBegin: 8, timeEnd: 9 });
    await idle(doc);
    const last = [...sentL(server.stored).tokens].sort((a, b) => a.begin - b.begin).at(-1);
    for (const key of PROVENANCE_KEYS) expect(last.metadata?.[key]).toBeUndefined();
    expect(sentL(doc._raw).tokens.find((t) => t.id === last.id).metadata ?? {}).toEqual(
      last.metadata ?? {},
    );
  });
});

describe('a new segment on a document with no sentences', () => {
  const empty = () => {
    const raw = buildRawDoc({ body: '', words: [], morphemes: [], sentences: [] });
    return raw;
  };

  it('segments typed in any order are each a sentence of their own', async () => {
    const server = segmentServer(empty());
    const doc = open(server);
    await doc.createAlignment({ text: 'two', timeBegin: 2, timeEnd: 3 });
    await idle(doc);
    expect(sentencesOf(server.stored).map((s) => s.text)).toEqual(['two']);
    await doc.createAlignment({ text: 'three', timeBegin: 4, timeEnd: 5 });
    await doc.createAlignment({ text: 'one', timeBegin: 0, timeEnd: 1 });
    await doc.createAlignment({ text: 'one and a half', timeBegin: 1.2, timeEnd: 1.8 });
    await idle(doc);
    expect(server.body).toBe('one\none and a half\ntwo\nthree');
    expect(sentencesOf(server.stored).map((s) => s.text)).toEqual([
      'one\n',
      'one and a half\n',
      'two\n',
      'three',
    ]);
    consistent(server, doc);
    eachSegmentItsSentence(doc);
    expect(doc.sentences).toHaveLength(4);
  });

  it('text already in the body with no sentence: the partition is made with the new text a sentence of its own', async () => {
    const raw = buildRawDoc({ body: 'old words', words: [], morphemes: [], sentences: [] });
    const server = segmentServer(raw);
    const doc = open(server);
    await doc.createAlignment({ text: 'new', timeBegin: 0, timeEnd: 1 });
    await idle(doc);
    expect(server.body).toBe('old words\nnew');
    expect(sentencesOf(server.stored).map((s) => s.text)).toEqual(['old words\n', 'new']);
    // One bulk create of the whole partition.
    const create = server.sent[0].ops.find((o) => o.kind === 'tokens.bulkCreate').args[0];
    expect(create.map((s) => [s.begin, s.end])).toEqual([
      [0, 10],
      [10, 13],
    ]);
    consistent(server, doc);
  });
});

describe('cases left alone', () => {
  it('a new text inside a word, after a segment that ends inside it, joins the word and its sentence', async () => {
    // `onetwo`, one word, a segment over `one` alone.
    const raw = buildRawDoc({
      body: 'onetwo',
      words: [{ id: 'w-1', begin: 0, end: 6 }],
      morphemes: [],
      alignmentTokens: [seg('a-1', 0, 3, 0, 1)],
    });
    const server = segmentServer(raw);
    const doc = open(server);
    expect(await doc.createAlignment({ text: 'x', timeBegin: 2, timeEnd: 3 })).toBe(true);
    await idle(doc);
    expect(server.sent[0].ops.map((o) => o.kind)).toEqual(['texts.update', 'tokens.create']);
    expect(sentencesOf(server.stored)).toHaveLength(1);
  });

  it('Existing text makes no sentence', async () => {
    const raw = twoSentences();
    alignL(raw).tokens = [];
    const server = segmentServer(raw);
    const doc = open(server);
    expect(await doc.alignBaseline({ begin: 0, end: 5, timeBegin: 0, timeEnd: 1 })).toBe(true);
    await idle(doc);
    expect(server.sent[0].ops.map((o) => o.kind)).toEqual(['tokens.create']);
    expect(sentencesOf(server.stored)).toEqual(sentencesOf(twoSentences()));
  });

  it('a History version writes nothing', async () => {
    const server = segmentServer(twoSentences());
    const doc = makeIgtDoc({
      raw: structuredClone(server.stored),
      client: server.client,
      user: { id: 'a' },
      asOf: '2026-12-01T00:00:00Z',
    });
    doc.onError = () => {};
    expect(await doc.createAlignment({ text: 'Gamma', timeBegin: 8, timeEnd: 9 })).toBe(false);
    expect(server.sent).toEqual([]);
  });
});

describe('refusals, resends and two people', () => {
  it('a text changed elsewhere: made again on the text as stored, under the same sentence ids', async () => {
    const server = segmentServer(twoSentences());
    const doc = open(server);
    // Elsewhere, text typed in the first sentence.
    server.otherSaves([{ type: 'insert', index: 5, value: '!' }]);
    expect(await doc.createAlignment({ text: 'Gamma', timeBegin: 8, timeEnd: 9 })).toBe(true);
    const shownIds = sentL(doc._raw).tokens.map((t) => t.id);
    await idle(doc);
    expect(server.answers()).toEqual([409, 200]);
    expect(server.body).toBe('Alpha! one. Beta two.\nGamma');
    expect(sentencesOf(server.stored).map((s) => s.text)).toEqual([
      'Alpha! one. ',
      'Beta two.\n',
      'Gamma',
    ]);
    expect(sentL(server.stored).tokens.map((t) => t.id)).toEqual(shownIds);
    consistent(server, doc);
  });

  it('a lost answer is sent again under its key, and the sentence is made once', async () => {
    const server = segmentServer(twoSentences());
    const doc = open(server);
    server.loseNext();
    expect(await doc.createAlignment({ text: 'Gamma', timeBegin: 8, timeEnd: 9 })).toBe(true);
    await idle(doc);
    expect(server.answers()).toEqual(['lost', 'replayed']);
    expect(sentL(server.stored).tokens).toHaveLength(3);
    consistent(server, doc);
  });

  it('two people add segments at once: each is a sentence of its own', async () => {
    const server = segmentServer(twoSentences());
    const mine = open(server);
    const theirs = open(server, server.connect('b'), 'b');
    const a = mine.createAlignment({ text: 'Gamma', timeBegin: 8, timeEnd: 9 });
    const b = theirs.createAlignment({ text: 'Mid', timeBegin: 3, timeEnd: 4 });
    expect(await a).toBe(true);
    expect(await b).toBe(true);
    await idle(mine);
    await idle(theirs);
    expect(server.body).toBe('Alpha one.\nMid Beta two.\nGamma');
    expect(sentencesOf(server.stored)).toEqual([
      { text: 'Alpha one.\n', tr: ['T-one'] },
      { text: 'Mid ', tr: [] },
      { text: 'Beta two.\n', tr: ['T-two'] },
      { text: 'Gamma', tr: [] },
    ]);
    // Each page, read again, shows what is stored.
    const fresh = open(server);
    consistent(server, fresh);
    eachSegmentItsSentence(fresh);
  });
});

describe('newSegmentSentenceCuts', () => {
  const ids = ['n1', 'n2', 'n3'];
  it('never cuts a sentence of whitespace alone', () => {
    // A sentence that starts with the space before its text, as machine
    // transcription makes them: `A N` | ` B`, the new text `N` at 2.
    const body = 'A N B';
    const out = newSegmentSentenceCuts({
      sentences: [
        { id: 's1', begin: 0, end: 3 },
        { id: 's2', begin: 3, end: 5 },
      ],
      words: [],
      body,
      segment: { begin: 2, end: 3 },
      inserted: { begin: 1, end: 3 },
      ids,
    });
    expect(out.cuts).toEqual([{ of: 's1', at: 2, keep: null, id: 'n1', original: null }]);
    expect(out.sentences.map((s) => [s.id, s.begin, s.end])).toEqual([
      ['s1', 0, 2],
      ['n1', 2, 3],
      ['s2', 3, 5],
    ]);
  });
});
