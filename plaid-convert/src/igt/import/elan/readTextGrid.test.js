import { describe, it, expect } from 'vitest';
import { readTextGrid, readTextGridFile } from './readTextGrid.js';
import { EafError } from './readEaf.js';
import { compareSchemas, validateRoles, ROLES } from './schema.js';
import { adoptBatch, presetRoles, setRole } from '../../../../test/elanRoles.js';
import { buildElanDocuments, matchMediaFiles } from './buildDocuments.js';
import { emptySession, sessionBuild, sessionProblems } from './session.js';
import {
  addFiles,
  BECOMES as B,
  LEFT_OUT,
  rowsOf,
  setRow,
  setSpeakerFromName,
  speakersFromNames,
  startTable,
  tableSession,
  timesLeftOut,
} from './table.js';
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

// `fields`: the tiers, by name, on the sentences' very times kept as their
// fields.
const build = (grids, fields = []) => {
  const parsed = grids.map(([text, name]) => readTextGrid(text, name));
  const comparison = compareSchemas(parsed);
  const { nodes } = comparison;
  const roles = sentencesFirst(comparison);
  for (const n of nodes) if (fields.includes(n.baseName)) roles[n.key] = ROLES.SENTENCE_FIELD;
  return { parsed, nodes, roles, build: buildElanDocuments(parsed, nodes, roles) };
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
  it('imports as sentences, with a tier on their very times as their field when chosen', () => {
    const parsed = [readTextGrid(FIELD, 'Story.TextGrid')];
    const comparison = compareSchemas(parsed);
    const { nodes } = comparison;
    const roles = sentencesFirst(comparison);
    const translation = nodes.find((n) => n.baseName === 'translation');
    // Not chosen until a person says: nothing is read off the times.
    expect(roles[translation.key]).toBe(null);
    roles[translation.key] = ROLES.SENTENCE_FIELD;
    expect(validateRoles(nodes, roles, { files: parsed })).toEqual([]);
    const [doc] = buildElanDocuments(parsed, nodes, roles).documents;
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
  it('offers a tier inside the sentences as the words or times once the sentences are set, and one inside the words as the morphemes, and builds them', () => {
    const grid = longGrid(3, [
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
          [1.2, 1.8, 'perro'],
          [1.8, 2.5, 's'],
        ],
      ],
      [
        'gloss',
        [
          [0.5, 0.7, 'the'],
          [0.7, 1, 'PL'],
          [1.2, 1.8, 'dog'],
          [1.8, 2.5, 'PL'],
        ],
      ],
    ]);
    let t = addFiles(startTable(), [readTextGrid(grid, 'a.TextGrid')]);
    const row = (label) => rowsOf(t).find((r) => r.label === label);
    // Nothing is offered by times before the sentences are set, and nothing set.
    expect(row('words').choices).toEqual([B.SENTENCES, B.OUT]);
    expect(row('words').becomes).toBe(null);
    t = setRow(t, row('utterance').key, { becomes: B.SENTENCES });
    expect(row('words').choices).toEqual([B.WORDS, B.ON_SENTENCE, B.TIMES, B.SENTENCES, B.OUT]);
    expect(row('phones').choices).not.toContain(B.MORPHEMES);
    expect(row('words').becomes).toBe(null);
    t = setRow(t, row('words').key, { becomes: B.WORDS });
    expect(row('phones').choices).toEqual([
      B.WORDS,
      B.MORPHEMES,
      B.ON_WORD,
      B.ON_SENTENCE,
      B.SPELLING,
      B.SENTENCES,
      B.OUT,
    ]);
    t = setRow(t, row('phones').key, { becomes: B.MORPHEMES });
    expect(row('gloss').choices).toContain(B.GLOSSES);
    t = setRow(t, row('gloss').key, { becomes: B.GLOSSES });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const [doc] = sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
    expect(doc.body).toBe('los perros');
    expect(doc.words.map((w) => w.morphemes.map((m) => m.form))).toEqual([
      ['l', 'os'],
      ['perro', 's'],
    ]);
    // Leaving the sentences out makes what lay inside them not chosen again.
    t = setRow(t, row('utterance').key, { becomes: B.OUT });
    expect(row('words').becomes).toBe(null);
    expect(row('words').lapsed).toBe(true);
  });
  it('keeps the times of a tier set to Times only inside the sentences', () => {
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
    let t = addFiles(startTable(), [readTextGrid(grid, 'a.TextGrid')]);
    const row = (label) => rowsOf(t).find((r) => r.label === label);
    t = setRow(t, row('utterance').key, { becomes: B.SENTENCES });
    t = setRow(t, row('words').key, { becomes: B.TIMES });
    let s = tableSession(t);
    const [doc] = sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([
      [0.5, 1],
      [1.2, 2.5],
    ]);
    // Times only is not offered inside the words.
    const withPhones = longGrid(3, [
      ['utterance', [[0, 2, 'a casa']]],
      [
        'words',
        [
          [0, 0.3, 'a'],
          [0.3, 2, 'casa'],
        ],
      ],
      [
        'phones',
        [
          [0, 0.3, 'a'],
          [0.3, 0.8, 'k'],
          [0.8, 2, 'asa'],
        ],
      ],
    ]);
    t = addFiles(startTable(), [readTextGrid(withPhones, 'a.TextGrid')]);
    t = setRow(t, row('utterance').key, { becomes: B.SENTENCES });
    t = setRow(t, row('words').key, { becomes: B.WORDS });
    expect(row('phones').choices).not.toContain(B.TIMES);
    // The phones set to Times only inside the sentences: "a" matches a word
    // and keeps its time, "k" and "asa" match none and are skipped and
    // counted (the owner's ruling of 2026-12-19). The sentence runs from its
    // first to its last timed segment.
    t = setRow(t, row('words').key, { becomes: B.OUT });
    t = setRow(t, row('phones').key, { becomes: B.TIMES });
    s = tableSession(t);
    const [doc2] = sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
    expect(doc2.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([[0, 0.3]]);
    expect(doc2.warnings.map((w) => [w.values.change?.kind, w.values.change?.n])).toEqual([
      ['unplacedSegments', 2],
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
    expect(tg.tiers.map((t) => [t.participant, t.baseName, t.parentRef])).toEqual([
      ['Ana', 'Sentence', null],
      ['Bo', 'Sentence', null],
      ['Bo', 'Translation', null],
    ]);
  });
  it('reads back its own export as sentences, their times and their translation', () => {
    const doc = makeFixtureDoc({ alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1.25, 3.5)] });
    const text = buildTextGrid(doc, { sentFields: ['Translation'], morphFields: ['Gloss'] });
    const { nodes, roles, build: built } = build([[text, 'Test.TextGrid']], ['Translation']);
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
      ['words (2)@Ana', 'Ana', null],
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
    // Nothing is guessed: every tier is a top tier waiting to be chosen, and
    // the translation is one row of one name in both files.
    expect(rows()).toEqual([
      ['transcription', ['a.TextGrid'], null],
      ['translation', ['a.TextGrid', 'b.TextGrid'], null],
      ['utterance', ['b.TextGrid'], null],
    ]);
    const key = (name) => s.comparison.nodes.find((n) => n.baseName === name).key;
    s = setRole(s, key('transcription'), ROLES.UTTERANCE);
    s = setRole(s, key('utterance'), ROLES.UTTERANCE);
    s = setRole(s, key('translation'), ROLES.SENTENCE_FIELD);
    expect(english(sessionProblems(s))).toEqual([]);
    const build = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    expect(build.documents.map((d) => d.sentences.map((x) => x.fields))).toEqual([
      [{ translation: 'the dogs run' }, { translation: 'the cat sleeps' }],
      [{ translation: 'the dogs run' }, { translation: 'the cat sleeps' }],
    ]);
  });
});

// RP15 H8 / RP16 H1: a choice by times is offered where it fits at least one
// tier of the row, the row's other tiers left out, named and counted. DoReCo
// gives a speaker's tiers `mb@PKZ` and a set of tiers of no speaker `mb`,
// one row, the second inside no word.
describe('a row whose setting by times fits some of its tiers', () => {
  const grid = longGrid(6, [
    ['tx@A', [[0, 3, 'aa bb']]],
    [
      'wd@A',
      [
        [0, 1, 'aa'],
        [1.5, 3, 'bb'],
      ],
    ],
    [
      'mb@A',
      [
        [0, 1, 'a'],
        [1.5, 2, 'b'],
        [2, 3, 'b'],
      ],
    ],
    [
      'mb',
      [
        [4, 5, 'x'],
        [5, 6, 'y'],
      ],
    ],
  ]);
  const table = () => {
    let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [
      readTextGrid(grid, 'k.TextGrid'),
    ]);
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    t = setRow(t, key('tx'), { becomes: B.SENTENCES });
    t = setRow(t, key('wd'), { becomes: B.WORDS });
    return { t, key };
  };

  it('offers the morphemes, leaves out the tier inside no word, names it on the row and counts it', () => {
    let { t, key } = table();
    const mb = rowsOf(t).find((r) => r.label === 'mb');
    expect(mb.row.refs).toHaveLength(2);
    expect(mb.choices).toContain(B.MORPHEMES);
    t = setRow(t, key('mb'), { becomes: B.MORPHEMES });
    expect(timesLeftOut(t)).toEqual({ [key('mb')]: [{ file: 'k.TextGrid', id: 'mb', values: 2 }] });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const media = matchMediaFiles(s.files, []);
    const built = sessionBuild(s, { media });
    const [doc] = built.documents;
    expect(doc.words.flatMap((w) => w.morphemes.map((m) => m.form))).toEqual(['a', 'b', 'b']);
    expect(built.stats.skipped).toEqual([
      { label: 'mb', values: 2, tiers: ['mb'], files: ['k.TextGrid'] },
    ]);
  });

  it('holds a tier of no speaker inside the tier of any speaker', () => {
    const named = longGrid(3, [
      ['tx@A', [[0, 3, 'aa bb']]],
      [
        'wd@A',
        [
          [0, 1, 'aa'],
          [1.5, 3, 'bb'],
        ],
      ],
      [
        'A_word-pos',
        [
          [0, 1, 'n'],
          [1.5, 3, 'v'],
        ],
      ],
    ]);
    let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [
      readTextGrid(named, 'j.TextGrid'),
    ]);
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    t = setRow(t, key('tx'), { becomes: B.SENTENCES });
    t = setRow(t, key('wd'), { becomes: B.WORDS });
    expect(rowsOf(t).find((r) => r.label === 'A_word-pos').choices).toContain(B.ON_WORD);
    t = setRow(t, key('A_word-pos'), { becomes: B.ON_WORD, name: 'pos' });
    expect(timesLeftOut(t)).toEqual({});
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const [doc] = sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
    expect(doc.words.map((w) => w.fields?.pos)).toEqual(['n', 'v']);
  });

  it('offers the time alignment for groups that hold the words, and the morphemes for phones', () => {
    const g = longGrid(3, [
      ['utt', [[0, 3, 'aa bb cc']]],
      [
        'groups',
        [
          [0, 1.5, 'aa bb'],
          [2, 3, 'cc'],
        ],
      ],
      [
        'words',
        [
          [0, 0.5, 'aa'],
          [0.6, 1.5, 'bb'],
          [2, 3, 'cc'],
        ],
      ],
      [
        'phones',
        [
          [0, 0.2, 'a'],
          [0.2, 0.5, 'a'],
          [0.6, 1, 'b'],
          [1, 1.5, 'b'],
          [2, 3, 'cc'],
        ],
      ],
    ]);
    let t = addFiles(startTable(), [readTextGrid(g, 'g.TextGrid')]);
    const row = (label) => rowsOf(t).find((r) => r.label === label);
    t = setRow(t, row('utt').key, { becomes: B.SENTENCES });
    t = setRow(t, row('words').key, { becomes: B.WORDS });
    expect(row('groups').choices).toContain(B.TIMES);
    expect(row('phones').choices).toContain(B.MORPHEMES);
    // Half its groups hold one word: Morphemes is offered, and the group
    // over two words is in no word, counted, never a morpheme of one
    // (rule A, REV R6-H1).
    expect(row('groups').choices).toContain(B.MORPHEMES);
    t = setRow(t, row('groups').key, { becomes: B.MORPHEMES });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const built = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    const [doc] = built.documents;
    // No word got "aa bb" as a morpheme: the one group over one word is the
    // word's one morpheme (virtual), the other counted.
    expect(doc.words.flatMap((w) => w.morphemes.map((m) => m.form))).not.toContain('aa bb');
    expect(s.timesStray).toEqual([expect.objectContaining({ id: 'groups', values: 1 })]);
    expect(english(doc.warnings).join('\n')).toMatch(/groups: 1 value lies in no annotation/);
  });

  // The reviewer's grp-gap.TextGrid (REV R6-H1): groups of two words, the
  // last of one word and a word in no group.
  it('offers no Morphemes for a tier most of whose annotations each hold several words, and keeps Times only', () => {
    const g = longGrid(4, [
      [
        'sent',
        [
          [0, 2, 'a b c d'],
          [2, 4, 'e f g h'],
        ],
      ],
      ['words', [...'abcdefgh'].map((w, i) => [i * 0.5, (i + 1) * 0.5, w])],
      [
        'groups',
        [
          [0, 1, 'G1'],
          [1, 2, 'G2'],
          [2, 3, 'G3'],
          [3, 3.5, 'G4'],
        ],
      ],
    ]);
    let t = addFiles(startTable(), [readTextGrid(g, 'grp-gap.TextGrid')]);
    const row = (label) => rowsOf(t).find((r) => r.label === label);
    t = setRow(t, row('sent').key, { becomes: B.SENTENCES });
    t = setRow(t, row('words').key, { becomes: B.WORDS });
    expect(row('groups').choices).toContain(B.TIMES);
    expect(row('groups').choices).not.toContain(B.MORPHEMES);
    expect(row('groups').choices).not.toContain(B.ON_WORD);
  });
});

// RP15 H4: speakers named by a prefix, Ana's and Ben's utterances on the
// same intervals. A words tier inside both names the one it hangs in, and
// the person picks.
describe('a tier set by its times inside two Sentences tiers', () => {
  const grid = longGrid(4, [
    ['Ana utterance', [[0, 2, 'la casa']]],
    ['Ben utterance', [[0, 2, 'sí claro']]],
    [
      'Ana words',
      [
        [0, 1, 'la'],
        [1, 2, 'casa'],
      ],
    ],
    [
      'Ben words',
      [
        [0, 1, 'sí'],
        [1, 2, 'claro'],
      ],
    ],
  ]);

  it('waits for its holder to be picked, never the first silently, and hangs in the one picked', () => {
    let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [
      readTextGrid(grid, 'e.TextGrid'),
    ]);
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    t = setRow(t, key('Ana utterance'), { becomes: B.SENTENCES });
    t = setRow(t, key('Ben utterance'), { becomes: B.SENTENCES });
    t = setRow(t, key('Ana words'), { becomes: B.WORDS });
    t = setRow(t, key('Ben words'), { becomes: B.WORDS });
    const ben = rowsOf(t).find((r) => r.label === 'Ben words');
    expect(ben.holders.map((h) => h.label)).toEqual(['Ana utterance', 'Ben utterance']);
    expect(ben.holder).toBeNull();
    expect(sessionProblems(tableSession(t))).toEqual([]);
    const benHolder = ben.holders[1].key;
    t = setRow(t, key('Ben words'), { becomes: B.WORDS, holder: benHolder });
    const ana = rowsOf(t).find((r) => r.label === 'Ana words');
    t = setRow(t, key('Ana words'), { becomes: B.WORDS, holder: ana.holders[0].key });
    expect(rowsOf(t).find((r) => r.label === 'Ben words').holder).toBe(benHolder);
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const [doc] = sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
    expect(
      doc.sentences.map((x) =>
        doc.words
          .filter((w) => w.begin >= x.begin && w.end <= x.end)
          .map((w) => [...doc.body].slice(w.begin, w.end).join('')),
      ),
    ).toEqual([
      ['la', 'casa'],
      ['sí', 'claro'],
    ]);
  });
});

// RP15 H2: a Praat point tier is read, its points counted, and offered as a
// value on the sentence each falls in.
describe('a point tier', () => {
  const grid = `${longGrid(4, [
    [
      'utterance',
      [
        [0, 2, 'la casa'],
        [2, 4, 'el perro'],
      ],
    ],
  ]).replace('size = 1 ', 'size = 2 ')}
    item [2]:
        class = "TextTier"
        name = "tones"
        xmin = 0
        xmax = 4
        points: size = 3
        points [1]:
            number = 0.5
            mark = "H*"
        points [2]:
            number = 1.5
            mark = "L%"
        points [3]:
            number = 3
            mark = "H*"`;

  it('has its points, is a value on each sentence once one is set, never a unit or times', () => {
    const f = readTextGrid(grid, 'p.TextGrid');
    expect(f.tiers.find((x) => x.id === 'tones').annotations).toHaveLength(3);
    let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [f]);
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    const tones = () => rowsOf(t).find((r) => r.label === 'tones');
    expect(tones().row.annotationCount).toBe(3);
    expect(tones().choices).toEqual([B.OUT]);
    t = setRow(t, key('utterance'), { becomes: B.SENTENCES });
    expect(tones().choices).toEqual([B.ON_SENTENCE, B.OUT]);
    expect(tones().becomes).toBeNull();
    t = setRow(t, key('tones'), { becomes: B.ON_SENTENCE });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const [doc] = sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
    expect(doc.sentences.map((x) => x.fields?.tones)).toEqual(['H* L%', 'H*']);
  });

  it('says why it is left out before Sentences, and lies in the sentences whatever speaker its name gives (RP19 M3, rule H)', () => {
    const named = grid.replace('name = "tones"', 'name = "tones@100Hz"');
    let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [
      readTextGrid(named, 'q.TextGrid'),
    ]);
    const row = (label) => rowsOf(t).find((r) => r.label === label);
    expect(row('tones').why).toBe(LEFT_OUT.POINTS);
    t = setRow(t, row('utterance').key, { becomes: B.SENTENCES });
    expect(row('tones').choices).toContain(B.ON_SENTENCE);
  });
});

// RP15 H1, RP16 H4: the times of words and morphemes of a tier with times
// of their own are not kept, and counted.
describe('the times of words and morphemes', () => {
  it('are counted as not kept, in Changes and in the build', () => {
    const grid = longGrid(3, [
      ['tx', [[0, 2, 'la casa']]],
      [
        'wd',
        [
          [0, 1, 'la'],
          [1, 2, 'casa'],
        ],
      ],
      [
        'mb',
        [
          [0, 1, 'la'],
          [1, 1.5, 'cas'],
          [1.5, 2, 'a'],
        ],
      ],
    ]);
    let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [
      readTextGrid(grid, 'h.TextGrid'),
    ]);
    const key = (label) => rowsOf(t).find((r) => r.label === label).key;
    t = setRow(t, key('tx'), { becomes: B.SENTENCES });
    t = setRow(t, key('wd'), { becomes: B.WORDS });
    t = setRow(t, key('mb'), { becomes: B.MORPHEMES });
    const s = tableSession(t);
    const built = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    expect([built.stats.wordTimes, built.stats.morphTimes]).toEqual([2, 3]);
    expect(built.documents[0].warnings.map(english)).toEqual(
      expect.arrayContaining([
        '2 words have times of their own, which are not kept: Plaid keeps no times finer than the segments of a sentence.',
        '3 morphemes have times of their own, which are not kept: Plaid keeps no times finer than the segments of a sentence.',
      ]),
    );
  });
});

// RP15 H7: "f0@100Hz" reads "100Hz" as a speaker by the fixed rule, shown on
// the row, and a person may turn it off so the tier is named whole.
describe('a speaker read from a tier name', () => {
  it('is shown on the row and can be turned off and on again', () => {
    const grid = longGrid(4, [
      [
        'utterance',
        [
          [0, 2, 'la casa'],
          [2, 4, 'el perro'],
        ],
      ],
      [
        'f0@100Hz',
        [
          [0, 2, '120'],
          [2, 4, '180'],
        ],
      ],
    ]);
    let t = addFiles(startTable({ schema: { skipEmptyTiers: true } }), [
      readTextGrid(grid, 'f.TextGrid'),
    ]);
    const row = (label) => rowsOf(t).find((r) => r.label === label);
    t = setRow(t, row('utterance').key, { becomes: B.SENTENCES });
    expect(speakersFromNames(t)).toEqual([{ speaker: '100Hz', on: true }]);
    t = setSpeakerFromName(t, '100Hz', false);
    expect(speakersFromNames(t)).toEqual([{ speaker: '100Hz', on: false }]);
    expect(row('f0')).toBeUndefined();
    expect(row('f0@100Hz').choices).toContain(B.ON_SENTENCE);
    expect(row('utterance').becomes).toBe(B.SENTENCES);
    t = setRow(t, row('f0@100Hz').key, { becomes: B.ON_SENTENCE });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const [doc] = sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
    expect(doc.sentences.map((x) => Object.values(x.fields ?? {}))).toEqual([['120'], ['180']]);
    // Read as a speaker again, its setting stands where still offered.
    t = setSpeakerFromName(t, '100Hz', true);
    expect(row('f0').becomes).toBe(
      row('f0').choices.includes(B.ON_SENTENCE) ? B.ON_SENTENCE : null,
    );
  });
});
