import { describe, it, expect } from 'vitest';
import { pairRows as pairRowsOf, pickerFieldOf, pickerLexicon, senseFills } from './pairRows.js';
import { addPrecedent, createTally, SLOT_LINK } from './precedent.js';
import { PRECEDENT_SOURCE, TAGSET_SOURCE, VOCAB_ENTRY_SOURCE } from './glossGuess.js';
import { sortedValues } from './tagsets.js';

// A lexicon of "sell": a headword with no gloss and two senses, and another
// entry spelled the same.
const LEX = {
  id: 'v1',
  name: 'Lexicon',
  items: [
    { id: 'h', form: 'sel', metadata: {} },
    { id: 's1', form: 'sel', metadata: { gloss: 'sell', parent: 'h', senseOrder: 1 } },
    { id: 's2', form: 'sel', metadata: { gloss: 'sold', parent: 'h', senseOrder: 2 } },
    { id: 'o', form: 'sel', metadata: { gloss: 'salt' } },
    { id: 'x', form: 'other', metadata: { gloss: 'another' } },
  ],
};
const lexicons = (...vocabs) => (vocabs.length ? vocabs : [LEX]).map((v) => pickerLexicon(v));

const span = (value, metadata = {}) => ({ value, metadata });
const model = (value, detail) =>
  span(value, { prov: 'inferred', provSource: 'service:m', provDetail: detail });
const morph = ({ link = null, gloss = null } = {}) => ({
  vocabItem: link,
  annotations: gloss ? { Gloss: gloss } : {},
});
const link = (id, prov = 'human') => ({ id, form: 'sel', vocabId: 'v1', prov });

// The tests' field "Gloss" pairs with the entry field `gloss` unless a test
// says otherwise.
const pairRows = (args) => pairRowsOf({ lexiconField: 'gloss', ...args });

const rowsOf = (args) =>
  pairRows({ field: 'Gloss', form: 'sel', lexicons: lexicons(), ...args }).rows.map((r) => [
    r.itemId,
    r.value,
  ]);

describe('pickerFieldOf', () => {
  it('picks the paired field recording the producer’s entries, else the first', () => {
    const m = {
      annotations: {
        'Gloss (es)': model('vender', { valueLinks: [{ value: 'vender', item: 's1', prob: 1 }] }),
      },
    };
    expect(pickerFieldOf(m, ['POS', 'Gloss (en)', 'Gloss (es)'])).toBe('Gloss (es)');
    expect(pickerFieldOf({ annotations: {} }, ['POS', 'Gloss (en)', 'Gloss (es)'])).toBe('POS');
    expect(pickerFieldOf({ annotations: {} }, [])).toBeNull();
  });

  it('takes the field paired with the entry gloss before an earlier paired field', () => {
    const paired = { POS: 'pos', Meaning: 'gloss', Note: 'definition' };
    const of = (f) => paired[f] ?? null;
    expect(pickerFieldOf({ annotations: {} }, ['POS', 'Meaning', 'Note'], of)).toBe('Meaning');
    expect(pickerFieldOf({ annotations: {} }, ['POS', 'Note'], of)).toBe('POS');
  });

  it('keeps only valueLinks entries that are whole and still exist', () => {
    const gloss = model('sell', {
      valueLinks: [
        { value: 'sell', item: 's1', prob: 0.5 },
        { value: '', item: 's2', prob: 0.4 },
        { value: 'gone', item: 'zz', prob: 0.3 },
        null,
      ],
    });
    const { rows } = pairRows({
      morph: morph({ gloss }),
      field: 'Gloss',
      form: 'sel',
      lexicons: lexicons(),
    });
    expect(rows.filter((r) => r.model).map((r) => [r.itemId, r.value])).toEqual([['s1', 'sell']]);
  });
});

describe('pairRows', () => {
  it('lists the producer’s pairs by probability after the current row', () => {
    const gloss = model('sell', {
      valueLinks: [
        { value: 'sell', item: 's1', prob: 0.4 },
        { value: 'sold', item: 's2', prob: 0.5 },
      ],
      valueProbs: { sell: 0.4, sold: 0.5, sale: 0.1 },
    });
    const { rows } = pairRows({
      morph: morph({ link: link('s1', 'machine'), gloss }),
      field: 'Gloss',
      form: 'sel',
      lexicons: lexicons(),
    });
    expect(rows.slice(0, 4).map((r) => [r.itemId, r.value, r.prob])).toEqual([
      ['s1', 'sell', 0.4],
      ['s2', 'sold', 0.5],
      // A value with no entry of its own keeps the current link.
      ['s1', 'sale', 0.1],
      // Then the lexicon: the tree of the linked entry.
      ['h', '', null],
    ]);
    expect(rows[0].current).toBe(true);
    expect(rows[0].model).toBe(true);
    expect(rows[1]).toMatchObject({ source: 'service:m', linkSource: 'service:m' });
    expect(rows[1].linkChange).toBe(true);
    expect(rows[2]).toMatchObject({ linkSource: null, linkChange: false, valueChange: true });
  });

  it('turns an alternative whose entry is gone into a value that keeps the link', () => {
    const gloss = model('sell', {
      valueLinks: [{ value: 'sold', item: 'gone', prob: 0.3 }],
      valueProbs: { sold: 0.3 },
    });
    const rows = rowsOf({ morph: morph({ gloss }) });
    expect(rows).toContainEqual([null, 'sold']);
    expect(rows.some(([id]) => id === 'gone')).toBe(false);
  });

  it('gives a value with no entry the current link, merging with the current row', () => {
    const tally = createTally();
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'sell');
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'sell');
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'trade');
    const { rows } = pairRows({
      morph: morph({ link: link('s1'), gloss: span('sell') }),
      field: 'Gloss',
      form: 'sel',
      precedent: tally,
      lexicons: lexicons(),
    });
    expect(rows[0]).toMatchObject({ itemId: 's1', value: 'sell', current: true, count: 2 });
    const trade = rows.find((r) => r.value === 'trade');
    expect(trade).toMatchObject({ itemId: 's1', count: 1, source: PRECEDENT_SOURCE });
    // On an unlinked morpheme the same value names no entry.
    const unlinked = rowsOf({ morph: morph(), precedent: tally });
    expect(unlinked.slice(0, 2)).toEqual([
      [null, 'sell'],
      [null, 'trade'],
    ]);
  });

  it('names an entry only where a source does: a carried link is not the row’s', () => {
    const tally = createTally();
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'trade');
    const { rows } = pairRows({
      morph: morph({ link: link('s1', 'machine'), gloss: span('sell') }),
      field: 'Gloss',
      form: 'sel',
      precedent: tally,
      lexicons: lexicons(),
      tagset: { mode: 'suggest', values: [{ value: 'PL' }] },
    });
    const by = (v) => rows.find((r) => r.value === v);
    expect(by('sell')).toMatchObject({ current: true, named: true });
    expect(by('trade')).toMatchObject({ named: false, linkChange: false });
    expect(by('PL')).toMatchObject({ named: false, linkChange: false });
    expect(rows.find((r) => r.itemId === 's2')).toMatchObject({ named: true, linkChange: true });
  });

  it('from the chip, keeps a value a person wrote on every sense, showing the sense’s own', () => {
    const args = {
      morph: morph({ gloss: span('cat.PL') }),
      field: 'Gloss',
      form: 'sel',
      lexicons: lexicons(),
    };
    const chip = pairRows({ ...args, keepPersonValue: true }).rows;
    expect(chip.find((r) => r.itemId === 's1')).toMatchObject({
      value: 'cat.PL',
      senseValue: 'sell',
      valueChange: false,
    });
    // A machine value nobody confirmed is not kept, and Alt+Down never keeps.
    expect(pairRows(args).rows.find((r) => r.itemId === 's1').value).toBe('sell');
    const machine = pairRows({
      ...args,
      morph: morph({ gloss: model('cat.PL', {}) }),
      keepPersonValue: true,
    }).rows;
    expect(machine.find((r) => r.itemId === 's1').value).toBe('sell');
  });

  it('from the chip, keeps a contributor’s value as it keeps a person’s', () => {
    const contributed = span('cat.PL', { prov: 'contributed', provSource: 'user:c' });
    const { rows } = pairRows({
      morph: morph({ gloss: contributed }),
      field: 'Gloss',
      form: 'sel',
      lexicons: lexicons(),
      keepPersonValue: true,
    });
    expect(rows.find((r) => r.itemId === 's1')).toMatchObject({
      value: 'cat.PL',
      senseValue: 'sell',
    });
  });

  it('from the chip, does not keep a confirmed value that only went with the current link', () => {
    const chipRows = (gloss, lex = LEX) =>
      pairRows({
        morph: morph({ link: link('s1'), gloss }),
        field: 'Gloss',
        form: 'sel',
        lexicons: lexicons(lex),
        keepPersonValue: true,
      }).rows;
    const confirmed = { prov: 'inferred', provSource: 'service:m', provConfirmed: true };
    // The linked sense's own value, accepted: a pick of the other sense takes its value.
    expect(chipRows(span('sell', confirmed)).find((r) => r.itemId === 's2').value).toBe('sold');
    // The producer's value for the linked entry, accepted: the same.
    const own = span('vend', {
      ...confirmed,
      provDetail: { valueLinks: [{ value: 'vend', item: 's1', prob: 0.5 }] },
    });
    expect(chipRows(own).find((r) => r.itemId === 's2').value).toBe('sold');
    // A value of the person's own stays, and the dimmed headword does not take it.
    const kept = chipRows(span('cat.PL'));
    expect(kept.find((r) => r.itemId === 's2')).toMatchObject({
      value: 'cat.PL',
      senseValue: 'sold',
    });
    expect(kept.find((r) => r.itemId === 'h')).toMatchObject({ value: '', context: true });
  });

  it('shows the lexicon’s own value beside a kept one, where a model row names the sense too', () => {
    const gloss = span('cat.PL', {
      provDetail: { valueLinks: [{ value: 'trade', item: 's2', prob: 0.3 }] },
    });
    const rows = pairRows({
      morph: morph({ gloss }),
      field: 'Gloss',
      form: 'sel',
      lexicons: lexicons(),
      keepPersonValue: true,
    }).rows;
    const s2 = rows.filter((r) => r.itemId === 's2');
    expect(s2).toHaveLength(1);
    expect(s2[0]).toMatchObject({ value: 'cat.PL', senseValue: 'sold' });
  });

  it('puts the senses an enforcing tagset leaves valueless after its values', () => {
    const pairs = rowsOf({ morph: morph(), tagset: { mode: 'closed', values: [{ value: 'PL' }] } });
    expect(pairs[0]).toEqual([null, 'PL']);
    expect(pairs.slice(1).every(([id, v]) => id && v === '')).toBe(true);
  });

  it('lists a tagset’s values in the tagset editor’s order (sortedValues)', () => {
    const tagset = {
      mode: 'closed',
      values: ['ŋa', 'NOM', 'zo', 'łe', 'ABL', '3SG', '10PL'].map((value) => ({ value })),
    };
    const listed = rowsOf({ morph: morph(), tagset })
      .filter(([id]) => id === null)
      .map(([, v]) => v);
    expect(listed).toEqual(sortedValues(tagset).map((v) => v.value));
    expect(listed).toEqual(['3SG', '10PL', 'ABL', 'NOM', 'zo', 'łe', 'ŋa']);
  });

  it('keeps two senses with one gloss apart, and one sense with two glosses', () => {
    const lex = {
      ...LEX,
      items: [...LEX.items, { id: 's3', form: 'sel', metadata: { gloss: 'sell', parent: 'h' } }],
    };
    const gloss = model('sell', {
      valueLinks: [
        { value: 'sell', item: 's1', prob: 0.4 },
        { value: 'sell', item: 's3', prob: 0.2 },
        { value: 'sold', item: 's1', prob: 0.1 },
      ],
    });
    const { rows } = pairRows({
      morph: morph({ gloss }),
      field: 'Gloss',
      form: 'sel',
      lexicons: lexicons(lex),
    });
    const pairs = rows.map((r) => [r.itemId, r.value]);
    expect(pairs).toContainEqual(['s1', 'sell']);
    expect(pairs).toContainEqual(['s3', 'sell']);
    expect(pairs).toContainEqual(['s1', 'sold']);
    // Merged with the lexicon's own row for the sense: one row, model tag kept.
    expect(rows.filter((r) => r.itemId === 's1' && r.value === 'sell')).toHaveLength(1);
    expect(rows.find((r) => r.itemId === 's1' && r.value === 'sell').model).toBe(true);
  });

  it('ranks a person’s link’s own sense above project values, a machine link’s not', () => {
    const tally = createTally();
    for (let i = 0; i < 5; i++) addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'trade');
    const order = (prov) =>
      rowsOf({ morph: morph({ link: link('s2', prov) }), precedent: tally }).slice(0, 3);
    expect(order('human')).toEqual([
      ['s2', ''],
      ['s2', 'sold'],
      ['s2', 'trade'],
    ]);
    expect(order('machine')).toEqual([
      ['s2', ''],
      ['s2', 'trade'],
      ['h', ''],
    ]);
  });

  it('lists the lexicon as trees: the linked entry’s, the earlier links’, the same form’s', () => {
    const tally = createTally();
    addPrecedent(tally, 'morpheme', 'sel', SLOT_LINK, 'x');
    const { rows } = pairRows({
      morph: morph({ link: link('o') }),
      field: 'Gloss',
      form: 'sel',
      precedent: tally,
      lexicons: lexicons(),
    });
    expect(rows.map((r) => [r.itemId, r.value, r.depth, r.context])).toEqual([
      ['o', '', 0, false], // current: linked, no gloss yet
      ['o', 'salt', 0, false],
      ['x', 'another', 0, false],
      ['h', '', 0, true], // a headword with senses and no gloss, for context
      ['s1', 'sell', 1, false],
      ['s2', 'sold', 1, false],
    ]);
    expect(rows.find((r) => r.itemId === 'o' && r.value === 'salt').source).toBe(
      VOCAB_ENTRY_SOURCE,
    );
  });

  it('reads each sense’s value from the field’s Lexicon field, never its name', () => {
    const lex = {
      id: 'v1',
      name: 'L',
      items: [{ id: 'e', form: 'sel', metadata: { gloss: 'sell', 'gloss (es)': 'vender' } }],
    };
    const pairsOf = (field, lexiconField) =>
      pairRows({
        morph: morph(),
        field,
        form: 'sel',
        lexicons: lexicons(lex),
        lexiconField,
      }).rows.map((r) => [r.itemId, r.value]);
    expect(pairsOf('Gloss (es)', 'gloss (es)')).toEqual([['e', 'vender']]);
    // A name that matches nothing, paired by the record.
    expect(pairsOf('Traducción', 'gloss (es)')).toEqual([['e', 'vender']]);
    // A field named Gloss with no Lexicon field gives link-only rows.
    expect(pairsOf('Gloss', null)).toEqual([['e', '']]);
  });

  it('gives a sense of a vocabulary without the Lexicon field no value', () => {
    const a = { id: 'va', name: 'A', items: [{ id: 'a1', form: 'sel', metadata: { pos: 'V' } }] };
    const b = {
      id: 'vb',
      name: 'B',
      items: [{ id: 'b1', form: 'sel', metadata: { gloss: 'sell', category: 'verb' } }],
    };
    const { rows } = pairRows({
      morph: morph(),
      field: 'POS',
      form: 'sel',
      lexicons: lexicons(a, b),
      lexiconField: 'pos',
    });
    expect(rows.map((r) => [r.itemId, r.value])).toEqual([
      ['a1', 'V'],
      ['b1', ''],
    ]);
  });

  it('under an enforcing tagset keeps the entry of a pair whose value it refuses', () => {
    const tagset = {
      mode: 'closed',
      values: [{ value: 'SELL', description: 'to sell' }, { value: 'PL' }],
    };
    const gloss = model('', { valueLinks: [{ value: 'sold', item: 's2', prob: 0.6 }] });
    const tally = createTally();
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'nope');
    const { rows } = pairRows({
      morph: morph({ gloss }),
      field: 'Gloss',
      form: 'sel',
      precedent: tally,
      lexicons: lexicons(),
      tagset,
    });
    const pairs = rows.map((r) => [r.itemId, r.value]);
    expect(pairs[0]).toEqual(['s2', '']);
    expect(pairs).not.toContainEqual([null, 'nope']);
    expect(pairs).not.toContainEqual(['s1', 'sell']);
    expect(pairs).toContainEqual(['s1', '']);
    expect(rows.find((r) => r.value === 'SELL')).toMatchObject({
      itemId: null,
      description: 'to sell',
      source: TAGSET_SOURCE,
    });
  });

  it('drops a one-off lexical value under a mixed tagset, keeping the lexicon’s', () => {
    const tagset = { mode: 'mixed', values: [{ value: 'PL' }] };
    const tally = createTally();
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'typo');
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'trade');
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'trade');
    const pairs = rowsOf({ morph: morph(), precedent: tally, tagset });
    expect(pairs).not.toContainEqual([null, 'typo']);
    expect(pairs).toContainEqual([null, 'trade']);
    expect(pairs).toContainEqual(['s1', 'sell']);
  });

  it('draws on every vocabulary, naming each row’s', () => {
    const other = {
      id: 'v2',
      name: 'Loans',
      items: [{ id: 'l', form: 'sel', metadata: { gloss: 'cell' } }],
    };
    const { rows } = pairRows({
      morph: morph(),
      field: 'Gloss',
      form: 'sel',
      lexicons: lexicons(LEX, other),
    });
    expect(rows.find((r) => r.itemId === 'l')).toMatchObject({ vocabName: 'Loans', value: 'cell' });
    expect(rows.find((r) => r.itemId === 's1')).toMatchObject({ vocabName: 'Lexicon', sub: '1.1' });
  });

  it('caps the list and counts what it left out', () => {
    const many = {
      id: 'v1',
      name: 'L',
      items: Array.from({ length: 40 }, (_, i) => ({
        id: `e${i}`,
        form: 'sel',
        metadata: { gloss: `g${i}` },
      })),
    };
    const { rows, more } = pairRows({
      morph: morph(),
      field: 'Gloss',
      form: 'sel',
      lexicons: lexicons(many),
      cap: 30,
    });
    expect(rows).toHaveLength(30);
    expect(more).toBe(10);
  });

  it('a search lists the lexicon’s matches and the values it begins', () => {
    const tally = createTally();
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'another way');
    addPrecedent(tally, 'morpheme', 'sel', 'Gloss', 'trade');
    const pairs = rowsOf({ morph: morph(), precedent: tally, search: 'anoth' });
    expect(pairs).toEqual([
      [null, 'another way'],
      ['x', 'another'],
    ]);
  });

  it('gives link-only rows with no picker field', () => {
    const { rows } = pairRows({ morph: morph(), field: null, form: 'other', lexicons: lexicons() });
    expect(rows.map((r) => [r.itemId, r.value])).toEqual([['x', '']]);
  });
});

describe('senseFills', () => {
  const item = { id: 's1', metadata: { gloss: 'sell', 'gloss (es)': 'vender' } };
  // Each field pairs with the entry field of its language's gloss.
  const info = (f) => ({ lexiconField: f.replace('Gloss', 'gloss'), tagset: null });

  it('fills an empty field and a machine value nobody confirmed, never a person’s', () => {
    const m = {
      annotations: {
        'Gloss (es)': span('vendido', { prov: 'inferred', provSource: 'service:m' }),
        'Gloss (fr)': span('vendre'),
      },
    };
    expect(
      senseFills({
        morph: m,
        item: { ...item, metadata: { ...item.metadata, 'gloss (fr)': 'vente' } },
        fields: ['Gloss (es)', 'Gloss (fr)'],
        fieldInfo: info,
      }),
    ).toEqual([{ field: 'Gloss (es)', value: 'vender' }]);
    expect(
      senseFills({
        morph: { annotations: {} },
        item,
        fields: ['Gloss (es)'],
        fieldInfo: info,
      }),
    ).toEqual([{ field: 'Gloss (es)', value: 'vender' }]);
  });

  it('reads only the record: a field with no Lexicon field is not filled', () => {
    expect(
      senseFills({
        morph: { annotations: {} },
        item,
        fields: ['Gloss (es)'],
        fieldInfo: () => ({ lexiconField: null, tagset: null }),
      }),
    ).toEqual([]);
    expect(
      senseFills({
        morph: { annotations: {} },
        item,
        fields: ['Lemma'],
        fieldInfo: () => ({ lexiconField: 'gloss (es)', tagset: null }),
      }),
    ).toEqual([{ field: 'Lemma', value: 'vender' }]);
  });

  it('skips a value the field’s tagset refuses, and a sense with none', () => {
    const closed = () => ({
      lexiconField: 'gloss (es)',
      tagset: { mode: 'closed', values: [{ value: 'SELL' }] },
    });
    expect(
      senseFills({
        morph: { annotations: {} },
        item,
        fields: ['Gloss (es)'],
        fieldInfo: closed,
      }),
    ).toEqual([]);
    expect(
      senseFills({
        morph: { annotations: {} },
        item,
        fields: ['Gloss (de)'],
        fieldInfo: info,
      }),
    ).toEqual([]);
  });
});

describe('a typed search over several vocabularies', () => {
  const vocab = (id, forms) => ({
    id,
    name: id,
    items: forms.map((form, i) => ({ id: `${id}-${i}`, form, metadata: { gloss: `${form}!` } })),
  });
  const search = (vocabs, text) =>
    pairRows({
      morph: morph(),
      field: 'Gloss',
      form: 'zzz',
      lexicons: lexicons(...vocabs),
      search: text,
      cap: 30,
    });

  it('puts the best match first, whichever vocabulary holds it', () => {
    const { rows } = search([vocab('a', ['kaikai', 'makai']), vocab('b', ['kai'])], 'kai');
    expect(rows.map((r) => r.itemId)).toEqual(['b-0', 'a-0', 'a-1']);
  });

  it('keeps an exact entry of the second one when the first fills the list', () => {
    const many = Array.from({ length: 35 }, (_, i) => `na${i}`);
    const { rows, more } = search([vocab('a', many), vocab('b', ['na'])], 'na');
    expect(rows[0].itemId).toBe('b-0');
    expect(rows).toHaveLength(30);
    expect(more).toBe(6);
  });

  it('keeps a headword with its senses', () => {
    const { rows } = search([vocab('a', ['selsel']), LEX], 'sel');
    expect(rows.map((r) => r.itemId)).toEqual(['h', 's1', 's2', 'o', 'a-0']);
  });
});

describe('entries spelled alike', () => {
  const HOMONYMS = {
    id: 'v1',
    items: [
      { id: 'a1', form: 'kai', metadata: { gloss: 'c', homograph: 3 } },
      { id: 'a2', form: 'kai', metadata: { gloss: 'a', homograph: 1 } },
      { id: 'a3', form: 'kai', metadata: { gloss: 'b', homograph: 2 } },
    ],
  };
  it('come in the order of their numbers, typed for or not', () => {
    const of = (args) =>
      pairRows({ morph: morph(), field: 'Gloss', lexicons: lexicons(HOMONYMS), ...args }).rows.map(
        (r) => r.itemId,
      );
    expect(of({ form: 'kai' })).toEqual(['a2', 'a3', 'a1']);
    expect(of({ form: 'x', search: 'kai' })).toEqual(['a2', 'a3', 'a1']);
  });
});
