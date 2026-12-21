import { describe, it, expect } from 'vitest';
import { readSubtitles, parseCueTime, SubtitleError } from './readSubtitles.js';
import { BECOMES as B, tierName, withPresets } from '../elan/settings.js';
import { buildFromOutcomes } from '../elan/writeDocuments.js';
import { decodeText } from '../../../ui/lib/textFile.js';
import { buildSubtitles, defaultSubtitleOptions } from '../../export/subtitles.js';
import { makeAlignmentToken } from '../../export/testFixtures.js';
import { english } from '../../../../test/english.js';

// Made-up cues, written the way subtitle tools write them.

// What it gives is read in English (test/english.js).
const build = (text, name) => {
  const parsed = [readSubtitles(text, name)];
  // A subtitle file's cues are its sentences, which nothing needs to choose.
  const settings = withPresets(parsed);
  const built = buildFromOutcomes(parsed, settings);
  return { parsed, settings, outcomes: built.outcomes, doc: english(built).documents[0] };
};

// Each segment as [text, begin, end, speaker].
const segments = (doc) =>
  doc.alignments.map((a) => [
    [...doc.body].slice(a.begin, a.end).join(''),
    a.timeBegin,
    a.timeEnd,
    a.speaker ?? null,
  ]);

const SRT = [
  '1',
  '00:00:01,000 --> 00:00:02,500',
  'los perros corren',
  '',
  '2',
  '00:00:03,000 --> 00:00:04,250 X1:40 X2:600 Y1:20 Y2:50',
  '{\\an8}<i>el gato</i>',
  '<font color="#ffff00">duerme</font>',
  '',
].join('\n');

describe('parseCueTime', () => {
  it('reads hours or none, either separator, and a short fraction', () => {
    expect(parseCueTime('01:02:03,456')).toBeCloseTo(3723.456, 6);
    expect(parseCueTime('02:03.456')).toBeCloseTo(123.456, 6);
    expect(parseCueTime('00:05.6')).toBeCloseTo(5.6, 6);
    expect(parseCueTime('100:00:00.000')).toBe(360000);
    expect(parseCueTime('5.6')).toBeNull();
    expect(parseCueTime('')).toBeNull();
  });
});

describe('readSubtitles, SubRip', () => {
  it('makes each cue a sentence with its time, the tags and style marks taken out', () => {
    const { parsed, settings, doc } = build(SRT, 'Story.srt');
    expect(parsed[0].documentName).toBe('Story');
    expect(parsed[0].tiers.map((t) => t.id)).toEqual(['Subtitles']);
    expect(settings.get('Subtitles').becomes).toBe(B.SENTENCES);
    // A cue of two lines is one line of text, as an .eaf's annotation is.
    expect(doc.body).toBe('los perros corren\nel gato duerme');
    expect(segments(doc)).toEqual([
      ['los perros corren', 1, 2.5, null],
      ['el gato duerme', 3, 4.25, null],
    ]);
    expect(doc.warnings).toEqual([]);
  });

  it('reads CRLF, a byte order mark and cues with no number', () => {
    const text =
      '\ufeff00:00:01,000 --> 00:00:02,000\r\nuno\r\n\r\n00:00:03,000 --> 00:00:04,000\r\ndos\r\n';
    expect(segments(build(text, 'a.srt').doc)).toEqual([
      ['uno', 1, 2, null],
      ['dos', 3, 4, null],
    ]);
  });

  it('reads UTF-16 with its byte order mark through the import decoder', () => {
    const units = [
      0xfeff,
      ...[...'00:00:01,000 --> 00:00:02,000\nñandú\n'].map((c) => c.charCodeAt(0)),
    ];
    const bytes = new Uint8Array(units.length * 2);
    units.forEach((u, i) => {
      bytes[2 * i] = u & 0xff;
      bytes[2 * i + 1] = u >> 8;
    });
    expect(segments(build(decodeText(bytes, 'a.srt'), 'a.srt').doc)).toEqual([
      ['ñandú', 1, 2, null],
    ]);
  });

  it('keeps a name before the text as text, never as a speaker', () => {
    const doc = build('1\n00:00:01,000 --> 00:00:02,000\nAna: hola\n', 'a.srt').doc;
    expect(segments(doc)).toEqual([['Ana: hola', 1, 2, null]]);
  });

  it('puts cues out of order in time order', () => {
    const text =
      '2\n00:00:05,000 --> 00:00:06,000\nsegundo\n\n1\n00:00:01,000 --> 00:00:02,000\nprimero\n';
    const doc = build(text, 'a.srt').doc;
    expect(doc.body).toBe('primero\nsegundo');
    expect(segments(doc).map((s) => s[1])).toEqual([1, 5]);
  });

  it('imports the text of a cue that ends before it starts without its time, and says so', () => {
    const text =
      '1\n00:00:05,000 --> 00:00:04,000\natrás\n\n2\n00:00:06,000 --> 00:00:07,000\nbien\n';
    const doc = build(text, 'a.srt').doc;
    expect(doc.body).toBe('atrás\nbien');
    expect(segments(doc)).toEqual([['bien', 6, 7, null]]);
    expect(doc.warnings.join(' ')).toMatch(/ends before it starts/);
  });

  it('skips an empty cue and counts it', () => {
    const text = '1\n00:00:01,000 --> 00:00:02,000\n\n2\n00:00:03,000 --> 00:00:04,000\nalgo\n';
    const { doc, outcomes } = build(text, 'a.srt');
    expect(segments(doc)).toEqual([['algo', 3, 4, null]]);
    // Counted among the outcomes, as every value is, on the row of its tier.
    expect(outcomes.filter((o) => o.why === 'empty')).toHaveLength(1);
  });

  it('keeps the time of only the first of two overlapping cues with no speaker, as for an .eaf', () => {
    const text = '1\n00:00:01,000 --> 00:00:03,000\nuno\n\n2\n00:00:02,000 --> 00:00:04,000\ndos\n';
    const doc = build(text, 'a.srt').doc;
    expect(doc.body).toBe('uno\ndos');
    expect(segments(doc)).toEqual([['uno', 1, 3, null]]);
    expect(doc.warnings.join(' ')).toMatch(/overlaps utterance 1 in time with no speaker/);
  });

  it('imports rolling captions as written, each repeat a sentence of its own', () => {
    const text = [
      '1\n00:00:01,000 --> 00:00:03,000\nhabía una vez',
      '2\n00:00:03,000 --> 00:00:05,000\nhabía una vez\nun gato',
      '3\n00:00:05,000 --> 00:00:07,000\nun gato\nnegro',
    ].join('\n\n');
    expect(build(text, 'a.srt').doc.body).toBe(
      'había una vez\nhabía una vez un gato\nun gato negro',
    );
  });

  it('counts a block with no time line and leaves it out', () => {
    const text = '1\n00:00:01,000 --> 00:00:02,000\nuno\n\nstray text\n';
    const doc = build(text, 'a.srt').doc;
    expect(segments(doc)).toEqual([['uno', 1, 2, null]]);
    expect(doc.warnings).toEqual(['1 block with no time line not read']);
  });

  it('starts a new cue at a later time line with no blank line, its number not text', () => {
    const text = '1\n00:00:01,000 --> 00:00:02,000\nuno\n2\n00:00:03,000 --> 00:00:04,000\ndos\n';
    expect(segments(build(text, 'a.srt').doc)).toEqual([
      ['uno', 1, 2, null],
      ['dos', 3, 4, null],
    ]);
  });

  it('keeps a line holding --> that is no time line as text', () => {
    const text = '1\n00:00:01,000 --> 00:00:02,000\nTom --> Jerry\n';
    expect(segments(build(text, 'a.srt').doc)).toEqual([['Tom --> Jerry', 1, 2, null]]);
  });

  it('reads a line of 40,000 unclosed tags quickly', () => {
    const line = '<v '.repeat(40000);
    for (const name of ['a.vtt', 'a.srt']) {
      const started = performance.now();
      readSubtitles(`00:01.000 --> 00:02.000\n${line}{\\${line}\n`, name);
      expect(performance.now() - started).toBeLessThan(500);
    }
  });

  it('refuses a file with no cues', () => {
    expect(() => readSubtitles('hello\n\nworld\n', 'a.srt')).toThrow(SubtitleError);
    // By name too: toThrow(undefined) would take any error.
    expect(() => readSubtitles('hello\n\nworld\n', 'a.srt')).toThrow(
      expect.objectContaining({ name: 'SubtitleError' }),
    );
    expect(() => readSubtitles('', 'a.srt')).toThrow('a.srt holds no subtitle cues.');
  });

  it('reads a file of 200,000 cues', () => {
    const cue = (i) => `${i + 1}\n00:00:01,000 --> 00:00:02,000\nhola\n`;
    const text = Array.from({ length: 200000 }, (_, i) => cue(i)).join('\n');
    const { tiers } = readSubtitles(text, 'big.srt');
    expect(tiers[0].annotations).toHaveLength(200000);
  });
});

describe('readSubtitles, WebVTT', () => {
  it('skips the header, NOTE, STYLE and REGION blocks, identifiers and cue settings', () => {
    const text = [
      'WEBVTT - a test\nKind: captions\nLanguage: es',
      'STYLE\n::cue { color: yellow }',
      'REGION\nid:fred width:40%',
      'NOTE made up\nfor this test',
      'intro\n00:01.000 --> 00:02.500 align:start position:10%\nhola',
      'NOTE',
      '00:00:03.000 --> 00:00:04.000\nadiós',
    ].join('\n\n');
    const doc = build(text, 'a.vtt').doc;
    expect(segments(doc)).toEqual([
      ['hola', 1, 2.5, null],
      ['adiós', 3, 4, null],
    ]);
    expect(doc.warnings).toEqual(['4 NOTE, STYLE or REGION blocks not read']);
  });

  it('reads a file with no WEBVTT line, and a cue right after the WEBVTT line', () => {
    expect(segments(build('00:01.000 --> 00:02.000\nuno\n', 'a.vtt').doc)).toEqual([
      ['uno', 1, 2, null],
    ]);
    expect(segments(build('WEBVTT\n00:01.000 --> 00:02.000\nuno\n', 'a.vtt').doc)).toEqual([
      ['uno', 1, 2, null],
    ]);
  });

  it('reads the voice as the speaker, strips other tags and decodes references', () => {
    const text = [
      'WEBVTT',
      '00:01.000 --> 00:02.000\n<v Ana>Tom &amp; Jerry &lt;3</v>',
      '00:02.000 --> 00:03.000\n<v.loud Ben>sí<00:02.500> <c.yellow><b>no</b></c>&nbsp;&#x263A;&#9731;&bogus;',
      '00:03.000 --> 00:04.000\n<v.speaker1>class only',
    ].join('\n\n');
    const { parsed, doc } = build(text, 'a.vtt');
    expect(parsed[0].tiers.map((t) => [t.id, tierName(t).speaker])).toEqual([
      ['Subtitles@Ana', 'Ana'],
      ['Subtitles@Ben', 'Ben'],
      ['Subtitles', ''],
    ]);
    expect(segments(doc)).toEqual([
      ['Tom & Jerry <3', 1, 2, 'Ana'],
      // A no-break space is part of the text, and the build keeps it.
      ['sí no\u00A0☺☃&bogus;', 2, 3, 'Ben'],
      ['class only', 3, 4, null],
    ]);
  });

  it('starts a new cue at a later time line with no blank line, the line before it text', () => {
    // WebVTT ends a cue at any line holding "-->", so the "2" between is the
    // first cue's last line, as a browser shows it.
    const text = '1\n00:01.000 --> 00:02.000\nuno\n2\n00:03.000 --> 00:04.000\ndos\n';
    expect(segments(build(text, 'a.vtt').doc)).toEqual([
      ['uno 2', 1, 2, null],
      ['dos', 3, 4, null],
    ]);
  });

  it('reads a time line right after header lines as a cue', () => {
    const text = 'WEBVTT\nKind: captions\n00:01.000 --> 00:02.000\nuno\n';
    expect(segments(build(text, 'a.vtt').doc)).toEqual([['uno', 1, 2, null]]);
  });

  it('leaves a numeric reference to a surrogate or a control character as written', () => {
    const text = '00:01.000 --> 00:02.000\na&#xD800;b&#1;c&#x7F;d&#x85;e&#9;f\n';
    const [cue] = readSubtitles(text, 'a.vtt').tiers[0].annotations;
    expect(cue.value).toBe('a&#xD800;b&#1;c&#x7F;d&#x85;e\tf');
  });

  it('keeps overlapping cues of two speakers, and names the first voice of a cue with two', () => {
    const text = [
      'WEBVTT',
      '00:01.000 --> 00:03.000\n<v Ana>uno',
      '00:02.000 --> 00:04.000\n<v Ben>dos\n<v Ana>tres',
    ].join('\n\n');
    const doc = build(text, 'a.vtt').doc;
    expect(segments(doc)).toEqual([
      ['uno', 1, 3, 'Ana'],
      ['dos tres', 2, 4, 'Ben'],
    ]);
    expect(doc.warnings).toEqual(['1 cue names more than one voice. Its first is its speaker.']);
  });
});

describe('a voice holding an "@"', () => {
  it('is its speaker exactly as written, two such voices two speakers (H-OTHERFORMATS-1)', () => {
    const text = [
      'WEBVTT',
      '00:01.000 --> 00:03.000\n<v ana@radio>uno',
      '00:02.000 --> 00:04.000\n<v ben@radio>dos',
    ].join('\n\n');
    const { parsed, doc } = build(text, 'a.vtt');
    expect(parsed[0].tiers.map((t) => tierName(t))).toEqual([
      { name: 'Subtitles@', speaker: 'ana@radio' },
      { name: 'Subtitles@', speaker: 'ben@radio' },
    ]);
    expect(segments(doc)).toEqual([
      ['uno', 1, 3, 'ana@radio'],
      ['dos', 2, 4, 'ben@radio'],
    ]);
  });
});

describe('subtitles round trip', () => {
  it('vtt: a text holding --> comes back whole, also with no blank line before the next cue', () => {
    const body = 'a --> b\nc';
    const written = buildSubtitles(
      {
        body,
        sortedSentences: [],
        alignmentTokens: [makeAlignmentToken('a', 0, 7, 1, 2), makeAlignmentToken('b', 8, 9, 3, 4)],
      },
      'vtt',
    );
    expect(written).toContain('a --&gt; b');
    for (const text of [written, written.replace(/\n\n(?=00:)/g, '\n')]) {
      expect(segments(build(text, 'a.vtt').doc)).toEqual([
        ['a --> b', 1, 2, null],
        ['c', 3, 4, null],
      ]);
    }
  });

  // Three segments: two speakers talking at once, and a line with characters
  // WebVTT escapes.
  const body = 'hola amigo\nqué tal\nTom & <Jerry> --> ok';
  const doc = {
    document: { id: 'd', name: 'Talk' },
    body,
    sortedSentences: [],
    alignmentTokens: [
      makeAlignmentToken('a1', 0, 10, 1.25, 3.5, 'Ana'),
      makeAlignmentToken('a2', 11, 18, 3, 4.0004, 'Ben'),
      makeAlignmentToken('a3', 19, 39, 3661.5, 3662, null),
    ],
  };

  it('vtt: export then import gives the same segments, times, text and speakers', () => {
    const back = build(buildSubtitles(doc, 'vtt', { speaker: true }), 'Talk.vtt').doc;
    expect(back.body).toBe(body);
    // Times to the millisecond, as the file writes them.
    expect(segments(back)).toEqual([
      ['hola amigo', 1.25, 3.5, 'Ana'],
      ['qué tal', 3, 4, 'Ben'],
      ['Tom & <Jerry> --> ok', 3661.5, 3662, null],
    ]);
  });

  it('srt: what looks like a tag is lost, and a speaker comes back as text', () => {
    const back = build(buildSubtitles(doc, 'srt', { speaker: true }), 'Talk.srt').doc;
    expect(back.body).toBe('Ana: hola amigo\nBen: qué tal\nTom & --> ok');
    // With no speakers, the two overlapping cues have none to tell them
    // apart, so the later one loses its time.
    expect(segments(back)).toEqual([
      ['Ana: hola amigo', 1.25, 3.5, null],
      ['Tom & --> ok', 3661.5, 3662, null],
    ]);
  });

  it('srt: with a new preset, the same text and times, and no speakers', () => {
    const spoken = {
      ...doc,
      body: 'hola amigo\nqué tal',
      alignmentTokens: [
        makeAlignmentToken('a1', 0, 10, 0, 1.5, 'Ana'),
        makeAlignmentToken('a2', 11, 18, 2, 3.5, 'Ben'),
      ],
    };
    const back = build(
      buildSubtitles(spoken, 'srt', defaultSubtitleOptions('srt')),
      'Talk.srt',
    ).doc;
    expect(back.body).toBe(spoken.body);
    expect(segments(back)).toEqual([
      ['hola amigo', 0, 1.5, null],
      ['qué tal', 2, 3.5, null],
    ]);
  });

  it('srt: with no speaker and no tags, the same segments, times and text', () => {
    const plain = {
      ...doc,
      body: 'hola amigo\nqué tal\nTom & Jerry --> ok',
      alignmentTokens: [
        makeAlignmentToken('a1', 0, 10, 0, 1.5),
        makeAlignmentToken('a2', 11, 18, 2, 3.5),
        makeAlignmentToken('a3', 19, 37, 4, 5.5),
      ],
    };
    const back = build(buildSubtitles(plain, 'srt', { speaker: false }), 'Talk.srt').doc;
    expect(back.body).toBe(plain.body);
    expect(segments(back)).toEqual([
      ['hola amigo', 0, 1.5, null],
      ['qué tal', 2, 3.5, null],
      ['Tom & Jerry --> ok', 4, 5.5, null],
    ]);
  });
});
