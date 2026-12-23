import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import {
  BECOMES,
  RENAMES,
  defaultField,
  keyGroups,
  patternsWithoutSentences,
  speakerChoices,
  tierKeys,
  tierSummary,
  twiceOnce,
  withPresets,
  withRename,
} from './settings.js';
import { eafXml } from '../../../../test/elanOutcomes.js';
import { NUMBERED as T, numberedEaf } from '../../../../test/numberedEaf.js';
import { outcomesOf, REASONS } from './outcomes.js';
import { countsOf } from './counts.js';
import {
  applyTurn,
  BY,
  keepNoticed,
  personEntry,
  REQUEST_CHARS,
  requestChars,
  SAY_CHARS,
  sayOf,
  TURN_TASK,
  turnEntry,
  turnRequest,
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

const files = [readEaf(eaf(), 'a.eaf'), readEaf(eaf('tr'), 'b.eaf')];
const FIELDS = { fields: { Sentence: ['Translation'] }, entryFields: ['pos'] };

// Each tier's key by its name: every name here is one tier.
const K = Object.fromEntries(tierSummary(files).map((n) => [n.name, n.key]));
// The request for `chosen` (Map by key), set by `by`.
const requestOf = (chosen = new Map(), by = new Map(), more = {}) => {
  const settings = withPresets(files, chosen);
  const counts = countsOf(outcomesOf(files, settings)).byKey;
  return turnRequest(tierSummary(files), settings, by, counts, {
    ...FIELDS,
    groups: keyGroups(files),
    ...more,
  });
};
const idOf = (request, name) => [...request.ids].find(([, k]) => k === K[name])[0];

describe('the request of a turn', () => {
  it('names each tier once by a short id, with its examples, the tiers above it and what it imports now', () => {
    const chosen = new Map([['tx', { becomes: B.SENTENCES }]]);
    const r = requestOf(chosen, new Map([['tx', BY.PERSON]]));
    expect(r.data.tiers.map((t) => t.tier)).toEqual(['tx', 'wd', 'mb', 'gl', 'ps', 'ft', 'tr']);
    const tx = r.data.tiers.find((t) => t.tier === 'tx');
    expect(tx).toMatchObject({ becomes: 'sentences', fixed: true, files: 2, annotations: 2 });
    expect(tx.now.imported).toBe(2);
    const ft = r.data.tiers.find((t) => t.tier === 'ft');
    expect(ft).toMatchObject({ files: 1, examples: ['the dogs'] });
    expect(ft).toMatchObject({ under: ['tx'], type: 'Symbolic_Association' });
    expect(r.data.tiers.find((t) => t.tier === 'gl').under).toEqual(['tx', 'wd', 'mb']);
    expect(tx.under).toBeUndefined();
    expect(r.data.fileCount).toBe(2);
    expect(r.data.fields.sentence).toEqual(['Translation']);
  });

  it('tells the assistant every reason a value is not imported that the request may give', () => {
    for (const reason of REASONS) expect(TURN_TASK).toMatch(new RegExp(`\\b${reason}\\b`));
  });

  it('offers every one of the twelve settings for every tier', () => {
    const r = requestOf();
    for (const t of r.data.tiers) {
      expect(r.schema.properties.set.properties[t.id].properties.becomes.enum).toHaveLength(12);
    }
  });

  it('asks again only about the names a first answer left', () => {
    const r = requestOf(new Map(), new Map(), { again: [K.gl] });
    expect(Object.keys(r.schema.properties.set.properties)).toEqual([idOf(r, 'gl')]);
    expect(r.data.again).toEqual([idOf(r, 'gl')]);
  });

  it('says which tiers are found together in a file, each such set once (M21)', () => {
    const r = requestOf();
    const ids = (...names) => names.map((n) => idOf(r, n));
    expect(r.data.patterns).toEqual([
      ids('tx', 'wd', 'mb', 'gl', 'ps', 'ft'),
      ids('tx', 'wd', 'mb', 'gl', 'ps', 'tr'),
    ]);
  });

  it('sends a kept turn by the ids of this request, a tier no file has now left out (M27)', () => {
    const entry = turnEntry({
      say: 'x',
      set: [
        { key: K.ft, becomes: B.ON_SENTENCE, field: 'Tr' },
        { key: 'gone', becomes: B.OUT },
      ],
    });
    const r = requestOf(new Map(), new Map(), { conversation: [entry] });
    expect(r.data.conversation).toEqual([
      {
        by: 'assistant',
        say: 'x',
        set: [{ tier: idOf(r, 'ft'), becomes: 'on every sentence', name: 'Tr' }],
      },
    ]);
  });

  it('is too big to send where it is over the size at its smallest, keeping the person’s words (M25)', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({
      id: `note_${i}_longer_name`,
      anns: [[`n${i}`, `value ${i}`, 0, 900]],
    }));
    const big = [readEaf(eafXml(many), 'big.eaf')];
    const settings = withPresets(big, new Map());
    const r = turnRequest(tierSummary(big), settings, new Map(), null, {
      conversation: [personEntry({ reply: 'please set the notes' })],
      replied: true,
    });
    expect(r.tooBig).toBe(true);
    expect(r.data.conversation).toEqual([{ by: 'person', wrote: 'please set the notes' }]);
    expect(requestOf().tooBig).toBeUndefined();
  });

  it('stays under the size the service takes, with the last entries of the conversation', () => {
    const long = Array.from({ length: 40 }, (_, i) =>
      personEntry({ reply: `${i} ${'x'.repeat(4000)}` }),
    );
    const r = requestOf(new Map(), new Map(), { conversation: long });
    expect(requestChars(r)).toBeLessThanOrEqual(REQUEST_CHARS);
    expect(r.data.conversation).toHaveLength(16);
    expect(r.data.conversation.at(-1).wrote.startsWith('39 ')).toBe(true);
  });
});

describe('an answer put on the settings', () => {
  it('sets the names not chosen, by id or by name, and says what it set', () => {
    const r = requestOf();
    const out = applyTurn(
      { chosen: new Map(), by: new Map() },
      {
        say: 'Set.',
        asks: false,
        set: {
          [idOf(r, 'tx')]: { becomes: 'sentences' },
          wd: { becomes: 'words' },
          [idOf(r, 'ft')]: { becomes: 'on every sentence', name: 'Translation' },
        },
        noticed: [],
      },
      r,
    );
    expect(out.chosen.get('tx')).toEqual({ becomes: B.SENTENCES });
    expect(out.chosen.get(K.wd)).toEqual({ becomes: B.WORDS });
    expect(out.chosen.get(K.ft)).toEqual({ becomes: B.ON_SENTENCE, field: 'Translation' });
    expect(out.by.get('tx')).toBe(BY.ASSISTANT);
    expect(out.set.map((x) => x.key)).toEqual(['tx', K.wd, K.ft]);
    expect(out.set.map((x) => x.id)).toEqual([idOf(r, 'tx'), idOf(r, 'wd'), idOf(r, 'ft')]);
  });

  it('keeps a setting the files’ structure gave that it confirms, also when the tier above changes', () => {
    const r = requestOf(new Map([['tx', { becomes: B.SENTENCES }]]));
    const out = applyTurn(
      { chosen: new Map([['tx', { becomes: B.SENTENCES }]]), by: new Map() },
      {
        say: 'Fine.',
        asks: false,
        set: { [idOf(r, 'ft')]: { becomes: 'on every sentence', name: 'ft' } },
        noticed: [],
      },
      r,
    );
    // No change to say, and not marked as the assistant's.
    expect(out.set).toEqual([]);
    expect(out.by.has(K.ft)).toBe(false);
    const later = withPresets(files, new Map(out.chosen).set('tx', { becomes: B.OUT }));
    expect(later.get(K.ft)).toEqual({ becomes: B.ON_SENTENCE, field: 'ft' });
  });

  it('never changes a name a person set, and counts it kept as they set it', () => {
    const chosen = new Map([[K.ft, { becomes: B.OUT }]]);
    const by = new Map([[K.ft, BY.PERSON]]);
    const r = requestOf(chosen, by);
    const out = applyTurn(
      { chosen, by },
      { say: '', asks: false, set: { [idOf(r, 'ft')]: { becomes: 'on every sentence' } } },
      r,
    );
    expect(out.chosen.get(K.ft)).toEqual({ becomes: B.OUT });
    expect(out.kept).toEqual([K.ft]);
    expect(out.set).toEqual([]);
  });

  it('counts a setting that is none of the twelve, and one naming no tier', () => {
    const r = requestOf();
    const out = applyTurn(
      { chosen: new Map(), by: new Map() },
      { say: '', set: { [idOf(r, 'gl')]: { becomes: 'translation' }, zz: { becomes: 'words' } } },
      r,
    );
    expect(out.noChoice).toEqual([{ key: K.gl, gave: 'translation' }]);
    expect(out.unknown).toBe(1);
    expect(out.chosen.has(K.gl)).toBe(false);
  });

  it('gives Glosses or Morpheme Type to one tier of a file only, the first applied, the second left unassigned', () => {
    const r = requestOf();
    const out = applyTurn(
      { chosen: new Map(), by: new Map() },
      {
        say: '',
        set: {
          [idOf(r, 'gl')]: { becomes: 'glosses' },
          [idOf(r, 'ps')]: { becomes: 'glosses' },
          // ft is only in a.eaf and tr only in b.eaf: both may have it.
          [idOf(r, 'ft')]: { becomes: 'morpheme type' },
          [idOf(r, 'tr')]: { becomes: 'morpheme type' },
        },
      },
      r,
    );
    expect(out.chosen.get(K.gl)).toEqual({ becomes: B.GLOSSES });
    expect(out.noChoice).toEqual([
      { key: K.ps, gave: 'glosses', becomes: B.GLOSSES, taken: K.gl, under: null, loose: K.ps },
    ]);
    expect(out.chosen.has(K.ps)).toBe(false);
    expect(out.chosen.get(K.ft)).toEqual({ becomes: B.MORPH_TYPE });
    expect(out.chosen.get(K.tr)).toEqual({ becomes: B.MORPH_TYPE });
  });

  it('gives each speaker’s gloss tier Glosses where each lies under that speaker’s morphemes, set in the same answer', () => {
    // ELAN's FLEx import shape: A_ and B_ tiers, one pattern.
    const sp = (p, at) => [
      { id: `${p}_phrase-txt`, anns: [[`${p}s`, 'melo', at, at + 900]] },
      {
        id: `${p}_word-txt`,
        type: 'sub',
        parent: `${p}_phrase-txt`,
        anns: [[`${p}w`, 'melo', `${p}s`]],
      },
      {
        id: `${p}_morph-txt`,
        type: 'sub',
        parent: `${p}_word-txt`,
        anns: [[`${p}m`, 'melo', `${p}w`]],
      },
      {
        id: `${p}_morph-gls-en`,
        type: 'assoc',
        parent: `${p}_morph-txt`,
        anns: [[`${p}g`, 'sing', `${p}m`]],
      },
      {
        id: `${p}_morph-type`,
        type: 'assoc',
        parent: `${p}_morph-txt`,
        anns: [[`${p}t`, 'stem', `${p}m`]],
      },
    ];
    const two = [
      readEaf(
        eafXml([...sp('A', 0), ...sp('B', 1000)], {
          sub: 'Symbolic_Subdivision',
          assoc: 'Symbolic_Association',
        }),
        'two.eaf',
      ),
    ];
    const summary = tierSummary(two);
    const settings = withPresets(two, new Map());
    const r = turnRequest(summary, settings, new Map(), null, {
      ...FIELDS,
      groups: keyGroups(two),
    });
    const id = (name) => r.idOf.get(summary.find((n) => n.name === name).key);
    const keyOf = (name) => summary.find((n) => n.name === name).key;
    // Under the morphemes, nothing is assigned yet: the assistant is asked.
    for (const name of ['A_morph-gls-en', 'B_morph-type'])
      expect(r.data.tiers.find((t) => t.tier === name).becomes).toBe('not chosen');
    const set = {};
    for (const p of ['A', 'B']) {
      // Glosses first in the answer: the order changes nothing.
      set[id(`${p}_morph-gls-en`)] = { becomes: 'glosses' };
      set[id(`${p}_morph-type`)] = { becomes: 'morpheme type' };
      set[id(`${p}_phrase-txt`)] = { becomes: 'sentences' };
      set[id(`${p}_word-txt`)] = { becomes: 'words' };
      set[id(`${p}_morph-txt`)] = { becomes: 'morphemes' };
    }
    const out = applyTurn({ chosen: new Map(), by: new Map() }, { say: '', set }, r);
    expect(out.noChoice).toEqual([]);
    for (const p of ['A', 'B']) {
      expect(out.chosen.get(keyOf(`${p}_morph-gls-en`))).toEqual({ becomes: B.GLOSSES });
      expect(out.chosen.get(keyOf(`${p}_morph-type`))).toEqual({ becomes: B.MORPH_TYPE });
    }
    // A second gloss tier under A's morphemes is still refused, naming them.
    const again = applyTurn(
      { chosen: new Map(), by: new Map() },
      { say: '', set: { ...set, [id('A_morph-type')]: { becomes: 'glosses' } } },
      r,
    );
    expect(again.noChoice).toEqual([
      {
        key: keyOf('A_morph-type'),
        gave: 'glosses',
        becomes: B.GLOSSES,
        taken: keyOf('A_morph-gls-en'),
        under: keyOf('A_morph-txt'),
        loose: null,
      },
    ]);
  });

  it('holds a tier under two tiers on Morphemes to both, as the screen does (LOW-2)', () => {
    // Speaker B's morphemes are one-to-one with the words, so mb@ is two
    // tiers, gl@ one tier under both, and ge@ one under B's alone.
    const sp = (p, at, mb) => [
      { id: `tx@${p}`, anns: [[`${p}1`, 'melo', at, at + 900]] },
      { id: `wd@${p}`, type: 'sub', parent: `tx@${p}`, anns: [[`${p}2`, 'melo', `${p}1`]] },
      { id: `mb@${p}`, type: mb, parent: `wd@${p}`, anns: [[`${p}3`, 'melo', `${p}2`]] },
      { id: `gl@${p}`, type: 'assoc', parent: `mb@${p}`, anns: [[`${p}4`, 'bird', `${p}3`]] },
    ];
    const f = readEaf(
      eafXml(
        [
          ...sp('A', 0, 'sub'),
          ...sp('B', 1000, 'assoc'),
          { id: 'ge@B', type: 'assoc', parent: 'mb@B', anns: [['B5', 'egg', 'B3']] },
        ],
        { sub: 'Symbolic_Subdivision', assoc: 'Symbolic_Association' },
      ),
      'c.eaf',
    );
    const keyOf = (id) => [...tierKeys(f)].find(([t]) => t.id === id)[1];
    expect(keyOf('gl@A')).toBe(keyOf('gl@B'));
    const r = turnRequest(tierSummary([f]), withPresets([f], new Map()), new Map(), null, {
      ...FIELDS,
      groups: keyGroups([f]),
    });
    const set = {};
    for (const [id, becomes] of [
      ['tx@A', 'sentences'],
      ['wd@A', 'words'],
      ['mb@A', 'morphemes'],
      ['mb@B', 'morphemes'],
      ['gl@A', 'glosses'],
      ['ge@B', 'glosses'],
    ])
      set[r.idOf.get(keyOf(id))] = { becomes };
    const out = applyTurn({ chosen: new Map(), by: new Map() }, { say: '', set }, r);
    expect(out.noChoice).toEqual([
      {
        key: keyOf('ge@B'),
        gave: 'glosses',
        becomes: B.GLOSSES,
        taken: keyOf('gl@A'),
        under: keyOf('mb@B'),
        loose: null,
      },
    ]);
    expect(twiceOnce(keyGroups([f]), withPresets([f], out.chosen))).toEqual([]);
  });

  it('gives no tier Glosses while a person’s tier of the file has it', () => {
    const chosen = new Map([[K.gl, { becomes: B.GLOSSES }]]);
    const by = new Map([[K.gl, BY.PERSON]]);
    const r = requestOf(chosen, by);
    const out = applyTurn(
      { chosen, by },
      { say: '', set: { [idOf(r, 'ps')]: { becomes: 'glosses' } } },
      r,
    );
    expect(out.noChoice).toEqual([
      { key: K.ps, gave: 'glosses', becomes: B.GLOSSES, taken: K.gl, under: null, loose: K.ps },
    ]);
    expect(out.chosen.get(K.ps)).toBeUndefined();
  });

  it('is null for an answer that is not as the schema says, so the chat says no answer', () => {
    const r = requestOf();
    const none = { chosen: new Map(), by: new Map() };
    expect(applyTurn(none, 'words', r)).toBe(null);
    // The verifier's M24 repro: {} was a turn that changed nothing.
    expect(applyTurn(none, {}, r)).toBe(null);
    expect(applyTurn(none, [], r)).toBe(null);
    expect(
      applyTurn(none, { say: 'x', set: [{ tier: idOf(r, 'tx'), becomes: 'sentences' }] }, r),
    ).toBe(null);
    expect(applyTurn(none, { set: { [idOf(r, 'tx')]: { becomes: 'sentences' } } }, r)).toBe(null);
  });

  it('takes no setting the menu does not have, such as an inherited name (H19)', () => {
    const r = requestOf();
    const out = applyTurn(
      { chosen: new Map(), by: new Map() },
      { say: '', set: { [idOf(r, 'tx')]: { becomes: 'constructor' } } },
      r,
    );
    expect(out.noChoice).toEqual([{ key: 'tx', gave: 'constructor' }]);
    expect(out.chosen.has('tx')).toBe(false);
  });

  it('takes a setting by its name in the menu, as the task names it in brackets (H-ASSISTANT-5)', () => {
    const r = requestOf();
    const out = applyTurn(
      { chosen: new Map(), by: new Map() },
      {
        say: '',
        set: {
          [idOf(r, 'ft')]: { becomes: 'Sentence Field', name: 'Translation' },
          [idOf(r, 'wd')]: { becomes: 'Words' },
          [idOf(r, 'tr')]: { becomes: 'Leave out' },
        },
      },
      r,
    );
    expect(out.noChoice).toEqual([]);
    expect(out.chosen.get(K.ft)).toEqual({ becomes: B.ON_SENTENCE, field: 'Translation' });
    expect(out.chosen.get(K.wd)).toEqual({ becomes: B.WORDS });
    expect(out.chosen.get(K.tr)).toEqual({ becomes: B.OUT });
  });

  it('names a field it gives no name the field a person gets, as our own export recorded it (H-SETTINGS-3)', () => {
    const xml = eafXml(
      [
        { id: 'tx', anns: [['s1', 'kala muna', 0, 1000]] },
        { id: 'wd', type: 'sub', parent: 'tx', anns: [['w1', 'kala', 's1']] },
        { id: 'POS (word)', type: 'assoc', parent: 'wd', anns: [['p1', 'n', 'w1']] },
      ],
      { assoc: 'Symbolic_Association', sub: 'Symbolic_Subdivision' },
    ).replace(
      '<HEADER TIME_UNITS="milliseconds"/>',
      '<HEADER TIME_UNITS="milliseconds"><PROPERTY NAME="plaid-igt:fieldNames">{"POS (word)":"POS"}</PROPERTY></HEADER>',
    );
    const own = [readEaf(xml, 'story.eaf')];
    const summary = tierSummary(own);
    const pos = summary.find((n) => n.name === 'POS (word)').key;
    expect(defaultField(own, pos)).toBe('POS');
    const r = turnRequest(summary, withPresets(own, new Map()), new Map(), null, {
      defaultFields: new Map(summary.map((n) => [n.key, defaultField(own, n.key)])),
    });
    const out = applyTurn(
      { chosen: new Map(), by: new Map() },
      { say: '', set: { [r.idOf.get(pos)]: { becomes: 'on every word' } } },
      r,
    );
    expect(out.chosen.get(pos)).toEqual({ becomes: B.ON_WORD, field: 'POS' });
  });

  it('moves Glosses from one tier to another whatever the order of the answer’s keys (M22)', () => {
    const chosen = new Map([
      ['tx', { becomes: B.SENTENCES }],
      [K.wd, { becomes: B.WORDS }],
      [K.mb, { becomes: B.MORPHEMES }],
      [K.gl, { becomes: B.GLOSSES }],
      [K.ps, { becomes: B.ON_MORPHEME, field: 'ps' }],
    ]);
    const by = new Map([...chosen.keys()].map((k) => [k, BY.ASSISTANT]));
    const r = requestOf(chosen, by);
    const swap = {
      [idOf(r, 'ps')]: { becomes: 'glosses' },
      [idOf(r, 'gl')]: { becomes: 'on every morpheme' },
    };
    const reversed = Object.fromEntries(Object.entries(swap).reverse());
    for (const set of [swap, reversed]) {
      const out = applyTurn({ chosen, by }, { say: '', set }, r);
      expect(out.noChoice).toEqual([]);
      expect(out.chosen.get(K.ps).becomes).toBe(B.GLOSSES);
      expect(out.chosen.get(K.gl).becomes).toBe(B.ON_MORPHEME);
      expect(out.set.map((x) => x.key)).toEqual([K.gl, K.ps]);
    }
  });

  it('applies on a second request only the tiers it asked about again (M23)', () => {
    const chosen = new Map([['tx', { becomes: B.SENTENCES }]]);
    const by = new Map([['tx', BY.ASSISTANT]]);
    const r = requestOf(chosen, by, { again: [K.gl] });
    const out = applyTurn(
      { chosen, by },
      {
        say: '',
        set: { [idOf(r, 'tx')]: { becomes: 'leave out' }, [idOf(r, 'gl')]: { becomes: 'glosses' } },
      },
      r,
    );
    expect(out.chosen.get('tx')).toEqual({ becomes: B.SENTENCES });
    expect(out.chosen.get(K.gl)).toEqual({ becomes: B.GLOSSES });
    expect(out.unknown).toBe(1);
  });

  it('says an entry that is no object as not assigned, or as not found where it names no tier (LOW-4)', () => {
    const r = requestOf();
    const out = applyTurn(
      { chosen: new Map(), by: new Map() },
      { say: '', set: { [idOf(r, 'ft')]: 'glosses', t99: 'glosses' } },
      r,
    );
    expect(out.noChoice).toEqual([{ key: K.ft, gave: '' }]);
    expect(out.unknown).toBe(1);
    expect(out.chosen.has(K.ft)).toBe(false);
  });

  it('refuses a name or a speaker over the length a name may have, never cutting it (L9)', () => {
    const r = requestOf();
    const out = applyTurn(
      { chosen: new Map(), by: new Map() },
      { say: '', set: { [idOf(r, 'ft')]: { becomes: 'on every sentence', name: 'x'.repeat(61) } } },
      r,
    );
    expect(out.noChoice).toEqual([{ key: K.ft, gave: 'on every sentence', long: true }]);
    expect(out.chosen.has(K.ft)).toBe(false);
  });

  it('no answer changes a row a person set (brute force over random answers)', () => {
    let seed = 7;
    const rand = (n) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      // The high bits: the low bits of this generator repeat every few turns.
      return Math.floor((seed / 2 ** 31) * n);
    };
    const values = [
      'sentences',
      'words',
      'morphemes',
      'glosses',
      'once per entry',
      'on every morpheme',
      'on every word',
      'on every sentence',
      'spelling',
      'morpheme type',
      'on the document',
      'leave out',
      'not chosen',
      '',
      null,
      7,
    ];
    const names = ['tx', 'wd', 'mb', 'gl', 'ps', 'ft', 'tr', 'zz'];
    const settingsOf = [B.SENTENCES, B.WORDS, B.ON_SENTENCE, B.OUT, B.GLOSSES];
    for (let round = 0; round < 500; round += 1) {
      const chosen = new Map();
      const by = new Map();
      for (const n of names.slice(0, 7)) {
        if (rand(2)) continue;
        const becomes = settingsOf[rand(settingsOf.length)];
        chosen.set(K[n], becomes === B.ON_SENTENCE ? { becomes, field: n } : { becomes });
        by.set(K[n], rand(2) ? BY.PERSON : BY.ASSISTANT);
      }
      const r = requestOf(chosen, by);
      const set = {};
      for (let k = rand(10); k > 0; k -= 1) {
        const n = names[rand(names.length)];
        const key = rand(2) && n !== 'zz' ? idOf(r, n) : n;
        set[key] = rand(8)
          ? { becomes: values[rand(values.length)], name: rand(2) ? 'X' : undefined }
          : 'words';
      }
      const reply = rand(10)
        ? { say: 's', asks: false, set, noticed: [] }
        : { set: Object.entries(set).map(([tier, a]) => ({ ...a, tier })) };
      const out = applyTurn({ chosen, by }, reply, r);
      if (!out) continue;
      for (const [n, who] of by) {
        if (who !== BY.PERSON) continue;
        expect(out.chosen.get(n)).toEqual(chosen.get(n));
        expect(out.by.get(n)).toBe(BY.PERSON);
        expect(out.set.some((x) => x.key === n)).toBe(false);
      }
    }
  });
});

describe('the chat entries and the noticed list', () => {
  it('cuts the sentence at a word', () => {
    const long = 'word '.repeat(60);
    expect([...sayOf(long)].length).toBeLessThanOrEqual(SAY_CHARS + 1);
    expect(sayOf(7)).toBe('');
  });

  it('writes a turn and a reply as plain entries', () => {
    expect(
      turnEntry({
        say: 'Done.',
        set: [{ key: K.ft, id: 't6', becomes: B.ON_SENTENCE, field: 'Tr' }],
      }),
    ).toEqual({
      by: 'assistant',
      say: 'Done.',
      set: [{ key: K.ft, becomes: 'on every sentence', name: 'Tr' }],
    });
    expect(personEntry({ reply: '  ft is a translation ' })).toEqual({
      by: 'person',
      wrote: 'ft is a translation',
    });
  });

  it('keeps each thing noticed once', () => {
    const a = { what: 'odd', example: 'x' };
    expect(keepNoticed([a], [a, { what: 'odd', example: 'y' }])).toHaveLength(2);
  });
});

describe('speakers in a turn', () => {
  // Two speakers' turns, Ana's translation, and a word tier of no speaker.
  const two = [
    readEaf(
      eafXml([
        { id: 'tx@Ana', anns: [['a1', 'uno dos', 0, 4000]] },
        { id: 'tx@Ben', anns: [['b1', 'tres', 1000, 2000]] },
        { id: 'ft@Ana', anns: [['f1', 'two', 1200, 1800]] },
        { id: 'words', anns: [['w1', 'dos', 1200, 1800]] },
      ]),
      'a.eaf',
    ),
  ];
  const ask = (chosen, by = new Map()) => {
    const settings = withPresets(two, chosen);
    return turnRequest(tierSummary(two), settings, by, null, {
      speakers: speakerChoices(two, settings),
    });
  };
  const SET = new Map([
    ['tx@', { becomes: B.SENTENCES }],
    ['ft@', { becomes: B.ON_SENTENCE, field: 'ft' }],
    ['words', { becomes: B.WORDS }],
  ]);
  const id = (r, key) => r.idOf.get(key);
  const reply = (set, rename) => ({ say: '', asks: false, set, ...(rename ? { rename } : {}) });

  it('shows the assistant the speakers and each tier’s, and takes a rename and a tier’s own speaker', () => {
    const r = ask(SET);
    expect(r.data.speakers).toEqual([
      { speaker: 'Ana', name: 'Ana' },
      { speaker: 'Ben', name: 'Ben' },
    ]);
    expect(r.data.tiers.map((t) => t.speaker)).toEqual([undefined, undefined, '']);
    expect(Object.keys(r.schema.properties.rename.properties)).toEqual(['Ana', 'Ben']);
    const set = r.schema.properties.set.properties;
    expect(set[id(r, 'words')].properties.speaker).toBeDefined();
    expect(set[id(r, 'tx@')].properties.speaker).toBeUndefined();
  });

  it('stores a speaker named by the name it is imported under as that speaker of the files (round 19 MEDIUM-1)', () => {
    const renamed = withRename(SET, 'Ana', 'Ana López');
    const r = ask(renamed);
    const out = applyTurn(
      { chosen: renamed, by: new Map() },
      reply({ [id(r, 'words')]: { becomes: 'words', speaker: 'Ana López' } }),
      r,
    );
    expect(out.chosen.get('words')).toEqual({ becomes: B.WORDS, speaker: 'Ana' });
    // Said as it named it, and shown so in the next request.
    expect(out.set.map((x) => [x.key, x.speaker])).toEqual([['words', 'Ana López']]);
    expect(ask(out.chosen).data.tiers.find((t) => t.tier === 'words').speaker).toBe('Ana López');
    // Renamed again, the words follow.
    const again = withPresets(two, withRename(out.chosen, 'Ana', 'Ana L.'));
    expect(speakerChoices(two, again).bare.words).toBe('Ana L.');
  });

  it('renames a speaker on every tier and gives a tier of none a speaker, and says so', () => {
    const r = ask(SET);
    const out = applyTurn(
      { chosen: SET, by: new Map() },
      reply(
        {
          [id(r, 'words')]: { becomes: 'words', speaker: ' Ana ' },
          // The setting a tier has already: no change.
          [id(r, 'tx@')]: { becomes: 'sentences' },
        },
        // Ben as he is, and a speaker the files do not have: no change, not found.
        { Ana: 'Ana López', Ben: 'Ben', Zed: 'Z' },
      ),
      r,
    );
    expect(out.chosen.get('words')).toEqual({ becomes: B.WORDS, speaker: 'Ana' });
    expect(out.by.get('words')).toBe(BY.ASSISTANT);
    expect(out.chosen.get(RENAMES)).toEqual({ Ana: 'Ana López' });
    expect(out.by.get(RENAMES)).toEqual({ Ana: BY.ASSISTANT });
    expect(out.renamed).toEqual([['Ana', 'Ana López']]);
    expect(out.unknown).toBe(1);
    expect(out.set.map((x) => [x.key, x.speaker, x.spoke])).toEqual([['words', 'Ana', true]]);
    expect(turnEntry(out)).toMatchObject({
      set: [{ key: 'words', becomes: 'words', speaker: 'Ana' }],
      rename: { Ana: 'Ana López' },
    });
    // The word given Ana is renamed with her, and Ana's translation follows her.
    const outs = outcomesOf(two, withPresets(two, out.chosen));
    const of = (ann) => outs.find((x) => x.ann === ann);
    expect([of('w1').speaker, of('w1').unit]).toEqual(['Ana López', 'a1']);
    expect([of('f1').speaker, of('f1').unit]).toEqual(['Ana López', 'a1']);
  });

  it('gives no speaker to a tier whose setting has none, such as Leave out (M15)', () => {
    const chosen = new Map(SET).set('words', { becomes: B.WORDS, speaker: 'Ben' });
    const r = ask(chosen);
    const out = applyTurn(
      { chosen, by: new Map() },
      reply({ [id(r, 'words')]: { becomes: 'leave out', speaker: 'Ana' } }),
      r,
    );
    expect(out.chosen.get('words')).toEqual({ becomes: B.OUT });
    expect(out.set[0].spoke).toBe(false);
  });

  it('never changes a tier a person set, nor renames a speaker a person named, and counts each kept', () => {
    const chosen = withRename(
      new Map(SET).set('words', { becomes: B.WORDS, speaker: 'Ben' }),
      'Ana',
      'Ana López',
    );
    const by = new Map([
      ['words', BY.PERSON],
      [RENAMES, { Ana: BY.PERSON }],
    ]);
    const r = ask(chosen, by);
    expect(r.data.tiers[2]).toMatchObject({ fixed: true, speaker: 'Ben' });
    expect(r.data.speakers[0]).toEqual({ speaker: 'Ana', name: 'Ana López', fixed: true });
    const out = applyTurn(
      { chosen, by },
      reply({ [id(r, 'words')]: { becomes: 'words', speaker: 'Ana' } }, { Ana: 'Anna' }),
      r,
    );
    expect(out.chosen.get('words')).toEqual({ becomes: B.WORDS, speaker: 'Ben' });
    expect(out.chosen.get(RENAMES)).toEqual({ Ana: 'Ana López' });
    expect(out.kept).toEqual(['words', 'Ana']);
    expect(out.set).toEqual([]);
    expect(out.renamed).toEqual([]);
  });
});

// A file whose top tier holds only each sentence's number, the words under
// it: the first request shows what lies under what, a first answer that
// leaves the number tier out is asked about once more with the fact in the
// data, and an answer assigning it leaves everything imported.
describe('the number tier the words lie under', () => {
  const file = readEaf(numberedEaf(), 'n.eaf');
  const one = [file];
  const summary = tierSummary(one);
  const key = (name) => summary.find((n) => n.name === name).key;
  const FIRST = {
    [T.number]: 'leave out',
    [T.translation]: 'on every sentence',
    [T.words]: 'words',
    [T.pos]: 'on every word',
    [T.morphemes]: 'morphemes',
    [T.glosses]: 'glosses',
  };
  const answerOf = (request, given) => ({
    say: '',
    asks: false,
    set: Object.fromEntries(
      Object.entries(given).map(([name, becomes]) => [
        request.idOf.get(key(name)),
        { becomes, ...(becomes.startsWith('on every') ? { name: 'x' } : {}) },
      ]),
    ),
    noticed: [],
  });
  const requestFor = (state, more = {}) => {
    const settings = withPresets(one, state.chosen);
    return turnRequest(summary, settings, state.by, null, { ...FIELDS, ...more });
  };

  it('shows the words and the translation under the number tier on the first request', () => {
    const r = requestFor({ chosen: new Map(), by: new Map() });
    const tier = (name) => r.data.tiers.find((t) => t.tier === name);
    expect(tier(T.number).under).toBeUndefined();
    expect(tier(T.number).examples).toEqual(['1', '2']);
    expect(tier(T.words)).toMatchObject({ under: [T.number], type: 'Time_Subdivision' });
    expect(tier(T.translation)).toMatchObject({ under: [T.number] });
    expect(tier(T.glosses).under).toEqual([T.number, T.words, T.morphemes]);
    expect(r.data.noSentences).toBeUndefined();
  });

  it('asks once more about the pattern left with no tier on Sentences, naming the tier the words lie under', () => {
    const r = requestFor({ chosen: new Map(), by: new Map() });
    const got = applyTurn({ chosen: new Map(), by: new Map() }, answerOf(r, FIRST), r);
    const settings = withPresets(one, got.chosen);
    const missing = patternsWithoutSentences(one, settings);
    expect(missing.map((p) => p.under)).toEqual([[key(T.number)]]);
    const again = requestFor(got, {
      again: missing[0].keys,
      noSentences: missing.map(({ keys, under }) => ({ keys, under })),
    });
    const id = again.idOf.get(key(T.number));
    expect(again.data.noSentences).toEqual([
      { pattern: summary.map((n) => again.idOf.get(n.key)), wordsUnder: [id] },
    ]);
    expect(again.data.tiers.find((t) => t.id === id).becomes).toBe('leave out');
    expect(Object.keys(again.schema.properties.set.properties)).toContain(id);
    // The second answer assigns it: every value is imported.
    const second = applyTurn(got, answerOf(again, { [T.number]: 'sentences' }), again);
    const final = withPresets(one, second.chosen);
    expect(patternsWithoutSentences(one, final)).toEqual([]);
    const counts = countsOf(outcomesOf(one, final)).byKey;
    for (const n of summary) expect(counts.get(n.key).why).toEqual({});
  });
});
