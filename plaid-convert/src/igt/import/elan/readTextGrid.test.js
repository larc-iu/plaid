import { describe, it, expect } from 'vitest';
import { readTextGrid, readTextGridFile, preferTiers } from './readTextGrid.js';
import { EafError } from './readEaf.js';
import { compareSchemas, validateRoles, ROLES } from './schema.js';
import { presetRoles } from './session.js';
import { buildElanDocuments, matchMediaFiles } from './buildDocuments.js';
import { adoptBatch, emptySession, sessionBuild, sessionProblems, setRole } from './session.js';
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

// The first top tier given the sentences, and the tiers under it what the
// files' structure sets them to.
const sentencesFirst = (comparison) => {
  const top = comparison.nodes.find((n) => !n.parentKey && n.annotationCount);
  return presetRoles(comparison, { [top.key]: ROLES.UTTERANCE }, new Set([top.key]));
};

const build = (grids) => {
  const parsed = grids.map(([text, name]) => readTextGrid(text, name));
  const comparison = compareSchemas(parsed);
  const { nodes } = comparison;
  const roles = sentencesFirst(comparison);
  return { parsed, nodes, roles, build: buildElanDocuments(parsed, nodes, roles) };
};

describe('readTextGrid', () => {
  it('hangs a tier on the same intervals under the tier before it', () => {
    const tg = readTextGrid(FIELD, 'Story.TextGrid');
    expect(tg.documentName).toBe('Story');
    expect(tg.tiers.map((t) => [t.id, t.parentRef])).toEqual([
      ['transcription', null],
      ['translation', 'transcription'],
    ]);
    expect(tg.tiers[0].annotations.map((a) => [a.beginMs, a.endMs, a.value])).toEqual([
      [500, 2000, 'los perros corren'],
      [2500, 4000, 'el gato "duerme"'],
    ]);
    const [first] = tg.tiers[1].annotations;
    expect([first.kind, first.ref, first.value]).toEqual([
      'ref',
      tg.tiers[0].annotations[0].id,
      'the dogs run',
    ]);
  });

  it('imports as sentences with their translation and times', () => {
    const { nodes, roles, build: built } = build([[FIELD, 'Story.TextGrid']]);
    const roleOf = (name) => roles[nodes.find((n) => n.baseName === name).key];
    expect(roleOf('transcription')).toBe(ROLES.UTTERANCE);
    expect(roleOf('translation')).toBe(ROLES.SENTENCE_FIELD);
    expect(validateRoles(nodes, roles)).toEqual([]);
    const [doc] = built.documents;
    expect(doc.body).toBe('los perros corren\nel gato "duerme"');
    expect(doc.sentences.map((s) => s.fields.translation)).toEqual([
      'the dogs run',
      'the cat sleeps',
    ]);
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0.5, 2],
      [2.5, 4],
    ]);
  });

  it('hangs a tier inside another under it, keeping its times, as a forced aligner writes them', () => {
    const tg = readTextGrid(
      longGrid(3, [
        ['utterance', [[0.5, 2.5, 'los perros']]],
        [
          'words',
          [
            [0.5, 1, 'los'],
            [1.2, 2.5, 'perros'],
          ],
        ],
        [
          'phones',
          [
            [0.5, 0.7, 'l'],
            [0.7, 1, 'os'],
          ],
        ],
      ]),
      'a.TextGrid',
    );
    expect(
      tg.tiers.map((t) => [t.id, t.parentRef, tg.linguisticTypes[t.typeRef].constraint]),
    ).toEqual([
      ['utterance', null, null],
      ['words', 'utterance', 'Included_In'],
      ['phones', 'words', 'Included_In'],
    ]);
    expect(tg.tiers[1].annotations.map((a) => [a.kind, a.beginMs, a.endMs])).toEqual([
      ['alignable', 500, 1000],
      ['alignable', 1200, 2500],
    ]);
  });

  it('imports the word tier of an aligner as the words, once the review says so', () => {
    const grid = longGrid(3, [
      ['utterance', [[0.5, 2.5, 'los perros']]],
      [
        'words',
        [
          [0.5, 1, 'los'],
          [1.2, 2.5, 'perros'],
        ],
      ],
    ]);
    const parsed = [readTextGrid(grid, 'a.TextGrid')];
    const comparison = compareSchemas(parsed);
    const { nodes } = comparison;
    const roles = sentencesFirst(comparison);
    const words = nodes.find((n) => n.baseName === 'words');
    roles[words.key] = ROLES.WORD;
    expect(validateRoles(nodes, roles)).toEqual([]);
    const [doc] = buildElanDocuments(parsed, nodes, roles).documents;
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual(['los', 'perros']);
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([[0.5, 2.5]]);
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

  it('builds, for an out-of-order file, the in-order tree once its sentence tier is picked', () => {
    const utterance = ['utterance', [[0.5, 2.5, 'los perros']]];
    const words = [
      'words',
      [
        [0.5, 1, 'los'],
        [1.2, 2.5, 'perros'],
      ],
    ];
    const phones = [
      'phones',
      [
        [0.5, 0.7, 'l'],
        [0.7, 1, 'os'],
      ],
    ];
    const tree = (grid) =>
      Object.fromEntries(grid.tiers.map((t) => [t.id, [t.parentRef, t.typeRef]]));
    const read = (tiers) => readTextGrid(longGrid(3, tiers), 'a.TextGrid');
    const inOrder = tree(read([utterance, words, phones]));
    // Read as the file has it, a tier is compared with the tiers before it.
    expect(tree(read([words, utterance, phones])).words).toEqual([null, 'TextGrid']);
    expect(tree(preferTiers(read([words, utterance, phones]), ['utterance']))).toEqual(inOrder);
    // A translation of only some of the sentences, listed first.
    const transcription = [
      'transcription',
      [
        [0.5, 2, 'los perros corren'],
        [2.5, 4, 'el gato duerme'],
      ],
    ];
    const translation = ['translation', [[0.5, 2, 'the dogs run']]];
    expect(tree(read([translation, transcription])).translation).toEqual([null, 'TextGrid']);
    expect(tree(preferTiers(read([translation, transcription]), ['transcription']))).toEqual(
      tree(read([transcription, translation])),
    );
  });

  it('keeps a tier under the earlier tier on its times when a later one has more', () => {
    // A transcription, then a tier with all its times and one more, then a
    // translation: the translation hangs under the transcription, as before.
    const grid = readTextGrid(
      longGrid(6, [
        [
          'tx',
          [
            [0, 1, 'one'],
            [2, 3, 'two'],
          ],
        ],
        [
          'ipa',
          [
            [0, 1, 'wan'],
            [2, 3, 'tu'],
            [4, 5, '<laugh>'],
          ],
        ],
        [
          'tr',
          [
            [0, 1, 'uno'],
            [2, 3, 'dos'],
          ],
        ],
      ]),
      't2.TextGrid',
    );
    const tree = (g) => g.tiers.map((t) => [t.id, t.parentRef]);
    expect(tree(grid)).toEqual([
      ['tx', null],
      ['ipa', null],
      ['tr', 'tx'],
    ]);
    expect(preferTiers(grid, ['tx'])).toBe(grid);
    // Picked first, the tier with more times takes both under it.
    expect(tree(preferTiers(grid, ['ipa']))).toEqual([
      ['tx', 'ipa'],
      ['ipa', null],
      ['tr', 'ipa'],
    ]);
  });

  it('gives a file whose parent tiers come first the tree it always had', () => {
    // These files' trees are read off the tiers before each one, and come
    // out as they always have.
    const shape = (grid) =>
      grid.tiers.map((t) => [
        t.id,
        t.typeRef,
        t.parentRef,
        t.annotations.map((a) => [a.id, a.kind, a.ref, a.beginMs, a.endMs]),
      ]);
    const aligner = readTextGrid(
      longGrid(3, [
        ['events', [[0, 3, 'all']]],
        ['utterance', [[0.5, 2.5, 'los perros']]],
        ['translation', [[0.5, 2.5, 'the dogs']]],
        [
          'words',
          [
            [0.5, 1, 'los'],
            [1.2, 2.5, 'perros'],
          ],
        ],
        [
          'phones',
          [
            [0.5, 0.7, 'l'],
            [0.7, 1, 'os'],
            [1.2, 2.5, 'perros'],
          ],
        ],
      ]),
      'a.TextGrid',
    );
    expect(shape(aligner)).toEqual([
      ['events', 'TextGrid', null, [['a1', 'alignable', null, 0, 3000]]],
      ['utterance', 'TextGrid (inside)', 'events', [['a2', 'alignable', null, 500, 2500]]],
      ['translation', 'TextGrid (same times)', 'utterance', [['a3', 'ref', 'a2', null, null]]],
      [
        'words',
        'TextGrid (inside)',
        'utterance',
        [
          ['a4', 'alignable', null, 500, 1000],
          ['a5', 'alignable', null, 1200, 2500],
        ],
      ],
      [
        'phones',
        'TextGrid (inside)',
        'words',
        [
          ['a6', 'alignable', null, 500, 700],
          ['a7', 'alignable', null, 700, 1000],
          ['a8', 'alignable', null, 1200, 2500],
        ],
      ],
    ]);
    // The tie the file's order settles: two tiers on the same times, the
    // later under the earlier.
    expect(shape(readTextGrid(FIELD, 'f.TextGrid')).map((t) => t.slice(0, 3))).toEqual([
      ['transcription', 'TextGrid', null],
      ['translation', 'TextGrid (same times)', 'transcription'],
    ]);
    const own = readTextGrid(
      buildTextGrid(
        makeFixtureDoc({ alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1.25, 3.5)] }),
        { sentFields: ['Translation'], morphFields: ['Gloss'], wordLine: 'both' },
      ),
      'Test.TextGrid',
    );
    expect(own.tiers.map((t) => [t.id, t.typeRef, t.parentRef])).toEqual([
      ['Sentence', 'TextGrid', null],
      ['Segment', 'TextGrid', null],
      ['Words', 'TextGrid (same times)', 'Sentence'],
      ['Morphemes', 'TextGrid (same times)', 'Sentence'],
      ['Gloss', 'TextGrid (same times)', 'Sentence'],
      ['Translation', 'TextGrid (same times)', 'Sentence'],
    ]);
  });

  it('puts a preferred tier first among tiers on the same times', () => {
    const grid = readTextGrid(
      longGrid(5, [
        [
          'translation',
          [
            [0.5, 2, 'the dogs run'],
            [2.5, 4, 'the cat sleeps'],
          ],
        ],
        [
          'transcription',
          [
            [0.5, 2, 'los perros corren'],
            [2.5, 4, 'el gato duerme'],
          ],
        ],
      ]),
      't.TextGrid',
    );
    expect(grid.tiers.map((t) => t.parentRef)).toEqual([null, 'translation']);
    const flipped = preferTiers(grid, ['transcription']);
    expect(flipped.tiers.map((t) => [t.id, t.parentRef])).toEqual([
      ['translation', 'transcription'],
      ['transcription', null],
    ]);
    expect(flipped.tiers[0].annotations[0].ref).toBe(flipped.tiers[1].annotations[0].id);
    // A tier that settles no tie moves nothing.
    expect(preferTiers(flipped, ['transcription'])).toBe(flipped);
    expect(preferTiers(flipped, ['nothing'])).toBe(flipped);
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
      ['translation', 'transcription', ['the dogs run']],
    ]);
  });

  it('takes a point tier as a tier with nothing on it', () => {
    const grid = FIELD.replace('size = 2 \nitem []: ', 'size = 3 \nitem []: ').concat(
      '\n    item [3]:\n        class = "TextTier" \n        name = "events" \n        xmin = 0 \n' +
        '        xmax = 5 \n        points: size = 1 \n        points [1]:\n' +
        '            number = 1.5 \n            mark = "cough" \n',
    );
    const tg = readTextGrid(grid, 'p.TextGrid');
    expect(tg.tiers.map((t) => [t.id, t.annotations.length])).toEqual([
      ['transcription', 2],
      ['translation', 2],
      ['events', 0],
    ]);
  });

  it('reads the speaker from a tier name, and matches tiers within one speaker', () => {
    const tg = readTextGrid(
      longGrid(3, [
        ['Sentence@Ana', [[0, 1, 'hola']]],
        ['Sentence@Bo', [[0, 1, 'hi']]],
        ['Translation@Bo', [[0, 1, 'hello']]],
      ]),
      'two.TextGrid',
    );
    expect(tg.tiers.map((t) => [t.participant, t.baseName, t.parentRef])).toEqual([
      ['Ana', 'Sentence', null],
      ['Bo', 'Sentence', null],
      ['Bo', 'Translation', 'Sentence@Bo'],
    ]);
  });

  it('reads back its own export as sentences, their times and their translation', () => {
    const doc = makeFixtureDoc({ alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1.25, 3.5)] });
    const text = buildTextGrid(doc, { sentFields: ['Translation'], morphFields: ['Gloss'] });
    const { nodes, roles, build: built } = build([[text, 'Test.TextGrid']]);
    const roleOf = (name) => roles[nodes.find((n) => n.baseName === name).key];
    expect(roleOf('Sentence')).toBe(ROLES.UTTERANCE);
    expect(roleOf('Translation')).toBe(ROLES.SENTENCE_FIELD);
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
    expect(grid.tiers.map((t) => [t.id, t.participant, t.parentRef])).toEqual([
      ['words@Ana', 'Ana', null],
      ['words (2)@Ana', 'Ana', 'words@Ana'],
      ['Tier 3', '', null],
    ]);
    expect(compareSchemas([grid]).nodes.map((n) => n.tierIds)).toEqual([
      ['words@Ana'],
      ['words (2)@Ana'],
      ['Tier 3'],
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

describe('TextGrids whose tiers differ', () => {
  const spoken = [
    [0.5, 2, 'los perros corren'],
    [2.5, 4, 'el gato duerme'],
  ];
  const said = [
    [0.5, 2, 'the dogs run'],
    [2.5, 4, 'the cat sleeps'],
  ];

  it('gives the sentences under two names a row each, and imports every file', () => {
    const parsed = [
      readTextGrid(
        longGrid(5, [
          ['transcription', spoken],
          ['translation', said],
        ]),
        'a.TextGrid',
      ),
      readTextGrid(
        longGrid(5, [
          ['utterance', spoken],
          ['translation', said],
        ]),
        'b.TextGrid',
      ),
    ];
    let s = adoptBatch(emptySession(), parsed);
    const rows = () => s.comparison.nodes.map((n) => [n.baseName, n.files, s.roles[n.key]]);
    // Nothing is guessed: each top tier waits to be chosen, and so does
    // what hangs under it.
    expect(rows()).toEqual([
      ['transcription', ['a.TextGrid'], null],
      ['translation', ['a.TextGrid'], null],
      ['utterance', ['b.TextGrid'], null],
      ['translation', ['b.TextGrid'], null],
    ]);
    s = setRole(s, s.comparison.nodes[0].key, ROLES.UTTERANCE);
    s = setRole(s, s.comparison.nodes[2].key, ROLES.UTTERANCE);
    expect(rows()).toEqual([
      ['transcription', ['a.TextGrid'], ROLES.UTTERANCE],
      ['translation', ['a.TextGrid'], ROLES.SENTENCE_FIELD],
      ['utterance', ['b.TextGrid'], ROLES.UTTERANCE],
      ['translation', ['b.TextGrid'], ROLES.SENTENCE_FIELD],
    ]);
    // The translation is a row under each row of sentences, and a field of
    // one name in both files.
    const build = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    expect(build.documents.map((d) => d.sentences.map((x) => x.fields))).toEqual([
      [{ translation: 'the dogs run' }, { translation: 'the cat sleeps' }],
      [{ translation: 'the dogs run' }, { translation: 'the cat sleeps' }],
    ]);
    // Picking a row's tier as the sentences again reads its own files only.
    const before = s.files;
    s = setRole(s, s.comparison.nodes[2].key, ROLES.UTTERANCE);
    expect(s.files[0]).toBe(before[0]);
  });

  it('gives a tier picked as the sentences that role, whatever the row it joins had', () => {
    // x is the sentences of a.TextGrid and translates y in b.TextGrid.
    const parsed = [
      readTextGrid(
        longGrid(5, [
          ['x', spoken],
          ['t', said],
        ]),
        'a.TextGrid',
      ),
      readTextGrid(
        longGrid(5, [
          ['y', spoken],
          ['x', said],
        ]),
        'b.TextGrid',
      ),
    ];
    let s = adoptBatch(emptySession(), parsed);
    const row = (name, file) =>
      s.comparison.nodes.find((n) => n.baseName === name && n.files.includes(file));
    s = setRole(s, row('x', 'a.TextGrid').key, ROLES.UTTERANCE);
    s = setRole(s, row('y', 'b.TextGrid').key, ROLES.UTTERANCE);
    expect(s.roles[row('x', 'b.TextGrid').key]).toBe(ROLES.SENTENCE_FIELD);
    // x left out in a, then picked as the sentences in b: read again, x
    // comes first in b and joins a's row, which takes the pick.
    s = setRole(s, row('x', 'a.TextGrid').key, ROLES.OFF);
    s = setRole(s, row('x', 'b.TextGrid').key, ROLES.UTTERANCE);
    const x = row('x', 'b.TextGrid');
    expect(x.files).toEqual(['a.TextGrid', 'b.TextGrid']);
    expect(s.roles[x.key]).toBe(ROLES.UTTERANCE);
    expect(english(sessionProblems(s))).toEqual([]);
  });
});
