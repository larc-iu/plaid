// The verified findings of the outside review of 2026-12-21 (H1 to H12, M1
// to M13), each its verifier's repro, now passing the right way.
import { expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { buildFromOutcomes } from './writeDocuments.js';
import { BECOMES as B, withPresets } from './settings.js';
import { eafXml, settingsOf } from '../../../../test/elanOutcomes.js';
import { METADATA_STRING_LENGTH as L } from '../coreLimits.js';
import { countsOf } from './counts.js';
import { CHANGE, importChanges } from './changes.js';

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

it('H8 orders a timed word and a symbolic word by the times placement reads', () => {
  const r = build(
    [
      { id: 'S', anns: [['s1', 'red bird', 0, 2000]] },
      { id: 'W1', anns: [['w1', 'bird', 1000, 2000]] },
      { id: 'R', anns: [['r1', 'r1', 0, 1000]] },
      { id: 'W2', type: 'assoc', parent: 'R', anns: [['w2', 'red', 'r1']] },
    ],
    { S: B.SENTENCES, W1: B.WORDS, R: B.OUT, W2: B.WORDS },
  );
  expect([r.of('w2').order, r.of('w1').order]).toEqual([0, 1]);
  expect(r.doc.body).toBe('red bird');
  expect(r.of('s1').text).toBe('line');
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
