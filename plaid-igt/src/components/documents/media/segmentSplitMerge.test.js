// Splitting and merging segments on the Media tab. A segment is a token on
// the alignment layer beside the sentences and the words, so neither changes
// the baseline or the words: the words and their glosses are all still there.
// The sentences follow only in the plain case, a segment that is exactly one
// sentence, and are otherwise left as they are. The left half of a split
// keeps the segment, the right half is new under an id this page minted, and
// a merge keeps the earlier segment.
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, resetIds, makeIgtDoc, settle } from '../../../domain/test-helpers.js';
import { segmentCuts } from '../../../domain/mutations/alignment.js';
import { isPendingId } from '@ui/domain/pendingIds.js';

//            0         1         2
//            0123456789012345678901234567
const BODY = 'he saw a fish and he laughed';
const wordsOf = (body) =>
  [...body.matchAll(/\S+/g)].map((m, i) => ({
    id: `w-${i + 1}`,
    begin: m.index,
    end: m.index + m[0].length,
  }));

// One segment over the whole text, 3.0 to 6.0 s, Tom's, glosses on every
// morpheme and a translation on the sentence.
const annotated = ({ alignmentTokens } = {}) => {
  const words = wordsOf(BODY);
  const raw = buildRawDoc({
    body: BODY,
    words,
    alignmentTokens: alignmentTokens ?? [
      {
        id: 'seg-1',
        text: 'text-1',
        begin: 0,
        end: BODY.length,
        metadata: { timeBegin: 3, timeEnd: 6, speaker: 'Tom' },
      },
    ],
  });
  const layers = raw.textLayers[0].tokenLayers;
  const morphs = layers.find((l) => l.id === 'morphL');
  morphs.spanLayers[0].spans = morphs.tokens.map((m, i) => ({
    id: `g-${i + 1}`,
    tokens: [m.id],
    value: `GL${i + 1}`,
  }));
  layers.find((l) => l.id === 'sentL').spanLayers[0].spans = [
    { id: 'tr-1', tokens: ['s-1'], value: 'He saw a fish and laughed.' },
  ];
  return raw;
};

// Everything on the text but the segments, as the document shows it.
const annotation = (doc) => {
  const layers = doc.layerInfo.primaryTextLayer.tokenLayers.filter((l) => l.id !== 'alignL');
  return JSON.stringify({
    body: doc.body,
    tokens: layers.map((l) => l.tokens.map((t) => [t.id, t.begin, t.end])),
    spans: layers.map((l) => l.spanLayers.map((sl) => sl.spans)),
  });
};

const segments = (doc) =>
  [...doc.alignmentTokens]
    .sort((a, b) => a.begin - b.begin)
    .map((t) => ({
      text: doc.body.slice(t.begin, t.end),
      timeBegin: t.metadata.timeBegin,
      timeEnd: t.metadata.timeEnd,
      speaker: t.metadata.speaker,
    }));

// The writes sent, without the batch's own bookkeeping.
const writes = (doc) => doc.client.calls.filter((c) => /^(tokens|texts|spans)\./.test(c.kind));
const kinds = (doc) => writes(doc).map((c) => c.kind);

beforeEach(() => resetIds());

// The sentences as the document shows them: text and translation.
const sentencesOf = (doc) =>
  doc.layerInfo.sentenceTokenLayer.tokens.map((s) => ({
    text: doc.body.slice(s.begin, s.end),
    translation: doc.layerInfo.sentenceTokenLayer.spanLayers[0].spans
      .filter((sp) => sp.tokens.includes(s.id))
      .map((sp) => sp.value),
  }));

describe('splitting a segment', () => {
  it('cuts the text between words at the caret and the time at playback, and splits its own sentence', async () => {
    const doc = makeIgtDoc({ raw: annotated() });
    const before = annotation(doc);
    // The caret just before "and".
    const ok = await doc.splitSegment('seg-1', { time: 4.5, at: 14 });
    expect(ok).not.toBe(false);
    expect(segments(doc)).toEqual([
      { text: 'he saw a fish', timeBegin: 3, timeEnd: 4.5, speaker: 'Tom' },
      { text: 'and he laughed', timeBegin: 4.5, timeEnd: 6, speaker: 'Tom' },
    ]);
    // The segment was exactly its sentence, so the sentence is split at the
    // same place, the translation staying on the first half, as a sentence
    // split on the Tokenize tab leaves it. Words and glosses are as they were.
    expect(sentencesOf(doc)).toEqual([
      { text: 'he saw a fish ', translation: ['He saw a fish and laughed.'] },
      { text: 'and he laughed', translation: [] },
    ]);
    const after = JSON.parse(annotation(doc));
    const was = JSON.parse(before);
    expect(after.spans).toEqual(was.spans);
    expect(after.tokens.slice(1)).toEqual(was.tokens.slice(1));
    // One batch: the split under a minted id, the left half trimmed off the
    // space, the halves' times, then the sentence's split under a minted id.
    // Nothing deleted, no text written.
    expect(kinds(doc)).toEqual([
      'tokens.split',
      'tokens.update',
      'tokens.patchMetadata',
      'tokens.patchMetadata',
      'tokens.split',
    ]);
    const [split, update, , , sentence] = writes(doc);
    expect(split.args.slice(0, 2)).toEqual(['seg-1', 14]);
    expect(isPendingId(split.args[3].id)).toBe(false);
    expect(split.args[3].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(update.args).toEqual(['seg-1', undefined, 13]);
    expect(sentence.args.slice(0, 2)).toEqual(['s-1', 14]);
    expect(sentence.args[3].id).toMatch(/^[0-9a-f-]{36}$/);
    // The left half keeps the segment.
    expect(doc.alignmentTokens.find((t) => t.id === 'seg-1').end).toBe(13);
  });

  it('leaves the sentences alone when the segment is not exactly one sentence', async () => {
    // Two segments in one sentence: the first is part of it.
    const doc = makeIgtDoc({
      raw: annotated({
        alignmentTokens: [
          {
            id: 'seg-1',
            text: 'text-1',
            begin: 0,
            end: 13,
            metadata: { timeBegin: 3, timeEnd: 4.5, speaker: 'Tom' },
          },
          {
            id: 'seg-2',
            text: 'text-1',
            begin: 14,
            end: BODY.length,
            metadata: { timeBegin: 4.6, timeEnd: 6, speaker: 'Tom' },
          },
        ],
      }),
    });
    const before = annotation(doc);
    expect(doc.segmentSplitPlan('seg-1', { time: 4, at: 7 }).sentence).toBeNull();
    expect(await doc.splitSegment('seg-1', { time: 4, at: 7 })).not.toBe(false);
    expect(segments(doc).map((s) => s.text)).toEqual(['he saw', 'a fish', 'and he laughed']);
    expect(annotation(doc)).toBe(before);
    expect(writes(doc).filter((c) => c.kind === 'tokens.split')).toHaveLength(1);
  });

  it('cuts the text in proportion to the time when no caret says where', () => {
    const doc = makeIgtDoc({ raw: annotated() });
    // Two thirds of the way through the time is two thirds of the text, the
    // gap before "he" at 18.
    expect(doc.segmentSplitPlan('seg-1', { time: 5 })).toMatchObject({ at: 18, leftEnd: 17 });
    expect(doc.segmentSplitPlan('seg-1', { time: 3.2 })).toMatchObject({ at: 3, leftEnd: 2 });
  });

  it('never cuts inside a word, and takes the nearest gap to a caret inside one', () => {
    const doc = makeIgtDoc({ raw: annotated() });
    // The caret inside "fish".
    expect(doc.segmentSplitPlan('seg-1', { time: 4, at: 11 })).toMatchObject({ at: 9 });
    expect(
      segmentCuts(BODY, { begin: 0, end: BODY.length }, wordsOf(BODY)).map((c) => c.at),
    ).toEqual([3, 7, 9, 14, 18, 21]);
  });

  // H10-1: a caret right after a one-letter word was 1 from the cut before
  // the word and 1 from the cut after it, and the earlier won the tie.
  it('takes the gap the caret is in, after a one-letter word too', () => {
    const doc = makeIgtDoc({ raw: annotated() });
    // "he saw a| fish": the caret at 8, in the gap after "a".
    expect(doc.segmentSplitPlan('seg-1', { time: 4, at: 8 })).toMatchObject({ at: 9 });
    // "he saw |a fish": the caret at 7, in the gap before it.
    expect(doc.segmentSplitPlan('seg-1', { time: 4, at: 7 })).toMatchObject({ at: 7 });
  });

  it('cuts between words written without spaces', () => {
    const body = '我们走了';
    const words = [
      { id: 'w-1', begin: 0, end: 2 },
      { id: 'w-2', begin: 2, end: 4 },
    ];
    expect(segmentCuts(body, { begin: 0, end: 4 }, words)).toEqual([{ at: 2, leftEnd: 2 }]);
  });

  it('refuses a split with playback outside the segment or at its edge', async () => {
    const doc = makeIgtDoc({ raw: annotated() });
    expect(doc.segmentSplitPlan('seg-1', { time: 7 })).toEqual({
      error: 'Playback must be inside the segment.',
    });
    expect(await doc.splitSegment('seg-1', { time: 3 })).toBe(false);
    expect(doc.segmentSplitPlan('seg-1', { time: 5.995 })).toEqual({
      error: 'Playback is too close to the edge of the segment.',
    });
    expect(kinds(doc)).toEqual([]);
  });

  // A segment of one word (or of text with no gap) is split in time only:
  // the segment keeps its text and one half of its time, and the other half
  // is the screen's to propose. Nothing on the text changes.
  const oneWord = () =>
    makeIgtDoc({
      raw: annotated({
        alignmentTokens: [
          {
            id: 'seg-1',
            text: 'text-1',
            begin: 3,
            end: 6,
            metadata: { timeBegin: 0, timeEnd: 1, speaker: 'Tom' },
          },
        ],
      }),
    });

  it('splits a segment of one word in time, its text with the first half', async () => {
    const doc = oneWord();
    const before = annotation(doc);
    const plan = doc.segmentSplitPlan('seg-1', { time: 0.4 });
    expect(plan).toMatchObject({
      times: { timeBegin: 0, timeEnd: 0.4 },
      proposal: { timeBegin: 0.4, timeEnd: 1 },
      loss: { annotations: 0, links: 0 },
    });
    // A caret at the end, or inside the word, says the same.
    expect(doc.segmentSplitPlan('seg-1', { time: 0.4, at: 6 }).times).toEqual(plan.times);
    expect(doc.segmentSplitPlan('seg-1', { time: 0.4, at: 4 }).times).toEqual(plan.times);
    expect(await doc.splitSegment('seg-1', { time: 0.4 })).toBe(true);
    await settle();
    expect(segments(doc)).toEqual([{ text: 'saw', timeBegin: 0, timeEnd: 0.4, speaker: 'Tom' }]);
    expect(annotation(doc)).toBe(before);
    expect(kinds(doc)).toEqual(['tokens.patchMetadata']);
  });

  it('gives the text to the second half when the caret is at its start', async () => {
    const doc = oneWord();
    const plan = doc.segmentSplitPlan('seg-1', { time: 0.4, at: 3 });
    expect(plan).toMatchObject({
      times: { timeBegin: 0.4, timeEnd: 1 },
      proposal: { timeBegin: 0, timeEnd: 0.4 },
    });
    expect(await doc.splitSegment('seg-1', { time: 0.4, at: 3 })).toBe(true);
    expect(segments(doc)).toEqual([{ text: 'saw', timeBegin: 0.4, timeEnd: 1, speaker: 'Tom' }]);
  });

  // The ruling taken literally: the text is cut at the caret, so a caret at
  // the very end or start of a segment of many words leaves one half no
  // words, and that half is proposed.
  it('splits a segment of many words in time when the caret is at an end of its text', async () => {
    const doc = makeIgtDoc({ raw: annotated() });
    const end = doc.alignmentTokens[0].end;
    expect(doc.segmentSplitPlan('seg-1', { time: 4.5, at: end })).toMatchObject({
      times: { timeBegin: 3, timeEnd: 4.5 },
      proposal: { timeBegin: 4.5, timeEnd: 6 },
    });
    expect(doc.segmentSplitPlan('seg-1', { time: 4.5, at: 0 })).toMatchObject({
      times: { timeBegin: 4.5, timeEnd: 6 },
      proposal: { timeBegin: 3, timeEnd: 4.5 },
    });
    // Without a caret, the cut between words nearest the time's share.
    expect(doc.segmentSplitPlan('seg-1', { time: 4.5 }).times).toBeUndefined();
    expect(await doc.splitSegment('seg-1', { time: 4.5, at: end })).toBe(true);
    expect(segments(doc)).toHaveLength(1);
    expect(kinds(doc)).toEqual(['tokens.patchMetadata']);
  });

  it('refuses a split in time at the edge, as any split', () => {
    expect(oneWord().segmentSplitPlan('seg-1', { time: 0.995 })).toEqual({
      error: 'Playback is too close to the edge of the segment.',
    });
  });

  it('refuses a split whose second half would start after cross-talk that starts earlier (H10-4)', async () => {
    // "he saw a fish" is Tom's, 3 to 6 s, and Ann's cross-talk after it in the
    // text starts at 4. A second half from 4.5 would sit before Ann's text
    // while starting after her, and neither segment's times could be changed
    // again.
    const doc = makeIgtDoc({
      raw: annotated({
        alignmentTokens: [
          {
            id: 'seg-1',
            text: 'text-1',
            begin: 0,
            end: 13,
            metadata: { timeBegin: 3, timeEnd: 6, speaker: 'Tom' },
          },
          {
            id: 'seg-2',
            text: 'text-1',
            begin: 14,
            end: 28,
            metadata: { timeBegin: 4, timeEnd: 7, speaker: 'Ann' },
          },
        ],
      }),
    });
    expect(doc.segmentSplitPlan('seg-1', { time: 4.5, at: 7 })).toEqual({
      error: 'Playback is past the start of the next segment.',
    });
    expect(await doc.splitSegment('seg-1', { time: 4.5, at: 7 })).toBe(false);
    expect(kinds(doc)).toEqual([]);
    // Before Ann starts, the split is fine.
    expect(doc.segmentSplitPlan('seg-1', { time: 3.5, at: 7 })).toMatchObject({ at: 7 });
  });

  it('asks about a relation kept inside one segment that the split would cut, and takes it off', async () => {
    const raw = annotated();
    // Another layer's relation from "he" to "and", kept inside one segment.
    const words = raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL');
    words.spanLayers.push({
      id: 'sl-dep',
      spans: [
        { id: 'd1', tokens: ['w-1'], value: 'x' },
        { id: 'd5', tokens: ['w-5'], value: 'y' },
      ],
      relationLayers: [
        {
          id: 'rl-dep',
          constraints: { other: [{ type: 'same-ancestor', tokenLayer: 'alignL' }] },
          relations: [{ id: 'r1', source: 'd1', target: 'd5' }],
        },
      ],
    });
    const doc = makeIgtDoc({ raw });
    expect(doc.segmentSplitPlan('seg-1', { time: 5, at: 18 }).loss.annotations).toBe(0);
    expect(doc.segmentSplitPlan('seg-1', { time: 4.5, at: 14 }).loss).toMatchObject({
      annotations: 1,
      relationIds: ['r1'],
    });
    await doc.splitSegment('seg-1', { time: 4.5, at: 14 });
    const relations = doc.layerInfo.primaryTextLayer.tokenLayers
      .find((l) => l.id === 'wordL')
      .spanLayers.find((sl) => sl.id === 'sl-dep').relationLayers[0].relations;
    expect(relations).toEqual([]);
  });
});

describe('merging segments', () => {
  const two = (second = {}) =>
    annotated({
      alignmentTokens: [
        {
          id: 'seg-1',
          text: 'text-1',
          begin: 0,
          end: 13,
          metadata: { timeBegin: 3, timeEnd: 4.5, speaker: 'Tom' },
        },
        {
          id: 'seg-2',
          text: 'text-1',
          begin: 14,
          end: BODY.length,
          metadata: { timeBegin: 4.6, timeEnd: 6, speaker: 'Tom', ...second },
        },
      ],
    });

  it('keeps the earlier segment over both texts and times, and every annotation', async () => {
    const doc = makeIgtDoc({ raw: two() });
    const before = annotation(doc);
    expect(doc.segmentMergePlan('seg-1').loss).toEqual({ speaker: null, keys: [] });
    expect(await doc.mergeSegment('seg-1')).not.toBe(false);
    expect(segments(doc)).toEqual([{ text: BODY, timeBegin: 3, timeEnd: 6, speaker: 'Tom' }]);
    expect(doc.alignmentTokens[0].id).toBe('seg-1');
    expect(annotation(doc)).toBe(before);
    expect(kinds(doc)).toEqual(['tokens.merge', 'tokens.patchMetadata']);
    expect(writes(doc)[0].args.slice(0, 2)).toEqual(['seg-1', 'seg-2']);
  });

  it('a split and the merge back leave the document as it was', async () => {
    const doc = makeIgtDoc({ raw: annotated() });
    const before = annotation(doc);
    await doc.splitSegment('seg-1', { time: 4.5, at: 14 });
    await settle();
    await doc.mergeSegment('seg-1');
    await settle();
    expect(segments(doc)).toEqual([{ text: BODY, timeBegin: 3, timeEnd: 6, speaker: 'Tom' }]);
    expect(annotation(doc)).toBe(before);
  });

  it('says what would go: the next segment speaker, and a value of its own', () => {
    const doc = makeIgtDoc({ raw: two({ speaker: 'Ana', note: 'laughs' }) });
    expect(doc.segmentMergePlan('seg-1')).toMatchObject({
      speaker: 'Tom',
      loss: { speaker: 'Ana', keys: ['note'] },
    });
  });

  it('gives an unlabelled segment the next one speaker without asking', () => {
    const raw = two();
    delete raw.textLayers[0].tokenLayers.find((l) => l.id === 'alignL').tokens[0].metadata.speaker;
    const doc = makeIgtDoc({ raw });
    expect(doc.segmentMergePlan('seg-1')).toMatchObject({
      speaker: 'Tom',
      loss: { speaker: null },
    });
  });

  it('refuses the last segment, and a next segment that is cross-talk', async () => {
    const doc = makeIgtDoc({ raw: two({ speaker: 'Ana', timeBegin: 4 }) });
    expect(doc.segmentMergePlan('seg-2')).toEqual({ error: 'This is the last segment.' });
    expect(doc.segmentMergePlan('seg-1')).toEqual({
      error: 'The next segment overlaps this one.',
    });
    expect(await doc.mergeSegment('seg-1')).toBe(false);
    expect(kinds(doc)).toEqual([]);
  });

  // Two sentences, `he saw a fish ` and `and he laughed`, each with a
  // translation, under the two segments of `two()` or under `segments`.
  const twoSentences = (segments) => {
    const raw = buildRawDoc({
      body: BODY,
      words: wordsOf(BODY),
      sentences: [
        { id: 's-1', begin: 0, end: 14 },
        { id: 's-2', begin: 14, end: BODY.length },
      ],
      alignmentTokens:
        segments ?? two().textLayers[0].tokenLayers.find((l) => l.id === 'alignL').tokens,
    });
    raw.textLayers[0].tokenLayers.find((l) => l.id === 'sentL').spanLayers[0].spans = [
      { id: 'tr-1', tokens: ['s-1'], value: 'He saw a fish.' },
      { id: 'tr-2', tokens: ['s-2'], value: 'And he laughed.' },
    ];
    return raw;
  };

  it('merges the sentences of two segments that are each exactly one sentence', async () => {
    const doc = makeIgtDoc({ raw: twoSentences() });
    expect(doc.segmentMergePlan('seg-1').sentences).toMatchObject({
      kept: { id: 's-1' },
      gone: { id: 's-2' },
    });
    expect(await doc.mergeSegment('seg-1')).not.toBe(false);
    expect(segments(doc)).toEqual([{ text: BODY, timeBegin: 3, timeEnd: 6, speaker: 'Tom' }]);
    // The first sentence keeps its id, covers both, and takes the second's
    // translation, as a merge on the Tokenize tab.
    expect(doc.layerInfo.sentenceTokenLayer.tokens.map((s) => s.id)).toEqual(['s-1']);
    expect(sentencesOf(doc)).toEqual([{ text: BODY, translation: [expect.any(String)] }]);
    expect(sentencesOf(doc)[0].translation[0]).toContain('He saw a fish.');
    expect(sentencesOf(doc)[0].translation[0]).toContain('And he laughed.');
    // One batch: the segments' merge, then the sentences'.
    expect(kinds(doc)).toEqual(['tokens.merge', 'tokens.patchMetadata', 'tokens.merge']);
    expect(writes(doc)[2].args.slice(0, 2)).toEqual(['s-1', 's-2']);
  });

  it('refuses two segments in different sentences that do not line up with them', async () => {
    // The first segment covers the first sentence and a word of the second.
    const raw = twoSentences([
      {
        id: 'seg-1',
        text: 'text-1',
        begin: 0,
        end: 17,
        metadata: { timeBegin: 3, timeEnd: 4.5, speaker: 'Tom' },
      },
      {
        id: 'seg-2',
        text: 'text-1',
        begin: 18,
        end: BODY.length,
        metadata: { timeBegin: 4.6, timeEnd: 6, speaker: 'Tom' },
      },
    ]);
    const doc = makeIgtDoc({ raw });
    expect(doc.segmentMergePlan('seg-1')).toEqual({
      error: 'The two segments are in different sentences.',
    });
    expect(await doc.mergeSegment('seg-1')).toBe(false);
    expect(kinds(doc)).toEqual([]);
  });
});

describe('a split with punctuation tokens ud made', () => {
  // igt reads a token the ignored-tokens rule excludes as text (ruling 29),
  // so a split offers the same cuts with and without one.
  const body = 'he saw... a fish';
  const build = (punct) => {
    const words = [
      { id: 'w-1', begin: 0, end: 2 },
      { id: 'w-2', begin: 3, end: 6 },
      ...(punct ? [{ id: 'p-1', begin: 6, end: 9 }] : []),
      { id: 'w-3', begin: 10, end: 11 },
      { id: 'w-4', begin: 12, end: 16 },
    ];
    const raw = buildRawDoc({
      body,
      words,
      alignmentTokens: [
        { id: 'seg-1', text: 'text-1', begin: 0, end: 16, metadata: { timeBegin: 0, timeEnd: 16 } },
      ],
    });
    const layer = raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL');
    layer.config.plaid.ignoredTokens = { type: 'unicodePunctuation', whitelist: [] };
    return makeIgtDoc({ raw });
  };

  it('cuts where it cuts untokenized punctuation', () => {
    const plain = build(false);
    const punct = build(true);
    for (let time = 1; time < 16; time += 0.5) {
      const at = (d) => d.segmentSplitPlan('seg-1', { time })?.at;
      expect([time, at(punct)]).toEqual([time, at(plain)]);
    }
  });
});
