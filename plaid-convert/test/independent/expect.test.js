// The checker's own expectations on small files, one per rule and per
// edge, each outcome written out by hand. Run from plaid-igt:
//   npx vitest run ../plaid-convert/test/independent
import { describe, expect, it } from 'vitest';
import { readEaf } from '../../src/igt/import/elan/readEaf.js';
import { readTextGrid } from '../../src/igt/import/elan/readTextGrid.js';
import { BECOMES as B, expectOutcomes as expectByKey, tierKeyOf, tierNameOf } from './expect.js';
import { checkFile, clean } from './check.js';

const TYPES = {
  top: null,
  tsub: 'Time_Subdivision',
  inc: 'Included_In',
  ssub: 'Symbolic_Subdivision',
  assoc: 'Symbolic_Association',
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

// An .eaf from a list of tiers. A timed annotation is {id, b, e, v} (times
// in ms) or {id, s1, s2, v} with the file's own `slots` [[id, ms|null]]; a
// reference annotation is {id, ref, v}.
function eaf({ tiers, slots }) {
  const order = [];
  const slotOf = new Map();
  if (slots) {
    for (const [id, ms] of slots) order.push([id, ms]);
  } else {
    const times = new Set();
    for (const t of tiers) {
      for (const a of t.anns) {
        if (a.b != null) times.add(a.b);
        if (a.e != null) times.add(a.e);
      }
    }
    [...times]
      .sort((x, y) => x - y)
      .forEach((ms, i) => {
        slotOf.set(ms, `ts${i + 1}`);
        order.push([`ts${i + 1}`, ms]);
      });
  }
  const tierXml = tiers.map((t) => {
    const anns = t.anns
      .map((a) => {
        if (a.ref) {
          return `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${a.id}" ANNOTATION_REF="${a.ref}"><ANNOTATION_VALUE>${esc(a.v)}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
        }
        const s1 = a.s1 ?? slotOf.get(a.b);
        const s2 = a.s2 ?? slotOf.get(a.e);
        return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${a.id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${esc(a.v)}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
      })
      .join('');
    const parent = t.parent ? ` PARENT_REF="${esc(t.parent)}"` : '';
    const who = t.participant ? ` PARTICIPANT="${esc(t.participant)}"` : '';
    return `<TIER TIER_ID="${esc(t.id)}" LINGUISTIC_TYPE_REF="${t.type ?? 'top'}"${parent}${who}>${anns}</TIER>`;
  });
  const types = Object.entries(TYPES)
    .map(([id, c]) => {
      const constraint = c ? ` CONSTRAINTS="${c}"` : '';
      const alignable = c == null || c === 'Time_Subdivision' || c === 'Included_In';
      return `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${id}" TIME_ALIGNABLE="${alignable}"${constraint}/>`;
    })
    .join('');
  const slotXml = order
    .map(
      ([id, ms]) => `<TIME_SLOT TIME_SLOT_ID="${id}"${ms == null ? '' : ` TIME_VALUE="${ms}"`}/>`,
    )
    .join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?><ANNOTATION_DOCUMENT><HEADER TIME_UNITS="milliseconds"/><TIME_ORDER>${slotXml}</TIME_ORDER>${tierXml.join('')}${types}</ANNOTATION_DOCUMENT>`;
  return readEaf(xml, 'test.eaf');
}

// A TextGrid from tiers {name, points?, items: [[begin, end, text]] or [[at, text]]} (seconds).
function textGrid(tiers) {
  const body = tiers
    .map((t, i) => {
      const items = t.items
        .map((x, k) =>
          t.points
            ? `points [${k + 1}]:\n number = ${x[0]}\n mark = "${x[1]}"`
            : `intervals [${k + 1}]:\n xmin = ${x[0]}\n xmax = ${x[1]}\n text = "${x[2]}"`,
        )
        .join('\n');
      return `item [${i + 1}]:\n class = "${t.points ? 'TextTier' : 'IntervalTier'}"\n name = "${t.name}"\n xmin = 0\n xmax = 10\n ${t.points ? 'points' : 'intervals'}: size = ${t.items.length}\n${items}`;
    })
    .join('\n');
  const text = `File type = "ooTextFile"\nObject class = "TextGrid"\nxmin = 0\nxmax = 10\ntiers? <exists>\nsize = ${tiers.length}\nitem []:\n${body}\n`;
  return readTextGrid(text, 'test.TextGrid');
}

// Outcomes as {annId: 'to unit' | 'why' | 'undecided'}.
const brief = (list) =>
  Object.fromEntries(
    list.map((o) => [
      o.ann,
      o.undecided ? 'undecided' : o.to ? (o.unit ? `${o.to} ${o.unit}` : o.to) : o.why,
    ]),
  );
const settings = (o) => new Map(Object.entries(o));
// Settings are by tier key. For a test's ease each entry may name a row
// instead, which sets every tier of that row name in the file.
const keyed = (file, given) => {
  const entries = given instanceof Map ? [...given] : Object.entries(given);
  const out = new Map(entries);
  for (const [name, v] of entries)
    for (const t of file.tiers) if (tierNameOf(t).name === name) out.set(tierKeyOf(file, t), v);
  return given instanceof Map ? out : Object.fromEntries(out);
};
const expectOutcomes = (file, given, options) => expectByKey(file, keyed(file, given), options);

describe('tier keys (the owner, 2026-12-20: what the same tier means)', () => {
  const f = eaf({
    tiers: [
      { id: 'tx@A', anns: [{ id: 's1', b: 0, e: 1000, v: 'a' }] },
      { id: 'tx@B', anns: [{ id: 's2', b: 1000, e: 2000, v: 'b' }] },
      { id: 'wd@A', type: 'ssub', parent: 'tx@A', anns: [] },
      { id: 'wd@B', type: 'ssub', parent: 'tx@B', anns: [] },
      { id: 'ft@A', type: 'assoc', parent: 'tx@A', anns: [] },
      { id: 'ft@B', type: 'assoc', parent: 'wd@B', anns: [] },
      { id: 'nt', type: 'assoc', parent: 'tx@A', anns: [] },
      { id: 'lost', type: 'assoc', parent: 'nowhere', anns: [] },
    ],
  });
  const key = (id) =>
    tierKeyOf(
      f,
      f.tiers.find((t) => t.id === id),
    );
  it('gives the tiers of each speaker under the tiers of each speaker one key', () => {
    expect(key('tx@A')).toBe('tx@');
    expect(key('wd@A')).toBe('tx@ > wd@ (Symbolic_Subdivision)');
    expect(key('wd@B')).toBe(key('wd@A'));
  });
  it('tells apart one name under two parents, and one name of two link types', () => {
    expect(key('ft@A')).toBe('tx@ > ft@ (Symbolic_Association)');
    expect(key('ft@B')).toBe('tx@ > wd@ > ft@ (Symbolic_Association)');
    const g = eaf({
      tiers: [
        { id: 'tx@A', anns: [{ id: 's1', b: 0, e: 1000, v: 'a' }] },
        { id: 'nt', type: 'inc', parent: 'tx@A', anns: [] },
      ],
    });
    expect(key('nt')).toBe('tx@ > nt (Symbolic_Association)');
    expect(tierKeyOf(g, g.tiers[1])).toBe('tx@ > nt (Included_In)');
  });
  it('takes a tier whose parent the file does not have as a top tier', () => {
    expect(key('lost')).toBe('lost');
  });
});

describe('tier names', () => {
  it('reads name@ rows, the speaker after the "@", and a declared participant only with no "@"', () => {
    expect(tierNameOf({ id: 'gl@Ana', participant: 'Ana' })).toEqual({
      name: 'gl@',
      speaker: 'Ana',
    });
    expect(tierNameOf({ id: 'tx@GW106', participant: 'GW106' })).toEqual({
      name: 'tx@',
      speaker: 'GW106',
    });
    expect(tierNameOf({ id: 'tx@A', participant: 'GW106' })).toEqual({
      name: 'tx@',
      speaker: 'A',
    });
    expect(tierNameOf({ id: 'mb', participant: 'PKZ' })).toEqual({ name: 'mb', speaker: 'PKZ' });
    expect(tierNameOf({ id: 'A_Translation', participant: 'A' })).toEqual({
      name: 'A_Translation',
      speaker: 'A',
    });
    expect(tierNameOf({ id: '@x', participant: '' })).toEqual({ name: '@x', speaker: '' });
  });
});

describe('placement by times', () => {
  const two = (extra) =>
    eaf({
      tiers: [
        {
          id: 'tx',
          anns: [
            { id: 's1', b: 0, e: 1000, v: 'one' },
            { id: 's2', b: 1000, e: 2000, v: 'two' },
          ],
        },
        { id: 'tr', anns: extra },
      ],
    });
  const set = settings({ tx: B.SENTENCES, tr: B.ON_SENTENCE });

  it('a value on the very times of a unit is on it', () => {
    const f = two([{ id: 'v', b: 1000, e: 2000, v: 'x' }]);
    expect(brief(expectOutcomes(f, set))).toEqual({
      s1: 'sentence s1',
      s2: 'sentence s2',
      v: 'sentenceField s2',
    });
  });

  it('a value holding the midpoints of two units is on none', () => {
    const f = two([{ id: 'v', b: 400, e: 1600, v: 'x' }]);
    expect(brief(expectOutcomes(f, set)).v).toBe('over');
  });

  it('a value is on the unit holding its midpoint', () => {
    const f = two([{ id: 'v', b: 100, e: 300, v: 'x' }]);
    expect(brief(expectOutcomes(f, set)).v).toBe('sentenceField s1');
  });

  it('a value in no unit is in none', () => {
    const f = two([{ id: 'v', b: 3000, e: 3500, v: 'x' }]);
    expect(brief(expectOutcomes(f, set)).v).toBe('noUnit');
  });

  it("a midpoint on a unit's end is inside it, on its start outside (start, end]", () => {
    const f = two([{ id: 'v', b: 800, e: 1200, v: 'x' }]);
    expect(brief(expectOutcomes(f, set)).v).toBe('sentenceField s1');
  });

  it("a unit's midpoint on the value's start is not held, on its end it is", () => {
    // s1's midpoint 500 on the start: held only s2's 1500, so not over.
    const f = two([{ id: 'v', b: 500, e: 1600, v: 'x' }]);
    expect(brief(expectOutcomes(f, set)).v).toBe('sentenceField s2');
    // s1's midpoint 500 on the end, s2's 1500 inside: over.
    const g = two([
      { id: 'v', b: 100, e: 500, v: 'x' },
      { id: 'w', b: 400, e: 1500, v: 'y' },
    ]);
    expect(brief(expectOutcomes(g, set))).toMatchObject({ v: 'sentenceField s1', w: 'over' });
  });

  it('of two units holding the midpoint, the shortest, then the earliest start', () => {
    const f = eaf({
      tiers: [
        { id: 'tx@A', anns: [{ id: 'a1', b: 0, e: 2000, v: 'one' }] },
        { id: 'tx@B', anns: [{ id: 'b1', b: 500, e: 2500, v: 'two' }] },
        { id: 'tx@C', anns: [{ id: 'c1', b: 0, e: 2000, v: 'three' }] },
        { id: 'tr', anns: [{ id: 'v', b: 1100, e: 1300, v: 'x' }] },
      ],
    });
    // a1 and c1 tie on their very times: in neither (the ruling on ties).
    expect(brief(expectOutcomes(f, settings({ 'tx@': B.SENTENCES, tr: B.ON_SENTENCE }))).v).toBe(
      'over',
    );
  });
});

describe('speakers', () => {
  const file = (tr) =>
    eaf({
      tiers: [
        { id: 'tx@A', anns: [{ id: 'a1', b: 0, e: 4000, v: 'long' }] },
        { id: 'tx@B', anns: [{ id: 'b1', b: 1000, e: 2000, v: 'short' }] },
        tr,
      ],
    });
  const set = settings({ 'tx@': B.SENTENCES, tr: B.ON_SENTENCE, 'tr@': B.ON_SENTENCE });

  it('an unmarked tier goes on the shortest unit of any speaker', () => {
    const f = file({ id: 'tr', anns: [{ id: 'v', b: 1200, e: 1400, v: 'x' }] });
    expect(brief(expectOutcomes(f, set)).v).toBe('sentenceField b1');
  });

  it("a speaker-marked tier goes on its own speaker's unit", () => {
    const f = file({ id: 'tr@A', anns: [{ id: 'v', b: 1200, e: 1400, v: 'x' }] });
    expect(brief(expectOutcomes(f, set)).v).toBe('sentenceField a1');
  });

  it("a speaker-marked tier whose speaker has units is not put on another speaker's", () => {
    const f = eaf({
      tiers: [
        { id: 'tx@A', anns: [{ id: 'a1', b: 0, e: 1000, v: 'one' }] },
        { id: 'tx@B', anns: [{ id: 'b1', b: 2000, e: 3000, v: 'two' }] },
        {
          id: 'tr@A',
          anns: [
            { id: 'inB', b: 2100, e: 2200, v: 'x' },
            { id: 'onB', b: 2000, e: 3000, v: 'y' },
            { id: 'gap', b: 1200, e: 1300, v: 'z' },
          ],
        },
      ],
    });
    expect(brief(expectOutcomes(f, set))).toMatchObject({
      inB: 'otherSpeaker',
      onB: 'otherSpeaker',
      gap: 'noUnit',
    });
  });

  it('a speaker-marked tier whose speaker has no units goes on any speaker', () => {
    const f = file({ id: 'tr@C', anns: [{ id: 'v', b: 1200, e: 1400, v: 'x' }] });
    expect(brief(expectOutcomes(f, set)).v).toBe('sentenceField b1');
  });

  it('a declared participant is the speaker', () => {
    const f = eaf({
      tiers: [
        { id: 'S1', participant: 'Ana', anns: [{ id: 'a1', b: 0, e: 4000, v: 'long' }] },
        { id: 'S2', participant: 'Ben', anns: [{ id: 'b1', b: 1000, e: 2000, v: 'short' }] },
        { id: 'G', participant: 'Ana', anns: [{ id: 'v', b: 1200, e: 1400, v: 'x' }] },
      ],
    });
    const s = settings({ S1: B.SENTENCES, S2: B.SENTENCES, G: B.ON_SENTENCE });
    expect(brief(expectOutcomes(f, s)).v).toBe('sentenceField a1');
  });
});

describe('speakers of sentences from tiers with none', () => {
  it('two or more such tiers set to Sentences: each one’s sentences are its own', () => {
    const f = eaf({
      tiers: [
        { id: 'Ana', anns: [{ id: 'a1', b: 0, e: 4000, v: 'long' }] },
        { id: 'Ben', anns: [{ id: 'b1', b: 1000, e: 2000, v: 'short' }] },
        { id: 'tr@Ana', anns: [{ id: 'v', b: 1200, e: 1400, v: 'x' }] },
      ],
    });
    const o = expectOutcomes(
      f,
      settings({ Ana: B.SENTENCES, Ben: B.SENTENCES, 'tr@': B.ON_SENTENCE }),
    );
    expect(o.find((x) => x.ann === 'a1').speaker).toBe('Ana');
    expect(o.find((x) => x.ann === 'b1').speaker).toBe('Ben');
    // Ana's value goes on Ana's sentence, not the shorter one of Ben's.
    expect(brief(o).v).toBe('sentenceField a1');
  });

  it('one such tier: its sentences have no speaker', () => {
    const f = eaf({ tiers: [{ id: 'Ana', anns: [{ id: 'a1', b: 0, e: 4000, v: 'long' }] }] });
    const o = expectOutcomes(f, settings({ Ana: B.SENTENCES }));
    expect(o.find((x) => x.ann === 'a1').speaker).toBe('');
  });
});

describe('points (TextGrid)', () => {
  const f = textGrid([
    {
      name: 'tx',
      items: [
        [0, 1, 'one'],
        [1, 2, 'two'],
      ],
    },
    {
      name: 'p',
      points: true,
      items: [
        [0.5, 'a'],
        [1, 'b'],
        [2, 'c'],
        [0, 'd'],
        [3, 'e'],
      ],
    },
  ]);
  it('a point is in the interval holding it in (start, end]', () => {
    // a1, a2 the sentences, a3 to a7 the points
    expect(brief(expectOutcomes(f, settings({ tx: B.SENTENCES, p: B.ON_SENTENCE })))).toEqual({
      a1: 'sentence a1',
      a2: 'sentence a2',
      a3: 'sentenceField a1',
      a4: 'sentenceField a1',
      a5: 'sentenceField a2',
      a6: 'noUnit',
      a7: 'noUnit',
    });
  });
});

describe('parent links', () => {
  const f = eaf({
    tiers: [
      { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'kai nu' }] },
      {
        id: 'wd',
        type: 'ssub',
        parent: 'tx',
        anns: [
          { id: 'w1', ref: 's1', v: 'kai' },
          { id: 'w2', ref: 's1', v: 'nu' },
        ],
      },
      {
        id: 'mb',
        type: 'ssub',
        parent: 'wd',
        anns: [
          { id: 'm1', ref: 'w1', v: 'ka' },
          { id: 'm2', ref: 'w1', v: '-i' },
          { id: 'm3', ref: 'w2', v: 'nu' },
        ],
      },
      {
        id: 'gl',
        type: 'assoc',
        parent: 'mb',
        anns: [
          { id: 'g1', ref: 'm1', v: 'go' },
          { id: 'g2', ref: 'm2', v: 'PST' },
        ],
      },
      { id: 'ps', type: 'assoc', parent: 'wd', anns: [{ id: 'p1', ref: 'w1', v: 'v' }] },
      { id: 'ft', type: 'assoc', parent: 'tx', anns: [{ id: 'f1', ref: 's1', v: 'he went' }] },
      { id: 'bad', type: 'assoc', parent: 'tx', anns: [{ id: 'x1', ref: 'nowhere', v: 'q' }] },
    ],
  });

  it('follow the links past a unit of another level, then the times, a link to nothing is in none', () => {
    const s = settings({
      tx: B.SENTENCES,
      wd: B.WORDS,
      mb: B.MORPHEMES,
      gl: B.GLOSSES,
      ps: B.ON_MORPHEME,
      ft: B.ON_SENTENCE,
      bad: B.ON_SENTENCE,
    });
    expect(brief(expectOutcomes(f, s))).toEqual({
      s1: 'sentence s1',
      w1: 'word s1',
      w2: 'word s1',
      m1: 'morpheme w1',
      m2: 'morpheme w1',
      m3: 'sameAsWord',
      g1: 'morphemeField m1',
      g2: 'morphemeField m2',
      // climbs past w1 and s1, then by its times (s1's) the morphemes all
      // on those very times: a tie, in none of them
      p1: 'over',
      f1: 'sentenceField s1',
      x1: 'noUnit',
    });
  });

  it('a gloss of a morpheme left out reaches the word, a unit of another level', () => {
    const s = settings({
      tx: B.SENTENCES,
      wd: B.WORDS,
      mb: B.LEAVE_OUT,
      gl: B.GLOSSES,
      ps: B.ON_WORD,
      ft: B.LEAVE_OUT,
      bad: B.LEAVE_OUT,
    });
    expect(brief(expectOutcomes(f, s))).toMatchObject({
      m1: 'leftOut',
      g1: 'noUnit',
      p1: 'wordField w1',
      f1: 'leftOut',
    });
  });

  it('a name absent is not chosen', () => {
    expect(brief(expectOutcomes(f, settings({ tx: B.SENTENCES })))).toMatchObject({
      w1: 'notChosen',
      g1: 'notChosen',
    });
  });
});

describe('two tiers of one level', () => {
  it('a Words tier under a Words tier is words too, each in a sentence', () => {
    const f = eaf({
      tiers: [
        { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'ab' }] },
        { id: 'wd', type: 'ssub', parent: 'tx', anns: [{ id: 'w1', ref: 's1', v: 'ab' }] },
        {
          id: 'wd2',
          type: 'ssub',
          parent: 'wd',
          anns: [
            { id: 'v1', ref: 'w1', v: 'a' },
            { id: 'v2', ref: 'w1', v: 'b' },
          ],
        },
      ],
    });
    const o = expectOutcomes(f, settings({ tx: B.SENTENCES, wd: B.WORDS, wd2: B.WORDS }));
    expect(brief(o)).toEqual({ s1: 'sentence s1', w1: 'word s1', v1: 'word s1', v2: 'word s1' });
  });
});

describe('links and inherited times', () => {
  it('a morpheme under a blank word is not imported', () => {
    const f = eaf({
      tiers: [
        { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'a b' }] },
        {
          id: 'wd',
          type: 'ssub',
          parent: 'tx',
          anns: [
            { id: 'w1', ref: 's1', v: '' },
            { id: 'w2', ref: 's1', v: 'b' },
          ],
        },
        {
          id: 'mb',
          type: 'ssub',
          parent: 'wd',
          anns: [
            { id: 'm1', ref: 'w1', v: 'x' },
            { id: 'm2', ref: 'w2', v: 'y' },
          ],
        },
      ],
    });
    const s = settings({ tx: B.SENTENCES, wd: B.WORDS, mb: B.MORPHEMES });
    expect(brief(expectOutcomes(f, s))).toEqual({
      s1: 'sentence s1',
      w1: 'empty',
      w2: 'word s1',
      m1: 'noUnit',
      m2: 'morpheme w2',
    });
  });

  it('an untimed child with no tier of its level above takes its ancestor times', () => {
    const f = eaf({
      slots: [
        ['t1', 0],
        ['t2', null],
        ['t3', 1000],
      ],
      tiers: [
        { id: 'ref', anns: [{ id: 'r1', s1: 't1', s2: 't3', v: '0001' }] },
        { id: 'tx', type: 'assoc', parent: 'ref', anns: [{ id: 'x1', ref: 'r1', v: 'a b' }] },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'ref',
          anns: [
            { id: 'w1', s1: 't1', s2: 't2', v: 'a' },
            { id: 'w2', s1: 't2', s2: 't3', v: 'b' },
          ],
        },
      ],
    });
    const s = settings({ ref: B.LEAVE_OUT, tx: B.SENTENCES, wd: B.WORDS });
    expect(brief(expectOutcomes(f, s))).toEqual({
      r1: 'leftOut',
      x1: 'sentence x1',
      w1: 'word x1',
      w2: 'word x1',
    });
  });

  it('an untimed child whose slots lie in two parent annotations is not imported', () => {
    const f = eaf({
      slots: [
        ['t1', 0],
        ['t2', null],
        ['t3', 1000],
      ],
      tiers: [
        { id: 'tx', anns: [{ id: 's1', s1: 't1', s2: 't3', v: 'a b' }] },
        {
          id: 'ip',
          anns: [
            { id: 'p1', s1: 't1', s2: 't3', v: 'P' },
            { id: 'p2', s1: 't1', s2: 't3', v: 'Q' },
          ],
        },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'ip',
          anns: [
            { id: 'w1', s1: 't1', s2: 't2', v: 'a' },
            { id: 'w2', s1: 't2', s2: 't3', v: 'b' },
          ],
        },
      ],
    });
    const s = settings({ tx: B.SENTENCES, ip: B.ON_SENTENCE, wd: B.WORDS });
    expect(brief(expectOutcomes(f, s))).toMatchObject({ w1: 'noUnit', w2: 'noUnit' });
  });
});

describe('time subdivisions', () => {
  it('an untimed subdivision follows its time slots', () => {
    const f = eaf({
      slots: [
        ['t1', 0],
        ['t2', null],
        ['t3', 1000],
        ['t4', null],
        ['t5', 2000],
      ],
      tiers: [
        {
          id: 'tx',
          anns: [
            { id: 's1', s1: 't1', s2: 't3', v: 'a b' },
            { id: 's2', s1: 't3', s2: 't5', v: 'c d' },
          ],
        },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'tx',
          anns: [
            { id: 'w1', s1: 't1', s2: 't2', v: 'a' },
            { id: 'w2', s1: 't2', s2: 't3', v: 'b' },
            { id: 'w3', s1: 't3', s2: 't4', v: 'c' },
            { id: 'w4', s1: 't4', s2: 't5', v: 'd' },
          ],
        },
      ],
    });
    const o = expectOutcomes(f, settings({ tx: B.SENTENCES, wd: B.WORDS }));
    expect(brief(o)).toEqual({
      s1: 'sentence s1',
      s2: 'sentence s2',
      w1: 'word s1',
      w2: 'word s1',
      w3: 'word s2',
      w4: 'word s2',
    });
    expect(o.find((x) => x.ann === 'w1').ownTimes).toBe(false);
  });

  it('untimed words go where the order of the slots puts them, however TIME_ORDER lists them', () => {
    // Every untimed slot listed first, in reverse.
    const f = eaf({
      slots: [
        ['u3', null],
        ['u2', null],
        ['u1', null],
        ['t1', 0],
        ['t2', 1000],
        ['t3', 2000],
      ],
      tiers: [
        {
          id: 'tx',
          anns: [
            { id: 's1', s1: 't1', s2: 't2', v: 'a b c' },
            { id: 's2', s1: 't2', s2: 't3', v: 'd e' },
          ],
        },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'tx',
          anns: [
            { id: 'w1', s1: 't1', s2: 'u1', v: 'a' },
            { id: 'w2', s1: 'u1', s2: 'u2', v: 'b' },
            { id: 'w3', s1: 'u2', s2: 't2', v: 'c' },
            { id: 'w4', s1: 't2', s2: 'u3', v: 'd' },
            { id: 'w5', s1: 'u3', s2: 't3', v: 'e' },
          ],
        },
      ],
    });
    expect(brief(expectOutcomes(f, settings({ tx: B.SENTENCES, wd: B.WORDS })))).toMatchObject({
      w1: 'word s1',
      w2: 'word s1',
      w3: 'word s1',
      w4: 'word s2',
      w5: 'word s2',
    });
  });

  it('a value tied between parents of the same times goes to the one whose slots hold it', () => {
    // Three phrases of no length at 1000, on slots of their own. Each word
    // shares its slots with exactly one of them.
    const f = eaf({
      slots: [
        ['t1', 0],
        ['t2', 1000],
        ['t3', 1000],
        ['t4', 1000],
        ['u1', null],
      ],
      tiers: [
        {
          id: 'tx',
          anns: [
            { id: 's1', s1: 't1', s2: 't2', v: 'a' },
            { id: 's2', s1: 't2', s2: 't3', v: 'b c' },
            { id: 's3', s1: 't3', s2: 't4', v: 'd' },
          ],
        },
        {
          id: 'ip',
          type: 'tsub',
          parent: 'tx',
          anns: [
            { id: 'p2', s1: 't2', s2: 't3', v: 'P' },
            { id: 'p3', s1: 't3', s2: 't4', v: 'Q' },
          ],
        },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'ip',
          anns: [
            { id: 'w1', s1: 't2', s2: 'u1', v: 'b' },
            { id: 'w2', s1: 'u1', s2: 't3', v: 'c' },
            { id: 'w3', s1: 't3', s2: 't4', v: 'd' },
          ],
        },
      ],
    });
    const s = settings({ tx: B.SENTENCES, ip: B.ON_SENTENCE, wd: B.WORDS });
    expect(brief(expectOutcomes(f, s))).toMatchObject({
      p2: 'sentenceField s2',
      p3: 'sentenceField s3',
      w1: 'word s2',
      w2: 'word s2',
      w3: 'word s3',
    });
  });

  it('leaves undecided a word the slots place in no parent, and what hangs on it', () => {
    // b's chain starts in s1 but never comes back to a slot of s1, and
    // TIME_ORDER lists its slots outside both sentences.
    const f = eaf({
      slots: [
        ['t1', 0],
        ['t2', 1000],
        ['u1', null],
        ['u2', null],
        ['t3', 1000],
        ['t4', 2000],
      ],
      tiers: [
        {
          id: 'tx',
          anns: [
            { id: 's1', s1: 't1', s2: 't2', v: 'a b' },
            { id: 's2', s1: 't3', s2: 't4', v: 'd' },
          ],
        },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'tx',
          anns: [
            { id: 'a', s1: 't1', s2: 'u1', v: 'a' },
            { id: 'b', s1: 'u1', s2: 'u2', v: 'b' },
            { id: 'd', s1: 't3', s2: 't4', v: 'd' },
          ],
        },
        { id: 'gl', type: 'assoc', parent: 'wd', anns: [{ id: 'g', ref: 'b', v: 'B' }] },
      ],
    });
    const o = expectOutcomes(f, settings({ tx: B.SENTENCES, wd: B.WORDS, gl: B.ON_WORD }));
    expect(brief(o)).toMatchObject({
      a: 'undecided',
      b: 'undecided',
      d: 'word s2',
      g: 'undecided',
    });
  });

  it('a timed subdivision goes by its midpoint in the parent tier', () => {
    const f = eaf({
      tiers: [
        {
          id: 'tx',
          anns: [
            { id: 's1', b: 0, e: 1000, v: 'a b' },
            { id: 's2', b: 1000, e: 2000, v: 'c' },
          ],
        },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'tx',
          anns: [
            { id: 'w1', b: 0, e: 400, v: 'a' },
            { id: 'w2', b: 400, e: 1000, v: 'b' },
            { id: 'w3', b: 1000, e: 2000, v: 'c' },
          ],
        },
      ],
    });
    const o = expectOutcomes(f, settings({ tx: B.SENTENCES, wd: B.WORDS }));
    expect(brief(o)).toMatchObject({ w1: 'word s1', w2: 'word s1', w3: 'word s2' });
    expect(o.find((x) => x.ann === 'w1').ownTimes).toBe(true);
  });
});

describe('the time fallback', () => {
  it('a tier linked under a tier that is not a unit is placed by its times', () => {
    // DoReCo: words under the left-out ref, the sentences on tx.
    const f = eaf({
      tiers: [
        {
          id: 'ref',
          anns: [
            { id: 'r1', b: 0, e: 1000, v: '0001' },
            { id: 'r2', b: 1000, e: 2000, v: '0002' },
          ],
        },
        {
          id: 'tx',
          type: 'assoc',
          parent: 'ref',
          anns: [
            { id: 't1', ref: 'r1', v: 'a b' },
            { id: 't2', ref: 'r2', v: 'c' },
          ],
        },
        {
          id: 'ft',
          type: 'assoc',
          parent: 'ref',
          anns: [
            { id: 'f1', ref: 'r1', v: 'A B' },
            { id: 'f2', ref: 'r2', v: 'C' },
          ],
        },
        {
          id: 'wd',
          type: 'inc',
          parent: 'ref',
          anns: [
            { id: 'w1', b: 0, e: 400, v: 'a' },
            { id: 'w2', b: 400, e: 1000, v: 'b' },
            { id: 'w3', b: 1000, e: 2000, v: 'c' },
          ],
        },
      ],
    });
    const s = settings({ ref: B.LEAVE_OUT, tx: B.SENTENCES, ft: B.ON_SENTENCE, wd: B.WORDS });
    expect(brief(expectOutcomes(f, s))).toEqual({
      r1: 'leftOut',
      r2: 'leftOut',
      t1: 'sentence t1',
      t2: 'sentence t2',
      f1: 'sentenceField t1',
      f2: 'sentenceField t2',
      w1: 'word t1',
      w2: 'word t1',
      w3: 'word t2',
    });
  });

  it('a chain that reaches no unit of the level needed is placed by its times', () => {
    const f = eaf({
      tiers: [
        { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'a b' }] },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'tx',
          anns: [
            { id: 'w1', b: 0, e: 500, v: 'a' },
            { id: 'w2', b: 500, e: 1000, v: 'b' },
          ],
        },
        { id: 'note', type: 'inc', parent: 'tx', anns: [{ id: 'n1', b: 100, e: 200, v: 'n' }] },
        { id: 'x', type: 'assoc', parent: 'note', anns: [{ id: 'x1', ref: 'n1', v: 'x' }] },
      ],
    });
    const s = settings({ tx: B.SENTENCES, wd: B.WORDS, note: B.LEAVE_OUT, x: B.ON_WORD });
    expect(brief(expectOutcomes(f, s)).x1).toBe('wordField w1');
    const agree = settings({ tx: B.SENTENCES, wd: B.WORDS, note: B.LEAVE_OUT, x: B.ON_SENTENCE });
    expect(brief(expectOutcomes(f, agree)).x1).toBe('sentenceField s1');
  });
});

describe('sentences', () => {
  it('a blank sentence with words is a sentence made from them, one with none is empty', () => {
    const f = eaf({
      tiers: [
        {
          id: 'tx',
          anns: [
            { id: 's1', b: 0, e: 1000, v: '' },
            { id: 's2', b: 1000, e: 2000, v: ' ' },
          ],
        },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'tx',
          anns: [
            { id: 'w1', b: 0, e: 500, v: 'a' },
            { id: 'w2', b: 500, e: 1000, v: 'b' },
          ],
        },
        { id: 'tr', anns: [{ id: 'v', b: 1200, e: 1300, v: 'x' }] },
      ],
    });
    const o = expectOutcomes(f, settings({ tx: B.SENTENCES, wd: B.WORDS, tr: B.ON_SENTENCE }));
    expect(brief(o)).toEqual({
      s1: 'sentence s1',
      s2: 'empty',
      w1: 'word s1',
      w2: 'word s1',
      v: 'noUnit',
    });
    expect(o.find((x) => x.ann === 's1').text).toBe('words');
  });

  it('the typed line is kept where its words are found in it, else made from the words', () => {
    const f = eaf({
      tiers: [
        {
          id: 'tx',
          anns: [
            { id: 's1', b: 0, e: 1000, v: 'Hello, world.' },
            { id: 's2', b: 1000, e: 2000, v: '0001' },
            { id: 's3', b: 2000, e: 3000, v: 'no words' },
          ],
        },
        {
          id: 'wd',
          type: 'tsub',
          parent: 'tx',
          anns: [
            { id: 'w1', b: 0, e: 500, v: 'Hello' },
            { id: 'w2', b: 500, e: 1000, v: 'world' },
            { id: 'w3', b: 1000, e: 2000, v: 'a' },
          ],
        },
      ],
    });
    const o = expectOutcomes(f, settings({ tx: B.SENTENCES, wd: B.WORDS }));
    const text = Object.fromEntries(
      o.filter((x) => x.to === 'sentence').map((x) => [x.ann, x.text]),
    );
    expect(text).toEqual({ s1: 'line', s2: 'words', s3: 'line' });
  });

  it('two tiers set to Sentences are both imported', () => {
    const f = eaf({
      tiers: [
        { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'a' }] },
        { id: 'ft', type: 'assoc', parent: 'tx', anns: [{ id: 'f1', ref: 's1', v: 'A' }] },
        {
          id: 'c',
          anns: [
            { id: 'c1', b: 0, e: 1000, v: 'on both' },
            { id: 'c2', b: 100, e: 200, v: 'inside both' },
          ],
        },
      ],
    });
    const o = expectOutcomes(f, settings({ tx: B.SENTENCES, ft: B.SENTENCES, c: B.ON_SENTENCE }));
    // Two sentences of no speaker on the same times, each its tier's: a
    // value on both, or inside both, is in neither (the ruling on ties).
    expect(brief(o)).toEqual({
      s1: 'sentence s1',
      f1: 'sentence f1',
      c1: 'over',
      c2: 'over',
    });
  });
});

describe('fields', () => {
  it('Document Field takes every value of the tier', () => {
    const f = eaf({
      tiers: [
        { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'a' }] },
        {
          id: 'title',
          anns: [
            { id: 'd1', b: 0, e: 300, v: 'one' },
            { id: 'd2', b: 5000, e: 6000, v: 'two' },
          ],
        },
      ],
    });
    const o = expectOutcomes(f, settings({ tx: B.SENTENCES, title: B.ON_DOCUMENT }));
    expect(brief(o)).toEqual({ s1: 'sentence s1', d1: 'document', d2: 'document' });
  });

  it('a value too long for a field at 10,240 characters is not imported', () => {
    const f = eaf({
      tiers: [
        {
          id: 'tx',
          anns: [
            { id: 's1', b: 0, e: 1000, v: 'a' },
            { id: 's2', b: 1000, e: 2000, v: 'b' },
            { id: 's3', b: 2000, e: 3000, v: 'c' },
          ],
        },
        {
          id: 'tr',
          anns: [
            { id: 'v1', b: 0, e: 1000, v: 'x'.repeat(10240) },
            { id: 'v2', b: 1000, e: 2000, v: 'x'.repeat(10241) },
            { id: 'v3', b: 2000, e: 2400, v: 'x'.repeat(6000) },
            { id: 'v4', b: 2500, e: 2900, v: 'x'.repeat(5000) },
          ],
        },
      ],
    });
    const o = expectOutcomes(f, settings({ tx: B.SENTENCES, tr: B.ON_SENTENCE }));
    expect(brief(o)).toMatchObject({
      v1: 'sentenceField s1',
      v2: 'tooLong',
      v3: 'tooLong',
      v4: 'tooLong',
    });
  });

  it('measures a field as stored, each value trimmed', () => {
    const f = eaf({
      tiers: [
        { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'a' }] },
        { id: 'tr', anns: [{ id: 'v1', b: 0, e: 1000, v: `${'x'.repeat(10240)}   ` }] },
      ],
    });
    expect(brief(expectOutcomes(f, settings({ tx: B.SENTENCES, tr: B.ON_SENTENCE }))).v1).toBe(
      'sentenceField s1',
    );
  });

  it('counts characters in UTF-16 units, as the server does', () => {
    const f = eaf({
      tiers: [
        { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'a' }] },
        // 5,121 code points, 10,242 UTF-16 units
        { id: 'tr', anns: [{ id: 'v1', b: 0, e: 1000, v: '\u{1F600}'.repeat(5121) }] },
      ],
    });
    expect(brief(expectOutcomes(f, settings({ tx: B.SENTENCES, tr: B.ON_SENTENCE }))).v1).toBe(
      'tooLong',
    );
  });

  it('a tier named __proto__ or constructor is a tier like any other', () => {
    const f = eaf({
      tiers: [
        { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'a' }] },
        { id: '__proto__', anns: [{ id: 'p1', b: 0, e: 1000, v: 'x' }] },
        { id: 'constructor', anns: [{ id: 'c1', b: 0, e: 1000, v: 'y' }] },
      ],
    });
    const asMap = settings({ tx: B.SENTENCES });
    asMap.set('__proto__', { becomes: B.ON_SENTENCE, field: '__proto__' });
    expect(brief(expectOutcomes(f, asMap))).toEqual({
      s1: 'sentence s1',
      p1: 'sentenceField s1',
      c1: 'notChosen',
    });
    const asObject = JSON.parse('{"tx": "sentences", "__proto__": "on every sentence"}');
    expect(brief(expectOutcomes(f, asObject))).toEqual({
      s1: 'sentence s1',
      p1: 'sentenceField s1',
      c1: 'notChosen',
    });
  });

  it('a blank morpheme with a field value on it is a morpheme, one with none is empty', () => {
    const f = eaf({
      tiers: [
        { id: 'tx', anns: [{ id: 's1', b: 0, e: 1000, v: 'ab' }] },
        { id: 'wd', type: 'ssub', parent: 'tx', anns: [{ id: 'w1', ref: 's1', v: 'ab' }] },
        {
          id: 'mb',
          type: 'ssub',
          parent: 'wd',
          anns: [
            { id: 'm1', ref: 'w1', v: '' },
            { id: 'm2', ref: 'w1', v: '' },
          ],
        },
        { id: 'gl', type: 'assoc', parent: 'mb', anns: [{ id: 'g1', ref: 'm1', v: 'G' }] },
      ],
    });
    const s = settings({ tx: B.SENTENCES, wd: B.WORDS, mb: B.MORPHEMES, gl: B.GLOSSES });
    expect(brief(expectOutcomes(f, s))).toEqual({
      s1: 'sentence s1',
      w1: 'word s1',
      m1: 'morpheme w1',
      m2: 'empty',
      g1: 'morphemeField m1',
    });
  });
});

describe('check', () => {
  const f = eaf({
    tiers: [
      {
        id: 'tx',
        anns: [
          { id: 's1', b: 0, e: 1000, v: 'a' },
          { id: 's2', b: 1000, e: 2000, v: 'b' },
        ],
      },
      {
        id: 'tr',
        anns: [
          { id: 'v1', b: 0, e: 1000, v: 'x' },
          { id: 'v2', b: 1000, e: 2000, v: 'y' },
        ],
      },
    ],
  });
  const s = settings({ tx: B.SENTENCES, tr: B.ON_SENTENCE });
  const ours = expectOutcomes(f, s);

  it('finds nothing when the outcomes are its own', () => {
    expect(clean(checkFile(f, ours, ours))).toBe(true);
  });

  it('finds a wrong unit, a missing outcome, a doubled one and a tier that does not add up', () => {
    const theirs = [
      ours[0],
      ours[0],
      { ...ours[2], unit: 's2' },
      { ...ours[3], to: null, unit: null, why: null },
    ];
    const r = checkFile(f, theirs, ours);
    expect(r.differences.map((d) => d.ann)).toEqual(['v1', 'v2']);
    expect(r.missing.map((d) => d.ann)).toEqual(['s2']);
    expect(r.doubled.map((d) => d.ann)).toEqual(['s1']);
    expect(r.malformed.map((d) => d.ann)).toEqual(['v2']);
    expect(r.tiers.find((t) => t.tier === 'tr').adds).toBe(false);
    expect(clean(r)).toBe(false);
  });
});
