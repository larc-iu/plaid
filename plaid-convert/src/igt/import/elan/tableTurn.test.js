import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { BECOMES, tierSpeakers, tierSummary, withPresets } from './settings.js';
import { eafXml } from '../../../../test/elanOutcomes.js';
import { outcomesOf } from './outcomes.js';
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
  return turnRequest(tierSummary(files), settings, by, counts, { ...FIELDS, ...more });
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
      { set: { [idOf(r, 'gl')]: { becomes: 'translation' }, zz: { becomes: 'words' } } },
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
    expect(out.noChoice).toEqual([{ key: K.ps, gave: 'glosses', becomes: B.GLOSSES, taken: K.gl }]);
    expect(out.chosen.has(K.ps)).toBe(false);
    expect(out.chosen.get(K.ft)).toEqual({ becomes: B.MORPH_TYPE });
    expect(out.chosen.get(K.tr)).toEqual({ becomes: B.MORPH_TYPE });
  });

  it('gives no tier Glosses while a person’s tier of the file has it', () => {
    const chosen = new Map([[K.gl, { becomes: B.GLOSSES }]]);
    const by = new Map([[K.gl, BY.PERSON]]);
    const r = requestOf(chosen, by);
    const out = applyTurn({ chosen, by }, { set: { [idOf(r, 'ps')]: { becomes: 'glosses' } } }, r);
    expect(out.noChoice).toEqual([{ key: K.ps, gave: 'glosses', becomes: B.GLOSSES, taken: K.gl }]);
    expect(out.chosen.get(K.ps)).toBeUndefined();
  });

  it('is null for an answer that is not an object', () => {
    expect(applyTurn({ chosen: new Map(), by: new Map() }, 'words', requestOf())).toBe(null);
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
      set: [{ tier: 't6', becomes: 'on every sentence', name: 'Tr' }],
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
  // Two speakers' turns and a word tier of no speaker.
  const two = [
    readEaf(
      eafXml([
        { id: 'tx@Ana', anns: [['a1', 'uno dos', 0, 4000]] },
        { id: 'tx@Ben', anns: [['b1', 'tres', 1000, 2000]] },
        { id: 'words', anns: [['w1', 'dos', 1200, 1800]] },
      ]),
      'a.eaf',
    ),
  ];
  const ask = (chosen, by = new Map()) => {
    const settings = withPresets(two, chosen);
    return turnRequest(tierSummary(two), settings, by, null, {
      speakers: tierSpeakers(two, settings),
    });
  };
  const SET = new Map([
    ['tx@', { becomes: B.SENTENCES }],
    ['words', { becomes: B.WORDS }],
  ]);
  const id = (r, key) => r.idOf.get(key);

  it('shows the assistant each tier’s speaker by its full name, and takes a speaker of each', () => {
    const r = ask(SET);
    expect(r.data.tiers.map((t) => t.speakers)).toEqual([
      { 'tx@Ana': 'Ana', 'tx@Ben': 'Ben' },
      { words: '' },
    ]);
    const words = r.schema.properties.set.properties[id(r, 'words')];
    expect(Object.keys(words.properties.speakers.properties)).toEqual(['words']);
    expect(words.properties.speakers.additionalProperties).toBe(false);
  });

  it('sets a speaker of a tier no person set, keeping its setting, and says so', () => {
    const r = ask(SET);
    const out = applyTurn(
      { chosen: SET, by: new Map() },
      {
        say: '',
        asks: false,
        set: {
          [id(r, 'words')]: { becomes: 'words', speakers: { words: ' Ana ' } },
          // The speaker a tier has already, and a tier of another key: no change.
          [id(r, 'tx@')]: { becomes: 'sentences', speakers: { 'tx@Ana': 'Ana', words: 'X' } },
        },
      },
      r,
    );
    expect(out.chosen.get('words')).toEqual({ becomes: B.WORDS, speakers: { words: 'Ana' } });
    expect(out.by.get('words')).toBe(BY.ASSISTANT);
    expect(out.chosen.get('tx@')).toEqual({ becomes: B.SENTENCES });
    expect(out.set.map((x) => [x.key, x.spoke])).toEqual([['words', [['words', 'Ana']]]]);
    expect(turnEntry(out).set).toEqual([
      { tier: id(r, 'words'), becomes: 'words', speakers: { words: 'Ana' } },
    ]);
    // Its placing follows: the word is now Ana's.
    const o = outcomesOf(two, withPresets(two, out.chosen)).find((x) => x.ann === 'w1');
    expect(o.unit).toBe('a1');
  });

  it('never changes the speaker of a tier a person set, and counts it kept', () => {
    const chosen = new Map(SET).set('words', { becomes: B.WORDS, speakers: { words: 'Ben' } });
    const by = new Map([['words', BY.PERSON]]);
    const r = ask(chosen, by);
    expect(r.data.tiers[1]).toMatchObject({ fixed: true, speakers: { words: 'Ben' } });
    const out = applyTurn(
      { chosen, by },
      {
        say: '',
        asks: false,
        set: { [id(r, 'words')]: { becomes: 'words', speakers: { words: 'Ana' } } },
      },
      r,
    );
    expect(out.chosen.get('words')).toEqual({ becomes: B.WORDS, speakers: { words: 'Ben' } });
    expect(out.kept).toEqual(['words']);
    expect(out.set).toEqual([]);
  });
});
