// The cross-talk rule on every path that writes a speaker or a new segment:
// two segments may overlap in time only when both are labelled and the labels
// differ. A time box already refused a same-voice overlap. A speaker edit (the
// speaker box, a row edit that changes the speaker with the text) and a new
// segment have to refuse it too, or the next open reports the document broken.
import { describe, it, expect, beforeEach } from 'vitest';
import { buildRawDoc, resetIds, makeIgtDoc, makeFakeClient, settle } from '../test-helpers.js';
import { segmentServer } from '../../test/segmentServer.js';
import { overlapProblem } from '../alignmentTimes.js';
import { alignableRange } from './alignment.js';

function makeDoc(raw) {
  return makeIgtDoc({
    raw,
  });
}

const kinds = (doc) => doc.client.calls.map((c) => c.kind);

// Ben 4.000 to 6.500 and Ana 6.200 to 9.000: legal cross-talk, as the ELAN
// import stored it in the hunter's reproduction.
const crossTalk = () =>
  buildRawDoc({
    body: 'kai pele dunu kata',
    alignmentTokens: [
      {
        id: 'a-1',
        text: 'text-1',
        begin: 0,
        end: 8,
        metadata: { timeBegin: 4, timeEnd: 6.5, speaker: 'Ben' },
      },
      {
        id: 'a-2',
        text: 'text-1',
        begin: 9,
        end: 18,
        metadata: { timeBegin: 6.2, timeEnd: 9, speaker: 'Ana' },
      },
    ],
  });

const speakerOf = (doc, id) => doc.alignmentTokens.find((t) => t.id === id).metadata.speaker;

beforeEach(() => resetIds());

describe('a speaker edit keeps the cross-talk rule', () => {
  it('refuses renaming a segment to the voice it overlaps, naming the other segment', async () => {
    const doc = makeDoc(crossTalk());
    expect(await doc.updateAlignmentSpeaker('a-1', 'Ana')).toBe(false);
    expect(doc.error).toBe(
      'Overlaps the segment from 0:06.200 to 0:09.000. Only segments with different speakers may overlap.',
    );
    expect(kinds(doc)).not.toContain('tokens.patchMetadata');
    expect(speakerOf(doc, 'a-1')).toBe('Ben');
  });

  it('refuses clearing the speaker of a segment in cross-talk', async () => {
    const doc = makeDoc(crossTalk());
    expect(await doc.updateAlignmentSpeaker('a-2', '')).toBe(false);
    expect(doc.error).toMatch(/^Overlaps the segment from 0:04\.000 to 0:06\.500\./);
    expect(kinds(doc)).not.toContain('tokens.patchMetadata');
    expect(speakerOf(doc, 'a-2')).toBe('Ana');
  });

  it('allows a rename that keeps the voices different', async () => {
    const doc = makeDoc(crossTalk());
    expect(await doc.updateAlignmentSpeaker('a-1', 'Cleo')).toBe(true);
    expect(speakerOf(doc, 'a-1')).toBe('Cleo');
  });

  it('refuses a row edit that changes the text and the speaker into a same-voice overlap', async () => {
    const doc = makeDoc(crossTalk());
    const ok = await doc.editAlignment('a-1', {
      text: 'kai pelo',
      timeBegin: 4,
      timeEnd: 6.5,
      speaker: 'Ana',
    });
    expect(ok).toBe(false);
    expect(doc.error).toMatch(/^Overlaps the segment from 0:06\.200/);
    expect(kinds(doc)).toEqual([]);
    expect(doc.body).toBe('kai pele dunu kata');
  });

  it('does not refuse a speaker edit for an overlap the segment already had', async () => {
    // Two unlabelled segments overlapping (data that got in some other way):
    // labelling one of them is not what made the overlap.
    const doc = makeDoc(
      buildRawDoc({
        body: 'kai pele dunu kata',
        alignmentTokens: [
          { id: 'a-1', text: 'text-1', begin: 0, end: 8, metadata: { timeBegin: 4, timeEnd: 6.5 } },
          {
            id: 'a-2',
            text: 'text-1',
            begin: 9,
            end: 18,
            metadata: { timeBegin: 6.2, timeEnd: 9 },
          },
        ],
      }),
    );
    expect(await doc.updateAlignmentSpeaker('a-1', 'Ana')).toBe(true);
  });
});

describe('a new segment keeps the cross-talk rule', () => {
  it('createAlignment refuses a same-voice overlap and allows cross-talk', async () => {
    const doc = makeDoc(crossTalk());
    const refused = await doc.createAlignment({
      text: 'zzz',
      timeBegin: 8,
      timeEnd: 10,
      speaker: 'Ana',
    });
    expect(refused).toBe(false);
    expect(doc.error).toMatch(/^Overlaps the segment from 0:06\.200 to 0:09\.000\./);
    expect(kinds(doc)).toEqual([]);
    const ok = await doc.createAlignment({
      text: 'zzz',
      timeBegin: 8,
      timeEnd: 10,
      speaker: 'Ben',
    });
    expect(ok).toBe(true);
  });

  it('alignBaseline gives an unlabelled segment over another a placeholder speaker', async () => {
    const doc = makeDoc(
      buildRawDoc({
        body: 'kai pele dunu kata',
        alignmentTokens: [
          {
            id: 'a-1',
            text: 'text-1',
            begin: 0,
            end: 8,
            metadata: { timeBegin: 4, timeEnd: 6.5, speaker: 'Ben' },
          },
        ],
      }),
    );
    const ok = await doc.alignBaseline({ begin: 9, end: 18, timeBegin: 6, timeEnd: 9 });
    expect(ok).toBe(true);
    const made = doc.alignmentTokens.find((t) => t.id !== 'a-1');
    expect(made.metadata.speaker).toBe('Speaker 1');
    expect(speakerOf(doc, 'a-1')).toBe('Ben');
  });
});

// Before diarization: a Media action that would leave an unlabelled segment
// overlapping another gives every such segment a placeholder speaker,
// "Speaker N" with the lowest N none it overlaps carries, the earlier first,
// in the one write. Only the same speaker still refuses.
describe('placeholder speakers on overlap', () => {
  // Unlabelled 1 to 3 s over "kai pele", and 6 to 8 s over "kata".
  const two = (second = {}) =>
    buildRawDoc({
      body: 'kai pele dunu kata',
      alignmentTokens: [
        { id: 'a-1', text: 'text-1', begin: 0, end: 8, metadata: { timeBegin: 1, timeEnd: 3 } },
        {
          id: 'a-2',
          text: 'text-1',
          begin: 14,
          end: 18,
          metadata: { timeBegin: 6, timeEnd: 8, ...second },
        },
      ],
    });
  const writes = (doc) =>
    doc.client.calls.filter((c) => /^(tokens|texts)\./.test(c.kind)).map((c) => c.kind);
  const batches = (doc) => doc.client.calls.filter((c) => c.kind === 'batch.submit').length;
  // A document whose text writes the fake server takes (its digest).
  const withText = (raw) => {
    raw.textLayers[0].text.digest = `d:${raw.textLayers[0].text.body}`;
    return makeIgtDoc({ raw, client: makeFakeClient({ reloadDoc: raw }) });
  };

  it('a time edit that runs into an unlabelled segment labels both, in one batch', async () => {
    const doc = makeDoc(two());
    expect(await doc.updateAlignmentBounds('a-2', { timeBegin: 2, timeEnd: 8 })).toBe(true);
    expect(speakerOf(doc, 'a-1')).toBe('Speaker 1');
    expect(speakerOf(doc, 'a-2')).toBe('Speaker 2');
    expect(writes(doc)).toEqual(['tokens.patchMetadata', 'tokens.patchMetadata']);
    expect(batches(doc)).toBe(1);
  });

  it('labels only the unlabelled one, with a number the other does not carry', async () => {
    const doc = makeDoc(two({ speaker: 'Speaker 1' }));
    expect(await doc.updateAlignmentBounds('a-1', { timeBegin: 1, timeEnd: 7 })).toBe(true);
    expect(speakerOf(doc, 'a-1')).toBe('Speaker 2');
    expect(speakerOf(doc, 'a-2')).toBe('Speaker 1');
    expect(writes(doc)).toEqual(['tokens.patchMetadata']);
  });

  it('still refuses a time edit into a segment with the same speaker', async () => {
    const raw = two({ speaker: 'Ana' });
    raw.textLayers[0].tokenLayers.find((l) => l.id === 'alignL').tokens[0].metadata.speaker = 'Ana';
    const doc = makeDoc(raw);
    expect(await doc.updateAlignmentBounds('a-2', { timeBegin: 2, timeEnd: 8 })).toBe(false);
    expect(doc.error).toBe(
      'The previous segment ends at 0:03.000. Only segments with different speakers may overlap.',
    );
    expect(writes(doc)).toEqual([]);
  });

  it('a new segment over an unlabelled one labels the earlier first', async () => {
    const doc = withText(two());
    expect(
      await doc.createAlignment({ text: 'zzz', timeBegin: 0.5, timeEnd: 2, speaker: '' }),
    ).toBe(true);
    const made = doc.alignmentTokens.find((t) => !['a-1', 'a-2'].includes(t.id));
    expect(made.metadata.speaker).toBe('Speaker 1');
    expect(speakerOf(doc, 'a-1')).toBe('Speaker 2');
    expect(speakerOf(doc, 'a-2')).toBeUndefined();
    expect(writes(doc).filter((k) => k === 'tokens.patchMetadata')).toHaveLength(1);
    expect(batches(doc)).toBe(1);
  });

  // A stretch dragged from a gap wholly across two segments, as every drag
  // now runs free (FREEDRAG 2026-12-12).
  describe('a new segment wholly over two segments, one of them Ana', () => {
    const made = (doc) => doc.alignmentTokens.find((t) => !['a-1', 'a-2'].includes(t.id));

    it('with no speaker, labels itself and the unlabelled one', async () => {
      const doc = withText(two({ speaker: 'Ana' }));
      expect(
        await doc.createAlignment({ text: 'zzz', timeBegin: 0.5, timeEnd: 9, speaker: '' }),
      ).toBe(true);
      expect(made(doc).metadata.speaker).toBe('Speaker 1');
      expect(speakerOf(doc, 'a-1')).toBe('Speaker 2');
      expect(speakerOf(doc, 'a-2')).toBe('Ana');
      expect(batches(doc)).toBe(1);
    });

    it('with another speaker, keeps it and labels the unlabelled one', async () => {
      const doc = withText(two({ speaker: 'Ana' }));
      expect(
        await doc.createAlignment({ text: 'zzz', timeBegin: 0.5, timeEnd: 9, speaker: 'Ben' }),
      ).toBe(true);
      expect(made(doc).metadata.speaker).toBe('Ben');
      expect(speakerOf(doc, 'a-1')).toBe('Speaker 1');
      expect(speakerOf(doc, 'a-2')).toBe('Ana');
    });

    it('with the speaker of one of them, is refused and writes nothing', async () => {
      const doc = withText(two({ speaker: 'Ana' }));
      expect(
        await doc.createAlignment({ text: 'zzz', timeBegin: 0.5, timeEnd: 9, speaker: 'Ana' }),
      ).toBe(false);
      expect(doc.error).toMatch(/^Overlaps the segment from 0:06\.000 to 0:08\.000\./);
      expect(writes(doc)).toEqual([]);
    });
  });

  it('a new segment that overlaps nothing gets no speaker', async () => {
    const doc = withText(two());
    expect(await doc.createAlignment({ text: 'zzz', timeBegin: 9, timeEnd: 10 })).toBe(true);
    const made = doc.alignmentTokens.find((t) => !['a-1', 'a-2'].includes(t.id));
    expect(made.metadata.speaker).toBeUndefined();
    expect(writes(doc)).not.toContain('tokens.patchMetadata');
  });

  it('a merge whose span runs over another segment labels the unlabelled ones', async () => {
    // Text order follows start order, so two neighbours merged cover no
    // segment neither overlapped before. Only one already overlapping (a-2
    // over Ben, data from elsewhere) can be, and the merge holds it to the
    // same rule: the merged segment is labelled.
    const doc = makeDoc(
      buildRawDoc({
        body: 'kai pele dunu kata',
        alignmentTokens: [
          { id: 'a-1', text: 'text-1', begin: 0, end: 3, metadata: { timeBegin: 1, timeEnd: 2 } },
          { id: 'a-2', text: 'text-1', begin: 4, end: 8, metadata: { timeBegin: 3, timeEnd: 4 } },
          {
            id: 'a-3',
            text: 'text-1',
            begin: 9,
            end: 13,
            metadata: { timeBegin: 3.5, timeEnd: 6, speaker: 'Ben' },
          },
        ],
      }),
    );
    const plan = doc.segmentMergePlan('a-1');
    expect(plan.placeholders).toEqual(new Map([['a-1', 'Speaker 1']]));
    expect(await doc.mergeSegment('a-1')).toBe(true);
    expect(speakerOf(doc, 'a-1')).toBe('Speaker 1');
  });

  it('labels only the overlap the action makes, not one elsewhere in the layer', async () => {
    // a-1 and a-2 overlap already (data from elsewhere), a-3 is moved over a-4.
    const doc = makeDoc(
      buildRawDoc({
        body: 'kai pele dunu kata',
        alignmentTokens: [
          { id: 'a-1', text: 'text-1', begin: 0, end: 3, metadata: { timeBegin: 0, timeEnd: 2 } },
          { id: 'a-2', text: 'text-1', begin: 4, end: 8, metadata: { timeBegin: 1, timeEnd: 3 } },
          { id: 'a-3', text: 'text-1', begin: 9, end: 13, metadata: { timeBegin: 5, timeEnd: 6 } },
          { id: 'a-4', text: 'text-1', begin: 14, end: 18, metadata: { timeBegin: 7, timeEnd: 8 } },
        ],
      }),
    );
    expect(await doc.updateAlignmentBounds('a-3', { timeBegin: 5, timeEnd: 7.5 })).toBe(true);
    expect(speakerOf(doc, 'a-3')).toBe('Speaker 1');
    expect(speakerOf(doc, 'a-4')).toBe('Speaker 2');
    expect(speakerOf(doc, 'a-1')).toBeUndefined();
    expect(speakerOf(doc, 'a-2')).toBeUndefined();
  });

  it('refuses clearing the speaker of a segment that overlaps another, as before', async () => {
    const doc = makeDoc(crossTalk());
    expect(await doc.updateAlignmentSpeaker('a-1', '')).toBe(false);
    expect(doc.error).toMatch(/^Overlaps the segment from 0:06\.200/);
  });
});

describe('overlapProblem', () => {
  const seg = (id, timeBegin, timeEnd, speaker) => ({
    id,
    metadata: { timeBegin, timeEnd, ...(speaker ? { speaker } : {}) },
  });
  it('lets segments that only touch sit side by side', () => {
    expect(overlapProblem([seg('a', 0, 2, 'A')], seg('b', 2, 3, 'A'))).toBeNull();
  });
  it('names the earliest segment it may not overlap', () => {
    const tokens = [seg('c', 5, 8, 'A'), seg('a', 0, 2, 'A'), seg('b', 1, 3, 'B')];
    expect(overlapProblem(tokens, seg('x', 1, 6, 'A'))).toMatch(
      /^Overlaps the segment from 0 to 2\./,
    );
  });
});

// Text order follows the order segments START in, on every path: the stretch
// a new segment may take over existing text, where new text goes, and a time
// edit. Ben from 4 to 6.5 s over "kai pele", with "hello world" before it
// untimed: a segment Ana starts at 6.2 s, while Ben still talks, starts after
// Ben, so its text has to come after his.
describe('time order under cross-talk', () => {
  const benOverLaterText = () =>
    buildRawDoc({
      body: 'hello world kai pele',
      alignmentTokens: [
        {
          id: 'a-1',
          text: 'text-1',
          begin: 12,
          end: 20,
          metadata: { timeBegin: 4, timeEnd: 6.5, speaker: 'Ben' },
        },
      ],
    });

  it('offers only the text after a segment that started earlier and is still running', () => {
    const doc = makeDoc(benOverLaterText());
    expect(alignableRange(doc.alignmentTokens, 20, 6.2)).toEqual({
      leftBoundary: 20,
      rightBoundary: 20,
    });
    // One that starts before Ben may take the text before him.
    expect(alignableRange(doc.alignmentTokens, 20, 3)).toEqual({
      leftBoundary: 0,
      rightBoundary: 12,
    });
  });

  it('alignBaseline refuses text before a segment that started earlier', async () => {
    const doc = makeDoc(benOverLaterText());
    const ok = await doc.alignBaseline({
      begin: 0,
      end: 11,
      timeBegin: 6.2,
      timeEnd: 9,
      speaker: 'Ana',
    });
    expect(ok).toBe(false);
    expect(kinds(doc)).toEqual([]);
    expect(doc.alignmentTokens.map((t) => t.id)).toEqual(['a-1']);
  });
});

// A new segment that starts at the same time as an existing one goes right
// after that segment's text, whatever segments start earlier or later.
describe('a new segment tied with an existing one', () => {
  const seg = (id, begin, end, timeBegin, timeEnd, speaker) => ({
    id,
    text: 'text-1',
    begin,
    end,
    metadata: { timeBegin, timeEnd, ...(speaker ? { speaker } : {}) },
  });
  const placed = async (body, alignmentTokens, timeBegin) => {
    const build = () => {
      const raw = buildRawDoc({ body, alignmentTokens, words: [], morphemes: [] });
      raw.textLayers[0].text.digest = `d:${body}`;
      return raw;
    };
    const doc = makeIgtDoc({ raw: build(), client: makeFakeClient({ reloadDoc: build() }) });
    expect(
      await doc.createAlignment({
        text: 'NEW',
        timeBegin,
        timeEnd: timeBegin + 0.5,
        speaker: 'Ana',
      }),
    ).toBe(true);
    return doc.body;
  };

  it('goes after the segment it ties with when only later segments exist', async () => {
    expect(
      await placed(
        'intro text bbb ddd',
        [seg('B', 11, 14, 4, 5, 'Ben'), seg('D', 15, 18, 8, 9)],
        4,
      ),
    ).toBe('intro text bbb NEW ddd');
  });

  it('goes after the segment it ties with when an earlier segment exists', async () => {
    expect(
      await placed(
        'aaa bbb ddd',
        [seg('A', 0, 3, 1, 2), seg('B', 4, 7, 4, 5, 'Ben'), seg('D', 8, 11, 8, 9)],
        4,
      ),
    ).toBe('aaa bbb NEW ddd');
  });

  it('goes after the segment it ties with when no other segment exists', async () => {
    expect(await placed('bbb', [seg('B', 0, 3, 4, 5, 'Ben')], 4)).toBe('bbb\nNEW');
  });

  it('goes after the segment it ties with when that is the only segment and untimed text follows it', async () => {
    expect(await placed('bbb untimed tail', [seg('B', 0, 3, 4, 5, 'Ben')], 4)).toBe(
      'bbb NEW untimed tail',
    );
  });

  it('goes after the segments it ties with when they are the only ones and untimed text follows them', async () => {
    expect(
      await placed(
        'bbb ccc untimed tail',
        [seg('B', 0, 3, 4, 5, 'Ben'), seg('C', 4, 7, 4, 6, 'Cy')],
        4,
      ),
    ).toBe('bbb ccc NEW untimed tail');
  });
});

// The times and the text of a segment, on every path that writes them: no end
// before its start, no start on the other side of a neighbour's, and text that
// grows past where the next segment began moves that segment along.
describe('times that run backwards, and text that outgrows its segment', () => {
  // "the" from 1 to 2 s and "cat" from 3 to 4 s, with untimed text after.
  const two = () =>
    segmentServer(
      buildRawDoc({
        body: 'the cat sat',
        alignmentTokens: [
          { id: 'a-1', text: 'text-1', begin: 0, end: 3, metadata: { timeBegin: 1, timeEnd: 2 } },
          { id: 'a-2', text: 'text-1', begin: 4, end: 7, metadata: { timeBegin: 3, timeEnd: 4 } },
        ],
      }),
    );
  const open = (server) =>
    makeIgtDoc({ raw: structuredClone(server.stored), client: server.client });

  it.each([
    ['a new segment', (doc) => doc.createAlignment({ text: 'dog', timeBegin: 9, timeEnd: 4 })],
    ['a row edit', (doc) => doc.editAlignment('a-2', { text: 'cot', timeBegin: 9, timeEnd: 4 })],
    [
      'a segment over existing text',
      (doc) => doc.alignBaseline({ begin: 8, end: 11, timeBegin: 9, timeEnd: 4 }),
    ],
    ['a time edit', (doc) => doc.updateAlignmentBounds('a-2', { timeBegin: 9, timeEnd: 4 })],
  ])('%s that ends before it starts is refused and sends nothing', async (_, write) => {
    const server = two();
    const doc = open(server);
    expect(await write(doc)).toBe(false);
    expect(doc.error).toBe('Invalid time range: end must be at or after start');
    expect(server.sent).toEqual([]);
  });

  it('a start moved to the other side of a neighbour is refused, and one that keeps the order is saved', async () => {
    const server = two();
    const doc = open(server);
    // The neighbour is named by where it comes in time: "cat" would come
    // before "the", and then "the" after "cat".
    expect(await doc.updateAlignmentBounds('a-1', { timeBegin: 100, timeEnd: 101 })).toBe(false);
    expect(doc.error).toBe(
      'The new time range would put this segment out of order with the previous segment.',
    );
    expect(await doc.updateAlignmentBounds('a-2', { timeBegin: 0, timeEnd: 0.5 })).toBe(false);
    expect(doc.error).toBe(
      'The new time range would put this segment out of order with the next segment.',
    );
    expect(server.sent).toEqual([]);
    expect(await doc.updateAlignmentBounds('a-1', { timeBegin: 1, timeEnd: 2.5 })).toBe(true);
    while (doc.isSaving) await settle();
    expect(server.segments().find((t) => t.id === 'a-1').metadata.timeEnd).toBe(2.5);
  });

  it('a row that grows past where the next segment began is saved, the next one moved along', async () => {
    const server = two();
    const doc = open(server);
    expect(await doc.editAlignment('a-1', { text: 'BROWNISHWORD', timeBegin: 1, timeEnd: 2 })).toBe(
      true,
    );
    while (doc.isSaving) await settle();
    expect(server.body).toBe('BROWNISHWORD cat sat');
    expect(server.segments().map((t) => [t.id, t.begin, t.end])).toEqual([
      ['a-1', 0, 12],
      ['a-2', 13, 16],
    ]);
  });
});
