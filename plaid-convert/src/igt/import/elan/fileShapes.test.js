import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { emptySession, sessionBuild, sessionProblems, TEXT_FROM } from './session.js';
import {
  adoptBatch,
  setName,
  setRole,
  setTextFrom,
  withSpine,
} from '../../../../test/elanRoles.js';
import { nodeLabel, ROLES } from './schema.js';
import { addFiles, BECOMES, BY, rowsOf, setRow, startTable, tableSession } from './table.js';

// A file's table as the ELAN screen reads it, `tx` set to Sentences.
const tableWith = (text, name) => {
  let t = addFiles(startTable(), [readEaf(text, name)]);
  const tx = rowsOf(t).find((r) => r.label === 'tx' && !r.parentKey);
  t = setRow(t, tx.key, { becomes: BECOMES.SENTENCES }, { by: BY.ASSISTANT });
  return withSpine(t);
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
const keyOf = (s, name) => s.comparison.nodes.find((n) => n.baseName === name)?.key;
// A file's session with the sentences given to the tier named `sentences`,
// as a person gives them: nothing in the file says which tier holds them.
const sessionOf = (parsed, sentences = 'tx') => {
  const s = adoptBatch(emptySession(), [parsed]);
  return setRole(s, keyOf(s, sentences), ROLES.UTTERANCE);
};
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
    const s = sessionOf(parsed, 's');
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
    const s = sessionOf(readEaf(OTHER_TREE, 'c.eaf'), 's');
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
    let s = adoptBatch(emptySession(), [readEaf(IDS, 'd.eaf')]);
    s = setRole(s, keyOf(s, 'id'), ROLES.OFF);
    s = setRole(s, keyOf(s, 'utt'), ROLES.UTTERANCE);
    s = setRole(s, keyOf(s, 'tr'), ROLES.SENTENCE_FIELD);
    expect(sessionProblems(s).map(english)).toEqual([]);
    const build = sessionBuild(s, { media });
    expect(build.documents[0].body).toBe('uno dos');
    expect(build.documents[0].sentences[0].fields.tr).toBe('one two');
  });
});

describe('the sentence tier', () => {
  it('is never guessed: every top tier with annotations starts not chosen', () => {
    // A title of one annotation beside a tier of many with words under it,
    // a stray tier of one annotation, a tier named transcription: none of
    // their counts or names sets a tier.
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
        tier('transcription', 'top', null, [timed('t1', 't1', 't2', 'uno')]),
        tier('empty', 'top', null, []),
      ].join('\n'),
    );
    let s = adoptBatch(emptySession(), [readEaf(TITLE, 'e.eaf')]);
    expect(['text', 'main', 'w', 'transcription', 'empty'].map((n) => roleOf(s, n))).toEqual([
      null,
      null,
      null,
      null,
      ROLES.OFF,
    ]);
    // Chosen, the one subdivision under the sentences is the words.
    s = setRole(s, keyOf(s, 'main'), ROLES.UTTERANCE);
    expect(roleOf(s, 'w')).toBe(ROLES.WORD);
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

  it('stays a top tier, not chosen: sharing times says nothing of what it is', () => {
    for (const order of [
      [TX, WD, TL],
      [TL, TX, WD],
    ]) {
      const parsed = readEaf(eafOf({ t1: 0, t2: 1000, t3: 2000 }, order.join('\n')), 'o.eaf');
      expect(parsed.tiers.find((t) => t.id === 'tl').parentRef).toBeNull();
      const s = sessionOf(parsed);
      expect([roleOf(s, 'tx'), roleOf(s, 'wd'), roleOf(s, 'tl')]).toEqual([
        ROLES.UTTERANCE,
        ROLES.WORD,
        null,
      ]);
    }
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
    // The one subdivision under the words is the morphemes, as the file's
    // structure sets it: as a word field it is chosen by hand.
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
    let s = sessionOf(readEaf(SEGMENT, 's.eaf'));
    // Included_In says a tier has times, not what it is.
    expect(roleOf(s, 'seg')).toBeNull();
    s = setRole(s, keyOf(s, 'seg'), ROLES.ALIGNMENT);
    const build = sessionBuild(s, { media });
    const [a] = build.documents[0].alignments;
    expect([a.begin, a.end, a.timeBegin, a.timeEnd]).toEqual([0, 12, 0, 1]);
    expect(losses(build)).toEqual([
      '1 time segment does not appear as words in the text of its sentence. Such a sentence keeps its own time, and none of its segments is imported.',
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
    const s = adoptBatch(emptySession(), [readEaf(ONE, 'p.eaf')]);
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
    let s = adoptBatch(emptySession(), [
      readEaf(segment('id_0001'), 'a.eaf'),
      readEaf(segment('id_0002'), 'b.eaf'),
    ]);
    s = setRole(s, keyOf(s, 'tx'), ROLES.UTTERANCE);
    s = setRole(s, keyOf(s, 'seg'), ROLES.ALIGNMENT);
    const build = sessionBuild(s, { media });
    expect(build.documentWarnings).toHaveLength(2);
    expect(build.losses.map((l) => [english([l.text])[0], l.documents])).toEqual([
      [
        '2 time segments do not appear as words in the text of their sentences. Such a sentence keeps its own time, and none of its segments is imported.',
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
    // Nor in a session: nothing sets a subdivision of the morphemes.
    expect(roleOf(sessionOf(readEaf(DOUBLED, 'g.eaf')), 'gl')).toBeNull();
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

describe('a file whose times are all whole seconds, two seconds each', () => {
  // The times a Plaid export gives a text with none, with words under the
  // sentences so the text is from the tier and the words alike.
  const EVEN = (mark) =>
    eafOf(
      { t1: 0, t2: 2000, t3: 4000 },
      [
        tier('tx', 'top', null, [timed('a1', 't1', 't2', 'uno'), timed('a2', 't2', 't3', 'dos')]),
        tier('wd', 'sub', 'tx', [ref('w1', 'a1', 'uno'), ref('w2', 'a2', 'dos')]),
      ].join('\n'),
    ).replace(
      '<HEADER TIME_UNITS="milliseconds"/>',
      mark
        ? '<HEADER TIME_UNITS="milliseconds"><PROPERTY NAME="plaid-igt:placeholderTimes">true</PROPERTY></HEADER>'
        : '<HEADER TIME_UNITS="milliseconds"/>',
    );
  const times = (doc) => doc.alignments.map((a) => [a.timeBegin, a.timeEnd]);

  it('keeps them as times, whatever the text is from', () => {
    for (const from of [TEXT_FROM.TIER, TEXT_FROM.WORDS]) {
      let s = sessionOf(readEaf(EVEN(false), 'w.eaf'));
      s = setTextFrom(s, keyOf(s, 'tx'), from);
      const build = sessionBuild(s, { media });
      expect(times(build.documents[0])).toEqual([
        [0, 2],
        [2, 4],
      ]);
      expect(losses(build).join('\n')).not.toMatch(/placeholder/);
    }
  });

  it('drops them only where the file carries the mark of a Plaid export', () => {
    const build = sessionBuild(sessionOf(readEaf(EVEN(true), 'w.eaf')), { media });
    expect(times(build.documents[0])).toEqual([]);
    expect(build.documents[0].sentences).toHaveLength(2);
  });
});

// RP16 H3: DoReCo's ruul1235, made small. Under the sentences ref@GW106, the
// phonological line tx@GW106 and the orthographic line tx@A, both of
// PARTICIPANT GW106, and orig@A under tx@A. Another speaker's ref@UNK1 has
// tx@B with orig@B under it.
describe('two tiers of one base name and one speaker under one parent', () => {
  const ref = (id, of, v) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const tier = (id, type, parent, participant, body) =>
    `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''} PARTICIPANT="${participant}">${body}</TIER>`;
  const RUUL = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="1800"/></TIME_ORDER>
${tier('ref@GW106', 'ref', null, 'GW106', '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="r1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>0001</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>')}
${tier('tx@GW106', 'tx', 'ref@GW106', 'GW106', ref('p1', 'r1', 'amaβara'))}
${tier('tx@A', 'otx', 'ref@GW106', 'GW106', ref('o1', 'r1', 'Amabara'))}
${tier('orig@A', 'orig', 'tx@A', 'GW106', ref('g1', 'o1', 'Amabara (orig)'))}
${tier('ref@UNK1', 'ref', null, 'UNK1', '<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="r2" TIME_SLOT_REF1="t2" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE>0002</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>')}
${tier('tx@B', 'otx', 'ref@UNK1', 'UNK1', ref('o2', 'r2', 'Yee'))}
${tier('orig@B', 'orig', 'tx@B', 'UNK1', ref('g2', 'o2', 'Yee (orig)'))}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ref" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="tx" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="otx" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="orig" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

  it('are two rows named by their full ids, every value imported, and a speaker’s field meets no other speaker’s', () => {
    let t = addFiles(startTable(), [readEaf(RUUL, 'ruul.eaf')]);
    const labels = rowsOf(t).map((r) => r.label);
    // tx@B, alone of its speaker's, keeps its base name.
    expect(labels).toEqual(['ref', 'tx@GW106', 'tx@A', 'orig@A', 'tx', 'orig@B']);
    const refRow = rowsOf(t).find((r) => r.label === 'ref');
    t = setRow(t, refRow.key, { becomes: BECOMES.SENTENCES });
    // Each a value on each sentence, as the files state, orig@A and orig@B
    // both named "orig": two speakers, so no clash.
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const doc = sessionBuild(s, { media }).documents[0];
    expect(doc.sentences.map((x) => x.fields)).toEqual([
      { 'tx@GW106': 'amaβara', 'tx@A': 'Amabara', orig: 'Amabara (orig)' },
      { tx: 'Yee', orig: 'Yee (orig)' },
    ]);
    expect(doc.warnings.filter((w) => w.values?.change?.kind === 'severalJoined')).toEqual([]);
  });
});
