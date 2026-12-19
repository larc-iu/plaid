// The owner's rulings of 2026-12-19 after role-play round 5, from the
// hunters' own grids (RP19, synthetic): an annotation lies in the sentence
// or word that holds its midpoint, a point in the interval that holds it,
// on a boundary the one that ends there. A choice by times is offered where
// one annotation has a holder, the rest are not imported and counted. A tier
// two tiers could hold waits until one is picked.
import { describe, expect, it } from 'vitest';
import { readTextGrid } from './readTextGrid.js';
import { matchMediaFiles } from './buildDocuments.js';
import { sessionBuild, sessionProblems } from './session.js';
import {
  addFiles,
  BECOMES as B,
  rowsOf,
  setRow,
  startTable,
  tableSession,
  unchosenOf,
} from './table.js';

// A short-format TextGrid: tiers of [name, intervals [b, e, text]] or
// [name, points [t, text], 'points'], the gaps of interval tiers filled.
const grid = (tiers, end = 6) => {
  const fill = (ivs) => {
    const out = [];
    let at = 0;
    for (const [b, e, x] of ivs) {
      if (b > at) out.push([at, b, '']);
      out.push([b, e, x]);
      at = e;
    }
    if (at < end) out.push([at, end, '']);
    return out;
  };
  return [
    'File type = "ooTextFile"',
    'Object class = "TextGrid"',
    '0',
    String(end),
    '<exists>',
    String(tiers.length),
    ...tiers.flatMap(([name, items, kind]) => {
      const points = kind === 'points';
      const list = points ? items : fill(items);
      return [
        points ? '"TextTier"' : '"IntervalTier"',
        `"${name}"`,
        '0',
        String(end),
        String(list.length),
        ...list.flatMap((x) =>
          points ? [String(x[0]), `"${x[1]}"`] : [String(x[0]), String(x[1]), `"${x[2]}"`],
        ),
      ];
    }),
  ].join('\n');
};

const tableOf = (tiers) =>
  addFiles(startTable({ schema: { skipEmptyTiers: true } }), [
    readTextGrid(grid(tiers), 'g.TextGrid'),
  ]);
const row = (t, label) => rowsOf(t).find((r) => r.label === label);
const set = (t, label, becomes, extra = {}) => setRow(t, row(t, label).key, { becomes, ...extra });
const build = (t) => {
  const s = tableSession(t);
  expect(sessionProblems(s)).toEqual([]);
  return { s, doc: sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents[0] };
};
const text = (doc, x) => [...doc.body].slice(x.begin, x.end).join('').trim();

const UK = [
  'utterance',
  [
    [0.5, 2.0, 'uno dos tres'],
    [3.0, 4.5, 'cuatro cinco'],
  ],
];
const words = (first, third, extra = []) => [
  'words',
  [
    [first, 1.0, 'uno'],
    [1.0, 1.5, 'dos'],
    [1.5, third, 'tres'],
    ...extra,
    [3.0, 3.8, 'cuatro'],
    [3.8, 4.5, 'cinco'],
  ],
];

describe('a word tier of a hand-aligned grid (RP19 H1)', () => {
  it('a word in a pause: Words is offered, the word is not imported and is named on the row', () => {
    let t = set(tableOf([UK, words(0.5, 2.0, [[2.4, 2.8, 'eh']])]), 'utterance', B.SENTENCES);
    expect(row(t, 'words').choices).toContain(B.WORDS);
    t = set(t, 'words', B.WORDS);
    const { s, doc } = build(t);
    expect(doc.words.map((w) => text(doc, w))).toEqual(['uno', 'dos', 'tres', 'cuatro', 'cinco']);
    expect(s.timesStray).toEqual([
      expect.objectContaining({ key: row(t, 'words').key, id: 'words', values: 1 }),
    ]);
    expect(doc.warnings).toContainEqual(
      expect.objectContaining({ values: expect.objectContaining({ tier: 'words', n: 1 }) }),
    );
  });

  it.each([
    ['ending 0.2 s past its sentence', words(0.5, 2.2)],
    ['starting 10 ms before its sentence', words(0.49, 2.0)],
  ])('a word %s is in that sentence by its midpoint', (_, w) => {
    let t = set(tableOf([UK, w]), 'utterance', B.SENTENCES);
    expect(row(t, 'words').choices).toContain(B.WORDS);
    t = set(t, 'words', B.WORDS);
    const { s, doc } = build(t);
    expect(doc.words).toHaveLength(5);
    expect(s.timesStray ?? []).toEqual([]);
  });
});

const U = [
  'utterance',
  [
    [0.5, 2.0, 'la casa grande'],
    [2.5, 4.0, 'el perro negro'],
  ],
];
const W = [
  'words',
  [
    [0.5, 0.8, 'la'],
    [0.8, 1.3, 'casa'],
    [1.3, 2.0, 'grande'],
    [2.5, 2.8, 'el'],
    [2.8, 3.4, 'perro'],
    [3.4, 4.0, 'negro'],
  ],
];
const wordValues = (doc, field) => doc.words.map((w) => [text(doc, w), w.fields?.[field] ?? null]);

describe('a point tier (RP19 H2, H3)', () => {
  it('one point in a pause: On every word is offered, that point not imported and named', () => {
    const breaks = [
      'breaks',
      [
        [0.7, '1'],
        [1.0, '1'],
        [1.6, '4'],
        [5.0, '0'],
      ],
      'points',
    ];
    let t = set(set(tableOf([U, W, breaks]), 'utterance', B.SENTENCES), 'words', B.WORDS);
    expect(row(t, 'breaks').choices).toContain(B.ON_WORD);
    t = set(t, 'breaks', B.ON_WORD);
    const { s, doc } = build(t);
    expect(wordValues(doc, 'breaks').slice(0, 3)).toEqual([
      ['la', '1'],
      ['casa', '1'],
      ['grande', '4'],
    ]);
    expect(s.timesStray).toEqual([expect.objectContaining({ id: 'breaks', values: 1 })]);
  });

  it('a break on a word end is that word’s, a sentence-final one its last word’s', () => {
    const breaks = [
      'breaks',
      [
        [0.8, '1'],
        [1.3, '1'],
        [2.0, '4'],
        [2.8, '1'],
        [3.4, '1'],
        [4.0, '4'],
      ],
      'points',
    ];
    let t = set(set(tableOf([U, W, breaks]), 'utterance', B.SENTENCES), 'words', B.WORDS);
    t = set(t, 'breaks', B.ON_WORD);
    const { s, doc } = build(t);
    expect(wordValues(doc, 'breaks')).toEqual([
      ['la', '1'],
      ['casa', '1'],
      ['grande', '4'],
      ['el', '1'],
      ['perro', '1'],
      ['negro', '4'],
    ]);
    expect(s.timesStray ?? []).toEqual([]);
    expect(doc.warnings).toEqual(expect.not.arrayContaining([expect.stringMatching(/breaks/)]));
  });
});

describe('a tier two speakers’ sentences could hold (RP19 H4)', () => {
  const tiers = [
    [
      'utterance@Ana',
      [
        [1.0, 3.0, 'pues mira'],
        [4.5, 5.5, 'vale'],
      ],
    ],
    ['utterance@Ben', [[2.0, 4.0, 'ya lo sé']]],
    [
      'laugh',
      [
        [2.2, 2.6, 'risa'],
        [4.8, 5.0, 'risa2'],
      ],
    ],
  ];

  it('is not chosen until a holder is picked, the laugh in the overlap hangs there, the other in the one turn holding it', () => {
    let t = set(tableOf(tiers), 'utterance', B.SENTENCES);
    t = set(t, 'laugh', B.ON_SENTENCE);
    const laugh = row(t, 'laugh');
    expect(laugh.holders.map((h) => h.label)).toEqual(['utterance, Ana', 'utterance, Ben']);
    expect(laugh.holder).toBeNull();
    expect(unchosenOf(t).flatMap((g) => g.rows)).toContain(laugh.key);
    t = set(t, 'laugh', B.ON_SENTENCE, { holder: laugh.holders[1].key });
    const { s, doc } = build(t);
    const field = (x) => Object.values(x.fields ?? {})[0] ?? null;
    expect(doc.sentences.map((x) => [text(doc, x), field(x)])).toEqual([
      ['pues mira', null],
      ['ya lo sé', 'risa'],
      ['vale', 'risa2'],
    ]);
    // risa2 lies only in Ana's vale: it goes there, whoever was picked for
    // the laugh in the overlap (rule B), and nothing is dropped.
    expect(s.timesStray ?? []).toEqual([]);
  });
});

// The owner's rules A to C and H of round 7: an annotation belongs to the
// holder its midpoint lies in unless it holds the midpoints of two or more
// of them, over every Sentences tier together, whatever speakers the tiers
// name. RP23's grids (synthetic).
describe('rule A: an annotation over several holders belongs to none', () => {
  const S3 = [
    'utterance',
    [
      [0, 2, 'a'],
      [2, 4, 'b'],
      [4, 6, 'c'],
    ],
  ];
  it('both mirrors of a note over one sentence and a half go to the whole sentence (REV R6-L1)', () => {
    const notes = [
      'note',
      [
        [0, 3, 'first'],
        [3, 6, 'last'],
      ],
    ];
    let t = set(tableOf([S3, notes]), 'utterance', B.SENTENCES);
    t = set(t, 'note', B.ON_SENTENCE);
    const { s, doc } = build(t);
    expect(doc.sentences.map((x) => x.fields?.note ?? null)).toEqual(['first', null, 'last']);
    expect(s.timesStray ?? []).toEqual([]);
  });

  it('a value over the whole recording is On the document, never on the sentence at its midpoint (RP23 H2, M1)', () => {
    const dt = [
      'dt_rec',
      [
        [0, 5.5, '23/11/00'],
        [5.5, 6, '<p:>'],
      ],
    ];
    let t = set(tableOf([S3, dt]), 'utterance', B.SENTENCES);
    expect(row(t, 'dt_rec').choices).toContain(B.ON_DOCUMENT);
    // On every sentence puts the trailing mark on the last sentence, and
    // the date on none of them.
    const each = build(set(t, 'dt_rec', B.ON_SENTENCE)).doc;
    expect(each.sentences.map((x) => x.fields?.dt_rec ?? null)).toEqual([null, null, '<p:>']);
    t = set(t, 'dt_rec', B.ON_DOCUMENT);
    const { doc } = build(t);
    expect(doc.metadata.dt_rec).toBe('23/11/00');
    expect(doc.sentences.every((x) => !x.fields?.dt_rec)).toBe(true);
    // The trailing pause mark is counted, not imported.
    expect(
      doc.warnings.some(
        (w) => w.values?.change?.names?.includes('dt_rec') && w.values.change.n === 1,
      ),
    ).toBe(true);
  });
});

describe('rules B and H: a tier of no speaker over two speakers’ turns (RP23 H1)', () => {
  const tiers = [
    [
      'utterance@Ana',
      [
        [0.5, 2, 'hola que tal'],
        [4.5, 5.5, 'bien'],
      ],
    ],
    [
      'words@Ana',
      [
        [0.5, 1, 'hola'],
        [1, 1.5, 'que'],
        [1.5, 2, 'tal'],
        [4.5, 5.5, 'bien'],
      ],
    ],
    ['utterance@Ben', [[2.5, 4, 'como estas']]],
    [
      'words@Ben',
      [
        [2.5, 3.2, 'como'],
        [3.2, 4, 'estas'],
      ],
    ],
    [
      'trans@en',
      [
        [0.5, 2, 'hello'],
        [2.5, 4, 'how are you'],
        [4.5, 5.5, 'fine'],
      ],
    ],
    [
      'gloss@en',
      [
        [0.5, 1, 'hi'],
        [1, 1.5, 'what'],
        [1.5, 2, 'such'],
        [2.5, 3.2, 'how'],
        [3.2, 4, 'are'],
        [4.5, 5.5, 'well'],
      ],
    ],
  ];
  it('imports every value of both speakers with no holder asked, the speaker "en" kept or not', () => {
    let t = set(tableOf(tiers), 'utterance', B.SENTENCES);
    t = set(t, 'words', B.WORDS);
    t = set(t, 'trans', B.ON_SENTENCE);
    t = set(t, 'gloss', B.ON_WORD);
    expect(row(t, 'trans').holders).toBeUndefined();
    expect(row(t, 'gloss').holders).toBeUndefined();
    const { s, doc } = build(t);
    expect(doc.sentences.map((x) => x.fields?.trans)).toEqual(['hello', 'how are you', 'fine']);
    expect(doc.words.map((w) => w.fields?.gloss)).toEqual([
      'hi',
      'what',
      'such',
      'how',
      'are',
      'well',
    ]);
    expect(s.timesStray ?? []).toEqual([]);
  });
});
