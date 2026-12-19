// The owner's rulings 6 and 9 of 2026-12-19 after RP17 H1 and RP18 H4: a
// tier with one annotation for each annotation of a top tier may be the
// sentences, the top tier then a value on each sentence, and the other
// tiers under the top tier are offered as under the sentences. Synthetic
// files of the hunters' shapes: Myaamia's orth under ref, DoReCo's tx
// under ref with the words beside it.
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { matchMediaFiles } from './buildDocuments.js';
import { sessionBuild, sessionProblems } from './session.js';
import { addFiles, BECOMES as B, rowsOf, setRow, startTable, tableSession } from './table.js';

const head = (slots) => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map((v, i) => `<TIME_SLOT TIME_SLOT_ID="t${i}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>`;
const al = (id, a, b, v) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t${a}" TIME_SLOT_REF2="t${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
const rf = (id, ref, v) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${ref}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
const types = `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sym" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<CONSTRAINT STEREOTYPE="Symbolic_Subdivision"/><CONSTRAINT STEREOTYPE="Symbolic_Association"/><CONSTRAINT STEREOTYPE="Included_In"/>
</ANNOTATION_DOCUMENT>`;

// Myaamia's shape: ids, the transcription a subdivision of one annotation
// for each id, the morphemes under it, translations under the ids.
const myaamia = `${head([0, 1000, 1200, 2000])}
<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="top">${al('r1', 0, 1, 'U1')}${al('r2', 2, 3, 'U2')}</TIER>
<TIER TIER_ID="orth" LINGUISTIC_TYPE_REF="sub" PARENT_REF="ref">${rf('o1', 'r1', 'ama maka')}${rf('o2', 'r2', 'buru')}</TIER>
<TIER TIER_ID="trans" LINGUISTIC_TYPE_REF="sym" PARENT_REF="ref">${rf('e1', 'r1', 'the dog eats')}${rf('e2', 'r2', 'it eats')}</TIER>
${types}`;

// DoReCo's shape: ids, the transcription and translation under them, the
// words beside the transcription, timed inside the ids.
const doreco = `${head([0, 400, 1000, 1200, 2000])}
<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="top">${al('r1', 0, 2, '0001')}${al('r2', 3, 4, '0002')}</TIER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="sym" PARENT_REF="ref">${rf('x1', 'r1', 'ama maka')}${rf('x2', 'r2', 'buru')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="sym" PARENT_REF="ref">${rf('f1', 'r1', 'the dog eats')}${rf('f2', 'r2', 'it eats')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="inc" PARENT_REF="ref">${al('w1', 0, 1, 'ama')}${al('w2', 1, 2, 'maka')}${al('w3', 3, 4, 'buru')}</TIER>
<TIER TIER_ID="gl" LINGUISTIC_TYPE_REF="sym" PARENT_REF="wd">${rf('g1', 'w1', 'dog')}${rf('g2', 'w2', 'eat')}${rf('g3', 'w3', 'eat')}</TIER>
${types}`;

const tableOf = (xml) => addFiles(startTable(), [readEaf(xml, 'x.eaf', { structural: true })]);
const row = (t, label) => rowsOf(t).find((r) => r.label === label);
const set = (t, label, becomes) => {
  expect(row(t, label).choices).toContain(becomes);
  return setRow(t, row(t, label).key, { becomes });
};
const docOf = (t) => {
  const s = tableSession(t);
  expect(sessionProblems(s)).toEqual([]);
  return sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents[0];
};
const text = (doc, x) => [...doc.body].slice(x.begin, x.end).join('').trim();

describe('a transcription with one annotation for each id', () => {
  it('Myaamia’s orth may be the sentences, the ids and translations a value on each (RP17 H1)', () => {
    let t = tableOf(myaamia);
    t = set(t, 'orth', B.SENTENCES);
    t = set(t, 'ref', B.ON_SENTENCE);
    t = set(t, 'trans', B.ON_SENTENCE);
    const doc = docOf(t);
    expect(doc.sentences.map((x) => [text(doc, x), x.fields.ref, x.fields.trans])).toEqual([
      ['ama maka', 'U1', 'the dog eats'],
      ['buru', 'U2', 'it eats'],
    ]);
  });

  it('DoReCo’s tx may be the sentences with the words beside it, and the ids left out (RP18 H4)', () => {
    let t = tableOf(doreco);
    t = set(t, 'tx', B.SENTENCES);
    t = set(t, 'ref', B.OUT);
    t = set(t, 'wd', B.WORDS);
    t = set(t, 'gl', B.ON_WORD);
    t = set(t, 'ft', B.ON_SENTENCE);
    const doc = docOf(t);
    expect(doc.sentences.map((x) => [text(doc, x), x.fields.ft])).toEqual([
      ['ama maka', 'the dog eats'],
      ['buru', 'it eats'],
    ]);
    expect(doc.words.map((w) => [text(doc, w), w.fields.gl])).toEqual([
      ['ama', 'dog'],
      ['maka', 'eat'],
      ['buru', 'eat'],
    ]);
  });
});

// Ruling 8 after RP17 H3: a top tier of at most one value per file.
describe('a title tier', () => {
  const titled = `${head([0, 1000, 1200, 2000, 0, 2000])}
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="top">${al('x1', 0, 1, 'ama maka')}${al('x2', 2, 3, 'buru')}</TIER>
<TIER TIER_ID="title" LINGUISTIC_TYPE_REF="top">${al('h1', 4, 5, 'The dog')}</TIER>
${types}`;

  it('may be on the document, a document field under its name (RP17 H3)', () => {
    let t = tableOf(titled);
    t = set(t, 'tx', B.SENTENCES);
    expect(row(t, 'title').choices).toEqual(expect.arrayContaining([B.ON_DOCUMENT, B.OUT]));
    t = set(t, 'title', B.ON_DOCUMENT);
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const built = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    expect(built.documents[0].metadata).toMatchObject({ title: 'The dog' });
    expect(built.stats.skipped).toEqual([]);
  });
});
