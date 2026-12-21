// The one list (outcomes.js) and its placing (place.js), rule by rule, on
// small made-up files.
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { readSubtitles } from '../subtitles/readSubtitles.js';
import { LOST, REASONS, UNIT_OF, outcomesOf, outcomesOfFile } from './outcomes.js';
import { METADATA_STRING_LENGTH } from '../coreLimits.js';
import { linkParents, placeAmong, sourceOf, timesOf } from './place.js';
import {
  BECOMES as B,
  KIND,
  fieldOf,
  leaveOutRest,
  tierKeys,
  tierName,
  withPresets,
  speakerNamed,
  speakerNames,
  withNameOf,
  withRename,
  withSpeaker,
  RENAMES,
} from './settings.js';
import { writeDocuments } from './writeDocuments.js';
import { countsOf, filesWithoutSentences } from './counts.js';
import { eafXml, settingsOf } from '../../../../test/elanOutcomes.js';

const run = (tiers, settings, types, options) => {
  const file = readEaf(eafXml(tiers, types), 'a.eaf');
  const outs = outcomesOf([file], settingsOf(settings, [file]), options);
  const of = (id) => outs.find((o) => o.ann === id);
  const at = (id) => {
    const o = of(id);
    return o.to ? [o.to, o.unit] : [null, o.why];
  };
  return { file, outs, of, at };
};

const TYPES = {
  assoc: 'Symbolic_Association',
  subdiv: 'Symbolic_Subdivision',
  incl: 'Included_In',
  timesub: 'Time_Subdivision',
};

describe('placing by times', () => {
  it('puts a value on a unit of its very times, and one over two units in none', () => {
    const { at } = run(
      [
        {
          id: 'tx',
          anns: [
            ['s1', 'a b', 0, 1000],
            ['s2', 'c d', 1000, 2000],
          ],
        },
        {
          id: 'ft',
          anns: [
            ['f1', 'one', 0, 1000],
            ['f2', 'both', 0, 2000],
            ['f3', 'in', 1100, 1900],
          ],
        },
      ],
      { tx: B.SENTENCES, ft: B.ON_SENTENCE },
    );
    expect(at('f1')).toEqual(['sentenceField', 's1']);
    expect(at('f2')).toEqual([null, 'over']);
    expect(at('f3')).toEqual(['sentenceField', 's2']);
  });

  it('counts two units on the same times as two, and gives a value on both of them to none (A-H6, ties)', () => {
    const { at } = run(
      [
        { id: 'tx', anns: [['s1', 'a', 0, 1000]] },
        { id: 'tl', anns: [['t1', 'b', 0, 1000]] },
        {
          id: 'ft',
          anns: [
            ['f1', 'x', 0, 1000],
            ['f2', 'y', 0, 1100],
          ],
        },
      ],
      { tx: B.SENTENCES, tl: B.SENTENCES, ft: B.ON_SENTENCE },
    );
    // Two sentences of the same times both take f1: a tie, in neither.
    expect(at('f1')).toEqual([null, 'over']);
    expect(at('f2')).toEqual([null, 'over']);
  });

  it('puts a speaker’s value on that speaker’s unit, and only there', () => {
    const { at } = run(
      [
        {
          id: 'tx@Ana',
          anns: [
            ['a1', 'ana long', 0, 4000],
            ['a2', 'a', 7000, 7100],
            ['a3', 'b', 7100, 7300],
          ],
        },
        {
          id: 'tx@Ben',
          anns: [
            ['b1', 'ben', 1000, 1900],
            ['b2', 'ben2', 5000, 6000],
          ],
        },
        { id: 'ft@Ana', anns: [['fa', 'Ana’s', 1200, 1800]] },
        {
          id: 'ft@Ben',
          anns: [
            ['fb', 'Ben’s', 3000, 3500],
            ['fb2', 'exact Ana', 0, 4000],
            ['fb3', 'over Ana', 7000, 7300],
          ],
        },
      ],
      { 'tx@': B.SENTENCES, 'ft@': B.ON_SENTENCE },
    );
    // Ana's value in Ben's shorter sentence still goes on Ana's.
    expect(at('fa')).toEqual(['sentenceField', 'a1']);
    // Ben has sentences: his values go on none of Ana's, even on its very times.
    expect(at('fb')).toEqual([null, 'otherSpeaker']);
    expect(at('fb2')).toEqual([null, 'otherSpeaker']);
    // Over two of Ana's but in one of them by its midpoint: still hers.
    expect(at('fb3')).toEqual([null, 'otherSpeaker']);
  });

  it('puts a value of no speaker, or of a speaker with no units, on the shortest unit (rule M)', () => {
    const { at } = run(
      [
        { id: 'tx@Ana', anns: [['a1', 'ana', 0, 4000]] },
        { id: 'tx@Ben', anns: [['b1', 'ben', 1000, 2000]] },
        { id: 'note', anns: [['n1', 'x', 1200, 1800]] },
        {
          id: 'note@Cy',
          anns: [
            ['c1', 'y', 1200, 1800],
            ['c2', 'z', 3000, 3500],
          ],
        },
      ],
      { 'tx@': B.SENTENCES, note: B.ON_SENTENCE, 'note@': B.ON_SENTENCE },
    );
    expect(at('n1')).toEqual(['sentenceField', 'b1']);
    expect(at('c1')).toEqual(['sentenceField', 'b1']);
    expect(at('c2')).toEqual(['sentenceField', 'a1']);
  });

  it('holds an instant in (start, end]: on a boundary the unit that ends there (edge ruling 2)', () => {
    const { at } = run(
      [
        {
          id: 'tx',
          anns: [
            ['s1', 'a', 0, 1000],
            ['s2', 'b', 1000, 2000],
          ],
        },
        {
          id: 'pt',
          anns: [
            ['p1', 'x', 1000, 1000],
            ['p2', 'y', 0, 0],
            ['p3', 'z', 2500, 2500],
            ['p4', 'v', 900, 1100],
          ],
        },
      ],
      { tx: B.SENTENCES, pt: B.ON_SENTENCE },
    );
    expect(at('p1')).toEqual(['sentenceField', 's1']);
    expect(at('p2')).toEqual([null, 'noUnit']);
    expect(at('p3')).toEqual([null, 'noUnit']);
    // A midpoint on the end of one and the start of the next.
    expect(at('p4')).toEqual(['sentenceField', 's1']);
  });

  it('placeAmong gives no unit to a value with no times', () => {
    const among = placeAmong([{ ann: 'u', speaker: '', begin: 0, end: 10 }]);
    expect(among(null)).toEqual({ why: 'noUnit' });
    expect(among({ begin: 2, end: 4 })).toEqual({ unit: 'u' });
  });
});

describe('placing by links', () => {
  // A Toolbox file: words under the sentence, morphemes under the words,
  // glosses under those, a translation on the sentence.
  const toolbox = [
    { id: 'tx', anns: [['s1', 'los perros', 0, 2000]] },
    { id: 'ft', type: 'assoc', parent: 'tx', anns: [['f1', 'the dogs', 's1']] },
    {
      id: 'wd',
      type: 'subdiv',
      parent: 'tx',
      anns: [
        ['w1', 'los', 's1'],
        ['w2', 'perros', 's1', 'w1'],
      ],
    },
    {
      id: 'mb',
      type: 'subdiv',
      parent: 'wd',
      anns: [
        ['m1', 'los', 'w1'],
        ['m2', 'perro', 'w2'],
        ['m3', '-s', 'w2', 'm2'],
      ],
    },
    {
      id: 'ge',
      type: 'assoc',
      parent: 'mb',
      anns: [
        ['g1', 'the', 'm1'],
        ['g2', 'dog', 'm2'],
        ['g3', 'PL', 'm3'],
      ],
    },
  ];

  it('follows ELAN’s links to the first unit', () => {
    const { at, of } = run(
      toolbox,
      { tx: B.SENTENCES, ft: B.ON_SENTENCE, wd: B.WORDS, mb: B.MORPHEMES, ge: B.GLOSSES },
      TYPES,
    );
    expect(at('w2')).toEqual(['word', 's1']);
    expect(at('m3')).toEqual(['morpheme', 'w2']);
    expect(at('g3')).toEqual(['morphemeField', 'm3']);
    expect(at('f1')).toEqual(['sentenceField', 's1']);
    expect(of('s1').text).toBe('line');
    // The only morpheme of "los" is "los" again, with a gloss: kept.
    expect(at('m1')).toEqual(['morpheme', 'w1']);
  });

  it('climbs past units of another level, then places by times (edge ruling 1)', () => {
    const { at } = run(
      toolbox,
      { tx: B.SENTENCES, ft: B.OUT, wd: B.OUT, mb: B.MORPHEMES, ge: B.ON_MORPHEME },
      TYPES,
    );
    expect(at('m2')).toEqual([null, 'noUnit']);
    expect(at('g2')).toEqual([null, 'noUnit']);
    expect(at('w1')).toEqual([null, 'leftOut']);
    // A value on each sentence under a word climbs past the word.
    const under = [
      ...toolbox,
      { id: 'nt', type: 'assoc', parent: 'wd', anns: [['n1', 'note', 'w2']] },
    ];
    const { at: at2 } = run(under, { tx: B.SENTENCES, wd: B.WORDS, nt: B.ON_SENTENCE }, TYPES);
    expect(at2('n1')).toEqual(['sentenceField', 's1']);
  });

  it('gives no unit to a morpheme under a blank word, which has no times of its own (A-H2)', () => {
    const tiers = toolbox.map((t) =>
      t.id === 'wd'
        ? {
            ...t,
            anns: [
              ['w1', 'los', 's1'],
              ['w2', '', 's1', 'w1'],
            ],
          }
        : t,
    );
    const { at } = run(
      tiers,
      { tx: B.SENTENCES, ft: B.OUT, wd: B.WORDS, mb: B.MORPHEMES, ge: B.GLOSSES },
      TYPES,
    );
    expect(at('w2')).toEqual([null, 'empty']);
    expect(at('m2')).toEqual([null, 'noUnit']);
    expect(at('g2')).toEqual([null, 'noUnit']);
  });

  it('places words in time under their sentence, and untimed subdivisions by their slots', () => {
    const ann = (id, value, s1, s2) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT><HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2000"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="3000"/><TIME_SLOT TIME_SLOT_ID="t5"/><TIME_SLOT TIME_SLOT_ID="t6"/><TIME_SLOT TIME_SLOT_ID="t7" TIME_VALUE="5000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="top">${ann('s1', 'ko lo', 't1', 't3')}${ann('s2', 'pa mi su', 't4', 't7')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="timesub" PARENT_REF="tx">${ann('w1', 'ko', 't1', 't2')}${ann('w2', 'lo', 't2', 't3')}${ann('w3', 'pa', 't4', 't5')}${ann('w4', 'mi', 't5', 't6')}${ann('w5', 'su', 't6', 't7')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="timesub" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
    const u = readEaf(xml, 'u.eaf');
    const outs = outcomesOf([u], settingsOf({ tx: B.SENTENCES, wd: B.WORDS }, [u]));
    expect(outs.filter((o) => o.to === 'word').map((o) => [o.ann, o.unit, o.ownTimes])).toEqual([
      ['w1', 's1', false],
      ['w2', 's1', false],
      ['w3', 's2', false],
      ['w4', 's2', false],
      ['w5', 's2', false],
    ]);
  });

  it('imports no untimed subdivision whose slots lie in two parent annotations (edge ruling 8)', () => {
    const ann = (id, value, s1, s2) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT><HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2"/><TIME_SLOT TIME_SLOT_ID="t3"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="2000"/><TIME_SLOT TIME_SLOT_ID="t5" TIME_VALUE="5000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="top">${ann('s1', 'ko', 't1', 't4')}${ann('s2', 'lo', 't2', 't5')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="timesub" PARENT_REF="tx">${ann('w1', 'ko', 't2', 't3')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="timesub" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
    const u = readEaf(xml, 'u.eaf');
    const outs = outcomesOf([u], settingsOf({ tx: B.SENTENCES, wd: B.WORDS }, [u]));
    expect(outs.find((o) => o.ann === 'w1')).toMatchObject({ to: null, why: 'noUnit' });
  });

  // ELAN links an untimed subdivision by the chain of shared slots from its
  // parent's start slot, whatever order TIME_ORDER lists the slots in
  // (H-PLACE-1, the review's MEDIUM-1).
  const slotted = (slots, tiers) => {
    const ann = ([id, value, s1, s2]) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t${s1}" TIME_SLOT_REF2="t${s2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT><HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map((v, i) => `<TIME_SLOT TIME_SLOT_ID="t${i + 1}"${v == null ? '' : ` TIME_VALUE="${v}"`}/>`).join('')}</TIME_ORDER>
${tiers.map((t) => `<TIER TIER_ID="${t.id}" LINGUISTIC_TYPE_REF="${t.parent ? 'timesub' : 'top'}"${t.parent ? ` PARENT_REF="${t.parent}"` : ''}>${t.anns.map(ann).join('')}</TIER>`).join('\n')}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="timesub" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
    const file = readEaf(xml, 'u.eaf');
    const byId = new Map(file.tiers.flatMap((t) => t.annotations.map((a) => [a.id, a])));
    const links = linkParents(file, byId);
    return Object.fromEntries([...byId].map(([id, a]) => [id, links.get(a)?.id ?? null]));
  };

  it('links nested untimed subdivisions by their chains in the FLEx slot layout (H-PLACE-1)', () => {
    // Each sentence's timed slots first, its inner untimed slots after.
    const got = slotted(
      [0, 3000, null, null, null, 3000, 5000, null],
      [
        {
          id: 'S',
          anns: [
            ['s1', '1', 1, 2],
            ['s2', '2', 6, 7],
          ],
        },
        {
          id: 'W',
          parent: 'S',
          anns: [
            ['w1', 'tavi', 1, 3],
            ['w2', 'suli', 3, 2],
            ['w3', 'moku', 6, 7],
          ],
        },
        {
          id: 'M',
          parent: 'W',
          anns: [
            ['m1', 'tav', 1, 4],
            ['m2', '-i', 4, 3],
            ['m3', 'su', 3, 5],
            ['m4', '-li', 5, 2],
            ['m5', 'mo', 6, 8],
            ['m6', '-ku', 8, 7],
          ],
        },
      ],
    );
    expect(got).toMatchObject({
      w1: 's1',
      w2: 's1',
      w3: 's2',
      m1: 'w1',
      m2: 'w1',
      m3: 'w2',
      m4: 'w2',
      m5: 'w3',
      m6: 'w3',
    });
  });

  it('links untimed words by their chains however TIME_ORDER lists their slots (MEDIUM-1)', () => {
    // Every timed slot first, then every untimed one.
    expect(
      slotted(
        [0, 1000, 1000, 2000, null, null, null],
        [
          {
            id: 'S',
            anns: [
              ['s1', '1', 1, 2],
              ['s2', '2', 3, 4],
            ],
          },
          {
            id: 'W',
            parent: 'S',
            anns: [
              ['a', 'a', 1, 5],
              ['b', 'b', 5, 6],
              ['c', 'c', 6, 2],
              ['d', 'd', 3, 7],
              ['e', 'e', 7, 4],
            ],
          },
        ],
      ),
    ).toMatchObject({ a: 's1', b: 's1', c: 's1', d: 's2', e: 's2' });
    // A word of sentence 1 split later, its new slot listed last.
    expect(
      slotted(
        [0, 1000, null, null, null, 1000, 2000, null, null],
        [
          {
            id: 'S',
            anns: [
              ['s1', '1', 1, 2],
              ['s2', '2', 6, 7],
            ],
          },
          {
            id: 'W',
            parent: 'S',
            anns: [
              ['a', 'a', 1, 3],
              ['b1', 'b1', 3, 9],
              ['b2', 'b2', 9, 4],
              ['c', 'c', 4, 5],
              ['d', 'd', 5, 2],
              ['e', 'e', 6, 8],
              ['f', 'f', 8, 7],
            ],
          },
        ],
      ),
    ).toMatchObject({ a: 's1', b1: 's1', b2: 's1', c: 's1', d: 's1', e: 's2', f: 's2' });
    // A reversed pair no chain reaches, and a chain that stops short.
    expect(
      slotted(
        [0, 1000, null, null, null, 1000, 2000],
        [
          {
            id: 'S',
            anns: [
              ['s1', '1', 1, 2],
              ['s2', '2', 6, 7],
            ],
          },
          {
            id: 'W',
            parent: 'S',
            anns: [
              ['a', 'a', 1, 3],
              ['b', 'b', 3, 4],
              ['x', 'x', 5, 4],
            ],
          },
        ],
      ),
    ).toMatchObject({ a: 's1', b: 's1', x: null });
  });

  it('links a timed child to the one parent its shared slots chain it to, even where its times tie (MEDIUM-1)', () => {
    // Three zero-length parents at 1000 on slots of their own, each with a
    // timed child on its very slots: the times tie, the slots do not.
    expect(
      slotted(
        [0, 1000, 1000, 1000],
        [
          {
            id: 'P',
            anns: [
              ['p1', '1', 1, 2],
              ['p2', '2', 2, 3],
              ['p3', '3', 3, 4],
            ],
          },
          {
            id: 'S',
            parent: 'P',
            anns: [
              ['s2', 'b', 2, 3],
              ['s3', 'c', 3, 4],
            ],
          },
        ],
      ),
    ).toMatchObject({ s2: 'p2', s3: 'p3' });
    // A parent of 0 to 1000 whose chain goes on through a child of zero
    // length at 1000 to its end slot, then a zero-length parent at 1000.
    // The untimed words under the zero-length children follow them.
    expect(
      slotted(
        [0, 1000, 1000, 1000, null, null],
        [
          {
            id: 'A',
            anns: [
              ['a1', '1', 1, 3],
              ['a2', '2', 3, 4],
            ],
          },
          {
            id: 'I',
            parent: 'A',
            anns: [
              ['i1', 'x', 1, 2],
              ['i2', 'y', 2, 3],
              ['i3', 'z', 3, 4],
            ],
          },
          {
            id: 'W',
            parent: 'I',
            anns: [
              ['w1', 'u', 2, 5],
              ['w2', 'v', 5, 3],
              ['w3', 'w', 3, 6],
              ['w4', 'q', 6, 4],
            ],
          },
        ],
      ),
    ).toMatchObject({ i1: 'a1', i2: 'a1', i3: 'a2', w1: 'i2', w2: 'i2', w3: 'i3', w4: 'i3' });
  });

  it('places by its times a tier linked under a tier that is not a unit (ruling 2)', () => {
    // DoReCo: the numbers "ref" on top, the transcription "tx" and the
    // words "wd" both under it, "tx" the sentences.
    const { at, of, file } = run(
      [
        {
          id: 'ref',
          anns: [
            ['r1', '0001', 0, 1000],
            ['r2', '0002', 1000, 2000],
          ],
        },
        {
          id: 'tx',
          type: 'assoc',
          parent: 'ref',
          anns: [
            ['t1', 'a b', 'r1'],
            ['t2', 'c', 'r2'],
          ],
        },
        {
          id: 'wd',
          type: 'incl',
          parent: 'ref',
          anns: [
            ['w1', 'a', 0, 500],
            ['w2', 'b', 500, 1000],
            ['w3', 'c', 1000, 2000],
          ],
        },
      ],
      { ref: B.OUT, tx: B.SENTENCES, wd: B.WORDS },
      TYPES,
    );
    expect(at('w2')).toEqual(['word', 't1']);
    expect(at('w3')).toEqual(['word', 't2']);
    expect(of('w1').ownTimes).toBe(true);
    expect(at('r1')).toEqual([null, 'leftOut']);
    // A sentence of reference annotations has the times of what it refers to.
    const byId = new Map(file.tiers.flatMap((t) => t.annotations.map((a) => [a.id, a])));
    expect(timesOf(byId, byId.get('t2'))).toEqual({ begin: 1000000, end: 2000000 });
    expect(sourceOf(byId, byId.get('t2')).id).toBe('r2');
    expect(linkParents(file, byId).get(byId.get('w3')).id).toBe('r2');
  });

  it('gives a part with no times its nearest linked ancestor’s, where no link meets the level (the links ruling)', () => {
    // DoReCo with no word times: "wd" divides the numbers "ref", which are
    // left out, and "tx" stands for "ref". The words take ref's times.
    const tiers = [
      {
        id: 'ref',
        anns: [
          ['r1', '0001', 0, 1000],
          ['r2', '0002', 1000, 2000],
        ],
      },
      {
        id: 'tx',
        type: 'assoc',
        parent: 'ref',
        anns: [
          ['t1', 'a b', 'r1'],
          ['t2', 'c', 'r2'],
        ],
      },
      {
        id: 'wd',
        type: 'subdiv',
        parent: 'ref',
        anns: [
          ['w1', 'a', 'r1'],
          ['w2', 'b', 'r1', 'w1'],
          ['w3', 'c', 'r2'],
        ],
      },
      { id: 'mb', type: 'subdiv', parent: 'wd', anns: [['m3', 'c', 'w3']] },
    ];
    const { at } = run(tiers, { ref: B.OUT, tx: B.SENTENCES, wd: B.WORDS, mb: B.MORPHEMES }, TYPES);
    expect(at('w1')).toEqual(['word', 't1']);
    expect(at('w2')).toEqual(['word', 't1']);
    expect(at('w3')).toEqual(['word', 't2']);
    expect(at('m3')).toEqual([null, 'sameAsWord']);
    // A link that meets a tier set to the level decides, even where that
    // annotation is not imported: no fallback by times.
    const blank = tiers.map((t) =>
      t.id === 'wd'
        ? {
            ...t,
            anns: [
              ['w1', 'a', 'r1'],
              ['w2', 'b', 'r1', 'w1'],
              ['w3', '', 'r2'],
            ],
          }
        : t,
    );
    const { at: at2 } = run(
      blank,
      { ref: B.OUT, tx: B.SENTENCES, wd: B.WORDS, mb: B.MORPHEMES },
      TYPES,
    );
    expect(at2('w3')).toEqual([null, 'empty']);
    expect(at2('m3')).toEqual([null, 'noUnit']);
  });

  it('gives no unit to a reference to an annotation the file does not have', () => {
    const { at } = run(
      [
        { id: 'tx', anns: [['s1', 'a', 0, 1000]] },
        { id: 'ft', type: 'assoc', parent: 'tx', anns: [['f1', 'x', 'nope']] },
      ],
      { tx: B.SENTENCES, ft: B.ON_SENTENCE },
      TYPES,
    );
    expect(at('f1')).toEqual([null, 'noUnit']);
  });
});

describe('sentences', () => {
  it('makes a blank sentence of its words, and leaves one with none empty', () => {
    const { at, of } = run(
      [
        {
          id: 'tx',
          anns: [
            ['s1', '', 0, 1000],
            ['s2', '', 1000, 2000],
            ['s3', 'x', 2000, 3000],
          ],
        },
        {
          id: 'wd',
          anns: [
            ['w1', 'ko', 0, 500],
            ['w2', 'lo', 500, 1000],
          ],
        },
        { id: 'ft', type: 'assoc', parent: 'tx', anns: [['f2', 'lost', 's2']] },
      ],
      { tx: B.SENTENCES, wd: B.WORDS, ft: B.ON_SENTENCE },
      TYPES,
    );
    expect(at('s1')).toEqual(['sentence', 's1']);
    expect(of('s1').text).toBe('words');
    expect(at('s2')).toEqual([null, 'empty']);
    // A value under an empty sentence climbs past it, and finds none by times.
    expect(at('f2')).toEqual([null, 'noUnit']);
    expect(of('s3').text).toBe('line');
  });

  it('keeps its line where its words are found in it, else makes it of its words', () => {
    const { of } = run(
      [
        {
          id: 'tx',
          anns: [
            ['s1', 'Hello, world.', 0, 1000],
            ['s2', '0001', 1000, 2000],
          ],
        },
        {
          id: 'wd',
          type: 'subdiv',
          parent: 'tx',
          anns: [
            ['w1', 'Hello', 's1'],
            ['w2', 'world', 's1', 'w1'],
            ['w3', 'ko', 's2'],
          ],
        },
      ],
      { tx: B.SENTENCES, wd: B.WORDS },
      TYPES,
    );
    expect([of('s1').text, of('s2').text]).toEqual(['line', 'words']);
  });

  it('imports two tiers both set to Sentences, each annotation a sentence', () => {
    const { outs, at } = run(
      [
        { id: 'tx', anns: [['s1', 'a', 0, 1000]] },
        { id: 'ft', type: 'assoc', parent: 'tx', anns: [['f1', 'the a', 's1']] },
      ],
      { tx: B.SENTENCES, ft: B.SENTENCES },
      TYPES,
    );
    expect(at('f1')).toEqual(['sentence', 'f1']);
    expect(outs.filter((o) => o.to === 'sentence')).toHaveLength(2);
  });

  it('gives the sentences of two or more speakerless tiers set to Sentences each its tier’s name as speaker (RP37 H1, RP39 H4)', () => {
    // PCSD's shape: a tier per speaker named for them, no PARTICIPANT, a
    // translation of each, and a note of one speaker's inside the other's.
    const { of, at } = run(
      [
        { id: 'Grace', anns: [['g1', 'long one', 0, 4000]] },
        { id: 'Ana', anns: [['a1', 'short', 1000, 2000]] },
        { id: 'Grace-en', type: 'incl', anns: [['ge1', 'in Grace', 1200, 1400]] },
      ],
      { Grace: B.SENTENCES, Ana: B.SENTENCES, 'Grace-en': B.ON_SENTENCE },
      TYPES,
    );
    expect([of('g1').speaker, of('a1').speaker]).toEqual(['Grace', 'Ana']);
    // A value of no speaker still goes on the shortest unit (rule M).
    expect(at('ge1')).toEqual(['sentenceField', 'a1']);
    // One such tier: its sentences keep no speaker.
    const one = run([{ id: 'Grace', anns: [['g1', 'x', 0, 1000]] }], { Grace: B.SENTENCES });
    expect(one.of('g1').speaker).toBe('');
  });

  it('keeps the speaker of a tier with one, beside speakerless tiers set to Sentences', () => {
    const { of } = run(
      [
        { id: 'tx@A', anns: [['s1', 'a', 0, 1000]] },
        { id: 'Bo', anns: [['b1', 'b', 1000, 2000]] },
        { id: 'Cy', anns: [['c1', 'c', 2000, 3000]] },
      ],
      { 'tx@': B.SENTENCES, Bo: B.SENTENCES, Cy: B.SENTENCES },
    );
    expect([of('s1').speaker, of('b1').speaker, of('c1').speaker]).toEqual(['A', 'Bo', 'Cy']);
  });
});

describe('morphemes', () => {
  const tiers = (forms, glosses = []) => [
    { id: 'tx', anns: [['s1', 'perros', 0, 1000]] },
    { id: 'wd', type: 'subdiv', parent: 'tx', anns: [['w1', 'perros', 's1']] },
    {
      id: 'mb',
      type: 'subdiv',
      parent: 'wd',
      anns: forms.map((f, i) => [`m${i}`, f, 'w1', i ? `m${i - 1}` : null]),
    },
    { id: 'ge', type: 'assoc', parent: 'mb', anns: glosses.map((g, i) => [`g${i}`, g, `m${i}`]) },
  ];
  const settings = { tx: B.SENTENCES, wd: B.WORDS, mb: B.MORPHEMES, ge: B.GLOSSES };

  it('takes a word’s only morpheme spelled as the word, with nothing on it, as the word again', () => {
    expect(run(tiers(['perros']), settings, TYPES).at('m0')).toEqual([null, 'sameAsWord']);
    expect(run(tiers(['perros'], ['dogs']), settings, TYPES).at('m0')).toEqual(['morpheme', 'w1']);
  });

  it('keeps a blank morpheme with a gloss, and leaves a blank one with none empty', () => {
    const { at } = run(tiers(['', 'perro', ''], ['dogs', 'dog']), settings, TYPES);
    expect(at('m0')).toEqual(['morpheme', 'w1']);
    expect(at('m2')).toEqual([null, 'empty']);
    expect(at('g0')).toEqual(['morphemeField', 'm0']);
  });
});

describe('fields', () => {
  it('leaves out a field whose joined value is too long for core', () => {
    const half = 'x'.repeat(METADATA_STRING_LENGTH / 2);
    const tiers = [
      { id: 'tx', anns: [['s1', 'a', 0, 1000]] },
      {
        id: 'nt',
        anns: [
          ['n1', half, 100, 200],
          ['n2', half, 300, 400],
        ],
      },
      {
        id: 'dc',
        anns: [
          ['d1', half, 100, 200],
          ['d2', half, 300, 400],
        ],
      },
      { id: 'd2', anns: [['e1', half, 100, 200]] },
    ];
    const { at } = run(tiers, {
      tx: B.SENTENCES,
      nt: B.ON_SENTENCE,
      dc: B.ON_DOCUMENT,
      d2: B.ON_DOCUMENT,
    });
    expect(at('n1')).toEqual([null, 'tooLong']);
    expect(at('d1')).toEqual([null, 'tooLong']);
    expect(at('d2')).toEqual([null, 'tooLong']);
    expect(at('e1')).toEqual(['document', null]);
  });

  it('takes every value of a tier set to Document Field', () => {
    const { at } = run(
      [
        { id: 'tx', anns: [['s1', 'a', 0, 1000]] },
        {
          id: 'title',
          anns: [
            ['t1', 'One', 5000, 6000],
            ['t2', 'Two', 7000, 8000],
          ],
        },
      ],
      { tx: B.SENTENCES, title: B.ON_DOCUMENT },
    );
    expect(at('t1')).toEqual(['document', null]);
    expect(at('t2')).toEqual(['document', null]);
  });

  it('makes two tiers set to Words both words of the sentence (edge ruling 5)', () => {
    const { at } = run(
      [
        { id: 'tx', anns: [['s1', 'a b', 0, 1000]] },
        {
          id: 'wd',
          type: 'subdiv',
          parent: 'tx',
          anns: [
            ['w1', 'a', 's1'],
            ['w2', 'b', 's1', 'w1'],
          ],
        },
        { id: 'w2', type: 'assoc', parent: 'wd', anns: [['v1', 'A', 'w1']] },
      ],
      { tx: B.SENTENCES, wd: B.WORDS, w2: B.WORDS },
      TYPES,
    );
    expect(at('v1')).toEqual(['word', 's1']);
  });

  it('works for tiers named __proto__ and constructor', () => {
    const { at } = run(
      [
        { id: 'tx', anns: [['s1', 'a', 0, 1000]] },
        { id: '__proto__', anns: [['p1', 'x', 0, 1000]] },
        { id: 'constructor', anns: [['c1', 'y', 0, 1000]] },
      ],
      { tx: B.SENTENCES, ['__proto__']: B.ON_SENTENCE, constructor: B.ON_SENTENCE },
    );
    expect(at('p1')).toEqual(['sentenceField', 's1']);
    expect(at('c1')).toEqual(['sentenceField', 's1']);
  });

  it('names a field by its setting, the gloss field fixed', () => {
    expect(fieldOf({ becomes: B.GLOSSES, field: 'ge' }, 'ge', { glossField: 'Gloss' })).toBe(
      'Gloss',
    );
    expect(fieldOf({ becomes: B.GLOSSES }, 'ge')).toBe('Gloss');
    expect(fieldOf({ becomes: B.ON_WORD }, 'ps')).toBe('ps');
    expect(fieldOf({ becomes: B.SPELLING, field: 'IPA' }, 'x')).toMatch(/IPA/);
  });
});

describe('outcomes of every annotation', () => {
  it('says not chosen, left out and empty, and keeps the invariant', () => {
    const { outs, at } = run(
      [
        { id: 'tx', anns: [['s1', 'a', 0, 1000]] },
        {
          id: 'x',
          anns: [
            ['x1', 'v', 0, 1000],
            ['x2', ' ', 1000, 1100],
          ],
        },
        { id: 'y', anns: [['y1', 'v', 0, 1000]] },
      ],
      { tx: B.SENTENCES, y: B.OUT },
    );
    expect(at('x1')).toEqual([null, 'notChosen']);
    expect(at('x2')).toEqual([null, 'empty']);
    expect(at('y1')).toEqual([null, 'leftOut']);
    expect(outs).toHaveLength(4);
    expect(outs.every((o) => (o.to ? !o.why : REASONS.includes(o.why)))).toBe(true);
    expect(LOST.has('leftOut') && !LOST.has('notChosen')).toBe(true);
    expect(UNIT_OF.morphemeField).toBe('morpheme');
    expect(Object.keys(KIND)).toHaveLength(11);
  });

  it('reads a value in a CDATA section (A-H12)', () => {
    const xml = eafXml([{ id: 'tx', anns: [['s1', 'a <![CDATA[<b> & c]]> d', 0, 1000]] }]);
    const [o] = outcomesOfFile(readEaf(xml, 'c.eaf'), settingsOf({ tx: B.SENTENCES }));
    expect(o.value).toBe('a <b> & c d');
  });

  it('orders words by their times where all have them', () => {
    const { of } = run(
      [
        { id: 'tx', anns: [['s1', 'a b', 0, 10]] },
        {
          id: 'wd',
          anns: [
            ['wb', 'b', 5, 6],
            ['wa', 'a', 1, 2],
          ],
        },
      ],
      { tx: B.SENTENCES, wd: B.WORDS },
    );
    expect([of('wa').order, of('wb').order]).toEqual([0, 1]);
  });

  it('sums the outcomes by name and file, and names the files with no tier set to Sentences', () => {
    const one = readEaf(eafXml([{ id: 'tx', anns: [['s1', 'a', 0, 1]] }]), 'one.eaf');
    const two = readEaf(eafXml([{ id: 'ft', anns: [['f1', 'b', 0, 1]] }]), 'two.eaf');
    const outs = outcomesOf([one, two], settingsOf({ tx: B.SENTENCES, ft: B.OUT }));
    const { all, byKey, byFile } = countsOf(outs);
    expect([all.annotations, all.imported, all.lost]).toEqual([2, 1, 1]);
    expect(byKey.get('ft').why).toEqual({ leftOut: 1 });
    expect(byFile.get('one.eaf').to).toEqual({ sentence: 1 });
    expect(filesWithoutSentences([one, two], settingsOf({ tx: B.SENTENCES }))).toEqual(['two.eaf']);
  });
});

describe('settings', () => {
  it('names a tier by one rule', () => {
    const name = (id, participant = '') => tierName({ id, participant });
    // An id with an "@" is on the row "base@", its speaker after the "@",
    // whatever the participant.
    expect(name('mb@Ana', 'Ana')).toEqual({ name: 'mb@', speaker: 'Ana' });
    expect(name('tx@A', 'GW106')).toEqual({ name: 'tx@', speaker: 'A' });
    expect(name('trs@NG-LBK-', 'NG-LBK')).toEqual({ name: 'trs@', speaker: 'NG-LBK-' });
    expect(name('Gloss@en', '')).toEqual({ name: 'Gloss@', speaker: 'en' });
    // Any other id is its own row, its speaker the participant.
    expect(name('mb', 'PKZ')).toEqual({ name: 'mb', speaker: 'PKZ' });
    expect(name('A_Translation', 'A')).toEqual({ name: 'A_Translation', speaker: 'A' });
    expect(name('tx', '')).toEqual({ name: 'tx', speaker: '' });
    // An "@" with nothing on one side is no speaker.
    expect(name('x@', '')).toEqual({ name: 'x@', speaker: '' });
    // As readEaf reads "mb@Ana" with no participant: the same row.
    const read = readEaf(eafXml([{ id: 'mb@Ana', anns: [] }]), 'a.eaf').tiers[0];
    expect(tierName(read)).toEqual({ name: 'mb@', speaker: 'Ana' });
    // A tier our own export's record names whole is that whole name.
    expect(tierName({ id: 'Gloss@en', participant: '', wholeName: true })).toEqual({
      name: 'Gloss@en',
      speaker: '',
    });
  });

  it('presets empty tiers, tiers under them, cues and associations, and nothing more', () => {
    const file = readEaf(
      eafXml(
        [
          { id: 'tx', anns: [['s1', 'a', 0, 1000]] },
          { id: 'ft', type: 'assoc', parent: 'tx', anns: [['f1', 'x', 's1']] },
          { id: 'id', anns: [['i1', '', 0, 1000]] },
          { id: 'cm', type: 'assoc', parent: 'id', anns: [['c1', 'y', 'i1']] },
          { id: 'other', anns: [['o1', 'z', 0, 1000]] },
        ],
        TYPES,
      ),
      'p.eaf',
    );
    const unset = withPresets([file]);
    expect([...unset]).toEqual([
      ['id', { becomes: B.OUT }],
      ['id > cm (Symbolic_Association)', { becomes: B.OUT }],
    ]);
    const set = withPresets([file], settingsOf({ tx: B.SENTENCES }));
    expect(set.get('tx > ft (Symbolic_Association)')).toEqual({
      becomes: B.ON_SENTENCE,
      field: 'ft',
    });
    expect(set.has('other')).toBe(false);
    expect(leaveOutRest([file], set).get('other')).toEqual({ becomes: B.OUT, rest: true });
    const cues = readSubtitles('1\n00:00:01,000 --> 00:00:02,000\nhola\n', 'c.srt');
    expect(withPresets([cues]).get('Subtitles')).toEqual({ becomes: B.SENTENCES });
  });
});

// The owner, 2026-12-21: a speaker edit renames that speaker on every tier.
// A tier's speaker is the files' rule, renamed where a rename says so, and a
// tier of no speaker may be given one of its own.
describe('a speaker renamed, or given to a tier of none', () => {
  // Two speakers' turns overlapping, and a word tier with no "@", no
  // PARTICIPANT and no link (the reviewer's M1).
  const turns = [
    { id: 'tx@Ana', anns: [['a1', 'uno dos', 0, 4000]] },
    { id: 'tx@Ben', anns: [['b1', 'tres', 1000, 2000]] },
    { id: 'words', anns: [['w1', 'dos', 1200, 1800]] },
  ];
  const keyOf = (file, id) => tierKeys(file).get(file.tiers.find((x) => x.id === id));
  const voiced = (tiers, settings, { renames = {}, given = {} } = {}, types) => {
    const file = readEaf(eafXml(tiers, types), 'a.eaf');
    let s = settingsOf(settings, [file]);
    for (const [id, speaker] of Object.entries(given)) {
      const key = keyOf(file, id);
      s.set(key, withSpeaker(s.get(key), speaker));
    }
    for (const [from, to] of Object.entries(renames)) s = withRename(s, from, to);
    const outs = outcomesOfFile(file, s);
    const of = (id) => outs.find((o) => o.ann === id);
    return { file, s, outs, of };
  };

  it('places a word tier of no speaker by time, and on the speaker’s sentences once given one (M1)', () => {
    const plain = voiced(turns, { 'tx@': B.SENTENCES, words: B.WORDS });
    expect(plain.of('w1').speaker).toBe('');
    // In both turns by its middle: the shorter, Ben's (rule M).
    expect(plain.of('w1').unit).toBe('b1');
    const ana = voiced(turns, { 'tx@': B.SENTENCES, words: B.WORDS }, { given: { words: 'Ana' } });
    expect(ana.of('w1').speaker).toBe('Ana');
    expect([ana.of('w1').to, ana.of('w1').unit]).toEqual(['word', 'a1']);
    // The word is no longer Ben's: his sentence's text is its own line.
    expect(ana.of('b1').text).toBe('line');
    // Ana renamed: the word given "Ana" is renamed with her, still hers.
    const lopez = voiced(
      turns,
      { 'tx@': B.SENTENCES, words: B.WORDS },
      { given: { words: 'Ana' }, renames: { Ana: 'Ana López' } },
    );
    expect([lopez.of('w1').speaker, lopez.of('w1').unit]).toEqual(['Ana López', 'a1']);
  });

  it('renames a speaker on every tier: linked and timed tiers follow (the review’s MEDIUM-1)', () => {
    const tiers = [
      { id: 'tx@Ana', anns: [['a1', 'uno dos', 0, 4000]] },
      {
        id: 'wd@Ana',
        type: 'subdiv',
        parent: 'tx@Ana',
        anns: [
          ['wa1', 'uno', 'a1'],
          ['wa2', 'dos', 'a1', 'wa1'],
        ],
      },
      { id: 'tx@Ben', anns: [['b1', 'tres', 1000, 2000]] },
      { id: 'ft@Ana', anns: [['f1', 'two', 1200, 1800]] },
    ];
    const settings = {
      'tx@': B.SENTENCES,
      'tx@ > wd@ (Symbolic_Subdivision)': B.WORDS,
      'ft@': B.ON_SENTENCE,
    };
    // As the files say: Ana's translation inside Ben's shorter turn is Ana's.
    expect(voiced(tiers, settings, {}, TYPES).of('f1').unit).toBe('a1');
    const { of, file, s } = voiced(tiers, settings, { renames: { Ana: 'Ana López' } }, TYPES);
    expect(of('a1').speaker).toBe('Ana López');
    expect(of('b1').speaker).toBe('Ben');
    expect([of('wa1').unit, of('wa2').unit]).toEqual(['a1', 'a1']);
    // The separate ft@Ana follows: its value stays on Ana López's sentence.
    expect([of('f1').speaker, of('f1').to, of('f1').unit]).toEqual([
      'Ana López',
      'sentenceField',
      'a1',
    ]);
    const build = writeDocuments([file], outcomesOfFile(file, s), s);
    expect(build.stats.speakers).toEqual(['Ana López', 'Ben']);
    expect(build.documents[0].alignments.map((a) => a.speaker)).toEqual(['Ana López', 'Ben']);
    expect(build.documents[0].sentences[0].fields).toMatchObject({ ft: 'two' });
  });

  it('makes two speakers renamed to one name one speaker, and an emptied name the files’ again', () => {
    const tiers = [
      { id: 'tx@A', anns: [['a1', 'uno', 0, 4000]] },
      { id: 'tx@B', anns: [['b1', 'dos', 1000, 2000]] },
      { id: 'ft@B', anns: [['f1', 'one', 1200, 1800]] },
    ];
    const settings = { 'tx@': B.SENTENCES, 'ft@': B.ON_SENTENCE };
    expect(voiced(tiers, settings).of('f1').unit).toBe('b1');
    // B renamed A: one speaker, B's value on the shortest of A's sentences.
    const one = voiced(tiers, settings, { renames: { B: 'A' } });
    expect([one.of('b1').speaker, one.of('f1').speaker, one.of('f1').unit]).toEqual([
      'A',
      'A',
      'b1',
    ]);
    // Both renamed to one new name: the same.
    const both = voiced(tiers, settings, { renames: { A: 'Ana', B: 'Ana' } });
    expect([both.of('a1').speaker, both.of('b1').speaker]).toEqual(['Ana', 'Ana']);
    // Emptied: the files' names again, nothing renamed.
    const back = voiced(tiers, settings, { renames: { A: 'Ana', B: '' } });
    expect(back.s.get(RENAMES)).toEqual({ A: 'Ana' });
    expect([back.of('a1').speaker, back.of('b1').speaker, back.of('f1').speaker]).toEqual([
      'Ana',
      'B',
      'B',
    ]);
  });

  // The screen's two edits: a rename typed on a tier of the files'
  // speaker `from` (withNameOf), and a name typed for a tier of none,
  // stored as the speaker it names now (speakerNamed).
  const rename = (file, s, from, to) => withNameOf([file], s, from, to).settings;
  const give = (file, s, id, typed) => {
    const key = keyOf(file, id);
    return new Map(s).set(
      key,
      withSpeaker(s.get(key), speakerNamed(speakerNames([file], s), typed)),
    );
  };

  it('keeps a tier given a renamed speaker’s name on that speaker through the next rename (round 19 MEDIUM-1)', () => {
    const file = readEaf(
      eafXml([
        { id: 'tx@Ana', anns: [['a1', 'uno dos tres cuatro', 0, 4000]] },
        { id: 'tx@Ben', anns: [['b1', 'tres', 1000, 2000]] },
        { id: 'note', anns: [['n1', 'NOTE', 1300, 1700]] },
      ]),
      'a.eaf',
    );
    let s = settingsOf({ 'tx@': B.SENTENCES, note: B.ON_SENTENCE }, [file]);
    s = rename(file, s, 'Ana', 'Ana López');
    // The name the screen shows for Ana.
    s = give(file, s, 'note', 'Ana López');
    expect(s.get(keyOf(file, 'note')).speaker).toBe('Ana');
    const at = (x) => {
      const o = outcomesOfFile(file, x).find((y) => y.ann === 'n1');
      return [o.speaker, o.to, o.unit];
    };
    expect(at(s)).toEqual(['Ana López', 'sentenceField', 'a1']);
    s = rename(file, s, 'Ana', 'Ana L.');
    expect(at(s)).toEqual(['Ana L.', 'sentenceField', 'a1']);
    expect(writeDocuments([file], outcomesOfFile(file, s), s).stats.speakers).toEqual([
      'Ana L.',
      'Ben',
    ]);
  });

  it('renames a merged speaker whole from the other’s tier (round 19 LOW-3)', () => {
    const file = readEaf(
      eafXml([
        { id: 'tx@Ana', anns: [['a1', 'uno', 0, 1000]] },
        { id: 'tx@Ben', anns: [['b1', 'dos', 2000, 3000]] },
      ]),
      'a.eaf',
    );
    let s = settingsOf({ 'tx@': B.SENTENCES }, [file]);
    s = rename(file, s, 'Ben', 'Ana');
    s = rename(file, s, 'Ben', 'Anabel');
    const sp = (x) =>
      ['a1', 'b1'].map((id) => outcomesOfFile(file, x).find((o) => o.ann === id).speaker);
    expect(sp(s)).toEqual(['Anabel', 'Anabel']);
    // An emptied box parts them, each its files' name again.
    expect(sp(rename(file, s, 'Ana', ''))).toEqual(['Ana', 'Ben']);
  });

  it('keeps a name given to a Sentences tier of no speaker when the other is set otherwise (round 19 LOW-4)', () => {
    const file = readEaf(
      eafXml([
        { id: 'A', anns: [['a1', 'a', 0, 1000]] },
        { id: 'B', anns: [['b1', 'b', 2000, 3000]] },
      ]),
      'a.eaf',
    );
    let s = settingsOf({ A: B.SENTENCES, B: B.SENTENCES }, [file]);
    const sp = (x) => outcomesOfFile(file, x).find((o) => o.ann === 'a1').speaker;
    expect(sp(s)).toBe('A');
    s = give(file, s, 'A', 'Ana');
    expect(sp(s)).toBe('Ana');
    s = new Map(s).set('B', { becomes: B.OUT });
    expect(sp(s)).toBe('Ana');
  });

  it('renames a speaker in every file, and only that speaker where files give one tier different speakers (M14)', () => {
    const one = readEaf(
      eafXml([{ id: 'tx', participant: 'Ana', anns: [['a1', 'uno', 0, 1000]] }]),
      'a.eaf',
    );
    const two = readEaf(
      eafXml([{ id: 'tx', participant: 'Ben', anns: [['b1', 'dos', 0, 1000]] }]),
      'b.eaf',
    );
    const three = readEaf(
      eafXml([{ id: 'tx', participant: 'Ana', anns: [['c1', 'tres', 0, 1000]] }]),
      'c.eaf',
    );
    const s = withRename(settingsOf({ tx: B.SENTENCES }, [one, two, three]), 'Ana', 'Ana López');
    const sp = (outs) => (id) => outs.find((o) => o.ann === id).speaker;
    const renamed = sp(outcomesOf([one, two, three], s));
    expect([renamed('a1'), renamed('b1'), renamed('c1')]).toEqual([
      'Ana López',
      'Ben',
      'Ana López',
    ]);
    const back = sp(outcomesOf([one, two, three], withRename(s, 'Ana', '')));
    expect([back('a1'), back('b1'), back('c1')]).toEqual(['Ana', 'Ben', 'Ana']);
  });
});
