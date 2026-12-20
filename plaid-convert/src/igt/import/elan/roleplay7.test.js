// Role-play round 7 (RP25 to RP28), in the hunters' click order on their
// file shapes (synthetic, as RP27 wrote them), against the owner's rulings
// of 2026-12-20: rule M (no holder to pick: a value goes to its own
// speaker's sentence holding its midpoint, else the shortest one, the
// earliest on a tie), rule N (rule A over every Sentences tier together),
// rule O (On the document keeps every value, one a line) and rule E on
// timed tiers (two tiers on the very same intervals swap, never doubling
// the sentences), and the field name a swap gives.
import { describe, expect, it } from 'vitest';
import { readTextGrid } from './readTextGrid.js';
import { readEaf } from './readEaf.js';
import { matchMediaFiles } from './buildDocuments.js';
import { sessionBuild, sessionProblems, TEXT_FROM } from './session.js';
import { buildChanges } from './changes.js';
import { formatMessage } from '../../../messages.js';
import {
  addFiles,
  BECOMES as B,
  groupsOf,
  keepToRow,
  pickPatterns,
  rowsOf,
  setRow,
  rowProblemsOf,
  setRoles,
  setTextFrom,
  setSpeakerFromName,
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

const start = (files) => addFiles(startTable({ schema: { skipEmptyTiers: true } }), files);
const tableOf = (tiers, name = 'g.TextGrid', end = 6) =>
  start([readTextGrid(grid(tiers, end), name)]);
const row = (t, label) => rowsOf(t).find((r) => r.label === label);
const set = (t, label, becomes, extra = {}) => setRow(t, row(t, label).key, { becomes, ...extra });
const buildAll = (t) => {
  const s = tableSession(t);
  expect(sessionProblems(s)).toEqual([]);
  return sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
};
const build = (t) => buildAll(t)[0];
const text = (doc, x) => [...doc.body].slice(x.begin, x.end).join('').trim();

// RP27's S9 grids: ref on the very intervals of utterance.
const S9 = [
  [
    'ref',
    [
      [0.5, 2.0, 's1'],
      [2.5, 4.0, 's2'],
    ],
  ],
  [
    'utterance',
    [
      [0.5, 2.0, 'uno dos'],
      [2.5, 4.0, 'tres'],
    ],
  ],
];
const S9B = [
  [
    'ref',
    [
      [0.0, 0.5, '<p:>'],
      [0.5, 2.0, 's1'],
      [2.0, 2.5, '<p:>'],
      [2.5, 4.0, 's2'],
    ],
  ],
  [
    'utterance',
    [
      [0.0, 0.5, '<p:>'],
      [0.5, 2.0, 'uno dos'],
      [2.0, 2.5, '<p:>'],
      [2.5, 4.0, 'tres'],
    ],
  ],
];
const S9C = [
  ['ref@Ana', [[0.5, 2.0, 's1']]],
  ['utterance@Ana', [[0.5, 2.0, 'uno dos']]],
  ['ref@Ben', [[2.5, 4.0, 's2']]],
  ['utterance@Ben', [[2.5, 4.0, 'tres']]],
];

describe('RP27 H3: a tier on the very intervals of the Sentences tier swaps with it (rule E on timed tiers)', () => {
  for (const [name, tiers, n] of [
    ['S9-swap', S9, 2],
    ['S9b-swap-pause', S9B, 4],
    ['S9c-swap-two', S9C, 2],
  ]) {
    for (const [first, second] of [
      ['ref', 'utterance'],
      ['utterance', 'ref'],
    ]) {
      it(`${name}: ${first} Sentences, then ${second} Sentences`, () => {
        let t = set(tableOf(tiers, `${name}.TextGrid`), first, B.SENTENCES);
        t = set(t, second, B.SENTENCES);
        // The earlier one is now on every sentence, its own name its field,
        // and the row set to Sentences says so.
        expect(row(t, first)).toMatchObject({ becomes: B.ON_SENTENCE, name: first });
        expect(row(t, first).choices).toContain(B.SENTENCES);
        expect(row(t, second)).toMatchObject({ becomes: B.SENTENCES, swapped: first });
        expect(unchosenOf(t)).toEqual([]);
        const doc = build(t);
        // Never the sentences twice.
        expect(doc.sentences).toHaveLength(n);
        const texts = doc.sentences.map((x) => text(doc, x));
        const values = doc.sentences.map((x) => x.fields?.[first]);
        expect(texts).toEqual(
          (second === 'ref' ? ['s1', 's2'] : ['uno dos', 'tres']).flatMap((v) =>
            n === 4 ? ['<p:>', v] : [v],
          ),
        );
        expect(values).toEqual(
          (first === 'ref' ? ['s1', 's2'] : ['uno dos', 'tres']).flatMap((v) =>
            n === 4 ? ['<p:>', v] : [v],
          ),
        );
      });
    }
  }

  it('swaps in a batch where a file has one tier and not the other, which is then said, and never with a tier of blanks', () => {
    // b.TextGrid has ref alone: the swap leaves it with no sentences, and
    // Import is blocked saying so, as an .eaf's batch is (R9-H3). Never
    // the sentences twice in a.TextGrid.
    let t = start([
      readTextGrid(grid(S9), 'a.TextGrid'),
      readTextGrid(grid([S9[0]]), 'b.TextGrid'),
    ]);
    t = set(t, 'ref', B.SENTENCES);
    t = set(t, 'utterance', B.SENTENCES);
    expect(row(t, 'ref').becomes).toBe(B.ON_SENTENCE);
    expect(sessionProblems(tableSession(t)).map((p) => formatMessage(p))).toEqual([
      '1 of 2 files has no tier set to Sentences: b.TextGrid.',
      '"ref" is a sentence field, so it must sit under the sentences. In 1 of 2 files: b.TextGrid.',
    ]);
    // Said under b's pattern alone, never under a's, where ref is right
    // (RP31 M3, RP29 M5).
    const bPattern = groupsOf(t).findIndex((g) => g.files.includes('b.TextGrid')) + 1;
    expect(rowProblemsOf(t, sessionProblems(tableSession(t))).map((x) => x.index)).toEqual([
      bPattern,
    ]);
    // A tier of blanks on the very times swaps with nothing.
    let u = start([
      readEaf(
        eafOf('A1').replace(
          '<LINGUISTIC_TYPE ',
          '<TIER TIER_ID="code" LINGUISTIC_TYPE_REF="top"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="c0" TIME_SLOT_REF1="t0" TIME_SLOT_REF2="t1"><ANNOTATION_VALUE> </ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="c1" TIME_SLOT_REF1="t2" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE> </ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE ',
        ),
        'blank.eaf',
      ),
    ]);
    const ref = rowsOf(u).find((r) => r.label.startsWith('ref'));
    u = setRow(u, ref.key, { becomes: B.SENTENCES });
    u = set(u, 'code', B.SENTENCES);
    expect(rowsOf(u).find((r) => r.key === ref.key).becomes).toBe(B.SENTENCES);
  });

  it('S9: choosing Sentences for the first again swaps back', () => {
    let t = set(tableOf(S9), 'ref', B.SENTENCES);
    t = set(t, 'utterance', B.SENTENCES);
    t = set(t, 'ref', B.SENTENCES);
    expect(row(t, 'utterance')).toMatchObject({ becomes: B.ON_SENTENCE, name: 'utterance' });
    expect(row(t, 'ref').swapped).toBe('utterance');
    expect(build(t).sentences).toHaveLength(2);
  });

  // RP26 H3: the svan grids, tx one-to-one with ref per speaker.
  it('two speakers: each speaker’s tier swaps with its own, nothing to pick', () => {
    const svan = [
      [
        'ref@NG',
        [
          [0, 1, '<p:>'],
          [1, 3, '0001'],
        ],
      ],
      [
        'tx@NG',
        [
          [0, 1, '<p:>'],
          [1, 3, 'ala'],
        ],
      ],
      ['ref@MS', [[3, 6, '0002']]],
      ['tx@MS', [[3, 6, 'bala']]],
      ['ft@NG', [[1, 3, 'one']]],
    ];
    let t = set(tableOf(svan), 'ref', B.SENTENCES);
    t = set(t, 'ft', B.ON_SENTENCE, { name: 'English' });
    t = set(t, 'tx', B.SENTENCES);
    expect(row(t, 'ref')).toMatchObject({ becomes: B.ON_SENTENCE, name: 'ref' });
    expect(rowsOf(t).some((r) => r.holders)).toBe(false);
    const doc = build(t);
    expect(doc.sentences.map((x) => [text(doc, x), x.fields?.ref, x.fields?.English])).toEqual([
      ['<p:>', '<p:>', undefined],
      ['ala', '0001', 'one'],
      ['bala', '0002', undefined],
    ]);
  });

  // RP27 M1: S7-phon, trans (not one-to-one with utterance: the pause) set
  // to Sentences beside it. No holder: the words stay in the sentences
  // they lie in, and pos and tones need nothing.
  it('S7-phon: a second Sentences tier not on the same intervals leaves the words and their fields as they were', () => {
    const S7 = [
      [
        'utterance',
        [
          [0.5, 2.5, 'la casa grande'],
          [2.5, 3.5, '<p:>'],
          [3.5, 5.5, 'el perro negro'],
        ],
      ],
      [
        'words',
        [
          [0.5, 0.9, 'la'],
          [0.9, 1.5, 'casa'],
          [1.7, 2.5, 'grande'],
          [3.5, 3.9, 'el'],
          [3.9, 4.6, 'perro'],
          [4.6, 5.5, 'negro'],
        ],
      ],
      [
        'pos',
        [
          [0.5, 0.9, 'DET'],
          [0.9, 1.5, 'N'],
          [1.7, 2.5, 'ADJ'],
          [3.5, 3.9, 'DET'],
          [3.9, 4.6, 'N'],
          [4.6, 5.5, 'ADJ'],
        ],
      ],
      [
        'tones',
        [
          [1.0, 'H*'],
          [2.4, 'L-L%'],
          [4.0, 'L+H*'],
          [5.4, 'H-H%'],
        ],
        'points',
      ],
      [
        'trans',
        [
          [0.5, 2.5, 'the big house'],
          [3.5, 5.5, 'the black dog'],
        ],
      ],
    ];
    let t = set(tableOf(S7, 'S7-phon.TextGrid'), 'utterance', B.SENTENCES);
    t = set(t, 'words', B.WORDS);
    t = set(t, 'pos', B.ON_WORD);
    t = set(t, 'tones', B.ON_WORD);
    t = set(t, 'trans', B.SENTENCES);
    expect(row(t, 'utterance').becomes).toBe(B.SENTENCES);
    expect(sessionProblems(tableSession(t))).toEqual([]);
    expect(unchosenOf(t)).toEqual([]);
    const doc = build(t);
    const own = doc.sentences.filter((x) => text(doc, x).startsWith('la '))[0];
    expect(
      doc.words.filter((w) => w.begin >= own.begin && w.end <= own.end).map((w) => w.fields?.pos),
    ).toEqual(['DET', 'N', 'ADJ']);
  });
});

describe('RP27 H1: a title over two speakers’ sentences is in none of them (rule N)', () => {
  const S1 = [
    ['title', [[0.0, 6.0, 'Conversación de prueba']]],
    [
      'utterance@Ana',
      [
        [0.5, 2.0, 'hola Ben'],
        [4.5, 5.5, 'adiós'],
      ],
    ],
    ['utterance@Ben', [[2.5, 4.0, 'qué tal Ana']]],
  ];
  it('offers only Sentences, On the document and Leave out, and On the document keeps it', () => {
    let t = set(tableOf(S1, 'S1-at.TextGrid'), 'utterance', B.SENTENCES);
    expect(row(t, 'title').choices).toEqual([B.SENTENCES, B.ON_DOCUMENT, B.OUT]);
    t = set(t, 'title', B.ON_DOCUMENT);
    expect(row(t, 'title').name).toBe('title');
    const doc = build(t);
    expect(doc.metadata.title).toBe('Conversación de prueba');
    expect(doc.sentences.every((x) => !x.fields?.title)).toBe(true);
  });

  it('a value over one sentence of each speaker is in neither, however each speaker’s own sentences count it', () => {
    const tiers = [
      ['utterance@Ana', [[0.5, 2.0, 'hola Ben']]],
      ['utterance@Ben', [[2.5, 4.0, 'qué tal Ana']]],
      [
        'note',
        [
          [0.6, 0.9, 'first'],
          [1.0, 3.5, 'both'],
        ],
      ],
    ];
    let t = set(tableOf(tiers), 'utterance', B.SENTENCES);
    expect(row(t, 'note').choices).toContain(B.ON_SENTENCE);
    t = set(t, 'note', B.ON_SENTENCE);
    const { sentences } = build(t);
    expect(sentences.map((x) => x.fields?.note ?? null)).toEqual(['first', null]);
  });
});

describe('rule A counts a speaker’s own sentences where it has them (DoReCo pause fills)', () => {
  it('a word of Ana’s over a short pause of Ben’s stays in Ana’s sentence', () => {
    // Each speaker's ref fills the timeline with pauses, as DoReCo does:
    // Ana's word "dos" holds the midpoint of Ben's short "<p:>" and of
    // nothing else of Ana's.
    let t = tableOf([
      [
        'ref@Ana',
        [
          [0.0, 2.0, 'uno dos'],
          [2.0, 4.0, '<p:>'],
        ],
      ],
      [
        'ref@Ben',
        [
          [0.0, 1.2, '<p:>'],
          [1.2, 1.4, '<p:>'],
          [1.4, 2.5, 'sí'],
          [2.5, 4.0, '<p:>'],
        ],
      ],
      [
        'wd@Ana',
        [
          [0.0, 1.0, 'uno'],
          [1.0, 2.0, 'dos'],
        ],
      ],
      ['wd@Ben', [[1.4, 2.5, 'sí']]],
    ]);
    t = set(t, 'ref', B.SENTENCES);
    t = set(t, 'wd', B.WORDS);
    const doc = build(t);
    const words = doc.words.map((w) => [...doc.body].slice(w.begin, w.end).join(''));
    expect(words).toEqual(expect.arrayContaining(['uno', 'dos', 'sí']));
    expect(doc.warnings.filter((w) => w.values?.change?.kind === 'notHeld')).toEqual([]);
  });
});

describe('RP26 H1: svan comments go to their own speaker’s short sentence, never another speaker’s long pause (rule M)', () => {
  // The interviewer MS-LB asks one question, then a pause over the rest of
  // the file. LO-LS speaks. The comments are on "com@LO-LS-", a hyphen
  // more: no speaker of theirs has a sentence, so the shortest sentence
  // holding each takes it.
  const svv = [
    [
      'ref@MS-LB',
      [
        [0, 2, 'q'],
        [2, 60, '<p:>'],
      ],
    ],
    [
      'ref@LO-LS',
      [
        [3, 5, 'a'],
        [6, 9, 'b'],
      ],
    ],
    [
      'com@LO-LS-',
      [
        [3.5, 4.0, 'laughs'],
        [7, 8, '****'],
      ],
    ],
  ];
  it('each comment on the LO-LS sentence it lies in, nothing to pick', () => {
    let t = set(tableOf(svv, 'svv30_10.TextGrid', 60), 'ref', B.SENTENCES);
    t = set(t, 'com', B.ON_SENTENCE, { name: 'Comment' });
    expect(rowsOf(t).some((r) => r.holders)).toBe(false);
    expect(unchosenOf(t)).toEqual([]);
    const doc = build(t);
    expect(doc.sentences.map((x) => [text(doc, x), x.fields?.Comment ?? null])).toEqual([
      ['q', null],
      ['<p:>', null],
      ['a', 'laughs'],
      ['b', '****'],
    ]);
  });
});

describe('RP25 M4 and RP28 M1: no holder menu anywhere', () => {
  // RP25's synthetic file: tx@A 0 to 2 s and 4 to 6 s, tx@B 1.5 to 3 s,
  // and note (no speaker) 1.6 to 1.9 s, in the overlap.
  const tiers = [
    [
      'tx@A',
      [
        [0, 2, 'uno'],
        [4, 6, 'dos'],
      ],
    ],
    ['tx@B', [[1.5, 3.0, 'tres']]],
    ['note', [[1.6, 1.9, 'cough']]],
  ];
  it('note goes to the shorter sentence, and unticking A then ticking it again changes nothing', () => {
    let t = set(tableOf(tiers), 'tx', B.SENTENCES);
    t = set(t, 'note', B.ON_SENTENCE);
    expect(unchosenOf(t)).toEqual([]);
    const at = (x) => build(x).sentences.map((s) => [s.fields?.note ?? null, s.fields?.tx ?? null]);
    const before = build(t);
    expect(before.sentences.map((x) => [text(before, x), x.fields?.note ?? null])).toEqual([
      ['uno', null],
      ['tres', 'cough'],
      ['dos', null],
    ]);
    t = setSpeakerFromName(t, 'A', false);
    t = setSpeakerFromName(t, 'A', true);
    expect(unchosenOf(t)).toEqual([]);
    expect(at(t)).toEqual(at(set(set(tableOf(tiers), 'tx', B.SENTENCES), 'note', B.ON_SENTENCE)));
  });
});

describe('rule O: On the document keeps every value of the tier, one a line (RP25 H1, RP27 H2)', () => {
  // DoReCo sumi's title tier: a pause mark, the title, a pause mark.
  it('sumi: the title and its marks, in time order', () => {
    const tiers = [
      [
        'tx',
        [
          [0.5, 2.0, 'uno'],
          [2.5, 4.0, 'dos'],
        ],
      ],
      [
        'title',
        [
          [0, 0.5, '<p:>'],
          [0.5, 5.5, 'ABT3-MA1_pearstory01'],
          [5.5, 6, '<p:>'],
        ],
      ],
    ];
    let t = set(tableOf(tiers), 'tx', B.SENTENCES);
    t = set(t, 'title', B.ON_DOCUMENT, { name: 'Title' });
    const doc = build(t);
    expect(doc.metadata.Title).toBe('<p:>\nABT3-MA1_pearstory01\n<p:>');
    expect(
      doc.warnings
        .filter((w) => w.values?.change?.names?.includes('title'))
        .map((w) => [w.values.change.kind, w.values.change.n]),
    ).toEqual([['documentJoined', 3]]);
  });

  // Kamas: a free translation with one value per sentence and one over two.
  it('Kamas: every translation, none lost', () => {
    const tiers = [
      [
        'tx',
        [
          [0.5, 1.0, 'a'],
          [1.0, 1.5, 'b'],
          [2.0, 2.5, 'c'],
          [3.0, 3.5, 'd'],
        ],
      ],
      [
        'ft',
        [
          [0.5, 1.5, 'over two'],
          [2.0, 2.5, 'third'],
          [3.0, 3.5, 'fourth'],
          [4.0, 4.5, '****'],
        ],
      ],
    ];
    let t = set(tableOf(tiers), 'tx', B.SENTENCES);
    expect(row(t, 'ft').choices).toContain(B.ON_DOCUMENT);
    t = set(t, 'ft', B.ON_DOCUMENT);
    const doc = build(t);
    expect(doc.metadata.ft.split('\n')).toEqual(['over two', 'third', 'fourth', '****']);
    expect(
      doc.warnings.filter(
        (w) => w.values?.change?.names?.includes('ft') && w.values.change.kind !== 'documentJoined',
      ),
    ).toEqual([]);
  });
});

// RP26 H2: in a batch of .eaf files of several speakers beside a TextGrid,
// the rows are named by their tiers' list ("tx@A1, tx@B2, tx@C3, …"). A
// swap names the field the row had, else the tier's own name, never the
// list.
const eafOf = (sp) => {
  const slots = [0, 1000, 2000, 3000].map(
    (v, i) => `<TIME_SLOT TIME_SLOT_ID="t${i}" TIME_VALUE="${v}"/>`,
  );
  const al = (id, a, b, v) =>
    `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t${a}" TIME_SLOT_REF2="t${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  const rf = (id, of, v) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="" DATE="2020-01-01T00:00:00Z" FORMAT="3.0" VERSION="3.0"><HEADER MEDIA_FILE="" TIME_UNITS="milliseconds"/><TIME_ORDER>${slots.join('')}</TIME_ORDER>
<TIER TIER_ID="ref@${sp}" LINGUISTIC_TYPE_REF="top" PARTICIPANT="${sp}">${al('r0', 0, 1, '0001')}${al('r1', 2, 3, '0002')}</TIER>
<TIER TIER_ID="tx@${sp}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="ref@${sp}" PARTICIPANT="${sp}">${rf('x0', 'r0', 'uno dos')}${rf('x1', 'r1', 'tres')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/></ANNOTATION_DOCUMENT>`;
};

describe('RP26 H2: the field name a swap gives', () => {
  const batch = () =>
    start([
      ...['A1', 'B2', 'C3', 'D4'].map((sp) => readEaf(eafOf(sp), `m${sp}.eaf`)),
      readTextGrid(
        grid(
          [
            ['ref@Z', [[0, 1, '0001']]],
            ['tx@Z', [[0, 1, 'cuatro']]],
          ],
          4,
        ),
        'mg.TextGrid',
      ),
    ]);
  const listed = (t, base) => rowsOf(t).find((r) => r.label.startsWith(`${base}@A1, `));

  it('gives back the name it had, else the tier’s own name, never the list of tier names', () => {
    let t = batch();
    const ref = listed(t, 'ref');
    const tx = listed(t, 'tx');
    expect(ref.label).toMatch(/, …$/);
    t = setRow(t, ref.key, { becomes: B.SENTENCES });
    t = setRow(t, tx.key, { becomes: B.ON_SENTENCE, name: 'Transcription' });
    // tx Sentences: ref, which had no field name, takes its tiers' own.
    t = setRow(t, tx.key, { becomes: B.SENTENCES });
    expect(rowsOf(t).find((r) => r.key === ref.key).name).toBe('ref');
    // ref Sentences again: tx takes back "Transcription".
    t = setRow(t, ref.key, { becomes: B.SENTENCES });
    expect(rowsOf(t).find((r) => r.key === tx.key).name).toBe('Transcription');
    // Back and forth once more, then import: no field is named after a row's list.
    t = setRow(t, tx.key, { becomes: B.SENTENCES });
    t = setRow(t, ref.key, { becomes: B.SENTENCES });
    t = setRow(t, rowsOf(t).find((r) => r.label === 'ref@Z').key, { becomes: B.SENTENCES });
    const names = buildAll(t).flatMap((d) => [
      ...Object.keys(d.metadata ?? {}),
      ...d.sentences.flatMap((x) => Object.keys(x.fields ?? {})),
      ...d.words.flatMap((w) => Object.keys(w.fields ?? {})),
    ]);
    expect(names).toContain('Transcription');
    expect(names.filter((n) => n.includes(', ') && n.includes('…'))).toEqual([]);
  });
});

describe('role-play round 7 MEDIUMs', () => {
  it('RP25 M2: a pause mark beside a translation in one sentence is not joined in, and is counted', () => {
    let t = tableOf([
      ['utterance', [[0.5, 2.0, 'uno dos']]],
      [
        'ft',
        [
          [0.5, 1.0, '<p:>'],
          [1.0, 2.0, 'one two'],
        ],
      ],
    ]);
    t = set(t, 'utterance', B.SENTENCES);
    t = set(t, 'ft', B.ON_SENTENCE, { name: 'ft' });
    const doc = build(t);
    expect(doc.sentences[0].fields.ft).toBe('one two');
    const left = doc.warnings.find(
      (w) => w.values?.change?.kind === 'marksBeside' && w.values.change.names[0] === 'ft',
    );
    expect(left.values.change.n).toBe(1);
  });

  it('RP32 M1: a kept tier’s values under a word not imported are said as such, never as left out', () => {
    let t = tableOf([
      ['utterance', [[0.5, 2.0, 'uno dos']]],
      [
        'wd',
        [
          [0.5, 1.0, 'uno'],
          [1.0, 2.0, 'dos'],
          [2.2, 2.4, 'eh'],
        ],
      ],
      [
        'gl',
        [
          [0.5, 1.0, 'one'],
          [1.0, 2.0, 'two'],
          [2.2, 2.4, 'INTJ'],
        ],
      ],
    ]);
    t = set(t, 'utterance', B.SENTENCES);
    t = set(t, 'wd', B.WORDS);
    t = set(t, 'gl', B.ON_WORD, { name: 'gl' });
    const doc = build(t);
    const kinds = doc.warnings
      .filter((w) => w.values?.change?.names?.includes('gl'))
      .map((w) => [w.values.change.kind, w.values.change.n]);
    // The word eh is in no sentence, counted on wd; its gloss is counted on
    // gl as under a value not imported, once, and never among values left
    // out.
    expect(kinds).toEqual([['underNotImported', 1]]);
    const all = buildChanges(
      sessionBuild(tableSession(t), { media: matchMediaFiles(tableSession(t).files, []) }),
    );
    expect(all.find((c) => c.kind === 'leftOut')).toBeUndefined();
    expect(all.find((c) => c.kind === 'underNotImported').items).toMatchObject([
      { names: ['gl'], n: 1 },
    ]);
  });

  it('RP36 H1: a value longer than core stores is not imported and counted on its row, whatever the field, and the rest imports', () => {
    const long = 'x'.repeat(10241);
    let t = tableOf(
      [
        [
          'utterance',
          [
            [0.5, 2.0, 'uno dos'],
            [2.5, 4.0, 'tres'],
          ],
        ],
        ['title', [[0, 6, long]]],
        [
          'ft',
          [
            [0.5, 2.0, long],
            [2.5, 4.0, 'three'],
          ],
        ],
      ],
      'g.TextGrid',
      6,
    );
    t = set(t, 'utterance', B.SENTENCES);
    t = set(t, 'title', B.ON_DOCUMENT, { name: 'title' });
    t = set(t, 'ft', B.ON_SENTENCE, { name: 'ft' });
    const doc = build(t);
    expect(doc.metadata.title).toBeUndefined();
    expect(doc.sentences.map((x) => x.fields.ft ?? null)).toEqual([null, 'three']);
    const said = doc.warnings
      .filter((w) => w.values?.change?.kind === 'tooLong')
      .map((w) => [w.values.change.names, w.values.change.n]);
    expect(said).toEqual([
      [['title'], 1],
      [['ft'], 1],
    ]);
    // Exactly the limit is kept.
    let u = tableOf([
      ['utterance', [[0.5, 2.0, 'uno dos']]],
      ['ft', [[0.5, 2.0, 'y'.repeat(10240)]]],
    ]);
    u = set(u, 'utterance', B.SENTENCES);
    u = set(u, 'ft', B.ON_SENTENCE, { name: 'ft' });
    expect(build(u).sentences[0].fields.ft).toHaveLength(10240);
  });

  it('R11-M1: with the text from the words, a value on the very times of an empty sentence is on it, on the screen and in the import alike', () => {
    // The reviewer's tfw2.eaf: the second tx annotation is empty, ft lies on
    // its very times.
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="" DATE="2020-01-01T00:00:00Z" FORMAT="3.0" VERSION="3.0"><HEADER MEDIA_FILE="" TIME_UNITS="milliseconds"/><TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts0" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="500"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="ts3" TIME_VALUE="1500"/><TIME_SLOT TIME_SLOT_ID="ts4" TIME_VALUE="2000"/><TIME_SLOT TIME_SLOT_ID="ts5" TIME_VALUE="2100"/><TIME_SLOT TIME_SLOT_ID="ts6" TIME_VALUE="2900"/><TIME_SLOT TIME_SLOT_ID="ts7" TIME_VALUE="3100"/><TIME_SLOT TIME_SLOT_ID="ts8" TIME_VALUE="3500"/><TIME_SLOT TIME_SLOT_ID="ts9" TIME_VALUE="3900"/><TIME_SLOT TIME_SLOT_ID="ts10" TIME_VALUE="4000"/><TIME_SLOT TIME_SLOT_ID="ts11" TIME_VALUE="4500"/><TIME_SLOT TIME_SLOT_ID="ts12" TIME_VALUE="5500"/><TIME_SLOT TIME_SLOT_ID="ts13" TIME_VALUE="6000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="top"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="ts0" TIME_SLOT_REF2="ts4"><ANNOTATION_VALUE>hola mundo</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a2" TIME_SLOT_REF1="ts4" TIME_SLOT_REF2="ts10"><ANNOTATION_VALUE></ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a3" TIME_SLOT_REF1="ts10" TIME_SLOT_REF2="ts13"><ANNOTATION_VALUE>adios amigo</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="inc" PARENT_REF="tx"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a4" TIME_SLOT_REF1="ts0" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>hola</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a5" TIME_SLOT_REF1="ts3" TIME_SLOT_REF2="ts4"><ANNOTATION_VALUE>mundo</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a6" TIME_SLOT_REF1="ts5" TIME_SLOT_REF2="ts6"><ANNOTATION_VALUE>uno</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a7" TIME_SLOT_REF1="ts7" TIME_SLOT_REF2="ts9"><ANNOTATION_VALUE>dos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a8" TIME_SLOT_REF1="ts10" TIME_SLOT_REF2="ts11"><ANNOTATION_VALUE>adios</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a9" TIME_SLOT_REF1="ts12" TIME_SLOT_REF2="ts13"><ANNOTATION_VALUE>amigo</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="top"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a10" TIME_SLOT_REF1="ts4" TIME_SLOT_REF2="ts10"><ANNOTATION_VALUE>EXACT ON BLANK</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="top"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a11" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts8"><ANNOTATION_VALUE>NOTE OVER A AND BLANK</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<CONSTRAINT STEREOTYPE="Included_In" DESCRIPTION="x"/></ANNOTATION_DOCUMENT>`;
    let t = start([readEaf(xml, 'tfw2.eaf')]);
    t = set(t, 'tx', B.SENTENCES);
    t = set(t, 'wd', B.WORDS);
    t = setTextFrom(t, row(t, 'tx').key, TEXT_FROM.WORDS);
    t = set(t, 'ft', B.ON_SENTENCE, { name: 'ft' });
    const s = tableSession(t);
    // Nothing counted as in no sentence on the row, nor in the import.
    expect(s.timesStray ?? []).toEqual([]);
    const doc = build(t);
    expect(doc.sentences.map((x) => x.fields.ft ?? null)).toEqual([null, 'EXACT ON BLANK', null]);
    expect(doc.warnings.filter((w) => w.values?.change?.kind === 'notHeld')).toEqual([]);
  });

  it('R12-M1: with the text from the words, a value inside an empty sentence is offered On every sentence, and lands there', () => {
    // The reviewer's tfw3.eaf: tfw2 with ft inside the empty one, not on it.
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="" DATE="2020-01-01T00:00:00Z" FORMAT="3.0" VERSION="3.0"><HEADER MEDIA_FILE="" TIME_UNITS="milliseconds"/><TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts0" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="500"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="ts3" TIME_VALUE="1500"/><TIME_SLOT TIME_SLOT_ID="ts4" TIME_VALUE="2000"/><TIME_SLOT TIME_SLOT_ID="ts5" TIME_VALUE="2100"/><TIME_SLOT TIME_SLOT_ID="ts6" TIME_VALUE="2900"/><TIME_SLOT TIME_SLOT_ID="ts7" TIME_VALUE="3100"/><TIME_SLOT TIME_SLOT_ID="ts8" TIME_VALUE="3500"/><TIME_SLOT TIME_SLOT_ID="ts9" TIME_VALUE="3900"/><TIME_SLOT TIME_SLOT_ID="ts10" TIME_VALUE="4000"/><TIME_SLOT TIME_SLOT_ID="ts11" TIME_VALUE="4500"/><TIME_SLOT TIME_SLOT_ID="ts12" TIME_VALUE="5500"/><TIME_SLOT TIME_SLOT_ID="ts13" TIME_VALUE="6000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="top"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="ts0" TIME_SLOT_REF2="ts4"><ANNOTATION_VALUE>hola mundo</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a2" TIME_SLOT_REF1="ts4" TIME_SLOT_REF2="ts10"><ANNOTATION_VALUE></ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a3" TIME_SLOT_REF1="ts10" TIME_SLOT_REF2="ts13"><ANNOTATION_VALUE>adios amigo</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="inc" PARENT_REF="tx"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a4" TIME_SLOT_REF1="ts0" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>hola</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a5" TIME_SLOT_REF1="ts3" TIME_SLOT_REF2="ts4"><ANNOTATION_VALUE>mundo</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a6" TIME_SLOT_REF1="ts5" TIME_SLOT_REF2="ts6"><ANNOTATION_VALUE>uno</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a7" TIME_SLOT_REF1="ts7" TIME_SLOT_REF2="ts9"><ANNOTATION_VALUE>dos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a8" TIME_SLOT_REF1="ts10" TIME_SLOT_REF2="ts11"><ANNOTATION_VALUE>adios</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a9" TIME_SLOT_REF1="ts12" TIME_SLOT_REF2="ts13"><ANNOTATION_VALUE>amigo</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="top"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a10" TIME_SLOT_REF1="ts4" TIME_SLOT_REF2="ts10"><ANNOTATION_VALUE>EXACT ON BLANK</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="top"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a11" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts8"><ANNOTATION_VALUE>NOTE OVER A AND BLANK</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<CONSTRAINT STEREOTYPE="Included_In" DESCRIPTION="x"/></ANNOTATION_DOCUMENT>`;
    const tfw3 = xml
      .replace(
        '<TIME_SLOT TIME_SLOT_ID="ts13" TIME_VALUE="6000"/>',
        '<TIME_SLOT TIME_SLOT_ID="ts13" TIME_VALUE="6000"/><TIME_SLOT TIME_SLOT_ID="ts14" TIME_VALUE="2150"/><TIME_SLOT TIME_SLOT_ID="ts15" TIME_VALUE="3850"/>',
      )
      .replace(
        'TIME_SLOT_REF1="ts4" TIME_SLOT_REF2="ts10"><ANNOTATION_VALUE>EXACT ON BLANK',
        'TIME_SLOT_REF1="ts14" TIME_SLOT_REF2="ts15"><ANNOTATION_VALUE>INSIDE BLANK',
      );
    expect(tfw3).toContain('INSIDE BLANK');
    let t = start([readEaf(tfw3, 'tfw3.eaf')]);
    t = set(t, 'tx', B.SENTENCES);
    t = set(t, 'wd', B.WORDS);
    t = setTextFrom(t, row(t, 'tx').key, TEXT_FROM.WORDS);
    expect(row(t, 'ft').choices).toContain(B.ON_SENTENCE);
    t = set(t, 'ft', B.ON_SENTENCE, { name: 'ft' });
    const doc = build(t);
    expect(doc.sentences.map((x) => x.fields.ft ?? null)).toEqual([null, 'INSIDE BLANK', null]);
  });

  it('RP25 M1: a value in no sentence carries the times of the first such, for Show one', () => {
    let t = tableOf([
      ['utterance', [[0.5, 2.0, 'uno dos']]],
      [
        'ft',
        [
          [0.5, 2.0, 'one two'],
          [2.2, 2.4, 'eh'],
        ],
      ],
    ]);
    t = set(t, 'utterance', B.SENTENCES);
    t = set(t, 'ft', B.ON_SENTENCE, { name: 'ft' });
    const [stray] = tableSession(t).timesStray;
    // With its id, so Show one marks it as not imported (RP29 M1).
    expect(stray.first).toEqual({ beginMs: 2200, endMs: 2400, id: 'a3' });
  });

  it('RP25 M9: a tier set to Words with one annotation on each sentence says each sentence is one word', () => {
    // Shimoji's sample4: text1 on the very times of text0, its morphemes
    // under it.
    const s4 = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="text0" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>unodos.</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="text1" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a5" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>uno=dos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="morph" LINGUISTIC_TYPE_REF="sub" PARENT_REF="text1"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="m1" ANNOTATION_REF="a5"><ANNOTATION_VALUE>uno</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="m2" ANNOTATION_REF="a5" PREVIOUS_ANNOTATION="m1"><ANNOTATION_VALUE>=dos</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
    let t = start([readEaf(s4, 'sample4.eaf')]);
    t = set(t, 'text0', B.SENTENCES);
    expect(row(t, 'text1').choices).toContain(B.WORDS);
    t = set(t, 'text1', B.WORDS);
    expect(row(t, 'text1').oneWord).toBe(true);
    // The words of a real word tier never say it.
    let g = tableOf([
      ['utterance', [[0.5, 2.0, 'uno dos']]],
      [
        'words',
        [
          [0.5, 1.0, 'uno'],
          [1.0, 2.0, 'dos'],
        ],
      ],
    ]);
    g = set(g, 'utterance', B.SENTENCES);
    g = set(g, 'words', B.WORDS);
    expect(row(g, 'words').oneWord).toBeUndefined();
  });

  it('RP26 M5: the ids of a speaker with no transcription, lost by the swap, are counted on the row', () => {
    const nobody =
      '<TIER TIER_ID="ref@NOBODY" LINGUISTIC_TYPE_REF="top" PARTICIPANT="NOBODY"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="n0" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>0003</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>';
    const xml = eafOf('A1').replace('<LINGUISTIC_TYPE ', `${nobody}\n<LINGUISTIC_TYPE `);
    let t = start([readEaf(xml, 'goem.eaf')]);
    const ref = rowsOf(t).find((r) => r.label.startsWith('ref'));
    const tx = rowsOf(t).find((r) => r.label.startsWith('tx'));
    t = setRow(t, ref.key, { becomes: B.SENTENCES });
    t = setRow(t, tx.key, { becomes: B.SENTENCES });
    const after = rowsOf(t).find((r) => r.key === tx.key);
    expect(after.swapped).toBeTruthy();
    expect(after.swapLost).toBe(1);
  });
});

// R9-H1: a row of tx, and tx@C of a third speaker with no sentence tier of
// their own, beside ref on the very times of tx. Each tier is read on its
// own: every value lies on or in an imported sentence, so every one is
// imported, and none is said to be under no annotation.
describe('a row mixing tiers on the sentences’ times and one that is not (R9-H1)', () => {
  it('imports every value of every tier of the row, and counts none', () => {
    let t = tableOf([
      [
        'ref',
        [
          [0, 2, '0001'],
          [3, 5, '0002'],
        ],
      ],
      [
        'tx',
        [
          [0, 2, 'uno dos'],
          [3, 5, 'tres'],
        ],
      ],
      ['tx@C', [[0.5, 1.5, 'cinco']]],
    ]);
    t = set(t, 'ref', B.SENTENCES);
    t = set(t, 'tx', B.ON_SENTENCE, { name: 'tx' });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    expect(s.timesStray ?? []).toEqual([]);
    const [doc] = sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
    expect(doc.sentences.map((x) => x.fields.tx)).toEqual(['uno dos cinco', 'tres']);
    expect(
      doc.warnings.filter((w) => ['leftOut', 'notHeld'].includes(w.values?.change?.kind)),
    ).toEqual([]);
  });
});

// RP31 H3: the converter given both one-to-one tiers as the sentences
// refuses and names them, in either file order, never picking one.
describe('two one-to-one tiers both answered the sentences (RP31 H3)', () => {
  it('is refused, naming both, whatever their order in the file', () => {
    for (const tiers of [S9, [S9[1], S9[0]]]) {
      const t = tableOf(tiers);
      const [ref, utt] = [row(t, 'ref').key, row(t, 'utterance').key];
      expect(() => setRoles(t, { [ref]: 'utterance', [utt]: 'utterance' })).toThrow(
        /^"[^"]+" \((ref|utterance)\) and "[^"]+" \((ref|utterance)\) are one to one, so only one can be utterance\. Answer the other sentenceField\.$/,
      );
    }
  });
  it('is not refused when one is the sentences and the other a field', () => {
    const t0 = tableOf(S9);
    const t = setRoles(t0, {
      [row(t0, 'ref').key]: 'utterance',
      [row(t0, 'utterance').key]: 'sentenceField',
    });
    expect(row(t, 'ref').becomes).toBe(B.SENTENCES);
    expect(row(t, 'utterance').becomes).toBe(B.ON_SENTENCE);
  });

  it('RP36 H4: LSE, MD_Glosa Words: MI_Glosa beside it and the top hand tiers on its times are offered On every word, in a file whose MD_Glosa is of another type too', () => {
    // [id, type, parent, [[b, e, v]]]: Ref the sentences, MD_Glosa and
    // MI_Glosa time subdivisions of it, RH_Gloss a top tier on MD's times.
    const lse = (mdType) => {
      const tiers = [
        ['Ref', 'default-lt', null, [[0, 3000, 'R#1']]],
        [
          'MD_Glosa',
          mdType,
          'Ref',
          [
            [0, 1000, 'PASADO'],
            [1000, 2000, 'HOMBRE'],
            [2000, 3000, 'IR'],
          ],
        ],
        [
          'MI_Glosa',
          'Glosa',
          'Ref',
          [
            [0, 1000, 'X'],
            [1000, 2000, ''],
            [2000, 3000, 'Y'],
          ],
        ],
        [
          'RH_Gloss',
          'imported-sep',
          null,
          [
            [0, 1000, 'PAST'],
            [1000, 2000, 'MAN'],
            [2000, 3000, 'GO'],
            [4000, 4500, 'LATE'],
          ],
        ],
      ];
      const slots = [];
      const slot = (ms) => {
        slots.push(ms);
        return `ts${slots.length - 1}`;
      };
      let n = 0;
      const body = tiers
        .map(
          ([id, type, parent, anns]) =>
            `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''}>${anns
              .map(
                ([b, e, v]) =>
                  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${(n += 1)}" TIME_SLOT_REF1="${slot(b)}" TIME_SLOT_REF2="${slot(e)}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
              )
              .join('')}</TIER>`,
        )
        .join('\n');
      const types = [
        ['default-lt', ''],
        ['imported-sep', ''],
        ['Glosa', 'Time_Subdivision'],
        ['Time Subdivision', 'Time_Subdivision'],
      ]
        .map(
          ([id, c]) =>
            `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${id}" TIME_ALIGNABLE="true"${c ? ` CONSTRAINTS="${c}"` : ''}/>`,
        )
        .join('');
      return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="" DATE="2020-01-01T00:00:00Z" FORMAT="3.0" VERSION="3.0"><HEADER MEDIA_FILE="" TIME_UNITS="milliseconds"/><TIME_ORDER>${slots.map((v, i) => `<TIME_SLOT TIME_SLOT_ID="ts${i}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
${body}
${types}<CONSTRAINT STEREOTYPE="Time_Subdivision" DESCRIPTION=""/></ANNOTATION_DOCUMENT>`;
    };
    let t = start([
      readEaf(lse('Time Subdivision'), 'CV-01.eaf'),
      readEaf(lse('Glosa'), 'HR-ARS.eaf'),
    ]);
    const rows = (label) => rowsOf(t).filter((r) => r.label === label);
    for (const r of rows('Ref')) t = setRow(t, r.key, { becomes: B.SENTENCES });
    for (const r of rows('MD_Glosa')) t = setRow(t, r.key, { becomes: B.WORDS });
    for (const label of ['MI_Glosa', 'RH_Gloss']) {
      for (const r of rows(label)) {
        expect(r.choices).toContain(B.ON_WORD);
        t = setRow(t, r.key, { becomes: B.ON_WORD });
      }
    }
    const docs = buildAll(t);
    for (const doc of docs) {
      expect(doc.words.map((w) => w.fields.RH_Gloss)).toEqual(['PAST', 'MAN', 'GO']);
      expect(doc.words.map((w) => w.fields.MI_Glosa ?? null)).toEqual(['X', null, 'Y']);
      // LATE lies on no sign: counted on its row.
      const notHeld = doc.warnings.filter((w) => w.values?.change?.kind === 'notHeld');
      expect(notHeld.map((w) => [w.values.change.names, w.values.change.n])).toEqual([
        [['RH_Gloss'], 1],
      ]);
    }
  });

  it('RP36 H5: jeju, a title and the tiers under it, one value per file and a pause mark, are offered On the document before and after the title is set', () => {
    const jeju = (under) => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="" DATE="2020-01-01T00:00:00Z" FORMAT="3.0" VERSION="3.0"><HEADER MEDIA_FILE="" TIME_UNITS="milliseconds"/><TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts0" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="4000"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="4500"/><TIME_SLOT TIME_SLOT_ID="ts3" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="ts4" TIME_VALUE="2000"/></TIME_ORDER>
<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="txt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="r1" TIME_SLOT_REF1="ts0" TIME_SLOT_REF2="ts3"><ANNOTATION_VALUE>one</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="r2" TIME_SLOT_REF1="ts3" TIME_SLOT_REF2="ts4"><ANNOTATION_VALUE>two</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="title-en" LINGUISTIC_TYPE_REF="txt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="t1" TIME_SLOT_REF1="ts0" TIME_SLOT_REF2="ts1"><ANNOTATION_VALUE>A story</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="t2" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>&lt;p:&gt;</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
${
  under
    ? `<TIER TIER_ID="${under}" PARENT_REF="title-en" LINGUISTIC_TYPE_REF="item"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="u1" ANNOTATION_REF="t1"><ANNOTATION_VALUE>abbr</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="u2" ANNOTATION_REF="t2"><ANNOTATION_VALUE>&lt;p:&gt;</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>`
    : ''
}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="txt" TIME_ALIGNABLE="true"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="item" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/><CONSTRAINT STEREOTYPE="Symbolic_Association" DESCRIPTION=""/></ANNOTATION_DOCUMENT>`;
    let t = start([
      readEaf(jeju('title-abbreviation-en'), 'jeju0052-03.eaf'),
      readEaf(jeju('title-qaa'), 'jeju0157-01.eaf'),
      readEaf(jeju(null), 'jeju0045.eaf'),
    ]);
    t = set(t, 'ref', B.SENTENCES);
    for (const label of ['title-abbreviation-en', 'title-qaa']) {
      expect(row(t, label).choices).toContain(B.ON_DOCUMENT);
    }
    t = set(t, 'title-en', B.ON_DOCUMENT, { name: 'title' });
    for (const label of ['title-abbreviation-en', 'title-qaa']) {
      expect(row(t, label).choices).toContain(B.ON_DOCUMENT);
      t = set(t, label, B.ON_DOCUMENT, { name: label });
    }
    const docs = buildAll(t);
    expect(docs.map((d) => d.metadata['title-abbreviation-en'] ?? null)).toEqual([
      'abbr\n<p:>',
      null,
      null,
    ]);
    expect(docs.map((d) => d.metadata['title-qaa'] ?? null)).toEqual([null, 'abbr\n<p:>', null]);
    expect(docs.map((d) => d.metadata.title)).toEqual(Array(3).fill('A story\n<p:>'));
  });

  it('RP33 M1: splitword2, the morphemes under a word over two sentences are counted on their row, as its glosses are', () => {
    const al = (id, b, e, v) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${b}" TIME_SLOT_REF2="${e}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const rf = (id, ref, v, prev) =>
      `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${ref}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="" DATE="2020-01-01T00:00:00Z" FORMAT="3.0" VERSION="3.0"><HEADER MEDIA_FILE="" TIME_UNITS="milliseconds"/><TIME_ORDER>${[0, 400, 1000, 1600, 2000, 3000].map((v, i) => `<TIME_SLOT TIME_SLOT_ID="t${i}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="top">${al('r1', 't0', 't5', '0001')}</TIER>
<TIER TIER_ID="ip" LINGUISTIC_TYPE_REF="top">${al('i1', 't0', 't2', 'a toki')}${al('i2', 't2', 't4', 'sumi')}${al('i3', 't4', 't5', 'b')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="ref">${al('w1', 't0', 't1', 'a')}${al('w2', 't1', 't3', 'tokisumi')}${al('w3', 't3', 't5', 'b')}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="seg" PARENT_REF="wd">${rf('m1', 'w1', 'a')}${rf('m2', 'w2', 'toki')}${rf('m3', 'w2', '-sumi', 'm2')}${rf('m4', 'w3', 'b')}</TIER>
<TIER TIER_ID="gl" LINGUISTIC_TYPE_REF="as" PARENT_REF="mb">${rf('g1', 'm1', 'A')}${rf('g2', 'm2', 'TOKI')}${rf('g3', 'm3', 'SUMI')}${rf('g4', 'm4', 'B')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="seg" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="as" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/><CONSTRAINT STEREOTYPE="Time_Subdivision" DESCRIPTION=""/><CONSTRAINT STEREOTYPE="Symbolic_Subdivision" DESCRIPTION=""/><CONSTRAINT STEREOTYPE="Symbolic_Association" DESCRIPTION=""/></ANNOTATION_DOCUMENT>`;
    let t = start([readEaf(xml, 'splitword2.eaf')]);
    t = set(t, 'ip', B.SENTENCES);
    t = set(t, 'wd', B.WORDS);
    t = set(t, 'mb', B.MORPHEMES);
    t = set(t, 'gl', B.GLOSSES);
    t = set(t, 'ref', B.OUT);
    const doc = build(t);
    expect(doc.words.flatMap((w) => w.morphemes.map((m) => m.form))).toEqual(['a', 'b']);
    const lost = doc.warnings
      .map((w) => w.values?.change)
      .filter((c) => c && ['notHeld', 'underNotImported'].includes(c.kind))
      .map((c) => [c.kind, c.names, c.n]);
    expect(lost).toEqual([
      ['notHeld', ['wd'], 1],
      ['underNotImported', ['mb'], 2],
      ['underNotImported', ['gl'], 2],
    ]);
  });

  it('RP36 H3 and RP34 H2: Set in this pattern only keeps a pick on a shared row to its pattern, the line naming every pattern it reached', () => {
    const tiers = [
      ['ref', [[0, 2, 'one two']]],
      [
        'wd',
        [
          [0, 1, 'one'],
          [1, 2, 'two'],
        ],
      ],
      [
        'gl',
        [
          [0, 1, 'ONE'],
          [1, 2, 'TWO'],
        ],
      ],
    ];
    const files = [
      readTextGrid(grid(tiers, 2), 'a.TextGrid'),
      readTextGrid(grid(tiers, 2), 'b.TextGrid'),
      readTextGrid(grid([...tiers, ['nt', [[0, 2, 'a note']]]], 2), 'c.TextGrid'),
    ];
    let t = start(files);
    t = set(t, 'ref', B.SENTENCES);
    t = set(t, 'wd', B.WORDS);
    t = set(t, 'gl', B.ON_WORD, { name: 'gl' });
    t = set(t, 'nt', B.OUT);
    const groups = groupsOf(t);
    expect(groups.map((g) => g.files)).toEqual([['a.TextGrid', 'b.TextGrid'], ['c.TextGrid']]);
    // In Pattern 2, gl to Leave out: the one row of gl reaches Pattern 1.
    t = set(t, 'gl', B.OUT);
    expect(pickPatterns(t, groups[1].files)).toEqual([1]);
    t = keepToRow(t, groups[1].files);
    expect(pickPatterns(t, groups[1].files)).toEqual([]);
    const gl = rowsOf(t).filter((r) => r.label === 'gl');
    expect(gl.map((r) => [r.row.files, r.becomes])).toEqual([
      [['a.TextGrid', 'b.TextGrid'], B.ON_WORD],
      [['c.TextGrid'], B.OUT],
    ]);
    const docs = buildAll(t);
    expect(docs.map((d) => d.words.map((w) => w.fields.gl ?? null))).toEqual([
      ['ONE', 'TWO'],
      ['ONE', 'TWO'],
      [null, null],
    ]);
  });

  it('RP35 H1, rule P: Ben’s "mhm" inside Ana’s sentence is left out and counted, as the owner ruled ("Leave it out")', () => {
    let t = tableOf(
      [
        ['utt@Ana', [[0.5, 4, 'yo creo que sí']]],
        [
          'words@Ana',
          [
            [0.5, 1, 'yo'],
            [1, 2, 'creo'],
            [2.5, 3, 'que'],
            [3, 4, 'sí'],
          ],
        ],
        ['utt@Ben', [[5, 6, 'vale']]],
        [
          'words@Ben',
          [
            [2, 2.3, 'mhm'],
            [5, 6, 'vale'],
          ],
        ],
      ],
      'r2.TextGrid',
      6,
    );
    t = set(t, 'utt', B.SENTENCES);
    t = set(t, 'words', B.WORDS);
    const doc = build(t);
    const words = (i) =>
      doc.words
        .filter((w) => w.sentenceIndex === i)
        .map((w) => [...doc.body].slice(w.begin, w.end).join(''));
    expect(doc.sentences.map((x, i) => words(i))).toEqual([['yo', 'creo', 'que', 'sí'], ['vale']]);
    const notHeld = doc.warnings.filter((w) => w.values?.change?.kind === 'notHeld');
    expect(notHeld.map((w) => [w.values.change.names, w.values.change.n])).toEqual([
      [['words'], 1],
    ]);
  });

  // R13-H1: a row offered On every word or On every morpheme for the batch,
  // in a file where no word or morpheme holds its tier (BL-FRE's Transl_EN,
  // one value over each whole sentence), counts every value of that file as
  // not imported, on the row with the file: imported + counted = in the file.
  const timedEaf = (tiers) => {
    const slots = [];
    const slot = (ms) => {
      slots.push(ms);
      return `ts${slots.length - 1}`;
    };
    let n = 0;
    const body = tiers
      .map(
        ([id, type, parent, anns]) =>
          `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''}>${anns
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
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="default-lt" TIME_ALIGNABLE="true"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="Sub" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/><CONSTRAINT STEREOTYPE="Time_Subdivision" DESCRIPTION=""/></ANNOTATION_DOCUMENT>`;
  };
  const words = [
    [0, 1000, 'PASADO'],
    [1000, 2000, 'HOMBRE'],
    [2000, 3000, 'IR'],
    [3000, 4000, 'CASA'],
  ];
  const morphs = words.flatMap(([b, e, v]) => [
    [b, b + 500, `${v}-a`],
    [b + 500, e, `${v}-b`],
  ]);
  const sentences = [
    [0, 2000, 'R#1'],
    [2000, 4000, 'R#2'],
  ];
  const countedIn = (doc, kind, label) =>
    doc.warnings
      .map((w) => w.values?.change)
      .filter((c) => c?.kind === kind && c.names?.includes(label))
      .reduce((k, c) => k + c.n, 0);

  it('R13-H1: LSE, Transl_EN On every word in BL-FRE where no word holds it: every value is counted as not imported, on the row with the file', () => {
    const lse = (transl) =>
      timedEaf([
        ['Ref', 'default-lt', null, sentences],
        ['MD_Glosa', 'Sub', 'Ref', words],
        ['Transl_EN', 'Sub', 'Ref', transl],
      ]);
    let t = start([
      // HR-FRE: on the signs' times, but for one over two of them.
      readEaf(
        lse([
          [0, 1000, 'past'],
          [1000, 2000, 'man'],
          [2000, 4000, 'goes home'],
        ]),
        'HR-FRE.eaf',
      ),
      // BL-FRE: one value over each whole sentence.
      readEaf(
        lse([
          [0, 2000, 'in the past a man'],
          [2000, 4000, 'went home'],
        ]),
        'BL-FRE.eaf',
      ),
    ]);
    t = set(t, 'Ref', B.SENTENCES);
    t = set(t, 'MD_Glosa', B.WORDS);
    expect(row(t, 'Transl_EN').choices).toContain(B.ON_WORD);
    t = set(t, 'Transl_EN', B.ON_WORD, { name: 'Transl_EN' });
    // Named on the row, with the file.
    const stray = tableSession(t).timesStray ?? [];
    expect(stray.map((x) => [x.file, x.values])).toEqual([
      ['HR-FRE.eaf', 1],
      ['BL-FRE.eaf', 2],
    ]);
    const [hr, bl] = buildAll(t);
    for (const [doc, inFile] of [
      [hr, 3],
      [bl, 2],
    ]) {
      const got = doc.words.filter((w) => w.fields?.Transl_EN).length;
      expect(got + countedIn(doc, 'notHeld', 'Transl_EN')).toBe(inFile);
    }
    expect(bl.words.filter((w) => w.fields?.Transl_EN)).toEqual([]);
    expect(countedIn(bl, 'notHeld', 'Transl_EN')).toBe(2);
  });

  it('R13-H1: the same at On every morpheme, a tier under the sentences on the morphemes’ times in one file and over whole sentences in the other', () => {
    const eaf = (gl) =>
      timedEaf([
        ['Ref', 'default-lt', null, sentences],
        ['MD_Glosa', 'Sub', 'Ref', words],
        ['Morph', 'Sub', 'MD_Glosa', morphs],
        ['Gl', 'Sub', 'Ref', gl],
      ]);
    let t = start([
      readEaf(eaf(morphs.map(([b, e], i) => [b, e, `g${i}`])), 'fits.eaf'),
      readEaf(
        eaf([
          [0, 2000, 'whole one'],
          [2000, 4000, 'whole two'],
        ]),
        'over.eaf',
      ),
    ]);
    t = set(t, 'Ref', B.SENTENCES);
    t = set(t, 'MD_Glosa', B.WORDS);
    t = set(t, 'Morph', B.MORPHEMES);
    expect(row(t, 'Gl').choices).toContain(B.ON_MORPHEME);
    t = set(t, 'Gl', B.ON_MORPHEME, { name: 'Gl' });
    const stray = tableSession(t).timesStray ?? [];
    expect(stray.map((x) => [x.file, x.values])).toEqual([['over.eaf', 2]]);
    const [fits, over] = buildAll(t);
    const on = (doc) =>
      doc.words.flatMap((w) => w.morphemes ?? []).filter((m) => m.fields?.Gl).length;
    expect(on(fits)).toBe(8);
    expect(on(over) + countedIn(over, 'notHeld', 'Gl')).toBe(2);
    expect(countedIn(over, 'notHeld', 'Gl')).toBe(2);
  });

  it('R13-H1: the same at On every sentence, a tier under an id on the sentences’ times in one file and over two of them in the other', () => {
    const four = [
      [0, 1000, 'one'],
      [1000, 2000, 'two'],
      [2000, 3000, 'three'],
      [3000, 4000, 'four'],
    ];
    const eaf = (note) =>
      timedEaf([
        ['id', 'default-lt', null, [[0, 4000, 'ID']]],
        ['note', 'Sub', 'id', note],
        ['tx', 'default-lt', null, four],
      ]);
    let t = start([
      readEaf(
        eaf([
          [0, 1000, 'n1'],
          [1000, 2000, 'n2'],
        ]),
        'a.eaf',
      ),
      readEaf(
        eaf([
          [0, 2000, 'over1'],
          [2000, 4000, 'over2'],
        ]),
        'b.eaf',
      ),
    ]);
    t = set(t, 'tx', B.SENTENCES);
    t = set(t, 'id', B.OUT);
    expect(row(t, 'note').choices).toContain(B.ON_SENTENCE);
    t = set(t, 'note', B.ON_SENTENCE, { name: 'note' });
    const stray = tableSession(t).timesStray ?? [];
    expect(stray.map((x) => [x.file, x.values])).toEqual([['b.eaf', 2]]);
    const [a, b] = buildAll(t);
    expect(a.sentences.map((x) => x.fields?.note ?? null)).toEqual(['n1', 'n2', null, null]);
    expect(b.sentences.filter((x) => x.fields?.note)).toEqual([]);
    expect(countedIn(b, 'notHeld', 'note')).toBe(2);
  });
});
