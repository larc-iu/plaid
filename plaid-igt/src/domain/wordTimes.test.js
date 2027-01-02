// What each edit stores of the words' times (wordTimes.js), on the page at
// once and on the server in the batch of the edit.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildRawDoc, makeIgtDoc, resetIds, settle } from './test-helpers.js';
import { segmentServer } from '../test/segmentServer.js';

const MACHINE = { prov: 'inferred', provSource: 'service:aligner' };
const at = (begin, end, of, more = {}) => ({ begin, end, of, ...more });
const word = (id, begin, end, timing) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { note: 'kept', ...(timing ? { timing } : {}) },
});
const seg = (id, begin, end, timeBegin, timeEnd) => ({
  id,
  text: 'text-1',
  begin,
  end,
  metadata: { timeBegin, timeEnd },
});

const BODY = 'alpha bravo carol delta';
const WORDS = [
  word('w1', 0, 5, at(1, 1.5, 'alpha')),
  word('w2', 6, 11, at(1.5, 2, 'bravo', MACHINE)),
  word('w3', 12, 17, at(3, 3.5, 'carol')),
  word('w4', 18, 23, at(3.6, 4, 'delta')),
];
const SEGMENTS = [seg('a', 0, 11, 1, 2), seg('b', 12, 23, 3, 4)];

const open = ({ body = BODY, words = WORDS, segments = SEGMENTS, ...more } = {}) => {
  const server = segmentServer(
    buildRawDoc({ body, words, morphemes: [], alignmentTokens: segments, ...more }),
  );
  const doc = makeIgtDoc({ raw: structuredClone(server.stored), client: server.client });
  return { server, doc };
};
const timesIn = (doc) =>
  Object.fromEntries(
    doc.layerInfo.primaryTokenLayer.tokens.map((w) => [w.id, w.metadata?.timing ?? null]),
  );

// `edit(doc)` made, the times shown before it is answered, and the same ones
// stored. Every word keeps what is beside its time.
const after = async (edit, options) => {
  const { server, doc } = open(options);
  const done = edit(doc);
  await settle(0);
  const shown = timesIn(doc);
  expect(await done).not.toBe(false);
  while (doc.isSaving) await settle();
  const stored = makeIgtDoc({ raw: structuredClone(server.stored), client: server.client });
  expect(timesIn(stored)).toEqual(timesIn(doc));
  for (const id of ['w1', 'w2', 'w3', 'w4']) {
    const w = stored.layerInfo.primaryTokenLayer.tokens.find((tok) => tok.id === id);
    if (w) expect(w.metadata.note).toBe('kept');
  }
  return { times: timesIn(stored), shown, server, doc };
};
const were = Object.fromEntries(WORDS.map((w) => [w.id, w.metadata.timing]));

beforeEach(() => resetIds());

describe('a word respelled in Analyze', () => {
  it('keeps its time, with the mark it had', async () => {
    const { times, shown } = await after((doc) => doc.respellWord('w2', 'bravos'));
    expect(times).toEqual({ ...were, w2: at(1.5, 2, 'bravos', MACHINE) });
    expect(shown).toEqual(times);
  });

  it('keeps an out-of-date time out of date', async () => {
    const words = [word('w1', 0, 5, at(1, 1.5, 'alphabet')), ...WORDS.slice(1)];
    const { times } = await after((doc) => doc.respellWord('w1', 'alphabet'.slice(0, 7)), {
      words,
    });
    expect(times.w1).toEqual(at(1, 1.5, 'alphabet'));
  });

  // An out-of-date time is kept for "Still right" in Align, never cleared by
  // a respell. Typed back to the text it was set on, it reads as current again.
  it('leaves an out-of-date time alone when the word is typed back to its text', async () => {
    const words = [word('w1', 0, 5, at(1, 1.5, 'alphabet')), ...WORDS.slice(1)];
    const { times, shown } = await after((doc) => doc.respellWord('w1', 'alphabet'), { words });
    expect(times).toEqual({ ...were, w1: at(1, 1.5, 'alphabet') });
    expect(shown).toEqual(times);
  });
});

describe('words merged and split', () => {
  it('two current times make one, with the mark that needs review', async () => {
    const { times, shown } = await after((doc) => doc.mergeTokens(['w1', 'w2']));
    expect(times).toEqual({ w1: at(1, 2, 'alpha bravo', MACHINE), w3: were.w3, w4: were.w4 });
    expect(shown).toEqual(times);
  });

  it('a merge with a word that has no current time has none', async () => {
    for (const timing of [null, at(1.5, 2, 'bravos')]) {
      const words = [WORDS[0], word('w2', 6, 11, timing), ...WORDS.slice(2)];
      const { times } = await after((doc) => doc.mergeTokens(['w1', 'w2']), { words });
      expect(times.w1).toBeNull();
    }
  });

  it('a merge over two segments has none', async () => {
    const { times } = await after((doc) => doc.mergeTokens(['w2', 'w3']));
    expect(times.w2).toBeNull();
  });

  it('neither half of a split word has a time', async () => {
    const { times, shown } = await after((doc) => doc.splitToken('w1', 1));
    expect(Object.keys(times)).toHaveLength(5);
    expect(Object.values(times).filter((x) => !x)).toHaveLength(2);
    expect(times.w1).toBeNull();
    expect(Object.values(shown).filter((x) => !x)).toHaveLength(2);
  });
});

describe('a segment changed', () => {
  it('a moved edge trims, and clears what is left too short', async () => {
    const { times, shown, server } = await after((doc) =>
      doc.updateAlignmentBounds('a', { timeBegin: 1.2, timeEnd: 1.505 }),
    );
    expect(times).toEqual({ ...were, w1: at(1.2, 1.5, 'alpha'), w2: null });
    expect(shown).toEqual(times);
    expect(server.answers()).toHaveLength(1);
  });

  it('a wider one leaves the words as they are', async () => {
    const { times } = await after((doc) =>
      doc.updateAlignmentBounds('a', { timeBegin: 0, timeEnd: 2.5 }),
    );
    expect(times).toEqual(were);
  });

  it('deleted with its text kept, its words have no time', async () => {
    const { times, shown } = await after((doc) => doc.deleteAlignment('a'));
    expect(times).toEqual({ ...were, w1: null, w2: null });
    expect(shown).toEqual(times);
  });

  it('several deleted, and all of them', async () => {
    const none = { w1: null, w2: null, w3: null, w4: null };
    expect((await after((doc) => doc.deleteAlignments(['a', 'b']))).times).toEqual(none);
    expect((await after((doc) => doc.clearAlignments())).times).toEqual(none);
  });

  it('split, each half trims its own words', async () => {
    const { times, shown } = await after((doc) => doc.splitSegment('a', { time: 1.6, at: 6 }));
    expect(times).toEqual({ ...were, w2: at(1.6, 2, 'bravo', MACHINE) });
    expect(shown).toEqual(times);
    const early = await after((doc) => doc.splitSegment('a', { time: 1.3, at: 6 }));
    expect(early.times).toEqual({ ...were, w1: at(1, 1.3, 'alpha') });
  });

  it('merged, the words keep their times', async () => {
    const { times } = await after((doc) => doc.mergeSegment('a'));
    expect(times).toEqual(were);
  });

  it('merged with one said earlier, no word of the two keeps a time', async () => {
    const segments = [seg('a', 0, 11, 5, 6), seg('b', 12, 23, 3, 4)];
    const words = [word('w1', 0, 5, at(5, 5.5, 'alpha')), WORDS[1], WORDS[2], WORDS[3]];
    const { times } = await after((doc) => doc.mergeSegment('a'), { segments, words });
    expect(times).toEqual({ w1: null, w2: null, w3: null, w4: null });
  });

  it('made over words that hold a time from before, they are trimmed to it', async () => {
    const { times } = await after(
      (doc) => doc.alignBaseline({ begin: 0, end: 11, timeBegin: 1.2, timeEnd: 1.5 }),
      { segments: [SEGMENTS[1]] },
    );
    expect(times).toEqual({ ...were, w1: at(1.2, 1.5, 'alpha'), w2: null });
  });
});

describe('the check of a document as it opens', () => {
  const findings = (words, segments) =>
    open({ words: words.concat(WORDS.slice(words.length)), segments })
      .doc.validateOnOpen()
      .findings.map(({ severity, code, context }) => [severity, code, context]);

  it('finds nothing wrong with good times', () => {
    expect(findings([])).toEqual([]);
  });

  it('warns of each fault, and counts what is out of date as a note', () => {
    const bad = [
      word('w1', 0, 5, at(0.5, 1.6, 'alpha')),
      word('w2', 6, 11, at(1.5, 2, 'bravo')),
      word('w3', 12, 17, at(3.5, 3, 'carol')),
      word('w4', 18, 23, at(9, 10, 'deltas')),
    ];
    expect(findings(bad)).toEqual([
      ['warning', 'word-time-reversed', { ids: ['w3'] }],
      ['warning', 'word-time-outside', { ids: ['w1'] }],
      ['warning', 'word-time-overlap', { ids: ['w2'] }],
      ['note', 'word-time-out-of-date', { count: 1 }],
    ]);
  });

  it('warns of a word no segment covers', () => {
    expect(findings([], [SEGMENTS[0]])).toEqual([
      ['warning', 'word-time-outside', { ids: ['w3', 'w4'] }],
    ]);
  });
});

// The Align view's own writes (mutations/wordTiming.js). Segment "a" is 1 to 2
// seconds, "alpha bravo".
describe('times set in Align', () => {
  const only = (timing1, timing2) => [
    word('w1', 0, 5, timing1),
    word('w2', 6, 11, timing2),
    ...WORDS.slice(2),
  ];
  const CONTRIBUTOR = {
    user: { id: 'me@x.com' },
    project: { config: { plaid: { review: { users: ['me@x.com'] } } } },
  };
  const ME = { prov: 'contributed', provSource: 'user:me@x.com' };
  const openAs = (who, words) => {
    const { server, doc } = open({ words });
    return { server, doc: makeIgtDoc({ raw: doc._raw, client: server.client, ...who }) };
  };
  const refusal = async (doc, call) => {
    const said = [];
    doc.onError = (...args) => said.push(args.filter((a) => typeof a === 'string').join(' '));
    expect(await call(doc)).toBe(false);
    return said.join(' ');
  };

  it('places a word as a person’s, over none, a machine’s and an out-of-date one', async () => {
    const places = [
      { id: 'w1', begin: 1, end: 1.4 },
      { id: 'w2', begin: 1.4, end: 2 },
    ];
    const old = at(1.5, 2, 'bravos', { ...MACHINE, provProb: 0.4 });
    const { times, shown } = await after((doc) => doc.placeWordTimes('a', places), {
      words: only(null, old),
    });
    expect(times).toEqual({ ...were, w1: at(1, 1.4, 'alpha'), w2: at(1.4, 2, 'bravo') });
    expect(shown).toEqual(times);
  });

  it('marks a contributor’s as contributed', async () => {
    const { doc, server } = openAs(CONTRIBUTOR, only(null, null));
    expect(doc.isContributor).toBe(true);
    await doc.placeWordTimes('a', [{ id: 'w1', begin: 1, end: 1.4 }]);
    while (doc.isSaving) await settle();
    expect(timesIn(makeIgtDoc({ raw: structuredClone(server.stored) })).w1).toEqual(
      at(1, 1.4, 'alpha', ME),
    );
  });

  it('accepts an out-of-date time as it is, unless it may not stand', async () => {
    const keep = (begin, end) => (doc) => doc.placeWordTimes('a', [{ id: 'w2', begin, end }]);
    const { times } = await after(keep(1.5, 2), {
      words: only(at(1, 1.5, 'alpha'), at(1.5, 2, 'bravos', MACHINE)),
    });
    expect(times.w2).toEqual(at(1.5, 2, 'bravo', { ...MACHINE, provConfirmed: true }));

    const over = open({ words: only(at(1, 1.5, 'alpha'), at(1.4, 2, 'bravos')) }).doc;
    expect(await refusal(over, keep(1.4, 2))).toContain('The time overlaps another word.');
    const out = open({ words: only(null, at(1.5, 2.5, 'bravos')) }).doc;
    expect(await refusal(out, keep(1.5, 2.5))).toContain('The time is outside the segment.');
    expect(timesIn(out).w2).toEqual(at(1.5, 2.5, 'bravos'));
  });

  it('marks a segment as checked, and not while a word has no time that stands', async () => {
    const check = (doc) => doc.confirmWordTimes('a');
    const { times } = await after(check);
    expect(times).toEqual({ ...were, w2: { ...were.w2, provConfirmed: true } });
    for (const words of [only(at(1, 1.5, 'alpha'), null), only(null, at(1, 2, 'bravos'))]) {
      const { doc } = open({ words });
      expect(await refusal(doc, check)).toContain('no time that stands');
    }
  });

  it('gives up where somebody moved the segment’s edge over the word meanwhile', async () => {
    const place = (doc) => doc.placeWordTimes('a', [{ id: 'w2', begin: 1.5, end: 2 }]);
    const words = only(at(1, 1.5, 'alpha'), null);
    // Two people in one document: the server refuses a write made on an older
    // version, and the page decides whether it goes again on the new one.
    const openStrict = () => {
      const { server } = open({ words });
      // As the server reads a token out, without the id of its text.
      for (const layer of server.stored.textLayers[0].tokenLayers) {
        for (const token of layer.tokens) delete token.text;
      }
      server.client.strictModeDocumentId = server.stored.id;
      const raw = { ...structuredClone(server.stored), version: server.version };
      const doc = makeIgtDoc({ raw, client: server.client });
      doc.onError = () => {};
      return { server, doc };
    };
    const narrowed = openStrict();
    narrowed.server.otherRelabels('a', { timeEnd: 1.8 });
    expect(await place(narrowed.doc)).toBe(false);
    expect(timesIn(makeIgtDoc({ raw: structuredClone(narrowed.server.stored) })).w2).toBe(null);

    // The other end of the document is no matter.
    const elsewhere = openStrict();
    elsewhere.server.otherRelabels('b', { timeEnd: 4.5 });
    expect(await place(elsewhere.doc)).toBe(true);
    expect(timesIn(makeIgtDoc({ raw: structuredClone(elsewhere.server.stored) })).w2).toEqual(
      at(1.5, 2, 'bravo'),
    );
  });

  it('takes a time away', async () => {
    const { times } = await after((doc) => doc.clearWordTime('a', 'w2'));
    expect(times).toEqual({ ...were, w2: null });
  });
});
