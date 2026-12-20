import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import {
  addFiles,
  BECOMES,
  BY,
  groupsOf,
  rowsOf,
  setRow,
  setTextFrom,
  startTable,
  tableSession,
} from './table.js';
import { TEXT_FROM } from './session.js';
import { sessionProblems } from './session.js';
import { readTextGrid } from './readTextGrid.js';
import {
  applyTurn,
  clashesOf,
  keepNoticed,
  noticedNow,
  personEntry,
  REQUEST_CHARS,
  requestChars,
  SAY_CHARS,
  sayOf,
  turnEntry,
  turnRequest,
  undoClashes,
} from './tableTurn.js';

const B = BECOMES;
const ref = (id, of, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
const eaf = (ft = 'ft') => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref('w1', 'a1', 'los')}${ref('w2', 'a1', 'perros', 'w1')}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${ref('m1', 'w1', 'lo')}${ref('m2', 'w1', '-s', 'm1')}${ref('m3', 'w2', 'perro')}${ref('m4', 'w2', '-s', 'm3')}</TIER>
<TIER TIER_ID="gl" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ref('g1', 'm1', 'the')}${ref('g2', 'm2', 'PL')}${ref('g3', 'm3', 'dog')}${ref('g4', 'm4', 'PL')}</TIER>
<TIER TIER_ID="ps" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ref('p1', 'm1', 'det')}${ref('p2', 'm2', 'sfx')}${ref('p3', 'm3', 'n')}${ref('p4', 'm4', 'sfx')}</TIER>
<TIER TIER_ID="${ft}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx">${ref('f1', 'a1', 'the dogs')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

// The files' table, `tx` started as Sentences as an earlier import set it,
// so no row is marked as anyone's.
const tableOf = (files) =>
  addFiles(
    startTable({
      fields: { Sentence: ['Translation'], Word: [], Morpheme: [] },
      entryFields: ['pos', 'definition'],
      // The words and morphemes as an earlier import set them: nothing
      // presets them.
      priorTiers: () => ({
        tx: ['sentences'],
        'tx@A': ['sentences'],
        'tx@B': ['sentences'],
        AvisSam: ['sentences'],
        wd: ['words'],
        'wd@A': ['words'],
        'wd@B': ['words'],
        mb: ['morphemes'],
        'mb@A': ['morphemes'],
        'mb@B': ['morphemes'],
      }),
    }),
    files.map(([name, text]) => readEaf(text, name, { structural: true })),
  );
const row = (t, label) => rowsOf(t).find((r) => r.label === label);
const idOf = (request, label) => request.data.tiers.find((x) => x.tier === label).id;

describe('a request', () => {
  it('gives each tier of the files with its place, examples, choices and setting', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t, { language: 'fr' });
    expect(r.data.language).toBe('fr');
    expect(r.data.files).toBeUndefined();
    expect(r.data.fields.sentence).toEqual(['Translation']);
    expect(r.data.entryFields).toEqual(['pos', 'definition']);
    const gl = r.data.tiers.find((x) => x.tier === 'gl');
    expect(gl).toEqual({
      id: gl.id,
      tier: 'gl',
      under: 'mb',
      annotations: 4,
      examples: ['the', 'PL', 'dog'],
      choices: [
        'glosses',
        'once per entry',
        'on every morpheme',
        'on every word',
        'on every sentence',
        'spelling',
        'morpheme type',
        'leave out',
      ],
      becomes: 'on every morpheme',
      name: 'gl',
    });
    expect(r.ids.get(gl.id)).toBe(row(t, 'gl').key);
    expect(requestChars(r)).toBeLessThan(REQUEST_CHARS);
  });

  it('marks a tier a person set, and lets the answer name every tier shown', () => {
    let t = tableOf([['a.eaf', eaf()]]);
    t = setRow(t, row(t, 'ps').key, { becomes: B.OUT });
    const r = turnRequest(t);
    expect(r.data.tiers.find((x) => x.tier === 'ps').fixed).toBe(true);
    // One key a tier, each with its own choices as its enum.
    const set = r.schema.properties.set;
    expect(Object.keys(set.properties)).toEqual(r.data.tiers.map((x) => x.id));
    expect(set.additionalProperties).toBe(false);
    for (const x of r.data.tiers) {
      expect(set.properties[x.id].properties.becomes.enum).toEqual(x.choices);
    }
    // Only a tier that may be the sentences can take its text from its words.
    expect(set.properties[idOf(r, 'tx')].properties.textFromWords).toEqual({ type: 'boolean' });
    expect(set.properties[idOf(r, 'gl')].properties.textFromWords).toBeUndefined();
  });

  it('gives a TextGrid tier the tiers that hold its times, and sets the sentences and the words inside them from one answer', () => {
    // Words before the sentences in the file and in the answer: the sentences
    // are set first all the same, which offers the words.
    const grid = [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      '3',
      '<exists>',
      '3',
      ...[
        [
          'wd',
          [
            [0, 1, 'los'],
            [1.2, 2.5, 'perros'],
          ],
        ],
        ['tx', [[0, 2.5, 'los perros']]],
        [
          'ph',
          [
            [0, 0.4, 'l'],
            [0.4, 1, 'os'],
            [1.2, 2.5, 'perros'],
          ],
        ],
      ].flatMap(([name, ivs]) => [
        '"IntervalTier"',
        `"${name}"`,
        '0',
        '3',
        String(ivs.length),
        ...ivs.flatMap(([b, e, x]) => [String(b), String(e), `"${x}"`]),
      ]),
    ].join('\n');
    const t = addFiles(startTable(), [readTextGrid(grid, 'a.TextGrid')]);
    const r = turnRequest(t);
    const tier = (label) => r.data.tiers.find((x) => x.tier === label);
    // By midpoint: perros's middle lies in ph's perros too.
    expect(tier('wd').inside).toEqual([idOf(r, 'tx'), idOf(r, 'ph')]);
    expect(tier('ph').inside).toEqual([idOf(r, 'wd'), idOf(r, 'tx')]);
    expect(tier('wd').choices).toEqual(expect.arrayContaining(['words']));
    expect(tier('wd').choices).not.toContain('times only');
    expect(tier('wd').becomes).toBe('not chosen');
    const got = applyTurn(
      t,
      {
        say: '',
        set: {
          [idOf(r, 'ph')]: { becomes: 'morphemes' },
          [idOf(r, 'wd')]: { becomes: 'words' },
          [idOf(r, 'tx')]: { becomes: 'sentences' },
        },
      },
      r,
    );
    expect(['tx', 'wd', 'ph'].map((l) => row(got.table, l).becomes)).toEqual([
      B.SENTENCES,
      B.WORDS,
      B.MORPHEMES,
    ]);
    expect(got.refused ?? []).toEqual([]);
    expect(sessionProblems(tableSession(got.table))).toEqual([]);
    // "times only", a setting no more (the owner's ruling of 2026-12-20), is
    // not set, and said to be no choice at all, with what was given (RP30 M3).
    const old = applyTurn(
      t,
      {
        say: '',
        set: {
          [idOf(r, 'wd')]: { becomes: 'times only' },
          [idOf(r, 'tx')]: { becomes: 'sentences' },
        },
      },
      r,
    );
    expect(old.set.map((x) => x.tier)).toEqual(['tx']);
    expect(old.dropped).toEqual([]);
    expect(old.noChoice).toEqual([{ key: row(t, 'wd').key, tier: 'wd', gave: 'times only' }]);
    expect(row(old.table, 'wd').becomes).toBe(null);
  });

  it('finds the rows an answer gave one field, says why, and sets them back as they were', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    const got = applyTurn(
      t,
      {
        say: '',
        set: {
          [idOf(r, 'gl')]: { becomes: 'on every morpheme', name: 'pos' },
          [idOf(r, 'ps')]: { becomes: 'on every morpheme', name: 'pos' },
        },
      },
      r,
    );
    expect(got.set.map((x) => x.tier)).toEqual(['gl', 'ps']);
    const clashes = clashesOf(got.table, got.set);
    expect(clashes.map((x) => [rowsOf(t).find((y) => y.key === x.key).label, x.gave])).toEqual([
      ['gl', 'on every morpheme'],
      ['ps', 'on every morpheme'],
    ]);
    expect(clashes[0].why).toBe('gl, ps: one field, “pos”. Give all but one another field.');
    const again = turnRequest(got.table, {
      again: { keys: clashes.map((x) => x.key), refused: clashes },
    });
    expect(again.data.again.refused.map((x) => x.why)).toEqual([clashes[0].why, clashes[1].why]);
    const { table, undone } = undoClashes(got.table, t, got.set);
    expect(undone).toHaveLength(2);
    expect([row(table, 'gl').becomes, row(table, 'ps').becomes]).toEqual([
      row(t, 'gl').becomes,
      row(t, 'ps').becomes,
    ]);
    expect(clashesOf(table, got.set)).toEqual([]);
  });

  it('takes an answer keyed by tier, as its schema asks, and the text of the sentences from their words', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    const got = applyTurn(
      t,
      {
        say: '',
        set: {
          [idOf(r, 'tx')]: { becomes: 'sentences', textFromWords: true },
          [idOf(r, 'ps')]: { becomes: 'leave out' },
        },
      },
      r,
    );
    expect(row(got.table, 'ps').becomes).toBe(B.OUT);
    expect(got.textFromWords.map((x) => x.tier)).toEqual(['tx']);
    expect(got.table.textFrom[row(t, 'tx').key]).toBe('words');
    expect(turnRequest(got.table).data.tiers.find((x) => x.tier === 'tx').textFromWords).toBe(true);
  });

  it('asks again for the tiers left, each with what it was given and what its place takes now', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    // gl given a setting its place does not take now (the words are not set).
    const got = applyTurn(t, { say: '', set: { [idOf(r, 'gl')]: { becomes: 'words' } } }, r);
    expect(got.refused).toEqual([{ key: row(t, 'gl').key, gave: 'words' }]);
    const keys = [row(t, 'gl').key, row(t, 'ps').key];
    const again = turnRequest(got.table, { again: { keys, refused: got.refused } });
    expect(again.again).toBe(true);
    expect(Object.keys(again.schema.properties.set.properties)).toEqual([
      idOf(again, 'gl'),
      idOf(again, 'ps'),
    ]);
    expect(again.data.again.tiers).toEqual([idOf(again, 'gl'), idOf(again, 'ps')]);
    const [refused] = again.data.again.refused;
    expect(refused).toMatchObject({ tier: idOf(again, 'gl'), gave: 'words' });
    // What its place takes now, and that alone in its enum.
    expect(refused.choicesNow).toContain('leave out');
    expect(refused.choicesNow).not.toContain('words');
    expect(
      again.schema.properties.set.properties[idOf(again, 'gl')].properties.becomes.enum,
    ).toEqual(refused.choicesNow);
  });

  it('is about one set of files with the same tiers, naming a few of them', () => {
    const t = tableOf([
      ['a.eaf', eaf()],
      ['b.eaf', eaf()],
      ['c.eaf', eaf('free')],
    ]);
    const first = turnRequest(t, { group: 0 });
    expect(first.data.files).toEqual(['a.eaf', 'b.eaf']);
    const second = turnRequest(t, { group: 1 });
    expect(second.data.files).toEqual(['c.eaf']);
    expect(second.data.tiers.map((x) => x.tier)).toContain('free');
    expect(second.data.tiers.map((x) => x.tier)).not.toContain('ft');
  });

  it('carries only its own files’ examples and annotation counts', () => {
    const other = eaf('free').replace('los perros', 'gatos').replace(/>los</g, '>gatos<');
    const t = tableOf([
      ['a.eaf', eaf()],
      ['b.eaf', eaf()],
      ['c.eaf', other],
    ]);
    const tx = (r) => r.data.tiers.find((x) => x.tier === 'tx');
    const second = turnRequest(t, { group: 1 });
    expect(tx(second)).toMatchObject({ annotations: 1, examples: ['gatos'] });
    const first = turnRequest(t, { group: 0 });
    expect(tx(first)).toMatchObject({ annotations: 2, examples: ['los perros'] });
    expect(first.data.tiers.find((x) => x.tier === 'wd').examples).toEqual(['los', 'perros']);
  });
});

describe('two rows set to Glosses', () => {
  it('are a problem that says to set only one, as a Glosses row has no field to choose', () => {
    let t = tableOf([['a.eaf', eaf()]]);
    t = setRow(t, row(t, 'gl').key, { becomes: B.GLOSSES });
    t = setRow(t, row(t, 'ps').key, { becomes: B.GLOSSES });
    expect(sessionProblems(tableSession(t)).map((p) => p.message)).toEqual([
      '{tiers}: set only one of these tiers to Glosses.',
    ]);
  });
});

describe('an answer', () => {
  it('sets the rows it names and marks them, and lists what it set', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    const got = applyTurn(
      t,
      {
        say: 'gl holds the meanings, like “dog”.',
        set: [
          { tier: idOf(r, 'ps'), becomes: 'once per entry', name: 'POS' },
          { tier: idOf(r, 'gl'), becomes: 'glosses' },
          // No change: not marked, not listed.
          { tier: idOf(r, 'ft'), becomes: 'on every sentence' },
        ],
        noticed: [],
      },
      r,
    );
    expect(got.say).toBe('gl holds the meanings, like “dog”.');
    expect(got.set.map((x) => [x.tier, x.becomes, x.name])).toEqual([
      ['gl', B.GLOSSES, 'gl'],
      ['ps', B.ENTRY, 'POS'],
    ]);
    // Each with what the row was before the answer.
    expect(got.set.map((x) => x.from)).toEqual([B.ON_MORPHEME, B.ON_MORPHEME]);
    expect(row(got.table, 'gl').by).toBe(BY.ASSISTANT);
    expect(row(got.table, 'ft').by).toBeNull();
    expect(got.dropped).toEqual([]);
  });

  it('says a person’s row kept, never could not be set, where the answer gives it a setting its place does not take (RP22 M3)', () => {
    let t = tableOf([['a.eaf', eaf()]]);
    t = setRow(t, row(t, 'ps').key, { becomes: B.OUT });
    expect(row(t, 'ps').choices).not.toContain(B.SENTENCES);
    const r = turnRequest(t);
    const got = applyTurn(
      t,
      { say: '', set: [{ tier: idOf(r, 'ps'), becomes: 'sentences' }], noticed: [] },
      r,
    );
    expect(got.kept).toEqual(['ps']);
    expect(got.dropped).toEqual([]);
  });

  it('takes a tier’s name in place of its id, where one tier shown has that name', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    const got = applyTurn(
      t,
      { say: '', set: [{ tier: 'gl', becomes: 'glosses' }], noticed: [] },
      r,
    );
    expect(got.set.map((x) => x.tier)).toEqual(['gl']);
    expect(got.unknown).toBe(0);
  });

  it('drops a setting a tier’s place does not offer and a tier not asked about, and keeps a person’s row as they set it', () => {
    let t = tableOf([['a.eaf', eaf()]]);
    t = setRow(t, row(t, 'ps').key, { becomes: B.OUT });
    const r = turnRequest(t);
    const got = applyTurn(
      t,
      {
        say: '',
        set: [
          { tier: idOf(r, 'ft'), becomes: 'glosses' },
          { tier: 't99', becomes: 'leave out' },
          { tier: idOf(r, 'ps'), becomes: 'glosses' },
          { tier: idOf(r, 'gl'), becomes: 'glosses' },
        ],
      },
      r,
    );
    expect(got.set.map((x) => x.tier)).toEqual(['gl']);
    // t99 names no tier: counted, never shown as a tier.
    expect(got.dropped).toEqual(['ft']);
    expect(got.kept).toEqual(['ps']);
    expect(got.unknown).toBe(1);
    expect(row(got.table, 'ps')).toMatchObject({ becomes: B.OUT, by: BY.PERSON });
  });

  it('keeps only what is in effect once all are set: the words left out take their glosses with them', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    const got = applyTurn(
      t,
      {
        say: 'x',
        set: [
          { tier: idOf(r, 'gl'), becomes: 'glosses' },
          { tier: idOf(r, 'wd'), becomes: 'leave out' },
        ],
      },
      r,
    );
    expect(got.set.map((x) => x.tier)).toEqual(['wd']);
    expect(got.table.set[row(t, 'gl').key]).toBeUndefined();
  });

  it('says whether its sentence asks the person something, by its own flag alone', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    expect(r.schema.required).toContain('asks');
    expect(applyTurn(t, { say: 'Is ft English?', asks: true, set: [] }, r).asks).toBe(true);
    expect(applyTurn(t, { say: 'Is ft English?', set: [] }, r).asks).toBe(false);
  });

  it('puts a setting with a field name on a tier whose name has a space', () => {
    const t = tableOf([['a.eaf', eaf('free trans')]]);
    const r = turnRequest(t);
    const got = applyTurn(
      t,
      {
        say: 'free trans is the translation.',
        asks: false,
        set: [{ tier: idOf(r, 'free trans'), becomes: 'on every sentence', name: 'Translation' }],
        noticed: [],
      },
      r,
    );
    expect(got.set.map((x) => [x.tier, x.becomes, x.name])).toEqual([
      ['free trans', B.ON_SENTENCE, 'Translation'],
    ]);
    expect(got.dropped).toEqual([]);
    expect(row(got.table, 'free trans')).toMatchObject({ name: 'Translation', by: BY.ASSISTANT });
  });

  // The shape of a real file: utt divides the top tier in time, so the fixed
  // rules make it the words, and free trans under it is a value on each word.
  it('cannot put a tier under the words on every sentence, and says so', () => {
    const timed = (id, s1, s2, v) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const text = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="AvisSam" LINGUISTIC_TYPE_REF="top">${timed('a1', 't1', 't2', 'UTOLAF:001')}</TIER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utterance" PARENT_REF="AvisSam">${timed('u1', 't1', 't2', 'we hunt')}</TIER>
<TIER TIER_ID="free trans" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${ref('f1', 'u1', 'We hunt.')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utterance" TIME_ALIGNABLE="true" CONSTRAINTS="Time_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
    let t = tableOf([['a.eaf', text]]);
    t = setRow(t, row(t, 'utt').key, { becomes: B.WORDS });
    const r = turnRequest(t);
    // Possible once utt is the sentences, not where it is the words.
    expect(row(t, 'free trans').choices).not.toContain(B.ON_SENTENCE);
    const got = applyTurn(
      t,
      {
        say: 'I set free trans to a translation on each sentence.',
        asks: false,
        set: [{ tier: idOf(r, 'free trans'), becomes: 'on every sentence', name: 'ft' }],
        noticed: [],
      },
      r,
    );
    expect(got.set).toEqual([]);
    expect(got.dropped).toEqual(['free trans']);
  });

  it('keeps a sentence of at most 140 characters, and cuts a longer one at a word with an ellipsis', () => {
    expect(SAY_CHARS).toBe(140);
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    expect(r.schema.properties.say.maxLength).toBe(140);
    const short = 'gl holds the meanings.';
    expect(applyTurn(t, { say: ` ${short} `, set: [] }, r).say).toBe(short);
    const long = `${'word '.repeat(27)}and then a second sentence nobody asked for.`;
    const said = applyTurn(t, { say: long, set: [] }, r).say;
    expect([...said].length).toBeLessThanOrEqual(141);
    expect(said).toBe(`${'word '.repeat(27)}and…`);
    expect(long.startsWith(said.slice(0, -1))).toBe(true);
    expect(sayOf('x'.repeat(150))).toBe(`${'x'.repeat(140)}…`);
    expect(sayOf(`${'é'.repeat(139)} ab`)).toBe(`${'é'.repeat(139)}…`);
    expect(sayOf(null)).toBe('');
  });

  it('that is empty is no change, and one not an object is nothing', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    expect(applyTurn(t, { say: ' ', set: [] }, r)).toMatchObject({ table: t, say: '', set: [] });
    expect(applyTurn(t, null, r)).toBeNull();
  });

  it('keeps what it noticed, each once, by set of files', () => {
    const t = tableOf([['a.eaf', eaf()]]);
    const r = turnRequest(t);
    const got = applyTurn(
      t,
      {
        say: 'x',
        set: [],
        noticed: [
          { what: 'pause marks', example: '<p:>' },
          { what: 'pause marks', example: '<p:>' },
          { what: '', example: 'y' },
        ],
      },
      r,
    );
    const kept = keepNoticed({}, got);
    // One set of files: no file names over its lines.
    expect(noticedNow(kept, t)).toEqual([
      { files: null, noticed: [{ what: 'pause marks', example: '<p:>' }] },
    ]);
    expect(turnEntry(got)).toEqual({ by: 'assistant', say: 'x', set: [] });
    // What did not land goes back to the assistant with its turn.
    expect(turnEntry({ say: 'y', set: [], dropped: ['ps'] })).toEqual({
      by: 'assistant',
      say: 'y',
      set: [],
      notSet: ['ps'],
    });
    expect(personEntry({ reply: ' hi ' })).toEqual({ by: 'person', wrote: 'hi' });
  });
});

describe('two sets of files', () => {
  // a.eaf with ft, b.eaf with free: two sets, sharing their other tiers.
  const two = () =>
    tableOf([
      ['a.eaf', eaf()],
      ['b.eaf', eaf('free')],
    ]);

  it('lists every row one answer changes, each turn its own', () => {
    let t = two();
    const r0 = turnRequest(t, { group: 0 });
    const first = applyTurn(
      t,
      {
        say: 'x',
        set: [
          { tier: idOf(r0, 'ps'), becomes: 'leave out' },
          { tier: idOf(r0, 'ft'), becomes: 'leave out' },
        ],
      },
      r0,
    );
    expect(first.set.map((x) => [x.tier, x.becomes])).toEqual([
      ['ps', B.OUT],
      ['ft', B.OUT],
    ]);
    t = first.table;
    // The second set's turn: ps is already left out, so only its own
    // changes are listed, two of them.
    const r1 = turnRequest(t, { group: 1 });
    const second = applyTurn(
      t,
      {
        say: 'y',
        set: [
          { tier: idOf(r1, 'ps'), becomes: 'leave out' },
          { tier: idOf(r1, 'gl'), becomes: 'glosses' },
          { tier: idOf(r1, 'free'), becomes: 'leave out' },
        ],
      },
      r1,
    );
    expect(second.set.map((x) => [x.tier, x.becomes])).toEqual([
      ['gl', B.GLOSSES],
      ['free', B.OUT],
    ]);
    expect(second.dropped).toEqual([]);
    for (const label of ['ps', 'ft', 'gl', 'free']) {
      expect(row(second.table, label).by).toBe(BY.ASSISTANT);
    }
  });

  it('keeps what was noticed under each set’s files, the same thing under each', () => {
    const t = two();
    let kept = {};
    for (const group of [0, 1]) {
      const r = turnRequest(t, { group });
      const got = applyTurn(
        t,
        { say: 'x', set: [], noticed: [{ what: 'pause marks', example: '<p:>' }] },
        r,
      );
      kept = keepNoticed(kept, got);
    }
    const now = noticedNow(kept, t);
    expect(now.map((x) => x.files)).toEqual([['a.eaf'], ['b.eaf']]);
    expect(now.map((x) => x.noticed.length)).toEqual([1, 1]);
  });
});

describe('a word-level tier in a set of three files with two speakers', () => {
  // ps under the words, as DoReCo's: two speakers' copies, one row.
  const speaker = (p, body) =>
    body
      .replaceAll('TIER_ID="', `PARTICIPANT="${p}" TIER_ID="`)
      .replace(/TIER_ID="([^"]+)"/g, `TIER_ID="$1@${p}"`)
      .replace(/PARENT_REF="([^"]+)"/g, `PARENT_REF="$1@${p}"`);
  const wordEaf = (p) =>
    `<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${p}" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref(`w1${p}`, `a${p}`, 'los')}${ref(`w2${p}`, `a${p}`, 'perros', `w1${p}`)}</TIER>
<TIER TIER_ID="ps" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="wd">${ref(`p1${p}`, `w1${p}`, 'det')}${ref(`p2${p}`, `w2${p}`, 'n')}</TIER>`;
  const file = () => `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
${speaker('A', wordEaf('A'))}
${speaker('B', wordEaf('B'))}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
  const three = () =>
    tableOf([
      ['a.eaf', file()],
      ['b.eaf', file()],
      ['c.eaf', file()],
    ]);

  it('counts the speakers of the file with the most, not of all files together', () => {
    const one = (p) =>
      file()
        .replace(/\n<TIER[^\n]*@B"[\s\S]*?(?=\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt")/, '')
        .replaceAll('@A', `@${p}`)
        .replaceAll('"A"', `"${p}"`);
    const solo = tableOf([
      ['a.eaf', one('A')],
      ['b.eaf', one('C')],
    ]);
    expect(Object.values(groupsOf(solo)[0].speakers)).toEqual([1, 1, 1]);
    expect(Object.values(groupsOf(three())[0].speakers)).toEqual([2, 2, 2]);
  });

  it('is asked about with its choices, and an answer for it lands and is listed', () => {
    const t = three();
    const r = turnRequest(t);
    const ps = r.data.tiers.find((x) => x.tier === 'ps');
    expect(ps).toMatchObject({ speakers: 2, becomes: 'on every word' });
    expect(ps.choices).toContain('leave out');
    expect(Object.keys(r.schema.properties.set.properties)).toContain(ps.id);
    const got = applyTurn(t, { say: 'x', set: [{ tier: ps.id, becomes: 'leave out' }] }, r);
    expect(got.set.map((x) => [x.tier, x.becomes])).toEqual([['ps', B.OUT]]);
    expect(row(got.table, 'ps')).toMatchObject({ becomes: B.OUT, by: BY.ASSISTANT });
  });

  it('says what could not be set and what stays as the person set it, on a reply too', () => {
    let t = three();
    t = setRow(t, row(t, 'ps').key, { becomes: B.ON_WORD, name: 'pos' });
    const r = turnRequest(t);
    const id = (label) => r.data.tiers.find((x) => x.tier === label).id;
    const got = applyTurn(
      t,
      {
        say: 'Done, I left out ps.',
        set: [
          { tier: id('ps'), becomes: 'leave out' },
          { tier: id('wd'), becomes: 'glosses' },
          { tier: 't42', becomes: 'leave out' },
        ],
      },
      r,
    );
    expect(got.set).toEqual([]);
    expect(got.dropped).toEqual(['wd']);
    expect(got.kept).toEqual(['ps']);
    expect(got.unknown).toBe(1);
    // The model's sentence is kept whole beside what the page says.
    expect(got.say).toBe('Done, I left out ps.');
    expect(row(got.table, 'ps')).toMatchObject({ becomes: B.ON_WORD, by: BY.PERSON });
    // A turn answering the person's reply leaves their row as it is too.
    const asked = turnRequest(t, { replied: true });
    expect(asked.data.replied).toBe(true);
    const followed = applyTurn(
      t,
      { say: 'x', set: [{ tier: id('ps'), becomes: 'leave out' }] },
      asked,
    );
    expect(followed.set).toEqual([]);
    expect(followed.kept).toEqual(['ps']);
    expect(row(followed.table, 'ps')).toMatchObject({ becomes: B.ON_WORD, by: BY.PERSON });
  });

  it('is never the person’s for a project that already holds these tiers or a field of its name', () => {
    // The project's own fields name the row's field (as a project that
    // imported these files before), and the same tier in other files.
    const t = addFiles(
      startTable({
        fields: { Sentence: [], Word: ['ps'], Morpheme: [] },
      }),
      ['a.eaf', 'b.eaf', 'c.eaf'].map((name) => readEaf(file(), name)),
    );
    expect(rowsOf(t).every((r) => r.by === null)).toBe(true);
    const r = turnRequest(t);
    expect(r.data.tiers.some((x) => x.fixed)).toBe(false);
  });
});

// REV R5-M1 and R5-M2: every setting on a person's row stays, the source of
// a Sentences row's text and the tier it lies in among them.
describe('a person’s row and the turns about it', () => {
  const plain = () => addFiles(startTable({}), [readEaf(eaf(), 'a.eaf', { structural: true })]);

  it('keeps where a person’s Sentences row takes its text from, on a reply and a second request too', () => {
    let t = plain();
    t = setRow(t, row(t, 'tx').key, { becomes: B.SENTENCES });
    t = setTextFrom(t, row(t, 'tx').key, TEXT_FROM.TIER);
    for (const request of [
      turnRequest(t),
      turnRequest(t, { replied: true }),
      turnRequest(t, { keys: [row(t, 'tx').key], refused: [] }),
    ]) {
      const got = applyTurn(
        t,
        {
          say: 'x',
          set: [{ tier: idOf(request, 'tx'), becomes: 'sentences', textFromWords: true }],
        },
        request,
      );
      expect(got.table.textFrom[row(t, 'tx').key]).toBe(TEXT_FROM.TIER);
      expect(got.kept).toEqual(['tx']);
      expect(got.textFromWords).toEqual([]);
    }
  });

  it('makes a row the assistant set the person’s once they change only its text source (RP18 H1)', () => {
    let t = plain();
    const tx = row(t, 'tx').key;
    t = setRow(t, tx, { becomes: B.SENTENCES }, { by: BY.ASSISTANT });
    t = setTextFrom(t, tx, TEXT_FROM.WORDS, BY.ASSISTANT);
    expect(row(t, 'tx').by).toBe(BY.ASSISTANT);
    t = setTextFrom(t, tx, TEXT_FROM.TIER);
    expect(row(t, 'tx').by).toBe(BY.PERSON);
    const request = turnRequest(t, { replied: true });
    expect(request.data.tiers.find((x) => x.tier === 'tx').fixed).toBe(true);
    const got = applyTurn(
      t,
      { say: 'x', set: [{ tier: idOf(request, 'tx'), becomes: 'sentences', textFromWords: true }] },
      request,
    );
    expect(got.table.textFrom[tx]).toBe(TEXT_FROM.TIER);
    expect(got.kept).toEqual(['tx']);
  });

  it('keeps a person’s words in the sentences they lie in when an answer sets a second tier on the same times (REV R5b-M1)', () => {
    const iv = (name, list) => [
      '"IntervalTier"',
      `"${name}"`,
      '0',
      '2',
      String(list.length),
      ...list.flatMap(([b, e, x]) => [String(b), String(e), `"${x}"`]),
    ];
    const grid = [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      '2',
      '<exists>',
      '3',
      ...iv('sent1', [[0, 2, 'los perros']]),
      ...iv('sent2', [[0, 2, 'the dogs']]),
      ...iv('words', [
        [0, 1, 'los'],
        [1, 2, 'perros'],
      ]),
    ].join('\n');
    let t = addFiles(startTable(), [readTextGrid(grid, 'a.TextGrid')]);
    t = setRow(t, row(t, 'sent2').key, { becomes: B.SENTENCES });
    t = setRow(t, row(t, 'words').key, { becomes: B.WORDS });
    const request = turnRequest(t, { replied: true });
    const got = applyTurn(
      t,
      { say: 'x', set: [{ tier: idOf(request, 'sent1'), becomes: 'sentences' }] },
      request,
    );
    // sent1 is on sent2's very times: setting it would swap the person's
    // sent2 out (rule E on timed tiers), so it is not applied, and sent2 is
    // said kept.
    expect(row(got.table, 'words')).toMatchObject({ becomes: B.WORDS });
    expect(row(got.table, 'sent2').becomes).toBe(B.SENTENCES);
    expect(row(got.table, 'sent1').becomes).not.toBe(B.SENTENCES);
    expect(got.kept).toEqual(['sent2']);
  });

  it('leaves the tier a person’s row lies under as it is, and counts that row kept', () => {
    let t = plain();
    t = setRow(t, row(t, 'tx').key, { becomes: B.SENTENCES }, { by: BY.ASSISTANT });
    t = setRow(t, row(t, 'wd').key, { becomes: B.WORDS });
    const request = turnRequest(t);
    const got = applyTurn(
      t,
      { say: 'x', set: [{ tier: idOf(request, 'tx'), becomes: 'leave out' }] },
      request,
    );
    expect(row(got.table, 'tx').becomes).toBe(B.SENTENCES);
    expect(row(got.table, 'wd')).toMatchObject({ becomes: B.WORDS, by: BY.PERSON });
    expect(got.kept).toEqual(['wd']);
    expect(got.held).toEqual([{ tier: 'tx', because: ['wd'] }]);
    expect(got.set).toEqual([]);
    expect(got.dropped).toEqual([]);
    expect(got.refused).toEqual([]);
  });
});
