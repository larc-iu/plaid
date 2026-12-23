import { describe, it, expect } from 'vitest';
import {
  buildSubtitles,
  cueTime,
  defaultSubtitleOptions,
  srtEscape,
  vttEscape,
} from './subtitles.js';
import { makeAlignmentToken, makeSentence } from './testFixtures.js';
import { english } from '../../../test/english.js';

// "uno dos\ntres\ncuatro": three sentences, one per line, with a Translation.
const BODY = 'uno dos\ntres\ncuatro';
const sentence = (begin, end, translation) =>
  makeSentence({
    begin,
    end,
    tokens: [],
    annotations: translation === null ? {} : { Translation: { value: translation } },
  });
const doc = (alignmentTokens, body = BODY) => ({
  document: { id: 'd', name: 'Doc' },
  body,
  sortedSentences: [sentence(0, 8, 'one two'), sentence(8, 13, 'three'), sentence(13, 19, null)],
  alignmentTokens,
});

const warned = () => {
  const warnings = [];
  return { warnings, context: { onWarning: (w) => warnings.push(w) } };
};

describe('cueTime', () => {
  it('always writes hours, with the separator of the format', () => {
    expect(cueTime(0, ',')).toBe('00:00:00,000');
    expect(cueTime(3723456, ',')).toBe('01:02:03,456');
    expect(cueTime(3723456, '.')).toBe('01:02:03.456');
    expect(cueTime(360000000 + 5, '.')).toBe('100:00:00.005');
  });
});

describe('escaping', () => {
  it('WebVTT: &, < and > as references, so no text holds -->', () => {
    expect(vttEscape('a & <b> --> c')).toBe('a &amp; &lt;b&gt; --&gt; c');
  });
  it('one line: every line break, and a blank line, becomes a space', () => {
    expect(vttEscape('uno\n\n  dos\r\ntres\u2028cuatro')).toBe('uno dos tres cuatro');
    expect(srtEscape('uno\n\ndos')).toBe('uno dos');
  });
  it('SubRip: nothing escaped, since SubRip has none', () => {
    expect(srtEscape('<i>a</i> & {\\an8}')).toBe('<i>a</i> & {\\an8}');
  });
});

describe('buildSubtitles', () => {
  const segs = [
    makeAlignmentToken('a2', 8, 12, 3, 4.5, 'Ben'),
    makeAlignmentToken('a1', 0, 7, 1.0004, 2.9996, 'Ana'),
  ];

  it('SubRip: numbered cues in time order, the speaker before the text', () => {
    expect(buildSubtitles(doc(segs), 'srt', { speaker: true })).toBe(
      [
        '1',
        '00:00:01,000 --> 00:00:03,000',
        'Ana: uno dos',
        '',
        '2',
        '00:00:03,000 --> 00:00:04,500',
        'Ben: tres',
        '',
      ].join('\n'),
    );
  });

  it('WebVTT: the header, the speaker as a voice, no identifiers', () => {
    expect(buildSubtitles(doc(segs), 'vtt', { speaker: true })).toBe(
      [
        'WEBVTT',
        '',
        '00:00:01.000 --> 00:00:03.000',
        '<v Ana>uno dos',
        '',
        '00:00:03.000 --> 00:00:04.500',
        '<v Ben>tres',
        '',
      ].join('\n'),
    );
  });

  it('writes no speaker when the option is off, and none for a segment with none', () => {
    const one = [makeAlignmentToken('a1', 0, 7, 1, 2)];
    expect(buildSubtitles(doc(segs), 'srt', { speaker: false })).not.toMatch(/Ana|Ben/);
    expect(buildSubtitles(doc(segs), 'vtt', { speaker: false })).not.toMatch(/Ana|Ben/);
    expect(buildSubtitles(doc(one), 'vtt', { speaker: true })).toBe(
      'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nuno dos\n',
    );
  });

  it('escapes the voice name and the text in WebVTT', () => {
    const body = 'a <b> & c --> d';
    const vtt = buildSubtitles(
      doc([makeAlignmentToken('a1', 0, 15, 1, 2, 'Tom & <Jo>')], body),
      'vtt',
      { speaker: true },
    );
    expect(vtt).toContain('<v Tom &amp; &lt;Jo&gt;>a &lt;b&gt; &amp; c --&gt; d\n');
    expect(vtt.split('\n').filter((l) => l.includes('-->'))).toHaveLength(1);
  });

  it('keeps overlapping cues as they are', () => {
    const over = [
      makeAlignmentToken('a1', 0, 7, 1, 3, 'Ana'),
      makeAlignmentToken('a2', 8, 12, 2, 4, 'Ben'),
    ];
    const vtt = buildSubtitles(doc(over), 'vtt', { speaker: true });
    expect(vtt).toContain('00:00:01.000 --> 00:00:03.000');
    expect(vtt).toContain('00:00:02.000 --> 00:00:04.000');
  });

  it('leaves out and counts a segment with no time, one of no length, and one with no text', () => {
    const { warnings, context } = warned();
    const out = buildSubtitles(
      doc(
        [
          { id: 'x', begin: 0, end: 7, metadata: {} },
          makeAlignmentToken('z', 8, 12, 2, 2.0002),
          makeAlignmentToken('b', 13, 13, 5, 6),
          makeAlignmentToken('ok', 13, 19, 7, 8),
        ],
        BODY,
      ),
      'srt',
      {},
      context,
    );
    expect(out).toBe('1\n00:00:07,000 --> 00:00:08,000\ncuatro\n');
    expect(english(warnings)).toEqual([
      '1 segment with no time was left out.',
      '1 segment shorter than a millisecond was left out.',
      '1 segment with no text was left out.',
    ]);
  });

  it('counts a negative begin or end as no time, so no invalid time is written', () => {
    const { warnings, context } = warned();
    const out = buildSubtitles(
      doc([
        makeAlignmentToken('a', 0, 7, -1, 2),
        makeAlignmentToken('b', 8, 12, -3, -2),
        makeAlignmentToken('ok', 13, 19, 0, 1),
      ]),
      'vtt',
      {},
      context,
    );
    expect(out).toBe('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\ncuatro\n');
    expect(out).not.toContain('-0');
    expect(english(warnings)).toEqual(['2 segments with no time were left out.']);
  });

  it('writes a sentence field for each sentence the segment overlaps, repeated over a sentence of two', () => {
    const { warnings, context } = warned();
    const out = buildSubtitles(
      doc([
        makeAlignmentToken('a', 0, 3, 1, 2),
        makeAlignmentToken('b', 4, 7, 2, 3),
        makeAlignmentToken('c', 8, 19, 3, 4),
      ]),
      'vtt',
      { sentField: 'Translation' },
      context,
    );
    expect(out.split('\n').filter((l) => l && !l.includes('-->') && l !== 'WEBVTT')).toEqual([
      'one two',
      'one two',
      // "cuatro" has no Translation, so only "three" is shown.
      'three',
    ]);
    expect(warnings).toEqual([]);
  });

  it('counts the segments whose sentences have no value in the field', () => {
    const { warnings, context } = warned();
    buildSubtitles(
      doc([makeAlignmentToken('c', 13, 19, 3, 4)]),
      'srt',
      { sentField: 'Translation' },
      context,
    );
    expect(english(warnings)).toEqual([
      '2 sentences with no segment were left out.',
      '1 segment with no Translation was left out.',
    ]);
  });

  it('counts the sentences no segment touches, when they have something to show', () => {
    const some = [makeAlignmentToken('a', 0, 7, 1, 2)];
    const heard = (options, body) => {
      const { warnings, context } = warned();
      buildSubtitles(doc(some, body), 'srt', options, context);
      return english(warnings);
    };
    expect(heard({})).toEqual(['2 sentences with no segment were left out.']);
    // "cuatro" has no Translation to leave out.
    expect(heard({ sentField: 'Translation' })).toEqual([
      '1 sentence with no segment was left out.',
    ]);
    // A blank sentence says nothing.
    expect(heard({}, 'uno dos\ntres\n      ')).toEqual([
      '1 sentence with no segment was left out.',
    ]);
  });

  it('writes the header alone for a document with no segments', () => {
    expect(buildSubtitles(doc([]), 'vtt')).toBe('WEBVTT\n');
    expect(buildSubtitles(doc([]), 'srt')).toBe('');
  });

  it('starts with the baseline and the recording, the speaker off for SubRip and on for WebVTT', () => {
    expect(defaultSubtitleOptions('srt')).toEqual({
      sentField: null,
      speaker: false,
      includeMedia: true,
    });
    expect(defaultSubtitleOptions('vtt')).toEqual({
      sentField: null,
      speaker: true,
      includeMedia: true,
    });
  });

  it('an unset speaker is the format default: none in SubRip, the voice in WebVTT', () => {
    expect(buildSubtitles(doc(segs), 'srt', {})).toBe(
      buildSubtitles(doc(segs), 'srt', { speaker: false }),
    );
    expect(buildSubtitles(doc(segs), 'srt', { speaker: undefined })).not.toMatch(/Ana|Ben/);
    expect(buildSubtitles(doc(segs), 'srt')).not.toMatch(/Ana|Ben/);
    expect(buildSubtitles(doc(segs), 'vtt', {})).toBe(
      buildSubtitles(doc(segs), 'vtt', { speaker: true }),
    );
  });
});

describe('a document with no segments (H-EXPORT-7)', () => {
  it('is an empty file, and a warning says so', () => {
    for (const format of ['srt', 'vtt']) {
      const { warnings, context } = warned();
      buildSubtitles(doc([]), format, {}, context);
      expect(english(warnings)).toEqual([
        'The document has no segments. Its subtitle file is empty.',
      ]);
    }
  });
});
