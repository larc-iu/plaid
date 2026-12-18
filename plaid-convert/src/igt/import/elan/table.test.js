import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { sessionBuild, sessionProblems } from './session.js';
import {
  addFiles,
  BECOMES,
  BY,
  dropFile,
  entryFields,
  glossFields,
  groupsOf,
  LEFT_OUT,
  namesFor,
  rowsOf,
  setRow,
  sharedNames,
  startTable,
  tableSession,
} from './table.js';
import { english } from '../../../../test/english.js';

const B = BECOMES;
const ref = (id, of, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;

// tx sentences, wd words, mb morphemes with gl and ps under them, ft a
// translation, nt an empty tier, and `gl` named as given.
const eaf = ({ gl = 'gl', extra = '' } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref('w1', 'a1', 'los')}${ref('w2', 'a1', 'perros', 'w1')}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${ref('m1', 'w1', 'lo')}${ref('m2', 'w1', '-s', 'm1')}${ref('m3', 'w2', 'perro')}${ref('m4', 'w2', '-s', 'm3')}</TIER>
<TIER TIER_ID="${gl}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ref('g1', 'm1', 'the')}${ref('g2', 'm2', 'PL')}${ref('g3', 'm3', 'dog')}${ref('g4', 'm4', 'PL')}</TIER>
<TIER TIER_ID="ps" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ref('p1', 'm1', 'det')}${ref('p2', 'm2', 'sfx')}${ref('p3', 'm3', 'n')}${ref('p4', 'm4', 'sfx')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f1', 'a1', 'the dogs')}</TIER>
<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx"></TIER>
${extra}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

const media = { byFile: new Map(), tracks: new Map() };
const tableOf = (files, options = {}) =>
  addFiles(
    startTable({ schema: { skipEmptyTiers: true }, ...options }),
    files.map(([name, text]) => readEaf(text, name)),
  );
const row = (t, label) => rowsOf(t).find((r) => r.label === label);
const keyOf = (t, label) => row(t, label).key;

describe('the rows', () => {
  it('are filled by the fixed rules, never as glosses or entry fields', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    expect(rowsOf(t).map((r) => [r.label, r.becomes, r.name])).toEqual([
      ['tx', B.SENTENCES, null],
      ['wd', B.WORDS, null],
      ['mb', B.MORPHEMES, null],
      ['gl', B.ON_MORPHEME, 'gl'],
      ['ps', B.ON_MORPHEME, 'ps'],
      ['ft', B.ON_SENTENCE, 'ft'],
      ['nt', B.OUT, null],
    ]);
    expect(row(t, 'nt').why).toBe(LEFT_OUT.EMPTY);
    expect(rowsOf(t).every((r) => r.by === null)).toBe(true);
  });

  it('offer what the place of their tier allows', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    expect(row(t, 'tx').choices).toEqual([B.SENTENCES, B.OUT]);
    expect(row(t, 'wd').choices).toEqual([B.WORDS, B.ON_SENTENCE, B.OUT]);
    expect(row(t, 'mb').choices).toEqual([B.MORPHEMES, B.ON_WORD, B.OUT]);
    expect(row(t, 'gl').choices).toEqual([B.GLOSSES, B.ENTRY, B.ON_MORPHEME, B.OUT]);
    expect(row(t, 'ft').choices).toEqual([B.ON_SENTENCE, B.OUT]);
    expect(row(t, 'nt').choices).toEqual([B.OUT]);
  });

  it('under a tier left out can only be left out, and take their settings back with it', () => {
    let t = tableOf([['a.eaf', eaf()]]);
    t = setRow(t, keyOf(t, 'gl'), { becomes: B.GLOSSES });
    t = setRow(t, keyOf(t, 'wd'), { becomes: B.OUT });
    expect(row(t, 'mb')).toMatchObject({ becomes: B.OUT, choices: [B.OUT], why: LEFT_OUT.NOT_UNDER });
    expect(row(t, 'gl')).toMatchObject({ becomes: B.OUT, by: null });
    t = setRow(t, keyOf(t, 'wd'), { becomes: B.WORDS });
    expect(row(t, 'mb').becomes).toBe(B.MORPHEMES);
    expect(row(t, 'gl')).toMatchObject({ becomes: B.GLOSSES, by: BY.PERSON });
  });

  it('refuse a setting their place does not offer, and a person’s row to an assistant', () => {
    let t = tableOf([['a.eaf', eaf()]]);
    expect(() => setRow(t, keyOf(t, 'ft'), { becomes: B.GLOSSES })).toThrow();
    expect(() => setRow(t, 'nothing', { becomes: B.OUT })).toThrow();
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ENTRY }, { by: BY.ASSISTANT });
    expect(row(t, 'ps').by).toBe(BY.ASSISTANT);
    // The assistant may change its own again, never a person's.
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.OUT }, { by: BY.ASSISTANT });
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ON_MORPHEME });
    expect(row(t, 'ps').by).toBe(BY.PERSON);
    expect(() =>
      setRow(t, keyOf(t, 'ps'), { becomes: B.ENTRY }, { by: BY.ASSISTANT }),
    ).toThrow();
  });

  it('keep a name given when the setting changes, and name the glosses after the project’s gloss field', () => {
    let t = tableOf([['a.eaf', eaf()]], { glossField: 'Gloss' });
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ON_MORPHEME, name: 'POS' });
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ENTRY });
    expect(row(t, 'ps').name).toBe('POS');
    t = setRow(t, keyOf(t, 'gl'), { becomes: B.GLOSSES });
    expect(row(t, 'gl').name).toBe('Gloss');
  });
});

describe('a batch of files', () => {
  it('is one view a set of files with the same tiers, and a setting follows the tier into each', () => {
    let t = tableOf([
      ['a.eaf', eaf()],
      ['b.eaf', eaf()],
      ['c.eaf', eaf({ extra: '' }).replace('"ft"', '"free"')],
    ]);
    const groups = groupsOf(t);
    expect(groups.map((g) => g.files)).toEqual([['a.eaf', 'b.eaf'], ['c.eaf']]);
    // gl is one row, in both views.
    const gl = keyOf(t, 'gl');
    expect(groups.every((g) => g.rows.includes(gl))).toBe(true);
    t = setRow(t, gl, { becomes: B.GLOSSES });
    const build = sessionBuild(tableSession(t), { media });
    expect(build.documents.map((d) => d.words[1].morphemes[0].fields.gl)).toEqual([
      'dog',
      'dog',
      'dog',
    ]);
    t = dropFile(t, 'c.eaf');
    expect(groupsOf(t)).toHaveLength(1);
    expect(row(t, 'gl').becomes).toBe(B.GLOSSES);
  });

  it('says which tiers one field name joins, and offers the names in use and the project’s', () => {
    let t = tableOf(
      [
        ['a.eaf', eaf()],
        ['b.eaf', eaf({ gl: 'gloss-en' })],
      ],
      { fields: { Morpheme: ['Gloss'], Word: [], Sentence: [] } },
    );
    expect(sharedNames(t)).toEqual([]);
    t = setRow(t, keyOf(t, 'gloss-en'), { becomes: B.ON_MORPHEME, name: 'gl' });
    expect(sharedNames(t)).toEqual([{ name: 'gl', scope: 'Morpheme', tiers: ['gl', 'gloss-en'] }]);
    expect(namesFor(t, keyOf(t, 'ps'))).toEqual(['gl', 'Gloss']);
    expect(namesFor(t, keyOf(t, 'ft'))).toEqual([]);
    // In different files, one field holds both, and nothing refuses it.
    expect(sessionProblems(tableSession(t))).toEqual([]);
  });

  it('refuses two tiers of one file in one field, and a field with no name, naming the rows', () => {
    let t = tableOf([['a.eaf', eaf()]]);
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ON_MORPHEME, name: 'gl' });
    const [one] = sessionProblems(tableSession(t));
    expect(one.values.rows.sort()).toEqual([keyOf(t, 'gl'), keyOf(t, 'ps')].sort());
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ON_MORPHEME, name: ' ' });
    const problems = sessionProblems(tableSession(t));
    expect(english(problems)).toEqual(['“ps” needs a name.']);
    expect(problems[0].values.rows).toEqual([keyOf(t, 'ps')]);
  });
});

describe('the session', () => {
  it('names the glosses and the fields kept once per entry, which the build fills', () => {
    let t = tableOf([['a.eaf', eaf()]]);
    t = setRow(t, keyOf(t, 'gl'), { becomes: B.GLOSSES });
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ENTRY, name: 'POS' });
    const s = tableSession(t);
    expect(glossFields(s)).toEqual(['gl']);
    expect(entryFields(s)).toEqual(['POS']);
    const build = sessionBuild(s, { media });
    expect(build.documents[0].words[1].morphemes[0].fields).toEqual({ gl: 'dog', POS: 'n' });
    // Each sentence names the annotation it is, for the screen to draw.
    expect(build.documents[0].sentences.map((x) => x.annotation)).toEqual(['a1']);
  });

  it('leaves out a segment number tier, whatever is above it', () => {
    const seg = `<TIER TIER_ID="A_phrase-segnum-en" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('s1', 'a1', '1')}</TIER>`;
    const t = tableOf([['a.eaf', eaf({ extra: seg })]]);
    expect(row(t, 'A_phrase-segnum-en')).toMatchObject({
      becomes: B.OUT,
      choices: [B.OUT],
      why: LEFT_OUT.NUMBERS,
    });
  });
});
