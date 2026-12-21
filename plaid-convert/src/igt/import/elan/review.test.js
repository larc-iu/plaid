// The verified findings of the outside review of 2026-12-21 (H1 to H12, M1
// to M13), each its verifier's repro, now passing the right way.
import { expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { buildFromOutcomes } from './writeDocuments.js';
import { BECOMES as B, withPresets } from './settings.js';
import { eafXml, settingsOf } from '../../../../test/elanOutcomes.js';
import { METADATA_STRING_LENGTH as L } from '../coreLimits.js';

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
