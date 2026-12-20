// The owner's rulings of 2026-12-19 after role-play round 5, from the
// hunters' own grids (RP19, synthetic): an annotation lies in the sentence
// or word that holds its midpoint, a point in the interval that holds it,
// on a boundary the one that ends there. A choice by times is offered where
// one annotation has a holder, the rest are not imported and counted. A tier
// two tiers could hold waits until one is picked.
import { describe, expect, it } from 'vitest';
import { readTextGrid } from './readTextGrid.js';
import { readEaf } from './readEaf.js';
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

  // Rule M (2026-12-20): no holder to pick. A value of no speaker goes to
  // the shortest sentence holding its midpoint, the earliest on a tie.
  it('is chosen at once, the laugh in the overlap in the earlier of two sentences of one length, the other in the one turn holding it (rule M)', () => {
    let t = set(tableOf(tiers), 'utterance', B.SENTENCES);
    t = set(t, 'laugh', B.ON_SENTENCE);
    const laugh = row(t, 'laugh');
    expect(laugh.holders).toBeUndefined();
    expect(unchosenOf(t).flatMap((g) => g.rows)).not.toContain(laugh.key);
    const { s, doc } = build(t);
    const field = (x) => Object.values(x.fields ?? {})[0] ?? null;
    expect(doc.sentences.map((x) => [text(doc, x), field(x)])).toEqual([
      ['pues mira', 'risa'],
      ['ya lo sé', null],
      ['vale', 'risa2'],
    ]);
    expect(s.timesStray ?? []).toEqual([]);
  });

  it('puts the laugh in the overlap in the shorter of the two sentences holding it (rule M)', () => {
    const shorter = tiers.map((x) =>
      x[0] === 'utterance@Ben' ? ['utterance@Ben', [[2.0, 3.5, 'ya lo sé']]] : x,
    );
    let t = set(tableOf(shorter), 'utterance', B.SENTENCES);
    t = set(t, 'laugh', B.ON_SENTENCE);
    const { doc } = build(t);
    const field = (x) => Object.values(x.fields ?? {})[0] ?? null;
    expect(doc.sentences.map((x) => [text(doc, x), field(x)])).toEqual([
      ['pues mira', null],
      ['ya lo sé', 'risa'],
      ['vale', 'risa2'],
    ]);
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
    // Its one value, not its pause mark, lies over several sentences: no
    // On every sentence, where only the mark would land (RP21 H6).
    expect(row(t, 'dt_rec').choices).not.toContain(B.ON_SENTENCE);
    t = set(t, 'dt_rec', B.ON_DOCUMENT);
    const { doc } = build(t);
    // Every value of the tier, the mark too, in time order, one a line
    // (rule O): none is lost.
    expect(doc.metadata.dt_rec).toBe('23/11/00\n<p:>');
    expect(doc.sentences.every((x) => !x.fields?.dt_rec)).toBe(true);
    // Said as a note, nothing counted as left out.
    expect(
      doc.warnings
        .filter((w) => w.values?.change?.names?.includes('dt_rec'))
        .map((w) => [w.values.change.kind, w.values.change.n]),
    ).toEqual([['documentJoined', 2]]);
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

// The reviewer's b2.eaf (REV R7-M1), synthetic: speakers from ELAN's
// PARTICIPANT attribute. tx-A (Ana) has turns at 0.5 to 2 s and 4.5 to
// 5.5 s, tx-B (Ben) one at 2.5 to 4 s, and trans (Ana) one value on each.
const participantEaf = (extra = '') => {
  const slots = [500, 2000, 2500, 4000, 4500, 5500, 3000, 3500, 1000, 3800];
  const al = (id, a, b, v) =>
    `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="ts${a}" TIME_SLOT_REF2="ts${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="" DATE="2020-01-01T00:00:00Z" FORMAT="3.0" VERSION="3.0"><HEADER MEDIA_FILE="" TIME_UNITS="milliseconds"/><TIME_ORDER>${slots.map((v, i) => `<TIME_SLOT TIME_SLOT_ID="ts${i}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
<TIER TIER_ID="tx-A" LINGUISTIC_TYPE_REF="top" PARTICIPANT="Ana">${al('a7', 0, 1, 'hola Ben')}${al('a8', 4, 5, 'bien')}${extra}</TIER>
<TIER TIER_ID="tx-B" LINGUISTIC_TYPE_REF="top" PARTICIPANT="Ben">${al('a9', 2, 3, 'como estas Ana')}</TIER>
<TIER TIER_ID="trans" LINGUISTIC_TYPE_REF="top" PARTICIPANT="Ana">${al('a10', 0, 1, 'hello Ben')}${al('a11', 2, 3, 'how are you Ana')}${al('a12', 4, 5, 'fine')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/></ANNOTATION_DOCUMENT>`;
};
const eafTable = (xml) =>
  addFiles(startTable({ schema: { skipEmptyTiers: true } }), [readEaf(xml, 'b2.eaf')]);

describe('rules B and H for a tier whose speaker is ELAN’s PARTICIPANT (REV R7-M1)', () => {
  it('a value of Ana’s tier inside Ben’s sentence is on Ben’s sentence, and nothing is counted', () => {
    let t = set(eafTable(participantEaf()), 'tx-A', B.SENTENCES);
    t = set(t, 'tx-B', B.SENTENCES);
    t = set(t, 'trans', B.ON_SENTENCE);
    expect(row(t, 'trans').holders).toBeUndefined();
    const { doc } = build(t);
    expect(doc.sentences.map((x) => [text(doc, x), x.fields?.trans])).toEqual([
      ['hola Ben', 'hello Ben'],
      ['como estas Ana', 'how are you Ana'],
      ['bien', 'fine'],
    ]);
    expect(doc.warnings.filter((w) => w.values?.change?.names?.includes('trans'))).toEqual([]);
  });

  it('where Ana’s and Ben’s sentences overlap, Ana’s own sentence takes her value', () => {
    // Ana also speaks from 3 to 3.5 s, inside Ben's turn, on the same
    // times as her value there.
    const xml = participantEaf(
      '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a20" TIME_SLOT_REF1="ts6" TIME_SLOT_REF2="ts7"><ANNOTATION_VALUE>si</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>',
    ).replace(
      `ANNOTATION_ID="a11" TIME_SLOT_REF1="ts2" TIME_SLOT_REF2="ts3"`,
      `ANNOTATION_ID="a11" TIME_SLOT_REF1="ts6" TIME_SLOT_REF2="ts7"`,
    );
    let t = set(eafTable(xml), 'tx-A', B.SENTENCES);
    t = set(t, 'tx-B', B.SENTENCES);
    t = set(t, 'trans', B.ON_SENTENCE);
    const { doc } = build(t);
    const on = Object.fromEntries(doc.sentences.map((x) => [text(doc, x), x.fields?.trans]));
    expect(on.si).toBe('how are you Ana');
    expect(on['como estas Ana']).toBeUndefined();
  });
});

// RP32 H1, the SSLC shape: each signer's translation and signs as top tiers
// of their own, speakers by PARTICIPANT. S1's sign a2 lies in S2's sentence,
// outside S1's own, between two of S2's signs.
// `glWho` is gl-S1's PARTICIPANT, none with ''.
const signersEaf = (glWho = 'S1') => {
  const tiers = {
    'tr-S1': ['S1', [[10000, 12000, 'annan']]],
    'tr-S2': ['S2', [[0, 6000, 'och']]],
    'gl-S1': [
      glWho,
      [
        [1500, 2500, 'a2'],
        [10500, 11500, 'b1'],
      ],
    ],
    'gl-S2': [
      'S2',
      [
        [0, 1000, 'x1'],
        [3000, 4000, 'x3'],
      ],
    ],
  };
  const slots = [];
  const slot = (ms) => {
    slots.push(ms);
    return `ts${slots.length - 1}`;
  };
  let n = 0;
  const body = Object.entries(tiers)
    .map(
      ([id, [who, anns]]) =>
        `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="top"${who ? ` PARTICIPANT="${who}"` : ''}>${anns
          .map(
            ([b, e, v]) =>
              `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${(n += 1)}" TIME_SLOT_REF1="${slot(b)}" TIME_SLOT_REF2="${slot(e)}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
          )
          .join('')}</TIER>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="" DATE="2020-01-01T00:00:00Z" FORMAT="3.0" VERSION="3.0"><HEADER MEDIA_FILE="" TIME_UNITS="milliseconds"/><TIME_ORDER>${slots.map((v, i) => `<TIME_SLOT TIME_SLOT_ID="ts${i}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
${body}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/></ANNOTATION_DOCUMENT>`;
};

describe('the words of a sentence from two signers’ tiers (RP32 H1)', () => {
  it('leave out a signer’s sign inside the other signer’s turn, counted (rule P)', () => {
    let t = eafTable(signersEaf());
    for (const l of ['tr-S1', 'tr-S2']) t = set(t, l, B.SENTENCES);
    for (const l of ['gl-S1', 'gl-S2']) t = set(t, l, B.WORDS);
    const { doc } = build(t);
    const och = doc.sentences.findIndex((x) => x.annotation === 'a2');
    expect(text(doc, doc.sentences[och])).toBe('x1 x3');
    const notHeld = doc.warnings.filter((w) => w.values?.change?.kind === 'notHeld');
    expect(notHeld.map((w) => [w.values.change.names, w.values.change.n])).toEqual([
      [['gl-S1'], 1],
    ]);
  });

  it('are in the order of their times, whichever tier, and so is the text made from them', () => {
    // gl-S1 names no speaker here, so its sign goes to the sentence holding it.
    let t = eafTable(signersEaf(''));
    for (const l of ['tr-S1', 'tr-S2']) t = set(t, l, B.SENTENCES);
    for (const l of ['gl-S1', 'gl-S2']) t = set(t, l, B.WORDS);
    const { doc } = build(t);
    const words = (i) =>
      doc.words
        .filter((w) => w.sentenceIndex === i)
        .map((w) => [...doc.body].slice(w.begin, w.end).join(''));
    const och = doc.sentences.findIndex((x) => x.annotation === 'a2');
    expect(words(och)).toEqual(['x1', 'a2', 'x3']);
    expect(text(doc, doc.sentences[och])).toBe('x1 a2 x3');
  });
});
