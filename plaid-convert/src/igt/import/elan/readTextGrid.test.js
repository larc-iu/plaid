import { describe, it, expect } from 'vitest';
import { readTextGrid, readTextGridFile } from './readTextGrid.js';
import { EafError } from './readEaf.js';
import { BECOMES as B, tierName, withPresets } from './settings.js';
import { buildFromOutcomes } from './writeDocuments.js';
import { buildTextGrid } from '../../export/textgrid.js';
import { makeFixtureDoc, makeAlignmentToken } from '../../export/testFixtures.js';
import { english } from '../../../../test/english.js';

// A long-format TextGrid from tiers of [begin, end, text] (gaps filled).
const longGrid = (xmax, tiers) => {
  const out = [
    'File type = "ooTextFile"',
    'Object class = "TextGrid"',
    '',
    'xmin = 0 ',
    `xmax = ${xmax} `,
    'tiers? <exists> ',
    `size = ${tiers.length} `,
    'item []: ',
  ];
  tiers.forEach(([name, ivs], t) => {
    const filled = [];
    let at = 0;
    for (const [b, e, text] of ivs) {
      if (b > at) filled.push([at, b, '']);
      filled.push([b, e, text]);
      at = e;
    }
    if (at < xmax) filled.push([at, xmax, '']);
    out.push(
      `    item [${t + 1}]:`,
      '        class = "IntervalTier" ',
      `        name = "${name}" `,
      '        xmin = 0 ',
      `        xmax = ${xmax} `,
      `        intervals: size = ${filled.length} `,
    );
    filled.forEach(([b, e, text], i) =>
      out.push(
        `        intervals [${i + 1}]:`,
        `            xmin = ${b} `,
        `            xmax = ${e} `,
        `            text = "${text.replace(/"/g, '""')}" `,
      ),
    );
  });
  return out.join('\n');
};

// Transcription, then a translation on the same intervals.
const FIELD = longGrid(5, [
  [
    'transcription',
    [
      [0.5, 2, 'los perros corren'],
      [2.5, 4, 'el gato "duerme"'],
    ],
  ],
  [
    'translation',
    [
      [0.5, 2, 'the dogs run'],
      [2.5, 4, 'the cat sleeps'],
    ],
  ],
]);

// `fields`: the tiers, by name, on the sentences' very times kept as their
// fields. The first tier with intervals is the sentences, the rest as the
// presets leave them, else left out.
const build = (grids, fields = []) => {
  const parsed = grids.map(([text, name]) => readTextGrid(text, name));
  const names = [...new Set(parsed.flatMap((f) => f.tiers.map((t) => tierName(t).name)))];
  const first = parsed[0].tiers.find((t) => t.annotations.length);
  const chosen = new Map([[tierName(first).name, { becomes: B.SENTENCES }]]);
  for (const name of fields) chosen.set(name, { becomes: B.ON_SENTENCE, field: name });
  const preset = withPresets(parsed, chosen);
  for (const name of names) if (!preset.has(name)) preset.set(name, { becomes: B.OUT });
  return { parsed, settings: preset, build: english(buildFromOutcomes(parsed, preset)) };
};

describe('readTextGrid', () => {
  it('reads every tier as a top tier with times of its own: the format states no tree', () => {
    const tg = readTextGrid(FIELD, 'Story.TextGrid');
    expect(tg.documentName).toBe('Story');
    expect(tg.tiers.map((t) => [t.id, t.parentRef, t.typeRef])).toEqual([
      ['transcription', null, 'TextGrid'],
      ['translation', null, 'TextGrid'],
    ]);
    expect(tg.tiers[0].annotations.map((a) => [a.beginMs, a.endMs, a.value])).toEqual([
      [500, 2000, 'los perros corren'],
      [2500, 4000, 'el gato "duerme"'],
    ]);
    expect(tg.tiers[1].annotations.map((a) => [a.kind, a.beginMs, a.value])).toEqual([
      ['alignable', 500, 'the dogs run'],
      ['alignable', 2500, 'the cat sleeps'],
    ]);
  });
  it('imports the text of a reversed, empty or negative interval without its time, and says so', () => {
    const { build: built } = build([
      [
        longGrid(10, [
          [
            'tx',
            [
              [-1, 0.5, 'negative start'],
              [6, 9, 'normal one'],
            ],
          ],
        ]),
        'h.TextGrid',
      ],
    ]);
    const [doc] = built.documents;
    expect(doc.body).toBe('negative start\nnormal one');
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([[6, 9]]);
    expect(english(doc.warnings)).toEqual([
      'Utterance 1 has a time that starts before 0. That time is not imported.',
    ]);
    // Praat writes neither of these, so they are written here by hand.
    const hostile = [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      '10',
      '<exists>',
      '1',
      '"IntervalTier"',
      '"tx"',
      '0',
      '10',
      '3',
      '3',
      '1',
      '"reversed one"',
      '4',
      '4',
      '"zero length"',
      '6',
      '9',
      '"normal one"',
    ].join('\n');
    const [d2] = build([[hostile, 'r.TextGrid']]).build.documents;
    expect(d2.body).toBe('reversed one\nzero length\nnormal one');
    expect(d2.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([[6, 9]]);
    expect(english(d2.warnings)).toEqual([
      'Utterance 1 has a time that ends before it starts. That time is not imported.',
      'Utterance 2 has a time that ends where it starts. That time is not imported.',
    ]);
  });

  it('reads the short format the same as the long one', () => {
    const short = [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '',
      '0',
      '5',
      '<exists>',
      '2',
      '"IntervalTier"',
      '"transcription"',
      '0',
      '5',
      '5',
      '0',
      '0.5',
      '""',
      '0.5',
      '2',
      '"los perros corren"',
      '2',
      '2.5',
      '""',
      '2.5',
      '4',
      '"el gato ""duerme"""',
      '4',
      '5',
      '""',
      '"IntervalTier"',
      '"translation"',
      '0',
      '5',
      '5',
      '0',
      '0.5',
      '""',
      '0.5',
      '2',
      '"the dogs run"',
      '2',
      '2.5',
      '""',
      '2.5',
      '4',
      '"the cat sleeps"',
      '4',
      '5',
      '""',
    ].join('\n');
    const strip = (tg) =>
      tg.tiers.map((t) => [t.id, t.parentRef, t.annotations.map((a) => a.value)]);
    expect(strip(readTextGrid(short, 's.TextGrid'))).toEqual(
      strip(readTextGrid(FIELD, 'l.TextGrid')),
    );
  });

  it('reads an old short TextGrid whose file type says "ooTextFile short"', () => {
    // As Praat wrote the short format before it named it "ooTextFile" alone:
    // the type and class on one line, the values one to a line after it.
    const legacy = [
      '"ooTextFile short"',
      '"TextGrid"',
      '',
      '0',
      '5',
      '<exists>',
      '2',
      '"IntervalTier"',
      '"transcription"',
      '0',
      '5',
      '3',
      '0',
      '0.5',
      '""',
      '0.5',
      '2',
      '"los perros corren"',
      '2',
      '5',
      '""',
      '"IntervalTier"',
      '"translation"',
      '0',
      '5',
      '3',
      '0',
      '0.5',
      '""',
      '0.5',
      '2',
      '"the dogs run"',
      '2',
      '5',
      '""',
    ].join('\n');
    const tg = readTextGrid(legacy, 'old.TextGrid');
    expect(tg.tiers.map((t) => [t.id, t.parentRef, t.annotations.map((a) => a.value)])).toEqual([
      ['transcription', null, ['los perros corren']],
      ['translation', null, ['the dogs run']],
    ]);
  });

  it('takes a point tier with each point an annotation of no length (RP15 H2)', () => {
    const grid = FIELD.replace('size = 2 \nitem []: ', 'size = 3 \nitem []: ').concat(
      '\n    item [3]:\n        class = "TextTier" \n        name = "events" \n        xmin = 0 \n' +
        '        xmax = 5 \n        points: size = 1 \n        points [1]:\n' +
        '            number = 1.5 \n            mark = "cough" \n',
    );
    const tg = readTextGrid(grid, 'p.TextGrid');
    expect(tg.tiers.map((t) => [t.id, t.annotations.length])).toEqual([
      ['transcription', 2],
      ['translation', 2],
      ['events', 1],
    ]);
    const [cough] = tg.tiers[2].annotations;
    expect([cough.beginMs, cough.endMs, cough.value]).toEqual([1500, 1500, 'cough']);
  });

  it('reads the speaker from a tier name base@speaker, split at the last "@", both parts non-empty', () => {
    const tg = readTextGrid(
      longGrid(3, [
        ['Sentence@Ana', [[0, 1, 'hola']]],
        ['Sentence@Bo', [[0, 1, 'hi']]],
        ['Translation@Bo', [[0, 1, 'hello']]],
      ]),
      'two.TextGrid',
    );
    expect(tg.tiers.map((t) => [tierName(t), t.parentRef])).toEqual([
      [{ name: 'Sentence@', speaker: 'Ana' }, null],
      [{ name: 'Sentence@', speaker: 'Bo' }, null],
      [{ name: 'Translation@', speaker: 'Bo' }, null],
    ]);
  });
  it('reads back its own export as sentences, their times and their translation', () => {
    const doc = makeFixtureDoc({ alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1.25, 3.5)] });
    const text = buildTextGrid(doc, { sentFields: ['Translation'], morphFields: ['Gloss'] });
    const { settings, build: built } = build([[text, 'Test.TextGrid']], ['Translation']);
    expect(settings.get('Sentence').becomes).toBe(B.SENTENCES);
    expect(settings.get('Translation').becomes).toBe(B.ON_SENTENCE);
    const [d] = built.documents;
    expect(d.body).toBe('perros corren.');
    expect(d.sentences[0].fields.Translation).toBe('The dogs run.');
    expect(d.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([[1.25, 3.5]]);
  });

  it('keeps times finer than a millisecond, to the microsecond its export writes', () => {
    const doc = makeFixtureDoc({
      alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1.2345678, 3.5000004)],
    });
    const text = buildTextGrid(doc, { sentFields: ['Translation'], morphFields: ['Gloss'] });
    const [d] = build([[text, 'Test.TextGrid']]).build.documents;
    expect(d.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([[1.234568, 3.5]]);
    // Read back, the times are what was written, so a second trip moves nothing.
    const again = makeFixtureDoc({
      alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1.234568, 3.5)],
    });
    expect(buildTextGrid(again, { sentFields: ['Translation'], morphFields: ['Gloss'] })).toBe(
      text,
    );
  });

  it('gives two tiers of one name, and a tier with none, names of their own', () => {
    const grid = readTextGrid(
      longGrid(2, [
        ['words@Ana', [[0, 1, 'a']]],
        ['words@Ana', [[0, 1, 'b']]],
        ['', [[1, 2, 'x']]],
      ]),
      't.TextGrid',
    );
    expect(grid.tiers.map((t) => [t.id, tierName(t).speaker, t.parentRef])).toEqual([
      ['words@Ana', 'Ana', null],
      ['words (2)@Ana', 'Ana', null],
      ['Tier 3', '', null],
    ]);
  });

  it('refuses a binary TextGrid and a file that is not one', async () => {
    // Praat's binary format: the bytes "ooBinaryFile", a length, the class.
    const bytes = new Uint8Array([...'ooBinaryFile\bTextGrid'].map((c) => c.charCodeAt(0)));
    const binary = new File([bytes, new Uint8Array([0, 0, 0xff, 0x40])], 'b.TextGrid');
    await expect(readTextGridFile(binary)).rejects.toThrow(
      'b.TextGrid is a binary TextGrid. Save it from Praat as a text file.',
    );
    expect(() => readTextGrid('ooBinaryFile\bTextGrid', 'b.TextGrid')).toThrow(EafError);
    // A text file Praat saved as UTF-16 is read as what it is.
    const text = longGrid(1, [['tx', [[0, 1, 'né']]]]);
    const utf16 = new Uint8Array(2 + text.length * 2);
    utf16.set([0xfe, 0xff]);
    [...text].forEach((c, i) => {
      utf16[2 + i * 2] = c.charCodeAt(0) >> 8;
      utf16[3 + i * 2] = c.charCodeAt(0) & 0xff;
    });
    const read = await readTextGridFile(new File([utf16], 'u.TextGrid'));
    expect(read.tiers[0].annotations[0].value).toBe('né');
    expect(() =>
      readTextGrid('File type = "ooTextFile"\nObject class = "Sound"\n', 's.TextGrid'),
    ).toThrow('s.TextGrid is not a Praat TextGrid.');
    expect(() => readTextGrid('hello', 'h.TextGrid')).toThrow(/is missing/);
  });
});
