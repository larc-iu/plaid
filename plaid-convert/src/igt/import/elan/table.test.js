import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { emptySession, sessionBuild, sessionProblems, TEXT_FROM } from './session.js';
import { adoptBatch, setRole, withSpine } from '../../../../test/elanRoles.js';
import { readTextGrid } from './readTextGrid.js';
import { nodeLabel, ROLES } from './schema.js';
import {
  addFiles,
  BECOMES,
  BY,
  dropFile,
  entryFields,
  followedRows,
  glossFields,
  keepRest,
  keepToRow,
  groupsOf,
  leaveOutRest,
  restLeavesOut,
  restLeftOut,
  unchosenOf,
  LEFT_OUT,
  namesFor,
  rowsOf,
  setRow,
  setTextFrom,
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
// The files' table with the top rows named in `sentences` set to Sentences
// by a person, as the table sets no top tier itself.
const tableOf = (files, { sentences = ['tx'], spine = true, ...options } = {}) => {
  let t = addFiles(
    startTable({ schema: { skipEmptyTiers: true }, ...options }),
    files.map(([name, text]) => readEaf(text, name, { structural: true })),
  );
  for (const r of rowsOf(t)) {
    if (!r.parentKey && sentences.includes(r.label) && r.choices.includes(B.SENTENCES)) {
      t = setRow(t, r.key, { becomes: B.SENTENCES }, { by: BY.ASSISTANT });
    }
  }
  return spine ? withSpine(t) : t;
};
const row = (t, label) => rowsOf(t).find((r) => r.label === label);
const keyOf = (t, label) => row(t, label).key;

describe('the rows', () => {
  it('start not chosen at the top and below the sentences, a one-to-one tier a value at its level, never glosses or entry fields', () => {
    const open = tableOf([['a.eaf', eaf()]], { sentences: [] });
    expect(rowsOf(open).map((r) => [r.label, r.becomes])).toEqual([
      ['tx', null],
      ['wd', B.OUT],
      ['mb', B.OUT],
      ['gl', B.OUT],
      ['ps', B.OUT],
      // One-to-one with the top tier, it may still be the sentences
      // (rule E): not folded away as left out.
      ['ft', null],
      ['nt', B.OUT],
    ]);
    expect(row(open, 'wd').why).toBe(LEFT_OUT.NOT_UNDER);
    // Nothing under the sentences is preset as the words or the morphemes.
    const bare = tableOf([['a.eaf', eaf()]], { spine: false });
    expect(rowsOf(bare).map((r) => [r.label, r.becomes])).toEqual([
      ['tx', B.SENTENCES],
      ['wd', null],
      ['mb', B.OUT],
      ['gl', B.OUT],
      ['ps', B.OUT],
      ['ft', B.ON_SENTENCE],
      ['nt', B.OUT],
    ]);
    // Once a person sets them, a one-to-one tier is a value at its level.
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
    expect(rowsOf(t).every((r) => r.by === null || ['tx', 'wd', 'mb'].includes(r.label))).toBe(
      true,
    );
  });

  it('keep each sentence its own times, with a tier of signs inside the sentences', () => {
    // RP12 F5: Ref 0 to 2000, two signs in time inside it.
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="300"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="900"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="1200"/><TIME_SLOT TIME_SLOT_ID="t5" TIME_VALUE="2000"/></TIME_ORDER>
<TIER TIER_ID="Ref" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t5"><ANNOTATION_VALUE>HOLA TEMA</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="MD" LINGUISTIC_TYPE_REF="incl" PARENT_REF="Ref"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="s1" TIME_SLOT_REF1="t2" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE>HOLA</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="s2" TIME_SLOT_REF1="t3" TIME_SLOT_REF2="t4"><ANNOTATION_VALUE>TEMA</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="incl" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
</ANNOTATION_DOCUMENT>`;
    const t = tableOf([['a.eaf', xml]], { sentences: ['Ref'] });
    // No setting for the times alone (the owner's ruling of 2026-12-20).
    expect(row(t, 'MD').choices).toEqual([B.WORDS, B.ON_SENTENCE, B.SENTENCES, B.OUT]);
    const build = sessionBuild(tableSession(t), { media });
    const [doc] = build.documents;
    // The one time is the sentence's own, from Ref.
    expect(doc.alignments).toHaveLength(1);
    expect(doc.alignments[0]).toMatchObject({ begin: 0, end: 9, timeBegin: 0, timeEnd: 2 });
  });

  it('offer what the place of their tier allows', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    // One sentence in the file: it may also be a field of the document.
    expect(row(t, 'tx').choices).toEqual([B.SENTENCES, B.ON_DOCUMENT, B.OUT]);
    expect(row(t, 'wd').choices).toEqual([B.WORDS, B.ON_SENTENCE, B.OUT]);
    expect(row(t, 'mb').choices).toEqual([B.MORPHEMES, B.ON_WORD, B.SPELLING, B.OUT]);
    expect(row(t, 'gl').choices).toEqual([B.GLOSSES, B.ENTRY, B.ON_MORPHEME, B.MORPH_TYPE, B.OUT]);
    // One-to-one with the sentences, it may be them instead (rule E).
    expect(row(t, 'ft').choices).toEqual([B.ON_SENTENCE, B.SENTENCES, B.OUT]);
    // Empty, it starts left out and may be a field that holds no values.
    expect(row(t, 'nt').choices).toEqual([B.ON_SENTENCE, B.OUT]);
  });

  it('under a tier left out can only be left out, and take their settings back with it', () => {
    let t = tableOf([['a.eaf', eaf()]]);
    t = setRow(t, keyOf(t, 'gl'), { becomes: B.GLOSSES });
    t = setRow(t, keyOf(t, 'wd'), { becomes: B.OUT });
    expect(row(t, 'mb')).toMatchObject({
      becomes: B.OUT,
      choices: [B.OUT],
      why: LEFT_OUT.NOT_UNDER,
    });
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
    expect(() => setRow(t, keyOf(t, 'ps'), { becomes: B.ENTRY }, { by: BY.ASSISTANT })).toThrow();
  });

  it('keep a name given when the setting changes, and name the glosses after the project’s gloss field', () => {
    let t = tableOf([['a.eaf', eaf()]], { glossField: 'Gloss' });
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ON_MORPHEME, name: 'POS' });
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ENTRY });
    expect(row(t, 'ps').name).toBe('POS');
    t = setRow(t, keyOf(t, 'gl'), { becomes: B.GLOSSES });
    expect(row(t, 'gl').name).toBe('Gloss');
  });

  it('fill one gloss field from every row set to Glosses, named after the first', () => {
    let t = tableOf([
      ['a.eaf', eaf()],
      ['b.eaf', eaf({ gl: 'ge' })],
    ]);
    t = setRow(t, keyOf(t, 'gl'), { becomes: B.GLOSSES });
    t = setRow(t, keyOf(t, 'ge'), { becomes: B.GLOSSES });
    expect([row(t, 'gl').name, row(t, 'ge').name]).toEqual(['gl', 'gl']);
    expect(glossFields(tableSession(t))).toEqual(['gl']);
    expect(sessionProblems(tableSession(t))).toEqual([]);
  });

  it('start a tier named as the project’s gloss field on every morpheme, never as Glosses', () => {
    const t = tableOf([['a.eaf', eaf()]], { glossField: 'gl' });
    expect(row(t, 'gl').becomes).toBe(B.ON_MORPHEME);
    expect(glossFields(tableSession(t))).toEqual([]);
  });
});

describe('the counts', () => {
  it('count every word imported, punctuation alone too, as the documents hold them (RP30 M1)', () => {
    const marked = eaf()
      .replace('los perros', 'los perros ****')
      .replace(
        `${ref('w2', 'a1', 'perros', 'w1')}`,
        `${ref('w2', 'a1', 'perros', 'w1')}${ref('w3', 'a1', '****', 'w2')}`,
      );
    const t = tableOf([['a.eaf', marked]]);
    const build = sessionBuild(tableSession(t), { media });
    expect(build.documents[0].words).toHaveLength(3);
    expect(build.stats.words).toBe(3);
  });
});

describe('a setting', () => {
  it('follows the tier’s name into the other rows of that name set as it was', () => {
    const other = eaf()
      .replace('TIER_ID="wd"', 'TIER_ID="words"')
      .replace('PARENT_REF="wd"', 'PARENT_REF="words"');
    let t = tableOf([
      ['a.eaf', eaf()],
      ['b.eaf', other],
    ]);
    const ps = () => rowsOf(t).filter((r) => r.label === 'ps');
    expect(ps()).toHaveLength(2);
    expect(new Set(ps().map((r) => r.becomes)).size).toBe(1);
    const before = ps().map((r) => r.becomes);
    t = setRow(t, ps()[0].key, { becomes: B.OUT });
    expect(ps().map((r) => r.becomes)).toEqual([B.OUT, B.OUT]);
    // Said, and undone for the other row alone.
    expect(followedRows(t)).toEqual({ key: ps()[0].key, rows: [ps()[1].key] });
    const kept = keepToRow(t);
    expect(
      rowsOf(kept)
        .filter((r) => r.label === 'ps')
        .map((r) => r.becomes),
    ).toEqual([B.OUT, before[1]]);
    expect(followedRows(kept)).toBeNull();
    // The next setting forgets it.
    expect(followedRows(setRow(t, row(t, 'ft').key, { becomes: B.OUT }))).toBeNull();
  });
});

describe('tiers named after their speakers', () => {
  it('make a row named by their tier ids', () => {
    const top = (id, v, from) =>
      `<TIER TIER_ID="${id}" PARTICIPANT="${id}" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}1" TIME_SLOT_REF1="t${from}" TIME_SLOT_REF2="t${from + 1}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>`;
    const file = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="10"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="910"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="1010"/></TIME_ORDER>
${top('CHI', 'hola', 1)}${top('FA1', 'adios', 2)}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;
    const t = tableOf([['c.eaf', file]]);
    expect(rowsOf(t).map((r) => r.label)).toEqual(['CHI, FA1']);
  });
});

describe('rows not chosen', () => {
  // b.eaf: a second top tier, notes, over the sentences' time.
  const notes = eaf({
    extra:
      '<TIER TIER_ID="notes" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="n1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>a note</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>',
  });
  const both = (sentences) =>
    tableOf(
      [
        ['a.eaf', eaf()],
        ['b.eaf', notes],
      ],
      { sentences },
    );

  it('are listed by pattern, build the rest, and say no problem for want of sentences', () => {
    const t = both([]);
    expect(
      unchosenOf(t).map((g) => [
        g.index,
        g.rows.map((k) => rowsOf(t).find((r) => r.key === k).label),
      ]),
    ).toEqual([
      [1, ['tx']],
      [2, ['tx', 'notes']],
    ]);
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    expect(sessionBuild(s, { media }).documents).toEqual([]);
    // Once a's sentences are chosen, a is built, b waits for notes.
    const one = both(['tx']);
    expect(unchosenOf(one).map((g) => g.index)).toEqual([2]);
    const built = sessionBuild(tableSession(one), { media });
    expect(built.documents.map((d) => d.id)).toEqual(['a.eaf', 'b.eaf']);
    // notes, not chosen, is never counted as left out.
    expect(built.stats.skipped.map((x) => x.label)).toEqual([]);
  });

  it('left out in one step name their values and the rows under a tier set (RP16 H2)', () => {
    // wd, mb and the rest wait under tx, the spine not set.
    const t = tableOf(
      [
        ['a.eaf', eaf()],
        ['b.eaf', notes],
      ],
      { sentences: ['tx'], spine: false },
    );
    const waiting = rowsOf(t).filter((r) => r.becomes == null);
    const out = leaveOutRest(t, 0);
    const rest = restLeftOut(out);
    expect(rest.items.map((x) => x.label)).toEqual(waiting.map((r) => r.label));
    expect(rest.items.every((x) => x.values > 0)).toBe(true);
    // Every row left out under tx, which a person set to Sentences, is named
    // under it.
    const underTx = waiting.filter((r) => r.parentKey).map((r) => r.label);
    expect(underTx.length).toBeGreaterThan(0);
    const tx = rest.under.find((u) => u.label === 'tx');
    expect(tx).toMatchObject({ becomes: B.SENTENCES, by: BY.ASSISTANT });
    expect(tx.rows.map((x) => x.label)).toEqual(expect.arrayContaining(underTx));
  });

  it('left out in one step count only the annotations with text as values (RP20 M3)', () => {
    const blank = notes.replace(
      '</ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      '</ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="n2" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE> </ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
    );
    expect(blank).not.toBe(notes);
    const t = tableOf([['b.eaf', blank]]);
    const rest = restLeftOut(leaveOutRest(t, 0));
    expect(rest.items.find((x) => x.label === 'notes').values).toBe(1);
  });

  it('are left out in one step for a pattern, said, and put back in one step', () => {
    const t = both(['tx']);
    const out = leaveOutRest(t, 2);
    expect(row(out, 'notes')).toMatchObject({ becomes: B.OUT, by: BY.PERSON });
    expect(unchosenOf(out)).toEqual([]);
    expect(restLeftOut(out)).toMatchObject({ index: 2, rows: [keyOf(t, 'notes')] });
    // A pattern with nothing to choose changes nothing.
    expect(leaveOutRest(out, 1)).toBe(out);
    const back = keepRest(out);
    expect(row(back, 'notes').becomes).toBeNull();
    expect(restLeftOut(back)).toBeNull();
    // The next setting ends what can be put back.
    expect(restLeftOut(setRow(out, keyOf(out, 'ft'), { becomes: B.OUT }))).toBeNull();
  });

  it('say before any sentences that the button would leave out nothing (RP29 M3)', () => {
    // Every tier of eaf() may be the sentences: nothing to leave out yet.
    const none = tableOf([['a.eaf', eaf()]], { sentences: [] });
    expect(leaveOutRest(none, 0)).toBe(none);
    expect(restLeavesOut(none, 0)).toBe(false);
    expect(restLeavesOut(none, 1)).toBe(false);
    // With the sentences set, it leaves out the rest, as said.
    const t = both(['tx']);
    expect(restLeavesOut(t, 0)).toBe(true);
    expect(leaveOutRest(t, 0)).not.toBe(t);
    expect(restLeavesOut(leaveOutRest(t, 0), 0)).toBe(false);
  });

  it('are left out in one step for every pattern at once (index 0), and put back', () => {
    // Before any sentences, the tiers that could be them stay (RP17 M6).
    const none = both([]);
    const could = rowsOf(none)
      .filter((r) => r.becomes == null && r.choices.includes(B.SENTENCES))
      .map((r) => r.key);
    expect(could.length).toBeGreaterThan(0);
    const first = leaveOutRest(none, 0);
    for (const k of could) expect(rowsOf(first).find((r) => r.key === k).becomes).toBeNull();
    const t = both(['tx']);
    const open = unchosenOf(t).flatMap((g) => g.rows);
    expect(open.length).toBeGreaterThan(0);
    const out = leaveOutRest(t, 0);
    expect(unchosenOf(out)).toEqual([]);
    expect(restLeftOut(out).index).toBe(0);
    for (const k of open) expect(rowsOf(out).find((r) => r.key === k).becomes).toBe(B.OUT);
    expect(unchosenOf(keepRest(out)).flatMap((g) => g.rows)).toEqual(open);
  });
});

describe('a batch of files', () => {
  it('tells apart two files of one name chosen together, each with its own sentences', () => {
    const other = eaf()
      .replace('los perros', 'gatos negros')
      .replace(/>los</, '>gatos<')
      .replace(/>perros</, '>negros<');
    const t = tableOf([
      ['example.eaf', eaf()],
      ['example.eaf', other],
      ['example.eaf', eaf()],
    ]);
    expect(t.session.files.map((f) => f.fileName)).toEqual([
      'example.eaf',
      'example (2).eaf',
      'example (3).eaf',
    ]);
    const built = sessionBuild(tableSession(t), { media });
    expect(built.documents.map((d) => [d.id, d.body])).toEqual([
      ['example.eaf', 'los perros'],
      ['example (2).eaf', 'gatos negros'],
      ['example (3).eaf', 'los perros'],
    ]);
    // Chosen again, a file takes the place of the one of its name.
    expect(addFiles(t, [readEaf(other, 'example.eaf')]).session.files).toHaveLength(3);
  });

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
    // On a structure's tab, only the names of its own rows.
    expect(sharedNames(t, [keyOf(t, 'gloss-en')])).toHaveLength(1);
    expect(sharedNames(t, [keyOf(t, 'ft')])).toEqual([]);
    expect(namesFor(t, keyOf(t, 'ps'))).toEqual(['gl', 'Gloss']);
    expect(namesFor(t, keyOf(t, 'ft'))).toEqual([]);
    // In different files, one field holds both, and nothing refuses it.
    expect(sessionProblems(tableSession(t))).toEqual([]);
  });

  it('offers a tier kept once per entry the vocabulary’s entry fields, and keeps its own name', () => {
    let t = tableOf([['a.eaf', eaf()]], {
      fields: { Morpheme: ['Gloss'], Word: [], Sentence: [] },
      entryFields: ['pos', 'definition'],
    });
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ENTRY });
    // Never the field its name looks like: the name stays the tier's until
    // one is chosen.
    expect(row(t, 'ps').name).toBe('ps');
    expect(namesFor(t, keyOf(t, 'ps'))).toEqual(['pos', 'definition', 'gl', 'Gloss']);
    expect(namesFor(t, keyOf(t, 'gl'))).toEqual(['ps', 'Gloss']);
    t = setRow(t, keyOf(t, 'ps'), { becomes: B.ENTRY, name: 'pos' });
    expect(entryFields(tableSession(t))).toEqual(['pos']);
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

  it('starts a segment number tier as any one-to-one tier, by its place and never its name', () => {
    const seg = `<TIER TIER_ID="A_phrase-segnum-en" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('s1', 'a1', '1')}</TIER>`;
    const t = tableOf([['a.eaf', eaf({ extra: seg })]]);
    expect(row(t, 'A_phrase-segnum-en')).toMatchObject({
      becomes: B.ON_SENTENCE,
      name: 'A_phrase-segnum-en',
    });
  });

  it('reads a sentence tier’s own text, and its words’ only when a person chooses so', () => {
    // The sentence tier holds segment numbers, its words the text.
    const seg = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="A_phrase-segnum-ru" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>1</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="A_phrase-segnum-ru">${ref('w1', 'a1', 'los')}${ref('w2', 'a1', 'perros', 'w1')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
    let t = tableOf([['s.eaf', seg]], { sentences: ['A_phrase-segnum-ru'] });
    expect(row(t, 'A_phrase-segnum-ru')).toMatchObject({
      becomes: B.SENTENCES,
      choices: [B.SENTENCES, B.ON_DOCUMENT, B.OUT],
    });
    expect(row(t, 'wd').becomes).toBe(B.WORDS);
    // Its own text, where the words are not found: that sentence is
    // written from its words, and said.
    const own = sessionBuild(tableSession(t), { media });
    expect(own.textFrom[keyOf(t, 'A_phrase-segnum-ru')]).toMatchObject({
      value: TEXT_FROM.TIER,
      chosen: false,
    });
    expect(own.losses.map((l) => english(l.text))).toEqual([
      '1 sentence of “A_phrase-segnum-ru” takes its text from the words, which are not all found in its text. That text is kept as the field “A_phrase-segnum-ru”.',
    ]);
    // Chosen from the words, every sentence is.
    t = setTextFrom(t, keyOf(t, 'A_phrase-segnum-ru'), TEXT_FROM.WORDS);
    const fromWords = sessionBuild(tableSession(t), { media });
    expect(fromWords.textFrom[keyOf(t, 'A_phrase-segnum-ru')]).toMatchObject({
      value: TEXT_FROM.WORDS,
      chosen: true,
    });
    expect(fromWords.documents[0].body).toBe('los perros');
    // Its numbers kept as a field like any tier's: no tier is told by its
    // name on this screen.
    expect(fromWords.documents[0].sentences[0].fields).toMatchObject({ 'A_phrase-segnum-ru': '1' });
  });

  it('takes a sentence’s text from its words where the sentence tier is blank', () => {
    const blank = eaf().replace('>los perros<', '><');
    const t = tableOf([['a.eaf', blank]]);
    const build = sessionBuild(tableSession(t), { media });
    expect(build.textFrom[keyOf(t, 'tx')]).toMatchObject({ value: TEXT_FROM.WORDS });
    expect(build.documents[0].body).toBe('los perros');
  });
});

// tx the transcription, tl its translation as a top tier of its own on the
// same times, with or without words under tx, in either order.
const pairOf = ({ words, translationFirst }) => {
  const timed = (id, a, b, v) =>
    `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${a}" TIME_SLOT_REF2="${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  const tx = `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('a1', 't1', 't2', 'uno dos')}${timed('a2', 't2', 't3', 'tres')}</TIER>`;
  const wd = words
    ? `<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref('w1', 'a1', 'uno')}${ref('w2', 'a1', 'dos', 'w1')}${ref('w3', 'a2', 'tres')}</TIER>`
    : '';
  // Another type, so the file's reader does not hang it under tx itself.
  const tl = `<TIER TIER_ID="tl" LINGUISTIC_TYPE_REF="trans">${timed('b1', 't1', 't2', 'one two')}${timed('b2', 't2', 't3', 'three')}</TIER>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="1800"/></TIME_ORDER>
${translationFirst ? tl + tx + wd : tx + wd + tl}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="trans" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
};

describe('a top tier on the very times of the sentences', () => {
  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    'is offered as a value on every sentence, words under the transcription %s, translation first %s',
    (words, translationFirst) => {
      let t = tableOf([['p.eaf', pairOf({ words, translationFirst })]]);
      // A top tier stays a top tier, not chosen: it is offered as a value.
      expect(row(t, 'tx').becomes).toBe(B.SENTENCES);
      expect(row(t, 'tl')).toMatchObject({
        parentKey: null,
        becomes: null,
        // In the sentences' times, as a TextGrid tier is: the words or the
        // times too, a value on each sentence on their very times.
        choices: [B.WORDS, B.ON_SENTENCE, B.SENTENCES, B.OUT],
      });
      t = setRow(t, keyOf(t, 'tl'), { becomes: B.ON_SENTENCE });
      expect(row(t, 'tl').name).toBe('tl');
      expect(sessionProblems(tableSession(t))).toEqual([]);
      const build = sessionBuild(tableSession(t), { media });
      expect(build.documents[0].sentences.map((x) => x.fields.tl)).toEqual(['one two', 'three']);
    },
  );

  it('follows the sentences: with the translation set as the sentences, the transcription is the value', () => {
    const t0 = tableOf([['p.eaf', pairOf({ words: false, translationFirst: false })]]);
    let t = setRow(t0, keyOf(t0, 'tl'), { becomes: B.SENTENCES });
    t = setRow(t, keyOf(t, 'tx'), { becomes: B.OUT });
    expect(row(t, 'tx').choices).toEqual([B.WORDS, B.ON_SENTENCE, B.SENTENCES, B.OUT]);
    t = setRow(t, keyOf(t, 'tx'), { becomes: B.ON_SENTENCE });
    const build = sessionBuild(tableSession(t), { media });
    expect(build.documents[0].sentences.map((x) => x.fields.tx)).toEqual(['uno dos', 'tres']);
  });

  it('is offered by the midpoints of its annotations where one time differs', () => {
    const text = pairOf({ words: false, translationFirst: false }).replace(
      'TIME_SLOT_REF1="t2" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE>three',
      'TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE>three',
    );
    const t = tableOf([['p.eaf', text]]);
    expect(row(t, 'tl').choices).toEqual(expect.arrayContaining([B.ON_SENTENCE, B.SENTENCES]));
    expect(row(t, 'tl').becomes).toBeNull();
  });
});

// Two interval tiers, the second's inner boundary at `at` seconds.
const textGrid = (at) => `File type = "ooTextFile"
Object class = "TextGrid"

xmin = 0
xmax = 3
tiers? <exists>
size = 2
item []:
    item [1]:
        class = "IntervalTier"
        name = "tx"
        xmin = 0
        xmax = 3
        intervals: size = 2
        intervals [1]:
            xmin = 0
            xmax = 1.5
            text = "los perros"
        intervals [2]:
            xmin = 1.5
            xmax = 3
            text = "ladran mucho"
    item [2]:
        class = "IntervalTier"
        name = "tr"
        xmin = 0
        xmax = 3
        intervals: size = 2
        intervals [1]:
            xmin = 0
            xmax = ${at}
            text = "the dogs"
        intervals [2]:
            xmin = ${at}
            xmax = 3
            text = "bark a lot"
`;

describe('a top tier set as a sentence field outside the table', () => {
  // The Praat screen's and the converter's way: roles set on the session.
  const asField = (text, name) => {
    let s = adoptBatch(emptySession(), [readTextGrid(text, name)]);
    const key = (label) => s.comparison.nodes.find((n) => nodeLabel(n) === label).key;
    s = setRole(s, key('tx'), ROLES.UTTERANCE);
    return setRole(s, key('tr'), ROLES.SENTENCE_FIELD);
  };

  it('is read 20 ms off the sentences’ times, each value on the sentence its midpoint lies in', () => {
    const s = asField(textGrid('1.52'), 'off.TextGrid');
    expect(sessionProblems(s)).toEqual([]);
    const [doc] = sessionBuild(s, { media }).documents;
    expect(doc.sentences.map((x) => x.fields.tr)).toEqual(['the dogs', 'bark a lot']);
  });

  it('is written on the very times', () => {
    // An ELAN file keeps both tiers on top: the reader hangs a tier under
    // another only where that one has tiers under it.
    let t = tableOf([['p.eaf', pairOf({ words: false, translationFirst: true })]]);
    t = setRow(t, keyOf(t, 'tl'), { becomes: B.ON_SENTENCE });
    const s = { ...tableSession(t) };
    expect(sessionProblems(s)).toEqual([]);
    expect(sessionBuild(s, { media }).documents[0].sentences.map((x) => x.fields.tl)).toEqual([
      'one two',
      'three',
    ]);
  });
});

describe('a top tier of one span over the recording', () => {
  // span: one annotation over the whole recording. utt divides it in time
  // into the utterances, wd into words, and free trans translates each
  // utterance.
  const spanEaf = () => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t0" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="900"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1800"/></TIME_ORDER>
<TIER TIER_ID="span" LINGUISTIC_TYPE_REF="top"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="s1" TIME_SLOT_REF1="t0" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>Story of the dogs</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="time" PARENT_REF="span"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="u1" TIME_SLOT_REF1="t0" TIME_SLOT_REF2="t1"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="u2" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>un gato</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt">${ref('w1', 'u1', 'los')}${ref('w2', 'u1', 'perros', 'w1')}${ref('w3', 'u2', 'un')}${ref('w4', 'u2', 'gato', 'w3')}</TIER>
<TIER TIER_ID="free trans" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${ref('f1', 'u1', 'the dogs')}${ref('f2', 'u2', 'a cat')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="time" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

  it('lets the time-aligned tier under it be the sentences, leaving the span out, and builds them', () => {
    let t = tableOf([['a.eaf', spanEaf()]], { sentences: [] });
    // Not chosen: span, and utt in time inside it. utt may be the sentences.
    expect(row(t, 'span').becomes).toBeNull();
    expect(row(t, 'utt').becomes).toBeNull();
    expect(row(t, 'utt').choices).toContain(B.SENTENCES);
    expect(row(t, 'free trans').choices).not.toContain(B.ON_SENTENCE);
    t = setRow(t, keyOf(t, 'utt'), { becomes: B.SENTENCES });
    // The span above them is no value of each: one per file, a field of
    // the document, or left out.
    expect(row(t, 'span').choices).toEqual([B.ON_DOCUMENT, B.OUT]);
    expect(row(t, 'wd').becomes).toBeNull();
    t = withSpine(t);
    expect(row(t, 'wd').becomes).toBe(B.WORDS);
    expect(row(t, 'free trans').choices).toContain(B.ON_SENTENCE);
    t = setRow(t, keyOf(t, 'free trans'), { becomes: B.ON_SENTENCE, name: 'Translation' });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const [doc] = sessionBuild(s, { media }).documents;
    expect(
      doc.sentences.map((x) => [
        [...doc.body].slice(x.begin, x.end).join('').trim(),
        x.fields.Translation,
      ]),
    ).toEqual([
      ['los perros', 'the dogs'],
      ['un gato', 'a cat'],
    ]);
  });

  it('offers nothing new under a top tier kept as the sentences, nor under one not time-aligned', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    // A one-to-one tier may be the sentences instead (rule E).
    expect(row(t, 'ft').choices).toContain(B.SENTENCES);
    const out = setRow(t, keyOf(t, 'tx'), { becomes: B.OUT });
    // wd divides tx by symbol, not in time: still only left out.
    expect(row(out, 'wd').choices).toEqual([B.OUT]);
  });
});

// RP16: one offer rule by times for every format. An .eaf's top tiers state
// no tree between them, so a top tier inside the sentences' times is offered
// what a TextGrid tier is there.
describe('a top tier of an .eaf inside the times of the sentences', () => {
  const signs = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="400"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="900"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="trans" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t4"><ANNOTATION_VALUE>hello friend</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="gloss" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="g1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>HELLO</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="g2" TIME_SLOT_REF1="t2" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE>FRIEND</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;

  it('is offered as the words or the times, and builds as the words of each sentence', () => {
    let t = tableOf([['s.eaf', signs]], { sentences: ['trans'] });
    expect(row(t, 'gloss').choices).toEqual([B.WORDS, B.ON_SENTENCE, B.SENTENCES, B.OUT]);
    expect(row(t, 'gloss').becomes).toBeNull();
    t = setRow(t, keyOf(t, 'gloss'), { becomes: B.WORDS });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const [doc] = sessionBuild(s, { media }).documents;
    expect(doc.words.map((w) => [...doc.body].slice(w.begin, w.end).join(''))).toEqual([
      'HELLO',
      'FRIEND',
    ]);
  });
});

// RP16 / RP15 H5: an id tier on top with the transcription under it.
describe('a transcription under a top tier of ids', () => {
  const ids = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="id" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>U1</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="text" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="id"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="x1" ANNOTATION_REF="a1"><ANNOTATION_VALUE>uno dos</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

  it('is offered Sentences with the ids set to Sentences, and choosing it swaps the two (rule E)', () => {
    let t = tableOf([['i.eaf', ids]], { sentences: [] });
    t = setRow(t, keyOf(t, 'id'), { becomes: B.SENTENCES });
    expect(row(t, 'text').choices).toContain(B.SENTENCES);
    t = setRow(t, keyOf(t, 'text'), { becomes: B.SENTENCES });
    expect(row(t, 'id')).toMatchObject({ becomes: B.ON_SENTENCE, name: 'id' });
    expect(row(t, 'text')).toMatchObject({ becomes: B.SENTENCES, swapped: 'id' });
    const [doc] = sessionBuild(tableSession(t), { media }).documents;
    expect(
      doc.sentences.map((x) => [[...doc.body].slice(x.begin, x.end).join(''), x.fields.id]),
    ).toEqual([['uno dos', 'U1']]);
    // Choosing the ids again undoes it in one step.
    t = setRow(t, keyOf(t, 'id'), { becomes: B.SENTENCES });
    expect(row(t, 'id').becomes).toBe(B.SENTENCES);
  });

  it('may be the sentences once the ids are left out, the ids then a value on each sentence', () => {
    let t = tableOf([['i.eaf', ids]], { sentences: [] });
    // Under the ids not chosen it waits, never folded away (rule E).
    expect(row(t, 'text').becomes).toBeNull();
    t = setRow(t, keyOf(t, 'id'), { becomes: B.OUT });
    // Leaving the ids out does not take it down: it may be the sentences.
    expect(row(t, 'text')).toMatchObject({ becomes: null });
    expect(row(t, 'text').choices).toContain(B.SENTENCES);
    t = setRow(t, keyOf(t, 'text'), { becomes: B.SENTENCES });
    expect(row(t, 'id').choices).toEqual([B.ON_SENTENCE, B.ON_DOCUMENT, B.OUT]);
    t = setRow(t, keyOf(t, 'id'), { becomes: B.ON_SENTENCE });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const [doc] = sessionBuild(s, { media }).documents;
    expect(doc.body).toBe('uno dos');
    expect(doc.sentences[0].fields).toEqual({ id: 'U1' });
  });
});

// RP16 H6: two top tiers on the same times, each with tiers under it (eaftox
// sample4). The second, a value on each sentence, holds what is under it as
// the sentences do: no branch is lost.
describe('a second transcription on the times of the sentences, with tiers under it', () => {
  const two = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="text0" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>nkjaanca.</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="text1" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a5" TIME_SLOT_REF1="t3" TIME_SLOT_REF2="t4"><ANNOTATION_VALUE>nkjaan=ca</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="morph" LINGUISTIC_TYPE_REF="sub" PARENT_REF="text1"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="m1" ANNOTATION_REF="a5"><ANNOTATION_VALUE>nkjaan</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="m2" ANNOTATION_REF="a5" PREVIOUS_ANNOTATION="m1"><ANNOTATION_VALUE>=ca</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="gloss" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="morph"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="g1" ANNOTATION_REF="m1"><ANNOTATION_VALUE>long.ago</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="g2" ANNOTATION_REF="m2"><ANNOTATION_VALUE>=HS</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="trans" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="text0"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="x1" ANNOTATION_REF="a1"><ANNOTATION_VALUE>long ago</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

  it('offers what is under it as under the sentences, and builds the words and their values from it', () => {
    let t = tableOf([['s4.eaf', two]], { sentences: ['text0'], spine: false });
    t = setRow(t, keyOf(t, 'text1'), { becomes: B.ON_SENTENCE });
    expect(row(t, 'morph').choices).toEqual(expect.arrayContaining([B.WORDS, B.ON_SENTENCE]));
    expect(row(t, 'morph').becomes).toBeNull();
    t = setRow(t, keyOf(t, 'morph'), { becomes: B.WORDS });
    expect(row(t, 'gloss').choices).toContain(B.ON_WORD);
    t = setRow(t, keyOf(t, 'gloss'), { becomes: B.ON_WORD });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const built = sessionBuild(s, { media });
    const [doc] = built.documents;
    expect(doc.words.map((w) => [[...doc.body].slice(w.begin, w.end).join(''), w.fields])).toEqual([
      ['nkjaan', { gloss: 'long.ago' }],
      ['=ca', { gloss: '=HS' }],
    ]);
    expect(doc.sentences[0].fields).toMatchObject({ text1: 'nkjaan=ca', trans: 'long ago' });
    expect(built.stats.skipped).toEqual([]);
  });

  it('counts the sentences whose text comes from the morphemes beside them and names the first (RP17 H2)', () => {
    let t = tableOf([['s4.eaf', two]], { sentences: ['text0'], spine: false });
    t = setRow(t, keyOf(t, 'text1'), { becomes: B.ON_SENTENCE });
    t = setRow(t, keyOf(t, 'morph'), { becomes: B.WORDS });
    const from = sessionBuild(tableSession(t), { media }).textFrom[keyOf(t, 'text0')];
    expect(from.value).toBe(TEXT_FROM.TIER);
    expect(from.differs).toBeGreaterThan(0);
    expect(from.first).toEqual({ file: 's4.eaf', annotation: expect.any(String) });
  });

  it('says a row set inside it has lapsed once it is left out, though its one choice fills it (REV R5-M3)', () => {
    let t = tableOf([['s4.eaf', two]], { sentences: ['text0'], spine: false });
    t = setRow(t, keyOf(t, 'text1'), { becomes: B.ON_SENTENCE });
    t = setRow(t, keyOf(t, 'morph'), { becomes: B.WORDS });
    expect(row(t, 'morph').choices).not.toContain(B.SENTENCES);
    t = setRow(t, keyOf(t, 'text1'), { becomes: B.OUT });
    expect(row(t, 'morph')).toMatchObject({ becomes: B.OUT, lapsed: true });
  });
});

// RP16 H1: an id over the several sentences of a story (RINCO's stories),
// in one file of a batch whose others give an id to each sentence.
describe('a top tier holding several sentences inside its annotations', () => {
  const story = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="1900"/><TIME_SLOT TIME_SLOT_ID="t5" TIME_VALUE="2000"/></TIME_ORDER>
<TIER TIER_ID="ID" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t5"><ANNOTATION_VALUE>story1</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="Text" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="x1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>uno</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="x2" TIME_SLOT_REF1="t3" TIME_SLOT_REF2="t4"><ANNOTATION_VALUE>dos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;

  it('puts each value of a tier under the id on the sentence its midpoint lies in (RP20 H1)', () => {
    const accent = story
      .replace(
        '<TIME_SLOT TIME_SLOT_ID="t5" TIME_VALUE="2000"/>',
        '<TIME_SLOT TIME_SLOT_ID="t5" TIME_VALUE="2000"/><TIME_SLOT TIME_SLOT_ID="u1" TIME_VALUE="100"/><TIME_SLOT TIME_SLOT_ID="u2" TIME_VALUE="200"/><TIME_SLOT TIME_SLOT_ID="u3" TIME_VALUE="300"/><TIME_SLOT TIME_SLOT_ID="u4" TIME_VALUE="400"/><TIME_SLOT TIME_SLOT_ID="u5" TIME_VALUE="1100"/><TIME_SLOT TIME_SLOT_ID="u6" TIME_VALUE="1200"/>',
      )
      .replace(
        '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>',
        '<TIER TIER_ID="Accent" LINGUISTIC_TYPE_REF="inc" PARENT_REF="ID"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="c1" TIME_SLOT_REF1="u1" TIME_SLOT_REF2="u2"><ANNOTATION_VALUE>H*</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="c2" TIME_SLOT_REF1="u3" TIME_SLOT_REF2="u4"><ANNOTATION_VALUE>L%</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="c3" TIME_SLOT_REF1="u5" TIME_SLOT_REF2="u6"><ANNOTATION_VALUE>L*</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/><CONSTRAINT STEREOTYPE="Included_In"/>',
      );
    let t = tableOf(
      [
        ['story.eaf', accent],
        ['each.eaf', accent.replace('TIME_SLOT_REF2="t5"', 'TIME_SLOT_REF2="t2"')],
      ],
      { sentences: ['Text'], spine: false },
    );
    t = setRow(t, keyOf(t, 'ID'), { becomes: B.ON_SENTENCE });
    t = setRow(t, keyOf(t, 'Accent'), { becomes: B.ON_SENTENCE });
    const [doc] = sessionBuild(tableSession(t), { media }).documents;
    expect(doc.sentences.map((x) => x.fields.Accent)).toEqual(['H* L%', 'L*']);
  });

  it('puts an id over several sentences on none of them, and counts it (RP20 H1)', () => {
    let t = tableOf(
      [
        ['story.eaf', story],
        ['each.eaf', story.replace('TIME_SLOT_REF2="t5"', 'TIME_SLOT_REF2="t2"')],
      ],
      { sentences: ['Text'], spine: false },
    );
    expect(row(t, 'ID').choices).toContain(B.ON_SENTENCE);
    t = setRow(t, keyOf(t, 'ID'), { becomes: B.ON_SENTENCE });
    const s = tableSession(t);
    expect(sessionProblems(s)).toEqual([]);
    const [doc, each] = sessionBuild(s, { media }).documents;
    expect(doc.sentences.map((x) => x.fields)).toEqual([{}, {}]);
    // Said as in no sentence, as its row says (placeAmong, rule A).
    expect(doc.warnings.map((w) => w.values?.change?.kind)).toContain('notHeld');
    expect(each.sentences.map((x) => x.fields)).toEqual([{ ID: 'story1' }, {}]);
  });
});
