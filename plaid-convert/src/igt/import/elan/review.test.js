// The verified findings of the outside review of 2026-12-21 (H1 to H12, M1
// to M13), each its verifier's repro, now passing the right way.
import { expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { buildFromOutcomes } from './writeDocuments.js';
import { BECOMES as B, withPresets } from './settings.js';
import { eafXml, settingsOf } from '../../../../test/elanOutcomes.js';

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
