// The owner's rulings of 2026-12-21 (night): Glosses and Morpheme Type are
// one tier each under each tier on Morphemes, a tier under a tier on
// Morphemes is never assigned by a preset, and a tier on Sentences under
// another tier on Sentences is named. By the ELAN structure alone.
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { buildFromOutcomes } from './writeDocuments.js';
import {
  BECOMES as B,
  closedChoices,
  keyGroups,
  sentencesUnderSentences,
  tierKeys,
  twiceOnce,
  withPresets,
} from './settings.js';
import { eafXml, settingsOf } from '../../../../test/elanOutcomes.js';

const TYPES = { sub: 'Symbolic_Subdivision', assoc: 'Symbolic_Association' };

// ELAN's FLEx import shape, one speaker: a sentence "melo tavi" of two
// words, melo of two morphemes, tavi of one, each morpheme with a gloss and
// a type. Invented words.
const speaker = (p, [m1, m2, m3], [g1, g2, g3], at) => [
  { id: `${p}_phrase-txt`, anns: [[`${p}s1`, 'melo tavi', at, at + 1000]] },
  {
    id: `${p}_word-txt`,
    type: 'sub',
    parent: `${p}_phrase-txt`,
    anns: [
      [`${p}w1`, 'melo', `${p}s1`],
      [`${p}w2`, 'tavi', `${p}s1`, `${p}w1`],
    ],
  },
  {
    id: `${p}_morph-txt`,
    type: 'sub',
    parent: `${p}_word-txt`,
    anns: [
      [`${p}m1`, m1, `${p}w1`],
      [`${p}m2`, m2, `${p}w1`, `${p}m1`],
      [`${p}m3`, m3, `${p}w2`],
    ],
  },
  {
    id: `${p}_morph-gls-en`,
    type: 'assoc',
    parent: `${p}_morph-txt`,
    anns: [
      [`${p}g1`, g1, `${p}m1`],
      [`${p}g2`, g2, `${p}m2`],
      [`${p}g3`, g3, `${p}m3`],
    ],
  },
  {
    id: `${p}_morph-type`,
    type: 'assoc',
    parent: `${p}_morph-txt`,
    anns: [
      [`${p}t1`, 'stem', `${p}m1`],
      [`${p}t2`, 'suffix', `${p}m2`],
      [`${p}t3`, 'root', `${p}m3`],
    ],
  },
];
const twoSpeakers = () =>
  readEaf(
    eafXml(
      [
        ...speaker('A', ['mel', '-o', 'tavi'], ['sing', 'PST', 'bird'], 0),
        ...speaker('B', ['mel', '-o', 'tavi'], ['chant', 'PASS', 'oiseau'], 2000),
      ],
      TYPES,
    ),
    'two.eaf',
  );
const key = (file, id) => [...tierKeys(file)].find(([t]) => t.id === id)[1];
const structure = {
  'A_phrase-txt': B.SENTENCES,
  'B_phrase-txt': B.SENTENCES,
  'A_word-txt': B.WORDS,
  'B_word-txt': B.WORDS,
  'A_morph-txt': B.MORPHEMES,
  'B_morph-txt': B.MORPHEMES,
};

describe('Glosses and Morpheme Type, one tier each under each tier on Morphemes', () => {
  it('lets each speaker’s gloss and type tiers under their own morphemes be Glosses and Morpheme Type', () => {
    const f = twoSpeakers();
    const settings = settingsOf(
      {
        ...structure,
        'A_morph-gls-en': B.GLOSSES,
        'B_morph-gls-en': B.GLOSSES,
        'A_morph-type': B.MORPH_TYPE,
        'B_morph-type': B.MORPH_TYPE,
      },
      [f],
    );
    expect(twiceOnce(keyGroups([f]), settings)).toEqual([]);
    // Neither speaker's gloss tier is closed Glosses, nor type tier Morpheme
    // Type. A tier under no tier on Morphemes, such as the sentences, is.
    const closed = closedChoices(keyGroups([f]), settings);
    for (const p of ['A', 'B']) {
      expect(closed.get(key(f, `${p}_morph-gls-en`))?.has(B.GLOSSES)).toBeFalsy();
      expect(closed.get(key(f, `${p}_morph-type`))?.has(B.MORPH_TYPE)).toBeFalsy();
    }
    expect(closed.get(key(f, 'A_phrase-txt')).get(B.GLOSSES)).toEqual({
      other: key(f, 'A_morph-gls-en'),
      under: null,
      loose: key(f, 'A_phrase-txt'),
    });
    const build = buildFromOutcomes([f], settings);
    const [doc] = build.documents;
    expect(doc.body).toBe('melo tavi\nmelo tavi');
    expect(
      doc.words.map((w) => w.morphemes.map((m) => [m.form, m.fields.Gloss, m.morphType])),
    ).toEqual([
      [
        ['mel', 'sing', 'stem'],
        ['o', 'PST', 'suffix'],
      ],
      [['tavi', 'bird', 'root']],
      [
        ['mel', 'chant', 'stem'],
        ['o', 'PASS', 'suffix'],
      ],
      [['tavi', 'oiseau', 'root']],
    ]);
    expect(build.outcomes.filter((o) => !o.to)).toEqual([]);
  });

  it('still refuses two gloss tiers under the same tier on Morphemes, naming that tier', () => {
    const f = twoSpeakers();
    const settings = settingsOf(
      { ...structure, 'A_morph-gls-en': B.GLOSSES, 'A_morph-type': B.GLOSSES },
      [f],
    );
    const gls = key(f, 'A_morph-gls-en');
    const type = key(f, 'A_morph-type');
    const mb = key(f, 'A_morph-txt');
    expect(twiceOnce(keyGroups([f]), settings)).toEqual([
      { group: 0, becomes: B.GLOSSES, keys: [gls, type], under: mb, loose: [] },
    ]);
    const closed = closedChoices(
      keyGroups([f]),
      settingsOf({ ...structure, 'A_morph-gls-en': B.GLOSSES }, [f]),
    );
    expect(closed.get(type)).toEqual(
      new Map([[B.GLOSSES, { other: gls, under: mb, loose: null }]]),
    );
    // B's tiers lie under B's morphemes: open to them.
    expect(closed.has(key(f, 'B_morph-gls-en'))).toBe(false);
    expect(closed.has(key(f, 'B_morph-type'))).toBe(false);
  });

  it('takes a gloss tier under no tier on Morphemes as able to reach every morpheme: one only in its pattern', () => {
    const f = twoSpeakers();
    // The morphemes not assigned yet: no gloss tier is under a tier on
    // Morphemes, so the two are refused, as one pattern's tiers were before.
    const settings = settingsOf({ 'A_morph-gls-en': B.GLOSSES, 'B_morph-gls-en': B.GLOSSES }, [f]);
    const a = key(f, 'A_morph-gls-en');
    const b = key(f, 'B_morph-gls-en');
    expect(twiceOnce(keyGroups([f]), settings)).toEqual([
      { group: 0, becomes: B.GLOSSES, keys: [a, b], under: null, loose: [a, b] },
    ]);
    // One speaker's morphemes assigned: B's gloss tier is still under none.
    const half = settingsOf({ 'A_morph-txt': B.MORPHEMES, 'A_morph-gls-en': B.GLOSSES }, [f]);
    expect(closedChoices(keyGroups([f]), half).get(b)).toEqual(
      new Map([[B.GLOSSES, { other: a, under: null, loose: b }]]),
    );
  });

  it('never refuses a tier against itself, the tiers of several speakers that are one tier', () => {
    const f = readEaf(
      eafXml(
        [
          { id: 'tx@A', anns: [['s1', 'a', 0, 1000]] },
          { id: 'mb@A', type: 'sub', parent: 'tx@A', anns: [['m1', 'a', 's1']] },
          { id: 'ge@A', type: 'assoc', parent: 'mb@A', anns: [['g1', 'A', 'm1']] },
          { id: 'tx@B', anns: [['s2', 'b', 2000, 3000]] },
          { id: 'mb@B', type: 'sub', parent: 'tx@B', anns: [['m2', 'b', 's2']] },
          { id: 'ge@B', type: 'assoc', parent: 'mb@B', anns: [['g2', 'B', 'm2']] },
        ],
        TYPES,
      ),
      'one.eaf',
    );
    const settings = settingsOf({ 'ge@': B.GLOSSES }, [f]);
    expect(twiceOnce(keyGroups([f]), settings)).toEqual([]);
    expect(closedChoices(keyGroups([f]), settings).has(key(f, 'ge@A'))).toBe(false);
  });
});

describe('no preset for a tier under a tier on Morphemes', () => {
  it('leaves the gloss and type tiers unassigned when their parent is on Morphemes', () => {
    const f = twoSpeakers();
    const settings = withPresets([f], settingsOf(structure, [f]));
    for (const id of ['A_morph-gls-en', 'A_morph-type', 'B_morph-gls-en', 'B_morph-type'])
      expect(settings.has(key(f, id))).toBe(false);
  });

  it('keeps the presets of a tier under a word or a sentence, and of an empty tier', () => {
    const f = readEaf(
      eafXml(
        [
          { id: 'tx', anns: [['s1', 'melo', 0, 1000]] },
          { id: 'ft', type: 'assoc', parent: 'tx', anns: [['f1', 'it sang', 's1']] },
          { id: 'wd', type: 'sub', parent: 'tx', anns: [['w1', 'melo', 's1']] },
          { id: 'pos', type: 'assoc', parent: 'wd', anns: [['p1', 'v', 'w1']] },
          { id: 'mb', type: 'sub', parent: 'wd', anns: [['m1', 'melo', 'w1']] },
          { id: 'ge', type: 'assoc', parent: 'mb', anns: [['g1', 'sing', 'm1']] },
          { id: 'note', type: 'assoc', parent: 'ge', anns: [['n1', 'x', 'g1']] },
          { id: 'blank', type: 'assoc', parent: 'mb', anns: [] },
        ],
        TYPES,
      ),
      'p.eaf',
    );
    const s = withPresets([f], settingsOf({ tx: B.SENTENCES, wd: B.WORDS, mb: B.MORPHEMES }, [f]));
    expect(s.get(key(f, 'ft'))).toEqual({ becomes: B.ON_SENTENCE, field: 'ft' });
    expect(s.get(key(f, 'pos'))).toEqual({ becomes: B.ON_WORD, field: 'pos' });
    expect(s.has(key(f, 'ge'))).toBe(false);
    // Under ge, which is under mb: not assigned either, whatever ge becomes.
    expect(s.has(key(f, 'note'))).toBe(false);
    const glossed = withPresets(
      [f],
      settingsOf({ tx: B.SENTENCES, wd: B.WORDS, mb: B.MORPHEMES, ge: B.GLOSSES }, [f]),
    );
    expect(glossed.has(key(f, 'note'))).toBe(false);
    expect(s.get(key(f, 'blank'))).toEqual({ becomes: B.OUT });
  });
});

describe('sentencesUnderSentences', () => {
  const file = () =>
    readEaf(
      eafXml(
        [
          { id: 'tx', anns: [['s1', 'melo tavi', 0, 1000]] },
          { id: 'tx2', type: 'assoc', parent: 'tx', anns: [['t1', 'melo tavi', 's1']] },
          { id: 'ft', type: 'assoc', parent: 'tx2', anns: [['f1', 'the bird sang', 't1']] },
          { id: 'other', anns: [['o1', 'kua', 0, 1000]] },
        ],
        TYPES,
      ),
      'd.eaf',
    );

  it('gives each pair of tiers on Sentences one under the other, by key, and nothing for tiers side by side', () => {
    const f = file();
    expect(
      sentencesUnderSentences([f], settingsOf({ tx: B.SENTENCES, other: B.SENTENCES }, [f])),
    ).toEqual([]);
    expect(
      sentencesUnderSentences([f], settingsOf({ tx: B.SENTENCES, tx2: B.SENTENCES }, [f])),
    ).toEqual([{ key: key(f, 'tx2'), over: 'tx' }]);
    // A tier between them on something else changes nothing.
    expect(
      sentencesUnderSentences(
        [f],
        settingsOf({ tx: B.SENTENCES, tx2: B.ON_SENTENCE, ft: B.SENTENCES }, [f]),
      ),
    ).toEqual([{ key: key(f, 'ft'), over: 'tx' }]);
  });

  it('says a pair once for every file that has it, and every pair of three tiers one under another', () => {
    const f = file();
    const g = { ...file(), fileName: 'e.eaf' };
    const all = settingsOf({ tx: B.SENTENCES, tx2: B.SENTENCES, ft: B.SENTENCES }, [f]);
    expect(sentencesUnderSentences([f, g], all)).toEqual([
      { key: key(f, 'tx2'), over: 'tx' },
      { key: key(f, 'ft'), over: key(f, 'tx2') },
      { key: key(f, 'ft'), over: 'tx' },
    ]);
  });
});
