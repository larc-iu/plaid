import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import {
  adoptBatch,
  emptySession,
  sessionBuild,
  sessionProblems,
  setName,
  setRole,
  setTextFrom,
  TEXT_FROM,
} from './session.js';
import { nodeLabel, ROLES } from './schema.js';
import { addFiles, BECOMES, BY, rowsOf, setRow, startTable, tableSession } from './table.js';

// A file's table as the ELAN screen reads it, `tx` set to Sentences.
const tableWith = (text, name) => {
  let t = addFiles(startTable(), [readEaf(text, name, { structural: true })]);
  const tx = rowsOf(t).find((r) => r.label === 'tx' && !r.parentKey);
  t = setRow(t, tx.key, { becomes: BECOMES.SENTENCES }, { by: BY.ASSISTANT });
  return t;
};
import { english } from '../../../../test/english.js';

// Shapes of real .eaf files that the importer read wrongly, each written
// here by hand in a few lines: references to another tier than the parent,
// a title tier beside the sentences, a translation as a top tier of its own,
// a speaker with no word tier.

const TYPES = {
  top: '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>',
  assoc:
    '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" CONSTRAINTS="Symbolic_Association" TIME_ALIGNABLE="false"/>',
  sub: '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" CONSTRAINTS="Symbolic_Subdivision" TIME_ALIGNABLE="false"/>',
};

// An .eaf of `slots` (id → ms) and tiers written as XML.
const eafOf = (slots, tiers) => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${Object.entries(slots)
  .map(([id, ms]) => `<TIME_SLOT TIME_SLOT_ID="${id}" TIME_VALUE="${ms}"/>`)
  .join('')}</TIME_ORDER>
${tiers}
${Object.values(TYPES).join('')}
</ANNOTATION_DOCUMENT>`;

const timed = (id, s1, s2, value) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
const ref = (id, to, value, previous = null) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${to}"${previous ? ` PREVIOUS_ANNOTATION="${previous}"` : ''}><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
const tier = (id, type, parent, anns) =>
  `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''}>${anns.join('')}</TIER>`;

const media = { byFile: new Map(), tracks: new Map() };
const sessionOf = (...files) => adoptBatch(emptySession(), files);
const keyOf = (s, name) => s.comparison.nodes.find((n) => n.baseName === name)?.key;
const roleOf = (s, name) => s.roles[keyOf(s, name)];
const losses = (build) => build.documentWarnings.map((w) => english(w.text));

describe('a reference to an annotation on another tier than the parent', () => {
  // The gloss tier's parent is the sentences, but each gloss refers to the
  // annotation of a sibling tier under the same sentence.
  const SIBLING = eafOf(
    { t1: 0, t2: 1000, t3: 2000 },
    [
      tier('s', 'top', null, [timed('s1', 't1', 't2', 'uno dos'), timed('s2', 't2', 't3', 'tres')]),
      tier('m', 'assoc', 's', [ref('m1', 's1', 'u-no'), ref('m2', 's2', 'tres')]),
      tier('g', 'assoc', 's', [ref('g1', 'm1', 'one two'), ref('g2', 'm2', 'three')]),
    ].join('\n'),
  );

  it('lands on the sentence the referred annotation is under', () => {
    const parsed = readEaf(SIBLING, 'a.eaf');
    expect(parsed.tiers.find((t) => t.id === 'g').annotations.map((a) => a.ref)).toEqual([
      's1',
      's2',
    ]);
    const s = sessionOf(parsed);
    expect(roleOf(s, 'g')).toBe(ROLES.SENTENCE_FIELD);
    const build = sessionBuild(s, { media });
    expect(build.documents[0].sentences.map((x) => x.fields.g)).toEqual(['one two', 'three']);
    expect(losses(build)).toEqual([]);
  });

  // The words' parent is the transcription, but each word refers to the id
  // annotation above it, which the transcription belongs to one for one.
  const ABOVE = eafOf(
    { t1: 0, t2: 1000 },
    [
      tier('id', 'top', null, [timed('i1', 't1', 't2', '0001')]),
      tier('utt', 'assoc', 'id', [ref('u1', 'i1', 'uno dos')]),
      tier('tr', 'assoc', 'utt', [ref('r1', 'u1', 'one two')]),
      tier('wd', 'sub', 'utt', [ref('w1', 'i1', 'uno'), ref('w2', 'i1', 'dos', 'w1')]),
    ].join('\n'),
  );

  it('lands on the one annotation of the parent tier under the referred one', () => {
    const parsed = readEaf(ABOVE, 'b.eaf');
    expect(parsed.tiers.find((t) => t.id === 'wd').annotations.map((a) => a.ref)).toEqual([
      'u1',
      'u1',
    ]);
  });

  it('is counted where it cannot be placed', () => {
    // The gloss refers to an annotation of another top tier altogether.
    const OTHER_TREE = eafOf(
      { t1: 0, t2: 1000 },
      [
        tier('s', 'top', null, [timed('s1', 't1', 't2', 'uno')]),
        tier('n', 'top', null, [timed('n1', 't1', 't2', 'x')]),
        tier('g', 'assoc', 's', [ref('g1', 'n1', 'one')]),
      ].join('\n'),
    );
    const s = sessionOf(readEaf(OTHER_TREE, 'c.eaf'));
    const build = sessionBuild(s, { media });
    expect(build.documents[0].sentences[0].fields.g).toBeUndefined();
    expect(losses(build)).toContain(
      'g: skipped 1 annotation that refers to an annotation outside s.',
    );
  });
});

describe('a transcription under an id tier', () => {
  const IDS = eafOf(
    { t1: 0, t2: 1000 },
    [
      tier('id', 'top', null, [timed('i1', 't1', 't2', '0001')]),
      tier('utt', 'assoc', 'id', [ref('u1', 'i1', 'uno dos')]),
      tier('tr', 'assoc', 'utt', [ref('r1', 'u1', 'one two')]),
    ].join('\n'),
  );

  it('imports with the transcription as the sentences and the id tier left out', () => {
    let s = sessionOf(readEaf(IDS, 'd.eaf'));
    s = setRole(s, keyOf(s, 'id'), ROLES.OFF);
    s = setRole(s, keyOf(s, 'utt'), ROLES.UTTERANCE);
    s = setRole(s, keyOf(s, 'tr'), ROLES.SENTENCE_FIELD);
    expect(sessionProblems(s).map(english)).toEqual([]);
    const build = sessionBuild(s, { media });
    expect(build.documents[0].body).toBe('uno dos');
    expect(build.documents[0].sentences[0].fields.tr).toBe('one two');
  });
});

describe('the suggested sentence tier', () => {
  it('is never a tier of one annotation beside one of more with words under it', () => {
    const TITLE = eafOf(
      { t1: 0, t2: 1000, t3: 2000, t4: 3000 },
      [
        tier('text', 'top', null, [timed('x1', 't1', 't4', 'A title')]),
        tier('main', 'top', null, [
          timed('m1', 't1', 't2', 'uno dos'),
          timed('m2', 't2', 't3', 'tres'),
          timed('m3', 't3', 't4', 'cuatro'),
        ]),
        tier('w', 'sub', 'main', [
          ref('w1', 'm1', 'uno'),
          ref('w2', 'm1', 'dos', 'w1'),
          ref('w3', 'm2', 'tres'),
          ref('w4', 'm3', 'cuatro'),
        ]),
      ].join('\n'),
    );
    const s = sessionOf(readEaf(TITLE, 'e.eaf'));
    expect(roleOf(s, 'main')).toBe(ROLES.UTTERANCE);
    expect(roleOf(s, 'text')).toBe(ROLES.OFF);
  });

  it('is never a tier of one annotation beside one of many', () => {
    const STRAY = eafOf(
      { t1: 0, t2: 1000, t3: 2000 },
      [
        tier('default', 'top', null, [timed('d1', 't1', 't2', '.')]),
        tier('main', 'top', null, [timed('m1', 't1', 't2', 'uno'), timed('m2', 't2', 't3', 'dos')]),
      ].join('\n'),
    );
    expect(roleOf(sessionOf(readEaf(STRAY, 'f.eaf')), 'main')).toBe(ROLES.UTTERANCE);
  });

  it('still goes by the name among tiers of one annotation each', () => {
    const ONES = eafOf(
      { t1: 0, t2: 1000 },
      [
        tier('notes', 'top', null, [timed('n1', 't1', 't2', 'x')]),
        tier('transcription', 'top', null, [timed('m1', 't1', 't2', 'uno')]),
      ].join('\n'),
    );
    expect(roleOf(sessionOf(readEaf(ONES, 'g.eaf')), 'transcription')).toBe(ROLES.UTTERANCE);
  });
});

describe('a top tier on the times of another', () => {
  const TX = tier('tx', 'top', null, [
    timed('a1', 't1', 't2', 'uno'),
    timed('a2', 't2', 't3', 'dos'),
  ]);
  const WD = tier('wd', 'sub', 'tx', [ref('w1', 'a1', 'uno'), ref('w2', 'a2', 'dos')]);
  const TL = tier('tl', 'top', null, [
    timed('b1', 't1', 't2', 'one'),
    timed('b2', 't2', 't3', 'two'),
  ]);
  const PAIR = eafOf({ t1: 0, t2: 1000, t3: 2000 }, [TX, WD, TL].join('\n'));

  it('hangs under the one with words, whichever comes first, and not where neither has', () => {
    const first = readEaf(eafOf({ t1: 0, t2: 1000, t3: 2000 }, [TL, TX, WD].join('\n')), 'o.eaf');
    expect(first.tiers.find((t) => t.id === 'tl').parentRef).toBe('tx');
    expect(first.tiers.find((t) => t.id === 'tx').parentRef).toBeNull();
    expect(roleOf(sessionOf(first), 'tx')).toBe(ROLES.UTTERANCE);
    const neither = readEaf(eafOf({ t1: 0, t2: 1000, t3: 2000 }, [TL, TX].join('\n')), 'p.eaf');
    expect(neither.tiers.map((t) => t.parentRef)).toEqual([null, null]);
  });

  it('stays a top tier where another tier of its type is not on its sentences’ times', () => {
    // Two speakers' extra tiers of one type: B's on the times of B's
    // sentences, A's not.
    const speaker = (p, times) =>
      [
        tier(`tx@${p}`, 'top', null, [
          timed(`${p}a1`, 't1', 't2', 'uno'),
          timed(`${p}a2`, 't2', 't3', 'dos'),
        ]),
        tier(`wd@${p}`, 'sub', `tx@${p}`, [
          ref(`${p}w1`, `${p}a1`, 'uno'),
          ref(`${p}w2`, `${p}a2`, 'dos'),
        ]),
        tier(`ex@${p}`, 'ext', null, [
          timed(`${p}e1`, 't1', 't2', 'x'),
          timed(`${p}e2`, 't2', times, 'y'),
        ]),
      ]
        .join('\n')
        .replaceAll('<TIER ', `<TIER PARTICIPANT="${p}" `);
    const two = eafOf(
      { t1: 0, t2: 1000, t3: 2000, t4: 1500 },
      [speaker('A', 't4'), speaker('B', 't3')].join('\n'),
    ).replace(
      '</ANNOTATION_DOCUMENT>',
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ext" TIME_ALIGNABLE="true"/></ANNOTATION_DOCUMENT>',
    );
    const parsed = readEaf(two, 'q.eaf');
    expect(parsed.tiers.filter((t) => t.id.startsWith('ex')).map((t) => t.parentRef)).toEqual([
      null,
      null,
    ]);
  });

  it('hangs under it as a sentence field', () => {
    const parsed = readEaf(PAIR, 'h.eaf');
    const tl = parsed.tiers.find((t) => t.id === 'tl');
    expect(tl.parentRef).toBe('tx');
    expect(tl.annotations.map((a) => a.ref)).toEqual(['a1', 'a2']);
    const s = sessionOf(parsed);
    expect(roleOf(s, 'tx')).toBe(ROLES.UTTERANCE);
    expect(roleOf(s, 'tl')).toBe(ROLES.SENTENCE_FIELD);
    const build = sessionBuild(s, { media });
    expect(build.documents[0].sentences.map((x) => x.fields.tl)).toEqual(['one', 'two']);
  });

  it('stays a top tier when a single time differs, when it has tiers under it, or when the counts differ', () => {
    const differs = eafOf(
      { t1: 0, t2: 1000, t3: 2000, t4: 1500 },
      [
        tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno'), timed('a2', 't2', 't3', 'dos')]),
        tier('tl', 'top', null, [timed('b1', 't1', 't2', 'one'), timed('b2', 't2', 't4', 'two')]),
      ].join('\n'),
    );
    expect(readEaf(differs, 'i.eaf').tiers.find((t) => t.id === 'tl').parentRef).toBeNull();
    const parent = eafOf(
      { t1: 0, t2: 1000 },
      [
        tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno')]),
        tier('tl', 'top', null, [timed('b1', 't1', 't2', 'one')]),
        tier('n', 'assoc', 'tl', [ref('c1', 'b1', 'x')]),
      ].join('\n'),
    );
    expect(readEaf(parent, 'j.eaf').tiers.find((t) => t.id === 'tl').parentRef).toBeNull();
    const fewer = eafOf(
      { t1: 0, t2: 1000, t3: 2000 },
      [
        tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno'), timed('a2', 't2', 't3', 'dos')]),
        tier('tl', 'top', null, [timed('b1', 't1', 't2', 'one')]),
      ].join('\n'),
    );
    expect(readEaf(fewer, 'k.eaf').tiers.find((t) => t.id === 'tl').parentRef).toBeNull();
  });

  it('stays a top tier when a third top tier is on the same times, or the earlier one is blank', () => {
    const three = eafOf(
      { t1: 0, t2: 1000, t3: 2000 },
      [
        tier('lang', 'top', null, [timed('l1', 't1', 't2', 'Xi'), timed('l2', 't2', 't3', 'Xi')]),
        tier('src', 'top', null, [
          timed('s1', 't1', 't2', 'p. 1'),
          timed('s2', 't2', 't3', 'p. 2'),
        ]),
        tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno'), timed('a2', 't2', 't3', 'dos')]),
      ].join('\n'),
    );
    expect(readEaf(three, 'n.eaf').tiers.map((t) => t.parentRef)).toEqual([null, null, null]);
    const blank = eafOf(
      { t1: 0, t2: 1000, t3: 2000 },
      [
        tier('code', 'top', null, [timed('c1', 't1', 't2', ''), timed('c2', 't2', 't3', '')]),
        tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno'), timed('a2', 't2', 't3', 'dos')]),
      ].join('\n'),
    );
    expect(readEaf(blank, 'o.eaf').tiers.find((t) => t.id === 'tx').parentRef).toBeNull();
  });
});

describe('a speaker with no word tier', () => {
  it('gets words from the text, as a file with no word tier does', () => {
    const TWO = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2000"/></TIME_ORDER>
<TIER TIER_ID="tx@A" PARTICIPANT="A" LINGUISTIC_TYPE_REF="top">${timed('a1', 't1', 't2', 'uno dos')}</TIER>
<TIER TIER_ID="wd@A" PARTICIPANT="A" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx@A">${ref('w1', 'a1', 'uno')}${ref('w2', 'a1', 'dos', 'w1')}</TIER>
<TIER TIER_ID="tx@B" PARTICIPANT="B" LINGUISTIC_TYPE_REF="top">${timed('b1', 't2', 't3', 'tres cuatro')}</TIER>
${Object.values(TYPES).join('')}
</ANNOTATION_DOCUMENT>`;
    const build = sessionBuild(sessionOf(readEaf(TWO, 'l.eaf')), { media });
    const doc = build.documents[0];
    expect(doc.words.map((w) => [...doc.body].slice(w.begin, w.end).join(''))).toEqual([
      'uno',
      'dos',
      'tres',
      'cuatro',
    ]);
    expect(losses(build).join('\n')).not.toContain('no words');
  });
});

describe('a sentence whose time slot holds no time', () => {
  it('is imported without a time, and counted', () => {
    const SLIP = eafOf(
      { t1: 120, t2: 1130, t3: 2240 },
      tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno'), timed('a2', 't2', 't3', 'dos')]),
    ).replace(
      '<TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2240"/>',
      '<TIME_SLOT TIME_SLOT_ID="t3" TIME_VAL0UE="2000"/>',
    );
    const build = sessionBuild(sessionOf(readEaf(SLIP, 's.eaf')), { media });
    expect(build.documents[0].sentences).toHaveLength(2);
    expect(losses(build)).toContain(
      '1 sentence has a time slot that holds no time, and is imported without a time.',
    );
  });
});

describe('a word tier that holds whole lines', () => {
  it('keeps each line as one word, and counts the words with a space', () => {
    const LINES = eafOf(
      { t1: 120, t2: 1130 },
      [
        tier('tx', 'top', null, [timed('a1', 't1', 't2', 'ama maka buru')]),
        tier('orth', 'sub', 'tx', [ref('w1', 'a1', 'ama maka buru')]),
      ].join('\n'),
    );
    const build = sessionBuild(sessionOf(readEaf(LINES, 'm.eaf')), { media });
    expect(build.documents[0].words).toHaveLength(1);
    expect(losses(build)).toContain('1 word holds a space: it is one word, as its tier has it.');
  });
});

describe('what the build says before anything is written', () => {
  it('lists each document’s warnings with its name', () => {
    const MANY = eafOf(
      { t1: 0, t2: 1000 },
      [
        tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno')]),
        tier('ft', 'sub', 'tx', [ref('f1', 'a1', 'one'), ref('f2', 'a1', 'two', 'f1')]),
      ].join('\n'),
    );
    let s = sessionOf(readEaf(MANY, 'm.eaf'));
    s = setRole(s, keyOf(s, 'ft'), ROLES.SENTENCE_FIELD);
    const build = sessionBuild(s, { media });
    expect(build.documentWarnings).toEqual([{ text: expect.anything(), document: 'm' }]);
    expect(build.documents[0].sentences[0].fields.ft).toBe('one two');
    expect(losses(build)).toEqual([
      'ft has several values under one annotation in 1 place. They are joined with a space.',
    ]);
  });
});

describe('two speakers whose word tiers differ in type', () => {
  // A's words divide A's sentences, B's words are in time inside B's.
  const TWINS = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="1500"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="2000"/></TIME_ORDER>
<TIER TIER_ID="tx@A" PARTICIPANT="A" LINGUISTIC_TYPE_REF="top">${timed('a1', 't1', 't2', 'uno dos')}</TIER>
<TIER TIER_ID="wd@A" PARTICIPANT="A" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx@A">${ref('w1', 'a1', 'uno')}${ref('w2', 'a1', 'dos', 'w1')}</TIER>
<TIER TIER_ID="tx@B" PARTICIPANT="B" LINGUISTIC_TYPE_REF="top">${timed('b1', 't2', 't4', 'tres cuatro')}</TIER>
<TIER TIER_ID="wd@B" PARTICIPANT="B" LINGUISTIC_TYPE_REF="inc" PARENT_REF="tx@B">${timed('v1', 't2', 't3', 'tres')}${timed('v2', 't3', 't4', 'cuatro')}</TIER>
${Object.values(TYPES).join('')}<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" CONSTRAINTS="Included_In" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;

  it('are one tier, the words of both', () => {
    const s = sessionOf(readEaf(TWINS, 'p.eaf'));
    const wd = s.comparison.nodes.filter((n) => n.baseName === 'wd');
    expect(wd).toHaveLength(1);
    expect(wd[0].annotationCount).toBe(4);
    const build = sessionBuild(s, { media });
    expect(build.documents[0].words).toHaveLength(4);
  });
});

describe('a tier with several annotations under one parent', () => {
  const SOUNDS = eafOf(
    { t1: 0, t2: 1000 },
    [
      tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno')]),
      tier('wd', 'sub', 'tx', [ref('w1', 'a1', 'uno')]),
      tier('ph', 'sub', 'wd', [
        ref('p1', 'w1', 'u'),
        ref('p2', 'w1', 'n', 'p1'),
        ref('p3', 'w1', 'o', 'p2'),
      ]),
      tier('ft', 'assoc', 'tx', [ref('f1', 'a1', 'one')]),
    ].join('\n'),
  );

  it('keeps every value, joined, as a field', () => {
    let s = sessionOf(readEaf(SOUNDS, 'q.eaf'));
    expect(roleOf(s, 'ft')).toBe(ROLES.SENTENCE_FIELD);
    expect(s.comparison.nodes.find((n) => n.baseName === 'ph').manyPerParent).toBe(true);
    // The morphemes are the suggestion's, so ph is taken there: as a word
    // field it is chosen by hand.
    s = setRole(s, keyOf(s, 'ph'), ROLES.WORD_FIELD);
    const build = sessionBuild(s, { media });
    expect(build.documents[0].words[0].fields.ph).toBe('u n o');
    expect(losses(build)).toEqual([
      'ph has several values under one annotation in 1 place. They are joined with a space.',
    ]);
  });
});

describe('a tier in time under the words with nothing under it', () => {
  const PHONES = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="300"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="600"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="top">${timed('a1', 't1', 't3', 'no')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="inc" PARENT_REF="tx">${timed('w1', 't1', 't3', 'no')}</TIER>
<TIER TIER_ID="ph" LINGUISTIC_TYPE_REF="inc" PARENT_REF="wd">${timed('p1', 't1', 't2', 'n')}${timed('p2', 't2', 't3', 'o')}</TIER>
${Object.values(TYPES).join('')}<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" CONSTRAINTS="Included_In" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;

  it('is not chosen on the table, nor are the words in time, and may be the morphemes', () => {
    let t = tableWith(PHONES, 'r.eaf');
    const row = (label) => rowsOf(t).find((r) => r.label === label);
    // Included_In says a tier has times, not what it is.
    expect(row('wd').becomes).toBeNull();
    t = setRow(t, row('wd').key, { becomes: BECOMES.WORDS });
    expect(row('ph').choices).toContain(BECOMES.MORPHEMES);
    expect(row('ph').becomes).toBeNull();
  });
});

describe('a time segment whose text is not a word of its sentence', () => {
  const SEGMENT = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="300"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="600"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="top">${timed('a1', 't1', 't4', 'id_svan_0058')}</TIER>
<TIER TIER_ID="seg" LINGUISTIC_TYPE_REF="inc" PARENT_REF="tx">${timed('s1', 't2', 't3', 'a')}</TIER>
${Object.values(TYPES).join('')}<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" CONSTRAINTS="Included_In" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;

  it('is not matched inside a word, and the sentence keeps its own time', () => {
    const s = sessionOf(readEaf(SEGMENT, 's.eaf'));
    expect(roleOf(s, 'seg')).toBe(ROLES.ALIGNMENT);
    const build = sessionBuild(s, { media });
    const [a] = build.documents[0].alignments;
    expect([a.begin, a.end, a.timeBegin, a.timeEnd]).toEqual([0, 12, 0, 1]);
    expect(losses(build)).toEqual([
      '1 time segment does not appear as words in the text of its sentence, and is not imported. A sentence with none placed keeps its own time.',
    ]);
  });
});

describe('a word tier that differs from its sentence’s text', () => {
  const DIFFERS = eafOf(
    { t1: 0, t2: 1000 },
    [
      tier('tx', 'top', null, [timed('a1', 't1', 't2', 'the cats sat on mats')]),
      tier('wd', 'sub', 'tx', [
        ref('w1', 'a1', 'the'),
        ref('w2', 'a1', 'kat', 'w1'),
        ref('w3', 'a1', 's', 'w2'),
        ref('w4', 'a1', 'sat', 'w3'),
        ref('w5', 'a1', 'on', 'w4'),
        ref('w6', 'a1', 'mats', 'w5'),
      ]),
      tier('ge', 'assoc', 'wd', [
        ref('g1', 'w1', 'DEF'),
        ref('g2', 'w2', 'cat'),
        ref('g3', 'w3', 'PL'),
        ref('g4', 'w4', 'sit.PST'),
        ref('g5', 'w5', 'on'),
        ref('g6', 'w6', 'mat.PL'),
      ]),
    ].join('\n'),
  );

  it('gives the sentence the words’ text, every gloss under its own word', () => {
    const s = sessionOf(readEaf(DIFFERS, 't.eaf'));
    const build = sessionBuild(s, { media });
    const doc = build.documents[0];
    expect(doc.body).toBe('the kat s sat on mats');
    const at = (w) => doc.body.slice(w.begin, w.end);
    expect(doc.words.map((w) => [at(w), w.fields.ge])).toEqual([
      ['the', 'DEF'],
      ['kat', 'cat'],
      ['s', 'PL'],
      ['sat', 'sit.PST'],
      ['on', 'on'],
      ['mats', 'mat.PL'],
    ]);
    expect(doc.sentences[0].fields.tx).toBe('the cats sat on mats');
    expect(losses(build)).toEqual([
      '1 sentence of “tx” takes its text from the words, which are not all found in its text. That text is kept as the field “tx”.',
    ]);
  });
});

describe('two tiers of one layout answered into one field', () => {
  const TWO = eafOf(
    { t1: 0, t2: 1000 },
    [
      tier('tx', 'top', null, [timed('a1', 't1', 't2', 'hello')]),
      tier('ft', 'assoc', 'tx', [ref('f1', 'a1', 'a greeting')]),
      tier('nt', 'assoc', 'tx', [ref('n1', 'a1', 'a note')]),
    ].join('\n'),
  );

  it('is a problem naming both, and nothing is built', () => {
    let s = sessionOf(readEaf(TWO, 'n.eaf'));
    expect(sessionProblems(s)).toEqual([]);
    const nt = s.comparison.nodes.find((n) => n.baseName === 'nt').key;
    s = setName(s, nt, 'ft');
    expect(english(sessionProblems(s))).toEqual([
      'ft, nt: one field, “ft”. Give all but one another field.',
    ]);
    expect(sessionBuild(s, { media })).toBeNull();
    // The rows it is about, for the step that made it.
    expect(sessionProblems(s)[0].values.rows).toEqual([keyOf(s, 'ft'), nt]);
  });
});

describe('a tier with several values per unit, in the table', () => {
  it('is set as any other', () => {
    const SOUNDS = eafOf(
      { t1: 0, t2: 1000 },
      [
        tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno')]),
        tier('wd', 'sub', 'tx', [ref('w1', 'a1', 'uno')]),
        tier('ps', 'assoc', 'wd', [ref('s1', 'w1', 'N')]),
        tier('ft', 'assoc', 'tx', [ref('f1', 'a1', 'one')]),
        tier('ph', 'sub', 'ft', [ref('p1', 'f1', 'o'), ref('p2', 'f1', 'n', 'p1')]),
      ].join('\n'),
    );
    let t = tableWith(SOUNDS, 'q.eaf');
    const ph = () => rowsOf(t).find((r) => r.label === 'ph');
    expect(ph().row.manyPerParent).toBe(true);
    // A subdivision of a value: not chosen, and a value of the sentence once set.
    expect(ph().becomes).toBeNull();
    t = setRow(t, ph().key, { becomes: BECOMES.ON_SENTENCE });
    expect([ph().becomes, ph().name]).toEqual([BECOMES.ON_SENTENCE, 'ph']);
    expect(rowsOf(t).find((r) => r.label === 'ps').row.manyPerParent).toBeFalsy();
  });
});

describe('a tier named after its own participant', () => {
  it('is called by its id when it is the only one of its row', () => {
    const ONE = eafOf(
      { t1: 0, t2: 1000 },
      tier('Remember-me', 'top', null, [timed('a1', 't1', 't2', 'FA1')]).replace(
        '<TIER ',
        '<TIER PARTICIPANT="Remember-me" ',
      ),
    );
    const s = sessionOf(readEaf(ONE, 'p.eaf'));
    expect(s.comparison.nodes.map(nodeLabel)).toEqual(['Remember-me']);
  });
});

describe('no-break spaces in the text', () => {
  const NBSP = eafOf(
    { t1: 0, t2: 1000 },
    [
      tier('tx', 'top', null, [timed('a1', 't1', 't2', 'quoi\u00A0?  ab\u202Fcd')]),
      tier('wd', 'sub', 'tx', [ref('w1', 'a1', 'quoi'), ref('w2', 'a1', 'ab\u202Fcd', 'w1')]),
    ].join('\n'),
  );

  it('are kept, and only ordinary whitespace is collapsed', () => {
    const doc = sessionBuild(sessionOf(readEaf(NBSP, 'b.eaf')), { media }).documents[0];
    expect(doc.body).toBe('quoi\u00A0? ab\u202Fcd');
    expect(doc.words.map((w) => [...doc.body].slice(w.begin, w.end).join(''))).toEqual([
      'quoi',
      'ab\u202Fcd',
    ]);
  });
});

describe('the losses of a batch', () => {
  const INC =
    '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" CONSTRAINTS="Included_In" TIME_ALIGNABLE="true"/>';
  // A sentence whose time segment is not a word of its text, whatever its id.
  const segment = (id) =>
    eafOf(
      { t1: 0, t2: 300, t3: 600 },
      [
        tier('tx', 'top', null, [timed('a1', 't1', 't3', id)]),
        tier('seg', 'inc', 'tx', [timed('s1', 't1', 't2', 'a')]),
      ].join('\n'),
    ).replace('</ANNOTATION_DOCUMENT>', `${INC}</ANNOTATION_DOCUMENT>`);

  it('are one line for each kind, its count summed over the documents', () => {
    const s = adoptBatch(emptySession(), [
      readEaf(segment('id_0001'), 'a.eaf'),
      readEaf(segment('id_0002'), 'b.eaf'),
    ]);
    const build = sessionBuild(s, { media });
    expect(build.documentWarnings).toHaveLength(2);
    expect(build.losses.map((l) => [english([l.text])[0], l.documents])).toEqual([
      [
        '2 time segments do not appear as words in the text of their sentences, and are not imported. A sentence with none placed keeps its own time.',
        ['a', 'b'],
      ],
    ]);
  });
});

describe('a gloss tier with two values under one morpheme', () => {
  const DOUBLED = eafOf(
    { t1: 0, t2: 1000 },
    [
      tier('tx', 'top', null, [timed('a1', 't1', 't2', 'ab c')]),
      tier('wd', 'sub', 'tx', [ref('w1', 'a1', 'ab'), ref('w2', 'a1', 'c', 'w1')]),
      tier('mb', 'sub', 'wd', [ref('m1', 'w1', 'ab'), ref('m2', 'w2', 'c')]),
      tier('gl', 'sub', 'mb', [
        ref('g1', 'm1', 'one'),
        ref('g2', 'm1', 'two', 'g1'),
        ref('g3', 'm2', 'three'),
      ]),
    ].join('\n'),
  );

  it('keeps its preselection, its values joined and counted', () => {
    let t = tableWith(DOUBLED, 'g.eaf');
    // A subdivision of the morphemes: not chosen, set here.
    const gl = rowsOf(t).find((r) => r.label === 'gl');
    expect(gl.becomes).toBeNull();
    t = setRow(t, gl.key, { becomes: BECOMES.ON_MORPHEME });
    const s = tableSession(t);
    expect(roleOf(s, 'gl')).toBe(ROLES.MORPH_FIELD);
    expect(roleOf(sessionOf(readEaf(DOUBLED, 'g.eaf')), 'gl')).toBe(ROLES.MORPH_FIELD);
    const build = sessionBuild(s, { media });
    expect(build.documents[0].words.map((x) => x.morphemes[0]?.fields.gl ?? null)).toEqual([
      'one two',
      'three',
    ]);
    expect(losses(build)).toContain(
      'gl has several values under one annotation in 1 place. They are joined with a space.',
    );
  });
});

describe('a sentence tier whose words are not all in its text, read from the tier', () => {
  // Two sentences: the words of the first are in its text, the second's not.
  const MIXED = eafOf(
    { t1: 0, t2: 1000, t3: 2000 },
    [
      tier('tx', 'top', null, [
        timed('a1', 't1', 't2', 'the dog'),
        timed('a2', 't2', 't3', 'the cats sat'),
      ]),
      tier('wd', 'sub', 'tx', [
        ref('w1', 'a1', 'the'),
        ref('w2', 'a1', 'dog', 'w1'),
        ref('w3', 'a2', 'the'),
        ref('w4', 'a2', 'kat', 'w3'),
        ref('w5', 'a2', 's', 'w4'),
        ref('w6', 'a2', 'sat', 'w5'),
      ]),
      tier('ge', 'assoc', 'wd', [
        ref('g1', 'w1', 'DEF'),
        ref('g2', 'w2', 'dog'),
        ref('g3', 'w3', 'DEF'),
        ref('g4', 'w4', 'cat'),
        ref('g5', 'w5', 'PL'),
        ref('g6', 'w6', 'sit.PST'),
      ]),
    ].join('\n'),
  );
  const glossed = (doc) =>
    doc.words.map((w) => [[...doc.body].slice(w.begin, w.end).join(''), w.fields.ge]);
  const all = [
    ['the', 'DEF'],
    ['dog', 'dog'],
    ['the', 'DEF'],
    ['kat', 'cat'],
    ['s', 'PL'],
    ['sat', 'sit.PST'],
  ];

  it('takes only that sentence from the words', () => {
    const build = sessionBuild(sessionOf(readEaf(MIXED, 'm.eaf')), { media });
    const doc = build.documents[0];
    expect(doc.body).toBe('the dog\nthe kat s sat');
    expect(glossed(doc)).toEqual(all);
    expect(doc.sentences.map((s) => s.fields.tx ?? null)).toEqual([null, 'the cats sat']);
    expect(losses(build)).toEqual([
      '1 sentence of “tx” takes its text from the words, which are not all found in its text. That text is kept as the field “tx”.',
    ]);
  });

  it('does so too when a person chooses the tier’s text, and says how many', () => {
    let s = sessionOf(readEaf(MIXED, 'm.eaf'));
    const key = keyOf(s, 'tx');
    s = setTextFrom(s, key, TEXT_FROM.TIER);
    const build = sessionBuild(s, { media });
    expect(glossed(build.documents[0])).toEqual(all);
    expect(build.textFrom[key]).toMatchObject({
      value: TEXT_FROM.TIER,
      chosen: true,
      sentences: 2,
      fromWords: 1,
    });
  });
});
