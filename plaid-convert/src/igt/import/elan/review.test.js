// The verified findings of the outside review of 2026-12-21 (H1 to H12, M1
// to M13), each its verifier's repro, now passing the right way.
import { expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { readTextGrid } from './readTextGrid.js';
import { sentencesOf, stretchOf } from './stretch.js';
import { buildFromOutcomes } from './writeDocuments.js';
import { BECOMES as B, structuresOf, tierKeys, withPresets } from './settings.js';
import { eafXml, settingsOf } from '../../../../test/elanOutcomes.js';
import { METADATA_STRING_LENGTH as L } from '../coreLimits.js';
import { countsOf } from './counts.js';
import { CHANGE, importChanges } from './changes.js';
import { matchMediaFiles } from './buildDocuments.js';

const TYPES = {
  assoc: 'Symbolic_Association',
  subdiv: 'Symbolic_Subdivision',
  incl: 'Included_In',
  timesub: 'Time_Subdivision',
};

// One file built from tiers (eafXml's shape) under settings by row name,
// `edit` rewriting its XML first.
const build = (tiers, settings, { edit = (x) => x, options = {} } = {}) => {
  const file = readEaf(edit(eafXml(tiers, TYPES)), 'a.eaf');
  const s = withPresets([file], settingsOf(settings, [file]));
  const b = buildFromOutcomes([file], s, options);
  const of = (id) => b.outcomes.find((o) => o.ann === id);
  return { file, settings: s, ...b, doc: b.documents[0], of };
};

it('H1 refuses a file with an annotation with no id, or two of one id', () => {
  const tiers = [
    { id: 'S', anns: [['s1', 'cat', 0, 1000]] },
    { id: 'W', anns: [['w1', 'cat', 0, 1000]] },
  ];
  expect(() =>
    build(tiers, { S: B.SENTENCES }, { edit: (x) => x.replace('ANNOTATION_ID="s1" ', '') }),
  ).toThrow(/a\.eaf has an annotation with no id/);
  expect(() =>
    build(tiers, { S: B.SENTENCES }, { edit: (x) => x.replace('"w1"', '"s1"') }),
  ).toThrow(/a\.eaf has two annotations with the id s1/);
});

it('H11 cuts a reference into another branch: the value is in no word', () => {
  const r = build(
    [
      { id: 'S1', anns: [['s1', 'cat', 0, 1000]] },
      { id: 'S2', anns: [['s2', 'dog', 1000, 2000]] },
      { id: 'W1', type: 'subdiv', parent: 'S1', anns: [['w1', 'cat', 's1']] },
      { id: 'W2', type: 'subdiv', parent: 'S2', anns: [['w2', 'dog', 's2']] },
      { id: 'F', type: 'assoc', parent: 'W1', anns: [['f1', 'N', 'w2']] },
    ],
    { S1: B.SENTENCES, S2: B.SENTENCES, W1: B.WORDS, W2: B.WORDS, F: B.ON_WORD },
  );
  expect(r.of('f1')).toMatchObject({ to: null, why: 'noUnit' });
  expect(r.doc.words.map((w) => w.fields)).toEqual([{}, {}]);
});

const typed = (m, type) => [
  { id: 'S', anns: [['s1', 'cats', 0, 1000]] },
  { id: 'W', type: 'subdiv', parent: 'S', anns: [['w1', 'cats', 's1']] },
  {
    id: 'M',
    type: 'subdiv',
    parent: 'W',
    anns: [
      ['m1', 'cat', 'w1'],
      ['m2', m, 'w1', 'm1'],
    ],
  },
  { id: 'T', type: 'assoc', parent: 'M', anns: [['t2', type, 'm2']] },
];
const TYPED = { S: B.SENTENCES, W: B.WORDS, M: B.MORPHEMES, T: B.MORPH_TYPE };

it('H4 does not import a Morpheme Type value that is not a type, and counts it', () => {
  const r = build(typed('s', 'my-custom-type'), TYPED);
  expect(r.of('t2')).toMatchObject({ to: null, why: 'notAType' });
  expect(r.doc.words[0].morphemes[1].morphType).toBeNull();
  const known = build(typed('s', 'Suffix'), TYPED);
  expect(known.of('t2').to).toBe('morphemeField');
  expect(known.doc.words[0].morphemes[1].morphType).toBe('suffix');
});

it('H4 stores a type on a blank morpheme', () => {
  const r = build(typed('', 'suffix'), TYPED);
  expect(r.of('m2').to).toBe('morpheme');
  expect(r.doc.words[0].morphemes[1]).toMatchObject({ form: '', morphType: 'suffix' });
});

it('H5 keeps a blank morpheme only for a field value kept', () => {
  const r = build(
    [
      { id: 'S', anns: [['s1', 'cat', 0, 1000]] },
      { id: 'W', type: 'subdiv', parent: 'S', anns: [['w1', 'cat', 's1']] },
      { id: 'M', type: 'subdiv', parent: 'W', anns: [['m1', '', 'w1']] },
      { id: 'G', type: 'assoc', parent: 'M', anns: [['g1', 'x'.repeat(L + 1), 'm1']] },
    ],
    { S: B.SENTENCES, W: B.WORDS, M: B.MORPHEMES, G: B.GLOSSES },
  );
  expect(r.of('g1').why).toBe('tooLong');
  expect(r.of('m1').why).toBe('empty');
  expect(r.doc.words[0].morphemes).toEqual([]);
});

it('M13 measures a Morpheme Type value apart from a field of the same name', () => {
  const r = build(
    [
      ...typed('s', 'suffix'),
      { id: 'note', type: 'assoc', parent: 'M', anns: [['n2', 'x'.repeat(L - 3), 'm2']] },
    ],
    { ...TYPED, note: { becomes: B.ON_MORPHEME, field: 'T' } },
  );
  expect(r.of('n2').to).toBe('morphemeField');
  expect(r.of('t2').to).toBe('morphemeField');
});

it('H2 lets a field named Media file keep its values over the recording’s name', () => {
  const r = build(
    [
      { id: 'S', anns: [['s1', 'hello', 0, 1000]] },
      { id: 'recording', anns: [['r1', 'original archive reference', 0, 1000]] },
    ],
    { S: B.SENTENCES, recording: { becomes: B.ON_DOCUMENT, field: 'Media file' } },
    {
      edit: (x) =>
        x.replace(
          '<HEADER TIME_UNITS="milliseconds"/>',
          '<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///x/session.wav" MIME_TYPE="audio/x-wav"/></HEADER>',
        ),
    },
  );
  expect(r.of('r1').to).toBe('document');
  expect(r.doc.metadata['Media file']).toBe('original archive reference');
});

it('H3 counts a typed line too long to keep, and keeps nothing over the limit', () => {
  const words = { id: 'W', anns: [['w1', 'cat', 0, 1000]] };
  const a = build([{ id: 'S', anns: [['s1', 'x'.repeat(L + 1), 0, 1000]] }, words], {
    S: B.SENTENCES,
    W: B.WORDS,
  });
  expect(a.of('s1')).toMatchObject({
    to: 'sentence',
    text: 'words',
    kept: null,
    lineTooLong: true,
  });
  expect(a.doc.sentences[0].fields).toEqual({});
  expect(countsOf(a.outcomes).all).toMatchObject({ fromWords: 0, linesTooLong: 1 });
  expect(importChanges(a).find((c) => c.kind === CHANGE.TOO_LONG).n).toBe(1);

  const b = build(
    [
      { id: 'S', anns: [['s1', 'x'.repeat(L - 1), 0, 1000]] },
      words,
      { id: 'F', anns: [['f1', 'abc', 0, 1000]] },
    ],
    {
      S: { becomes: B.SENTENCES, field: 'Notes' },
      W: B.WORDS,
      F: { becomes: B.ON_SENTENCE, field: 'Notes' },
    },
  );
  expect(b.of('s1').kept).toBe('Notes');
  expect(b.of('f1').why).toBe('tooLong');
  expect(b.doc.sentences[0].fields.Notes).toHaveLength(L - 1);

  const c = build(
    [
      { id: 'S', anns: [['s1', 'cat', 0, 1000]] },
      { id: 'N', anns: [['n1', 'abc', 0, 1000]] },
    ],
    { S: B.SENTENCES, N: { becomes: B.ON_DOCUMENT, field: 'Notes' } },
    {
      edit: (x) =>
        x.replace(
          '<HEADER TIME_UNITS="milliseconds"/>',
          `<HEADER TIME_UNITS="milliseconds"><PROPERTY NAME="Notes">${'y'.repeat(L - 1)}</PROPERTY></HEADER>`,
        ),
    },
  );
  expect(c.of('n1').why).toBe('tooLong');
  expect(c.doc.metadata.Notes).toHaveLength(L - 1);
});

it('M8 counts no kept line for a blank sentence made of its words', () => {
  const r = build(
    [
      { id: 'S', anns: [['s1', '', 0, 1000]] },
      { id: 'W', type: 'incl', parent: 'S', anns: [['w1', 'hello', 0, 1000]] },
    ],
    { S: B.SENTENCES, W: B.WORDS },
  );
  expect(r.of('s1')).toMatchObject({ text: 'words', kept: null });
  expect(countsOf(r.outcomes).all.fromWords).toBe(0);
});

it('H7 orders Symbolic_Subdivision siblings by their PREVIOUS_ANNOTATION chain', () => {
  const r = build(
    [
      { id: 'S', anns: [['s1', 'red bird', 0, 1000]] },
      {
        id: 'W',
        type: 'subdiv',
        parent: 'S',
        anns: [
          ['w2', 'bird', 's1', 'w1'],
          ['w1', 'red', 's1'],
        ],
      },
    ],
    { S: B.SENTENCES, W: B.WORDS },
  );
  expect(r.of('s1')).toMatchObject({ text: 'line', kept: null });
  expect(r.doc.body).toBe('red bird');
});

const SLOTS = (values) =>
  values
    .map((v, i) => `<TIME_SLOT TIME_SLOT_ID="ts${i}"${v == null ? '' : ` TIME_VALUE="${v}"`}/>`)
    .join('');
const ANN = (id, a, b, v) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="ts${a}" TIME_SLOT_REF2="ts${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
const XML = (slots, tiers) => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT><HEADER TIME_UNITS="milliseconds"/><TIME_ORDER>${SLOTS(slots)}</TIME_ORDER>
${tiers}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="incl" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="timesub" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
const fromXml = (xml, settings) => {
  const file = readEaf(xml, 'a.eaf');
  const { outcomes } = buildFromOutcomes([file], withPresets([file], settingsOf(settings, [file])));
  return (id) => outcomes.find((o) => o.ann === id);
};

it('H9 places a value among half-timed words by the times they inherit', () => {
  const of = fromXml(
    XML(
      [0, null, 1000, 100, 300],
      `<TIER TIER_ID="S" LINGUISTIC_TYPE_REF="top">${ANN('s1', 0, 2, 'ca t')}</TIER>
<TIER TIER_ID="W" LINGUISTIC_TYPE_REF="timesub" PARENT_REF="S">${ANN('w1', 0, 1, 'ca')}${ANN('w2', 1, 2, 't')}</TIER>
<TIER TIER_ID="P" LINGUISTIC_TYPE_REF="top">${ANN('p1', 3, 4, 'N')}</TIER>`,
    ),
    { S: B.SENTENCES, W: B.WORDS, P: B.ON_WORD },
  );
  expect(of('w1')).toMatchObject({ to: 'word', unit: 's1' });
  // Both words inherit the sentence's times: a tie, in neither (the ruling).
  expect(of('p1')).toMatchObject({ to: null, why: 'over' });
});

it('H10 links an unaligned child to the one parent holding its slots', () => {
  const of = fromXml(
    XML(
      [0, null, null, null, null, 1000],
      `<TIER TIER_ID="P" LINGUISTIC_TYPE_REF="top">${ANN('p1', 0, 5, 'big one')}${ANN('p2', 1, 3, 'small')}</TIER>
<TIER TIER_ID="C" LINGUISTIC_TYPE_REF="incl" PARENT_REF="P">${ANN('c1', 2, 4, 'big')}</TIER>`,
    ),
    { P: B.SENTENCES, C: B.WORDS },
  );
  expect(of('c1')).toMatchObject({ to: 'word', unit: 'p1' });
});

it('LOW-6 names the blank word a morpheme is linked under by its slots, as by a reference', () => {
  const of = fromXml(
    XML(
      [0, 500, 750, 1000],
      `<TIER TIER_ID="S" LINGUISTIC_TYPE_REF="top">${ANN('s1', 0, 3, 'a')}</TIER>
<TIER TIER_ID="W" LINGUISTIC_TYPE_REF="timesub" PARENT_REF="S">${ANN('w1', 0, 1, 'a')}${ANN('w2', 1, 3, '')}</TIER>
<TIER TIER_ID="M" LINGUISTIC_TYPE_REF="timesub" PARENT_REF="W">${ANN('m1', 1, 2, 'x')}${ANN('m2', 2, 3, 'y')}</TIER>
<TIER TIER_ID="G" LINGUISTIC_TYPE_REF="top">${ANN('g1', 1, 2, 'X')}</TIER>`,
    ),
    { S: B.SENTENCES, W: B.WORDS, M: B.MORPHEMES, G: B.GLOSSES },
  );
  expect(of('w2')).toMatchObject({ why: 'empty' });
  expect(of('m1')).toMatchObject({ why: 'noUnit', blank: { level: 'word', tier: 'W' } });
  // Placed by its times, not by a link: no blank unit named.
  expect(of('g1').why).toBe('noUnit');
  expect(of('g1').blank).toBeUndefined();
});

it('M1 places no value with a reversed range', () => {
  const r = build(
    [
      { id: 'S', anns: [['s1', 'cat', 0, 1000]] },
      { id: 'W', anns: [['w1', 'cat', 800, 200]] },
    ],
    { S: B.SENTENCES, W: B.WORDS },
  );
  expect(r.of('w1')).toMatchObject({ to: null, why: 'noUnit' });
});

it('M2 draws a point on a shared boundary in the sentence placement puts it in', () => {
  const file = readTextGrid(
    `File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 2
tiers? <exists>
size = 2
item []:
    item [1]:
        class = "IntervalTier"
        name = "tx"
        xmin = 0
        xmax = 2
        intervals: size = 2
        intervals [1]:
            xmin = 0
            xmax = 1
            text = "one"
        intervals [2]:
            xmin = 1
            xmax = 2
            text = "two"
    item [2]:
        class = "TextTier"
        name = "tone"
        xmin = 0
        xmax = 2
        points: size = 1
        points [1]:
            number = 1
            mark = "H%"
`,
    'a.TextGrid',
  );
  const s = withPresets([file], settingsOf({ tx: B.SENTENCES, tone: B.ON_SENTENCE }, [file]));
  const { outcomes } = buildFromOutcomes([file], s);
  const [tx, tone] = file.tiers;
  expect(outcomes.find((o) => o.name === 'tone').unit).toBe(tx.annotations[0].id);
  const sentences = sentencesOf(file, [tx.id]);
  expect(stretchOf(file, sentences[0]).tiers[tone.id]).toHaveLength(1);
  expect(stretchOf(file, sentences[1]).tiers[tone.id]).toBeUndefined();
});

it('M3 puts a child of a parent tied between two annotations in no unit', () => {
  const r = build(
    [
      {
        id: 'P',
        anns: [
          ['p1', '', 0, 1000],
          ['p2', 'hello', 0, 1000],
        ],
      },
      { id: 'Q', anns: [['q1', 'other', 100, 400]] },
      { id: 'C', type: 'incl', parent: 'P', anns: [['c1', 'note', 200, 300]] },
    ],
    { P: B.SENTENCES, Q: B.SENTENCES, C: B.ON_SENTENCE },
  );
  expect(r.of('c1')).toMatchObject({ to: null, why: 'over' });
});

it('M4 counts no speaker as having sentences whose only sentences are empty', () => {
  const r = build(
    [
      { id: 'tx@A', anns: [['a1', '', 3000, 4000]] },
      { id: 'tx@B', anns: [['b1', 'hello there', 0, 1000]] },
      { id: 'wd@A', anns: [['w1', 'hello', 100, 200]] },
    ],
    { 'tx@': B.SENTENCES, 'wd@': B.WORDS },
  );
  expect(r.of('a1').why).toBe('empty');
  expect(r.of('w1')).toMatchObject({ to: 'word', unit: 'b1' });
});

it('H6 compares a sole morpheme with its word as written', () => {
  const one = (word, morph, gloss) => [
    { id: 'S', anns: [['s1', word, 0, 1000]] },
    { id: 'W', type: 'subdiv', parent: 'S', anns: [['w1', word, 's1']] },
    { id: 'M', type: 'subdiv', parent: 'W', anns: [['m1', morph, 'w1']] },
    ...(gloss ? [{ id: 'G', type: 'assoc', parent: 'M', anns: [['g1', gloss, 'm1']] }] : []),
  ];
  const set = { S: B.SENTENCES, W: B.WORDS, M: B.MORPHEMES, G: B.GLOSSES };
  expect(build(one('s', '-s'), set).of('m1').to).toBe('morpheme');
  expect(build(one('foo', 'foo-'), set).of('m1').to).toBe('morpheme');
  expect(build(one('cat', 'cat'), set).of('m1').why).toBe('sameAsWord');
});

it('H6 keeps a morpheme of marks alone with a value on it, its marks its form', () => {
  const tiers = (morphs, glosses) => [
    { id: 'S', anns: [['s1', 'kaa= =', 0, 1000]] },
    {
      id: 'W',
      type: 'subdiv',
      parent: 'S',
      anns: [
        ['w1', 'kaa=', 's1'],
        ['w2', '=', 's1', 'w1'],
      ],
    },
    {
      id: 'M',
      type: 'subdiv',
      parent: 'W',
      anns: morphs.map(([id, v, w, prev]) => [id, v, w, prev]),
    },
    {
      id: 'G',
      type: 'assoc',
      parent: 'M',
      anns: glosses.map(([id, v, m]) => [id, v, m]),
    },
  ];
  const morphs = [
    ['m1', 'kaa', 'w1'],
    ['m2', '=', 'w1', 'm1'],
    ['m3', '=', 'w2'],
  ];
  const set = { S: B.SENTENCES, W: B.WORDS, M: B.MORPHEMES, G: B.GLOSSES };
  const glossed = build(
    tiers(morphs, [
      ['g1', 'eat', 'm1'],
      ['g2', '3SG', 'm2'],
      ['g3', 'Q', 'm3'],
    ]),
    set,
  );
  const forms = (r) => r.doc.words.map((w) => w.morphemes.map((m) => [m.form, m.morphType]));
  // Each "=" with a gloss: a morpheme whose form is "=", no type read from it,
  // and the sole "=" of the word "=" is not the word again.
  expect(forms(glossed)).toEqual([
    [
      ['kaa', null],
      ['=', null],
    ],
    [['=', null]],
  ]);
  expect(glossed.doc.words[1].morphemes[0].fields).toEqual({ Gloss: 'Q' });
  expect(['m1', 'm2', 'm3'].map((id) => glossed.of(id).to)).toEqual([
    'morpheme',
    'morpheme',
    'morpheme',
  ]);
  // With no value on it, "=" is read as a marker as before.
  const bare = build(tiers(morphs, [['g1', 'eat', 'm1']]), set);
  expect(forms(bare)).toEqual([
    [
      ['kaa', null],
      ['', 'enclitic'],
    ],
    [],
  ]);
  expect(bare.of('m3').why).toBe('sameAsWord');
});

it('M12 names only the speakers stored on an alignment', () => {
  const r = build([{ id: 'tx', participant: 'Ana', anns: [['s1', 'hello', null, null]] }], {
    tx: B.SENTENCES,
  });
  expect(r.of('s1').speaker).toBe('Ana');
  expect(r.stats.speakers).toEqual([]);
});

it('H12 gives two different tiers two keys, the readable keys unchanged', () => {
  const keysOf = (tiers) => [...tierKeys(readEaf(eafXml(tiers, TYPES), 'a.eaf')).values()];
  const child = keysOf([
    { id: 'tx', anns: [['b1', 'x', 0, 1]] },
    { id: 'ft', type: 'assoc', parent: 'tx', anns: [['b2', 'y', 'b1']] },
  ]);
  expect(child).toEqual(['tx', 'tx > ft (Symbolic_Association)']);
  const top = keysOf([{ id: 'tx > ft (Symbolic_Association)', anns: [['a1', 'x', 0, 1]] }]);
  expect(top).toEqual(['tx \\> ft (Symbolic_Association)']);
  const plain = keysOf([{ id: 'a>b', anns: [['c1', 'x', 0, 1]] }]);
  expect(plain).toEqual(['a>b']);
  expect(child).not.toContain(top[0]);
  // A TextGrid tier's name may hold a line break.
  const file = (...ids) => ({
    fileName: ids.join(),
    tiers: ids.map((id) => ({ id, annotations: [] })),
  });
  const [a, b] = [file('a\nb'), file('a', 'b')];
  expect(structuresOf([a, b])).toHaveLength(2);
});

it('M34 keeps both values of a header property named twice, one per line', () => {
  const r = build(
    [{ id: 'tx', anns: [['a1', 'x', 0, 100]] }],
    { tx: B.SENTENCES },
    {
      edit: (x) =>
        x.replace(
          '<HEADER TIME_UNITS="milliseconds"/>',
          '<HEADER TIME_UNITS="milliseconds"><PROPERTY NAME="Notes">First note</PROPERTY><PROPERTY NAME="Notes">Second note</PROPERTY></HEADER>',
        ),
    },
  );
  expect(r.doc.metadata.Notes).toBe('First note\nSecond note');
});

it('M31 moves no time by a TIME_ORIGIN where no recording is attached', () => {
  const r = build(
    [{ id: 'tx', anns: [['a1', 'hola', 1000, 2000]] }],
    { tx: B.SENTENCES },
    {
      edit: (x) =>
        x.replace(
          '<HEADER TIME_UNITS="milliseconds"/>',
          '<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///x/a.wav" MIME_TYPE="audio/x-wav" TIME_ORIGIN="5000"/></HEADER>',
        ),
    },
  );
  expect(r.doc.mediaFile).toBeNull();
  expect(r.doc.alignments[0].timeBegin).toBe(1);
});

it('M30 gives a recording to the file that names it before one only named after it', () => {
  const a = readEaf(eafXml([{ id: 'tx', anns: [['a1', 'x', 0, 100]] }]), 'session.eaf');
  const b = readEaf(
    eafXml([{ id: 'tx', anns: [['a1', 'y', 0, 100]] }]).replace(
      '<HEADER TIME_UNITS="milliseconds"/>',
      '<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///x/session.wav" MIME_TYPE="audio/x-wav"/></HEADER>',
    ),
    'b.eaf',
  );
  const wav = { name: 'session.wav', size: 1, type: 'audio/wav' };
  for (const order of [
    [a, b],
    [b, a],
  ]) {
    const m = matchMediaFiles(order, [wav]);
    expect(m.byFile.get('b.eaf')).toBe(wav);
    expect(m.byFile.has('session.eaf')).toBe(false);
  }
  // Alone, the file named after it takes it.
  const alone = matchMediaFiles([a], [wav]);
  expect(alone.byFile.get('session.eaf')).toBe(wav);
  expect(alone.byOwnName.has('session.eaf')).toBe(true);
});

it('M36 names only the files a change is in, and counts a slot the file lacks once', () => {
  const words = (line) => [
    { id: 'tx', anns: [['s1', line, 0, 1000]] },
    {
      id: 'wd',
      type: 'subdiv',
      parent: 'tx',
      anns: [
        ['w1', 'hola', 's1'],
        ['w2', 'amigos', 's1', 'w1'],
      ],
    },
  ];
  const a = readEaf(eafXml(words('hola amigo'), TYPES), 'A.eaf');
  const b = readEaf(eafXml(words('hola amigos'), TYPES), 'B.eaf');
  const both = buildFromOutcomes([a, b], settingsOf({ tx: B.SENTENCES, wd: B.WORDS }, [a, b]));
  const rebuilt = importChanges(both).find((c) => c.kind === CHANGE.TEXT_FROM_WORDS);
  expect(rebuilt.items[0].files).toEqual(['A.eaf']);
  // One sentence whose end slot the file does not have: one bad time.
  const r = build(
    [
      {
        id: 'tx',
        anns: [
          ['s1', 'x', 0, 1000],
          ['s2', 'y', 2000, 3000],
        ],
      },
    ],
    { tx: B.SENTENCES },
    { edit: (x) => x.replace('TIME_SLOT_REF2="ts2"', 'TIME_SLOT_REF2="tsNONE"') },
  );
  expect(importChanges(r).find((c) => c.kind === CHANGE.BAD_TIMES).n).toBe(1);
});

// A file ELAN makes from a FLEx text lists a sentence's two timed slots
// before its words' unaligned ones, so the last word of a sentence starts at
// a slot listed after the slot it ends at.
it('places a word whose start slot is listed after its end slot', () => {
  const swap = (x) =>
    [
      ['"w1" TIME_SLOT_REF1="ts3"', '"w1" TIME_SLOT_REF1="ts1"'],
      [
        '"w2" TIME_SLOT_REF1="ts5" TIME_SLOT_REF2="ts6"',
        '"w2" TIME_SLOT_REF1="ts4" TIME_SLOT_REF2="ts2"',
      ],
    ].reduce((s, [a, b]) => {
      expect(s).toContain(a);
      return s.replace(a, b);
    }, x);
  const r = build(
    [
      { id: 'S', anns: [['s1', '1', 0, 100]] },
      {
        id: 'W',
        type: 'timesub',
        parent: 'S',
        anns: [
          ['w1', 'a', null, null],
          ['w2', 'b', null, null],
        ],
      },
    ],
    { S: B.SENTENCES, W: B.WORDS },
    { edit: swap },
  );
  expect(['w1', 'w2'].map((id) => r.of(id).unit)).toEqual(['s1', 's1']);
});

it('fills the project’s field tied to an entry key where a Vocabulary Field names the key', () => {
  const tiers = [
    { id: 'S', anns: [['s1', 'cat', 0, 1000]] },
    { id: 'W', type: 'subdiv', parent: 'S', anns: [['w1', 'cat', 's1']] },
    { id: 'M', type: 'subdiv', parent: 'W', anns: [['m1', 'ca', 'w1']] },
    { id: 'P', type: 'assoc', parent: 'M', anns: [['p1', 'n', 'm1']] },
  ];
  const { doc } = build(
    tiers,
    { S: B.SENTENCES, W: B.WORDS, M: B.MORPHEMES, P: { becomes: B.ENTRY, field: 'pos' } },
    { options: { entryTies: { pos: 'POS' } } },
  );
  expect(doc.words[0].morphemes[0].fields).toEqual({ POS: 'n' });
});

it('names the file a change is in where two files carry one document name', () => {
  const named = `<HEADER TIME_UNITS="milliseconds"><PROPERTY NAME="documentName">Story</PROPERTY></HEADER>`;
  const file = (name, second) =>
    readEaf(
      eafXml(
        [
          {
            id: 'tx',
            anns: [
              ['s1', 'uno', 0, 1000],
              ['s2', 'dos', second, 2000],
            ],
          },
        ],
        TYPES,
      ).replace('<HEADER TIME_UNITS="milliseconds"/>', named),
      name,
    );
  const files = [file('story.eaf', 500), file('story-v2.eaf', 1000)];
  const built = buildFromOutcomes(files, settingsOf({ tx: B.SENTENCES }, files), {});
  expect(built.documents.map((d) => d.name)).toEqual(['Story', 'Story']);
  const overlapping = importChanges(built).find((c) => c.kind === CHANGE.OVERLAPPING_TIMES);
  expect(overlapping.items).toEqual([{ names: [], n: 1, files: ['story.eaf'] }]);
});

it('never sums a count said out of the file’s own recordings, and sums a loss of files with other counts', () => {
  const media = `<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///a.wav" MIME_TYPE="audio/x-wav"/><MEDIA_DESCRIPTOR MEDIA_URL="file:///b.wav" MIME_TYPE="audio/x-wav"/></HEADER>`;
  const files = ['1.eaf', '2.eaf', '3.eaf'].map((name, i) =>
    readEaf(
      eafXml(
        [
          {
            id: 'tx',
            anns: [
              ['s0', 'nada', 0, 500],
              ...Array.from({ length: i + 1 }, (_, k) => [`u${k}`, 'uno', null, null]),
            ],
          },
        ],
        TYPES,
      ).replace('<HEADER TIME_UNITS="milliseconds"/>', media),
      name,
    ),
  );
  const m = matchMediaFiles(files, [{ name: 'a.wav', size: 1, type: 'audio/wav' }], {
    shared: true,
  });
  const built = buildFromOutcomes(files, settingsOf({ tx: B.SENTENCES }, files), {
    mediaByFile: m.byFile,
    mediaTracks: m.tracks,
  });
  const kind = (k) => built.losses.filter((l) => l.text.values.change?.kind === k);
  const [chosen, ...more] = kind(CHANGE.RECORDINGS_NOT_CHOSEN);
  expect(more).toEqual([]);
  expect(chosen.text.values).toMatchObject({ n: 1, total: 2, names: 'b.wav' });
  expect(chosen.text.values.change.n).toBe(3);
  expect(chosen.files).toEqual(['1.eaf', '2.eaf', '3.eaf']);
  // One, two and three sentences without a time: one line for the six.
  const untimed = kind(CHANGE.BAD_TIMES);
  expect(untimed.map((l) => [l.text.values.n, l.text.values.change.n])).toEqual([[6, 6]]);
});

it('gives sentences that divide one timed annotation no time, and those of two speakers’ tiers its own', () => {
  const r = build(
    [
      { id: 'par', anns: [['p1', 'all', 0, 10000]] },
      {
        id: 's',
        type: 'subdiv',
        parent: 'par',
        anns: [
          ['s1', 'one two', 'p1'],
          ['s2', 'three four', 'p1', 's1'],
          ['s3', 'five six', 'p1', 's2'],
        ],
      },
    ],
    { par: B.OUT, s: B.SENTENCES },
  );
  expect(r.documents[0].sentences).toHaveLength(3);
  expect(r.documents[0].alignments).toEqual([]);
  expect(importChanges(r).map((c) => [c.kind, c.n])).toEqual([
    [CHANGE.LEFT_OUT, 1],
    [CHANGE.SHARED_TIMES, 3],
  ]);
  const two = build(
    [
      { id: 'par', anns: [['p1', 'all', 0, 10000]] },
      { id: 's@Ana', type: 'assoc', parent: 'par', anns: [['a1', 'uno', 'p1']] },
      { id: 's@Ben', type: 'assoc', parent: 'par', anns: [['b1', 'dos', 'p1']] },
    ],
    { par: B.OUT, 's@': B.SENTENCES },
  );
  expect(two.documents[0].alignments.map((a) => [a.speaker, a.timeBegin, a.timeEnd])).toEqual([
    ['Ana', 0, 10],
    ['Ben', 0, 10],
  ]);
});
