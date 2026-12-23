// The FLEx planner: what a read and the review's answers make, as data. The
// same facts the deleted engine's tests asserted of its writes,
// asserted of the plan, and what a plan promises besides: the same input and
// id source give the same plan byte for byte, and making one reads no clock,
// no random source and no network.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { planFlexLexicon, seededVocabConfig } from './lexiconPlan.js';
import { planFlexProject, flexOperation } from './plan.js';
import { readFlexFiles, buildFlexDocuments } from './choices.js';
import { checkPlan } from '../planShape.js';
import { fwbackup, ALL } from '../../../../plaid-convert/test/fixtures.js';

const BASE_WS = 'lez';
const TRANS_WS = 'lez-translit';

const ir = {
  writingSystems: { vernacular: [BASE_WS, TRANS_WS], analysis: ['en', 'ru'] },
  wsUsage: {
    wordForms: [BASE_WS, TRANS_WS],
    wordGloss: ['en'],
    morphGloss: ['en', 'ru'],
    freeTranslation: ['en'],
    literalTranslation: [],
    note: ['en'],
    lexGloss: ['en', 'ru'],
    lexDefinition: ['en'],
  },
  posWss: ['en'],
  posWs: 'en',
  lexiconFields: [],
  customFields: [],
  warnings: [],
};

const doc = {
  guid: 'g-doc1',
  name: '01 Мах',
  names: { [BASE_WS]: '01 Мах', en: 'The Tale' },
  abbreviations: { [BASE_WS]: 'МХ', en: 'Tale' },
  source: { en: 'Rosa' },
  description: null,
  genres: ['Folktale'],
  notebook: {
    researchers: ['Ana Ruiz'],
    sources: [],
    participants: [
      { role: null, people: ['Bo Vega'] },
      { role: 'Narrator', people: ['Cy Nam'] },
    ],
    locations: ['Qusar'],
    anthroCodes: [],
  },
  body: 'За мах мах.\n',
  sentences: [
    {
      begin: 0,
      end: 12,
      freeTranslation: { en: 'I, a tale.' },
      literalTranslation: null,
      notes: [{ en: 'a note' }],
    },
  ],
  words: [
    {
      begin: 0,
      end: 2,
      forms: { [BASE_WS]: 'за', [TRANS_WS]: 'za' },
      gloss: { en: 'I-ERG' },
      pos: { en: 'pro' },
      approved: true,
      morphemes: [
        {
          forms: { [BASE_WS]: 'за' },
          gloss: { en: '1sg' },
          pos: { en: 'pers' },
          morphType: 'stem',
          senseGuid: 's1',
          entryGuid: 'e1',
        },
      ],
    },
    // bare word: no analysis, so no morpheme row at all
    {
      begin: 3,
      end: 6,
      forms: { [BASE_WS]: 'мах' },
      gloss: null,
      pos: null,
      approved: false,
      morphemes: null,
    },
    // parser-guessed analysis the FLEx user never approved
    {
      begin: 7,
      end: 10,
      forms: { [BASE_WS]: 'мах' },
      gloss: { en: 'tale?' },
      pos: { en: 'n' },
      approved: false,
      machineAgents: ['M3Parser'],
      morphemes: [
        {
          forms: { [BASE_WS]: 'мах' },
          gloss: { en: 'tale?', ru: 'сказка?' },
          pos: null,
          morphType: 'root',
          senseGuid: 's2',
          entryGuid: 'e2',
        },
      ],
    },
  ],
  alignments: [],
  warnings: [],
};

const build = { baselineWs: BASE_WS, orthographyWss: [TRANS_WS], documents: [doc] };

const lexicon = [
  {
    guid: 'e1',
    forms: { [BASE_WS]: 'за' },
    citationForm: null,
    morphType: 'stem',
    homograph: 0,
    entryRefs: [],
    senses: [{ guid: 's1', gloss: { en: '1sg' }, definition: null, pos: { en: 'pers' } }],
  },
  {
    guid: 'e2',
    forms: { [BASE_WS]: 'мах' },
    citationForm: { [BASE_WS]: 'махъ' },
    morphType: 'root',
    homograph: 0,
    custom: { Plural: 'махар' },
    extra: { Comment: { en: 'borrowed' } },
    entryRefs: [],
    senses: [
      {
        guid: 's2',
        senseIndex: 0,
        gloss: { en: 'tale', ru: 'сказка' },
        definition: { en: 'a traditional tale' },
        pos: { en: 'n' },
        custom: { 'Parsing Note': 'check' },
        extra: { GeneralNote: { en: 'rare', ru: 'редко' } },
        examples: [{ text: { [BASE_WS]: 'мах ава' }, translations: [{ en: 'there is a tale' }] }],
      },
      { guid: 's3', gloss: { en: 'story' }, pos: { en: 'n' }, senseIndex: 1 },
      {
        guid: 's3a',
        gloss: { en: 'short story' },
        pos: { en: 'n' },
        parentSense: 's3',
        senseIndex: 0,
      },
    ],
  },
];

/** An id source that counts, shaped as a UUIDv7. */
const counter = () => {
  let n = 0;
  return () => `00000000-0000-7000-8000-${String((n += 1)).padStart(12, '0')}`;
};

const source = (over = {}) => ({
  format: 'fwbackup',
  ir: { ...ir, lexicon },
  build,
  ...over,
});

const plan = (choices = {}, src = source()) =>
  planFlexProject(
    src,
    { projectName: 'Tales', lexicon: { name: 'Tales Lexicon' }, ...choices },
    { mint: counter() },
  );

// The planned project's layers, by name and by role.
const layerNamed = (p, name, scope) =>
  p.project.textLayers[0].tokenLayers
    .flatMap((tl) => tl.spanLayers)
    .find((sl) => sl.name === name && sl.config.igt.scope === scope);
const tokenLayerOf = (p, role) =>
  p.project.textLayers[0].tokenLayers.find((tl) => tl.config.plaid.role === role);
const rowsOf = (d, layerId) =>
  d.textLayers[0].tokenLayers.find((tl) => tl.id === layerId)?.tokens ?? [];
const spansOf = (d, layerId) =>
  d.textLayers[0].tokenLayers.flatMap((tl) => tl.spanLayers).find((sl) => sl.id === layerId)
    ?.spans ?? [];
const itemOf = (p, guid) => p.project.vocabs[0].items.find((i) => i.metadata.flexSense === guid);

describe('planFlexLexicon', () => {
  const lex = (opts = {}, lexiconIn = lexicon) =>
    planFlexLexicon(lexiconIn, { baselineWs: BASE_WS, mint: counter(), ...opts });

  it('places senses under a container entry, and subsenses under their sense', () => {
    const { items, senseToItem: map } = lex();
    // e1 has one sense: the sense is the entry. e2 has two: a container
    // (form, entry-level fields, no gloss) with s2, s3 under it, s3a under s3.
    expect(items).toHaveLength(5);
    const container = items.find((c) => c.metadata.flexSense === 'e2');
    expect(container.form).toBe('махъ');
    expect(container.metadata).not.toHaveProperty('gloss');
    expect(container.metadata).not.toHaveProperty('parent');
    expect(container.metadata).toMatchObject({ morphType: 'root', Plural: 'махар' });
    const placed = (g) => {
      const { parent, senseOrder } = items.find((i) => i.id === map.get(g)).metadata;
      return [parent, senseOrder];
    };
    expect(placed('s2')).toEqual([map.get('e2'), 1]);
    expect(placed('s3')).toEqual([map.get('e2'), 2]);
    expect(placed('s3a')).toEqual([map.get('s3'), 1]);
    // The place comes after what the item was made with, as the engine's
    // patch put it.
    expect(Object.keys(items.find((i) => i.id === map.get('s2')).metadata).slice(-2)).toEqual([
      'parent',
      'senseOrder',
    ]);
  });

  it('stores a citation form typed with affix markers without them (R27)', () => {
    const [item] = lex({}, [
      {
        guid: 'e9',
        forms: { [BASE_WS]: 'ар' },
        citationForm: { [BASE_WS]: '-ар' },
        morphType: 'suffix',
        homograph: 0,
        senses: [{ guid: 's9', gloss: { en: 'PL' }, senseIndex: 0 }],
      },
    ]).items;
    expect(item.form).toBe('ар');
    expect(item.metadata).toMatchObject({ morphType: 'suffix' });
    expect(item.metadata).not.toHaveProperty('lexemeForm');
  });

  it("keeps FLEx's type for a bound stem written with a hyphen, the hyphen stripped (R38)", () => {
    const [item] = lex({}, [
      {
        guid: 'e9',
        forms: { [BASE_WS]: 'theŋjən-' },
        citationForm: null,
        morphType: 'bound stem',
        homograph: 0,
        senses: [{ guid: 's9', gloss: { en: 'collide' }, senseIndex: 0 }],
      },
    ]).items;
    expect(item.form).toBe('theŋjən');
    expect(item.metadata).toMatchObject({ morphType: 'bound stem' });
  });

  const withRefs = (types = ['Spelling Variant']) => [
    ...lexicon,
    {
      guid: 'e3',
      forms: { [BASE_WS]: 'заъ' },
      citationForm: null,
      morphType: 'stem',
      homograph: 0,
      entryRefs: [{ variant: true, components: ['e1'], types }],
      senses: [{ guid: 's4', gloss: { en: '1sg' }, senseIndex: 0 }],
    },
    {
      guid: 'e4',
      forms: { [BASE_WS]: 'за-мах' },
      citationForm: null,
      morphType: 'stem',
      homograph: 0,
      entryRefs: [{ variant: false, components: ['e1', 'e2'], types: ['Compound'] }],
      senses: [{ guid: 's5', gloss: { en: 'my tale' }, senseIndex: 0 }],
    },
  ];

  it('writes variants and complex forms as references between entries', () => {
    const { items, senseToItem: map, fields } = lex({ variants: true }, withRefs());
    const meta = (g) => items.find((i) => i.id === map.get(g)).metadata;
    // A one-sense entry IS its sense's item, and a multi-sense one is its container.
    expect(meta('s4')).toMatchObject({
      variantOf: [map.get('s1')],
      variantType: 'Spelling Variant',
    });
    expect(meta('s5')).toMatchObject({
      components: [map.get('s1'), map.get('e2')],
      componentType: 'Compound',
    });
    expect(fields.variantOf).toEqual({ inline: false, type: 'item', many: true, scope: 'entry' });
    expect(fields.componentType).toEqual({ inline: false, scope: 'entry' });
    expect(Object.keys(fields).slice(-4)).toEqual([
      'variantOf',
      'variantType',
      'components',
      'componentType',
    ]);
    // Nothing was invented for the entries that have no references.
    expect(meta('s1')).not.toHaveProperty('variantOf');
    expect(meta('s1')).not.toHaveProperty('components');
  });

  it('leaves variants alone unless asked', () => {
    const { items, fields } = lex({}, withRefs([]));
    expect(items.some((i) => 'variantOf' in i.metadata)).toBe(false);
    expect(fields).not.toHaveProperty('variantOf');
  });

  // The same backup imported again into a lexicon someone has arranged: a
  // sense they made a separate entry stays one.
  it('makes nothing again in a lexicon that holds every sense', () => {
    const { items, senseToItem } = lex({
      existing: {
        config: {},
        items: [
          { id: 'old-e2', form: 'махъ', metadata: { flexSense: 'e2', flexEntry: 'e2' } },
          { id: 'old-s2', form: 'махъ', metadata: { flexSense: 's2', gloss: 'tale' } },
          { id: 'old-s3', form: 'махъ', metadata: { flexSense: 's3', gloss: 'story' } },
          { id: 'old-s3a', form: 'махъ', metadata: { flexSense: 's3a', gloss: 'short story' } },
          { id: 'old-s1', form: 'за', metadata: { flexSense: 's1' } },
        ],
      },
    });
    expect(items).toHaveLength(0);
    expect(senseToItem.get('s3a')).toBe('old-s3a');
  });

  it('puts the new senses of an entry that had one under that one, with no second headword', () => {
    const existing = (metadata = {}) => ({
      config: {},
      items: [
        { id: 'old', form: 'махъ', metadata: { flexSense: 's2', flexEntry: 'e2', ...metadata } },
      ],
    });
    const { items, senseToItem: map, entryToItem } = lex({ existing: existing() }, [lexicon[1]]);
    expect(
      items.map((i) => [i.metadata.flexSense, i.metadata.parent, i.metadata.senseOrder]),
    ).toEqual([
      ['s3', 'old', 2],
      ['s3a', map.get('s3'), 1],
    ]);
    expect(entryToItem.get('e2')).toBe('old');
    // One a person has put under another headword since: beside it.
    const moved = lex({ existing: existing({ parent: 'head' }) }, [lexicon[1]]);
    expect(moved.items[0].metadata).toMatchObject({ flexSense: 's3', parent: 'head' });
  });

  it('creates one item per sense with flex guids and skips existing', () => {
    const { items, senseToItem: map } = lex({
      existing: { config: {}, items: [{ id: 'old1', form: 'за', metadata: { flexSense: 's1' } }] },
    });
    // The e2 container + s2 + s3 + s3a. s1 is already present as its own entry.
    expect(items).toHaveLength(4);
    expect(items[0].metadata).toMatchObject({ flexSense: 'e2' });
    expect(items[0].metadata).not.toHaveProperty('gloss');
    expect(items[1].metadata).toMatchObject({
      flexEntry: 'e2',
      flexSense: 's2',
      gloss: 'tale',
      pos: 'n',
      morphType: 'root',
      Plural: 'махар',
      'Parsing Note': 'check',
    });
    // gloss first: the popover's no-config fallback shows the first value
    expect(Object.keys(items[1].metadata)[0]).toBe('gloss');
    expect(map.get('s1')).toBe('old1');
    expect(map.get('s2')).toBe(items[1].id);
  });

  it('uses the citation form as the item form, keeping the lexeme form as metadata', () => {
    const { items } = lex();
    const za = items.find((c) => c.metadata.flexSense === 's1');
    const max = items.find((c) => c.metadata.flexSense === 's2');
    expect(za.form).toBe('за');
    expect(za.metadata.lexemeForm).toBeUndefined();
    expect(max.form).toBe('махъ');
    expect(max.metadata.lexemeForm).toBe('мах');
  });

  it('records the primary language on a seeded gloss and definition, and keeps one set by hand', () => {
    const seeded = {
      gloss: { inline: true },
      definition: { inline: false },
      pos: { inline: true },
      status: { inline: false, tagset: 'Status' },
    };
    let { fields } = lex({
      existing: { config: { igt: { fields: seeded } }, items: [] },
      primaryAnalysisWs: 'ru',
    });
    expect(fields.gloss).toEqual({ inline: true, lang: 'ru' });
    expect(fields.definition).toEqual({ inline: false, lang: 'ru' });
    expect(fields.status).toEqual({ inline: false, tagset: 'Status' });
    ({ fields } = lex({
      existing: {
        config: { igt: { fields: { ...seeded, gloss: { inline: true, lang: 'fr' } } } },
        items: [],
      },
      primaryAnalysisWs: 'ru',
    }));
    expect(fields.gloss).toEqual({ inline: true, lang: 'fr' });
  });

  it('imports definitions and example sentences as item metadata', () => {
    const max = lex().items.find((c) => c.metadata.flexSense === 's2');
    expect(max.metadata.definition).toBe('a traditional tale');
    expect(max.metadata.examples).toEqual([{ text: 'мах ава', translation: 'there is a tale' }]);
  });

  it("declares a new lexicon's fields over the ones setup seeds it with", () => {
    const { fields, fieldsBefore } = lex();
    expect(fieldsBefore).toBeNull();
    // The whole list: an extra field in a new lexicon fails this.
    expect(fields).toEqual({
      gloss: { inline: true, lang: 'en', role: 'gloss' },
      pos: { inline: true, role: 'pos' },
      definition: { inline: false, lang: 'en', role: 'definition' },
      morphType: { inline: false },
      lexemeForm: { inline: false },
      status: { inline: false, tagset: 'Status', role: 'status' },
      'gloss (ru)': { inline: false, lang: 'ru', role: 'gloss' },
      Plural: { inline: false },
      'Parsing Note': { inline: false },
    });
    // Setup's seeded fields first, in their order, then the import's.
    expect(Object.keys(fields)).toEqual([
      ...Object.keys(seededVocabConfig().fields),
      'lexemeForm',
      // First seen on the two-sense entry's headword, before its senses.
      'Plural',
      'gloss (ru)',
      'Parsing Note',
    ]);
  });

  it('extending an existing lexicon keeps its field schema and appends the new keys', () => {
    const before = {
      gloss: { inline: false },
      Dialect: { inline: true },
      morphType: { inline: false },
    };
    const { fields, fieldsBefore } = lex({
      existing: { config: { igt: { fields: before } }, items: [] },
    });
    expect(fieldsBefore).toBe(before);
    expect(Object.keys(fields).slice(0, 3)).toEqual(['gloss', 'Dialect', 'morphType']);
    expect(fields.gloss).toEqual({ inline: false, lang: 'en' });
    expect(fields.Dialect).toEqual({ inline: true });
    expect(fields.pos).toEqual({ inline: true, role: 'pos' });
    expect(fields).toHaveProperty('gloss (ru)');
    // What was read is not changed.
    expect(before.gloss).toEqual({ inline: false });
  });

  const bySense = (items, guid) => items.find((c) => c.metadata.flexSense === guid);

  it('writes a gloss per analysis writing system, the primary one under the bare key', () => {
    let { items } = lex();
    expect(bySense(items, 's2').metadata).toMatchObject({ gloss: 'tale', 'gloss (ru)': 'сказка' });
    expect(Object.keys(bySense(items, 's2').metadata)[0]).toBe('gloss');
    let fields;
    ({ items, fields } = lex({ leftOutWss: ['ru'] }));
    expect(bySense(items, 's2').metadata).not.toHaveProperty('gloss (ru)');
    expect(fields).not.toHaveProperty('gloss (ru)');
    ({ items } = lex({ primaryAnalysisWs: 'ru' }));
    expect(bySense(items, 's2').metadata).toMatchObject({ gloss: 'сказка', 'gloss (en)': 'tale' });
    expect(bySense(items, 's3').metadata).toMatchObject({ 'gloss (en)': 'story' });
    expect(bySense(items, 's3').metadata).not.toHaveProperty('gloss');
  });

  it('imports the other FLEx fields only when asked, per writing system, entry-level ones on every sense', () => {
    let { items, fields } = lex();
    for (const guid of ['s2', 's3']) {
      expect(bySense(items, guid).metadata).not.toHaveProperty('Comment');
      expect(bySense(items, guid).metadata).not.toHaveProperty('GeneralNote');
    }
    expect(fields).not.toHaveProperty('Comment');
    ({ items, fields } = lex({ lexiconFields: ['Comment', 'GeneralNote'] }));
    expect(bySense(items, 's2').metadata).toMatchObject({
      Comment: 'borrowed',
      GeneralNote: 'rare',
      'GeneralNote (ru)': 'редко',
    });
    expect(bySense(items, 's3').metadata).toMatchObject({ Comment: 'borrowed' });
    expect(bySense(items, 's3').metadata).not.toHaveProperty('GeneralNote');
    expect(bySense(items, 's1').metadata).not.toHaveProperty('Comment');
    expect(fields).toMatchObject({
      Comment: { inline: false },
      GeneralNote: { inline: false },
      'GeneralNote (ru)': { inline: false },
    });
  });

  it('makes a sense FLEx lists twice twice, and links the later', () => {
    const twice = [lexicon[0], { ...lexicon[0] }];
    const { items, senseToItem } = lex({}, twice);
    expect(items).toHaveLength(2);
    expect(senseToItem.get('s1')).toBe(items[1].id);
  });
});

describe('planFlexProject', () => {
  it("records the project's languages from the backup's writing systems", () => {
    const { languages } = plan().project.config.igt;
    expect(languages.object).toMatchObject({ tag: BASE_WS, iso639P3: BASE_WS });
    expect(languages.meta).toMatchObject({ tag: 'en', iso639P3: '' });
  });

  it('makes the lexicon in the project with the seeded list and its own fields', () => {
    const p = plan();
    const [vocab] = p.project.vocabs;
    expect(vocab.name).toBe('Tales Lexicon');
    expect(Object.keys(vocab.config.igt)).toEqual(['tagsets', 'fields']);
    expect(vocab.config.igt.tagsets).toHaveProperty('Status');
    expect(vocab.items).toHaveLength(5);
    expect(p.results).toEqual({ imported: 1, entriesAdded: {} });
    expect(p.rulesAfter).toEqual({ igt: { repair: true } });
  });

  it('is filed as one import, a .fwbackup or a .flextext', () => {
    expect(flexOperation('fwbackup')).toEqual({
      label: 'Import FLEx project',
      kind: 'import',
      ref: 'format:fwbackup',
    });
    expect(flexOperation('flextext').label).toBe('Import FLEx texts');
  });

  it('imports the texts alone when there is no lexicon', () => {
    const p = plan({}, source({ format: 'flextext', ir: { ...ir, lexicon: [] } }));
    expect(p.project.vocabs).toBeUndefined();
    const [d] = p.documents;
    expect(d.vocabLinks).toBeUndefined();
    expect(d.textLayers[0].tokenLayers).toHaveLength(3);
    expect(p.results).toMatchObject({ imported: 1 });
  });

  it('refuses a backup with nowhere to put its lexicon', () => {
    expect(() => planFlexProject(source(), { projectName: 'x' })).toThrow(/lexicon/);
  });

  it('puts the sentence times on the alignment layer and the recording in media', () => {
    const file = { name: 'story.wav' };
    const timed = {
      ...doc,
      alignments: [{ begin: 0, end: 12, timeBegin: 0, timeEnd: 1.5 }],
    };
    const p = plan(
      { recordings: { byFile: new Map([['g-doc1', file]]) } },
      source({ build: { ...build, documents: [timed] } }),
    );
    const [d] = p.documents;
    const align = rowsOf(d, tokenLayerOf(p, 'time-alignment').id);
    expect(align).toEqual([
      { id: expect.any(String), begin: 0, end: 12, metadata: { timeBegin: 0, timeEnd: 1.5 } },
    ]);
    expect(p.media).toEqual([{ documentId: d.id, name: doc.name, file }]);
    expect(p.warnings).toEqual([]);
  });

  it('marks what a .flextext says FLEx guessed', () => {
    const word = {
      begin: 0,
      end: 2,
      forms: { [BASE_WS]: 'за' },
      gloss: { en: 'I' },
      pos: null,
      approved: false,
      machineAgents: ['guess'],
      morphemes: [],
    };
    const p = plan(
      {},
      source({
        format: 'flextext',
        ir: { ...ir, lexicon: [] },
        build: { ...build, documents: [{ ...doc, words: [word] }] },
      }),
    );
    expect(spansOf(p.documents[0], layerNamed(p, 'Gloss', 'Word').id)[0]).toMatchObject({
      value: 'I',
      metadata: { prov: 'inferred', provSource: 'flex-import:guess' },
    });
  });

  it("joins a sentence's notes in one language into one value, a line each", () => {
    const [sentence] = doc.sentences;
    const p = plan(
      {},
      source({
        build: {
          ...build,
          documents: [
            {
              ...doc,
              sentences: [{ ...sentence, notes: [{ en: 'one' }, { en: 'two' }, { en: 'three' }] }],
            },
          ],
        },
      }),
    );
    const notes = spansOf(p.documents[0], layerNamed(p, 'Note (en)', 'Sentence').id);
    expect(notes.map((s) => s.value)).toEqual(['one\ntwo\nthree']);
  });

  it('plans a document as the engine wrote it', () => {
    const p = plan();
    const [d] = p.documents;
    const sentences = rowsOf(d, tokenLayerOf(p, 'sentence').id);
    const words = rowsOf(d, tokenLayerOf(p, 'word').id);
    const morphemes = rowsOf(d, tokenLayerOf(p, 'morpheme').id);
    expect(sentences).toEqual([{ id: expect.any(String), begin: 0, end: 12 }]);
    expect(d.textLayers[0].text).toMatchObject({ body: doc.body });
    // word orthography metadata under orthog:<name>
    expect(words[0].metadata).toEqual({ [`orthog:${TRANS_WS}`]: 'za' });
    expect(words[1].metadata).toBeUndefined();
    // morphemes: full word extent, 1-based precedence, form, and no type
    // where a typed entry gives the morpheme its type. The word FLEx never
    // analyzed gets NO row.
    expect(morphemes).toHaveLength(2);
    expect(morphemes[0]).toMatchObject({
      begin: 0,
      end: 2,
      precedence: 1,
      metadata: { form: 'за' },
    });
    expect(morphemes[0].metadata).not.toHaveProperty('morphType');
    expect(morphemes[1]).toMatchObject({ begin: 7, end: 10, metadata: { form: 'мах' } });
    expect(morphemes[1].metadata).not.toHaveProperty('morphType');

    const layer = (name, scope) => spansOf(d, layerNamed(p, name, scope).id);
    expect(layer('Gloss (en)', 'Word')[0].value).toBe('I-ERG');
    expect(layer('POS', 'Word')[0].value).toBe('pro');
    expect(layer('Gloss (en)', 'Morpheme')[0].value).toBe('1sg');
    expect(layer('POS', 'Morpheme')[0].value).toBe('pers');
    expect(layer('Translation (en)', 'Sentence')[0].value).toBe('I, a tale.');
    expect(layer('Note (en)', 'Sentence')[0].value).toBe('a note');
    expect(layer('Gloss (ru)', 'Morpheme').map((s) => s.value)).toEqual(['сказка?']);
    // Each span is on a token of its own layer's parent.
    expect(layer('Gloss (en)', 'Word')[0].tokens).toEqual([words[0].id]);
    expect(layer('Gloss (en)', 'Morpheme')[1].tokens).toEqual([morphemes[1].id]);

    // FLEx's approval carries onto everything the analysis produced.
    const stamp = { prov: 'inferred', provSource: 'flex-import:M3Parser' };
    expect(layer('Gloss (en)', 'Word')[0].metadata).toBeUndefined();
    expect(layer('Gloss (en)', 'Morpheme')[0].metadata).toBeUndefined();
    expect(layer('Gloss (en)', 'Word')[1]).toMatchObject({ value: 'tale?', metadata: stamp });
    expect(layer('POS', 'Word')[1]).toMatchObject({ value: 'n', metadata: stamp });
    expect(layer('Gloss (en)', 'Morpheme')[1]).toMatchObject({ value: 'tale?', metadata: stamp });
    expect(morphemes[1].metadata).toMatchObject(stamp);
  });

  it('stores no morph type on a morpheme linked to a typed entry', () => {
    const untyped = structuredClone(doc);
    delete untyped.words[0].morphemes[0].morphType;
    const p = plan({}, source({ build: { ...build, documents: [untyped] } }));
    const [first] = rowsOf(p.documents[0], tokenLayerOf(p, 'morpheme').id);
    expect(first.metadata).toEqual({ form: 'за' });
  });

  it("keeps the analysis's own morph type on a morpheme whose entry has none", () => {
    const untypedLexicon = structuredClone(lexicon);
    delete untypedLexicon[0].morphType;
    const p = plan({}, source({ ir: { ...ir, lexicon: untypedLexicon } }));
    const [first] = rowsOf(p.documents[0], tokenLayerOf(p, 'morpheme').id);
    expect(first.metadata).toEqual({ form: 'за', morphType: 'stem' });
  });

  it('leaves an unevaluated analysis unmarked rather than calling it machine work', () => {
    const bare = structuredClone(doc);
    bare.words[2].machineAgents = [];
    const p = plan({}, source({ build: { ...build, documents: [bare] } }));
    const [d] = p.documents;
    const spans = d.textLayers[0].tokenLayers.flatMap((tl) =>
      tl.spanLayers.flatMap((s) => s.spans),
    );
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) expect(span.metadata).toBeUndefined();
    for (const m of rowsOf(d, tokenLayerOf(p, 'morpheme').id))
      expect(m.metadata?.prov).toBeUndefined();
  });

  it("marks a link by who approved it, and makes the document with FLEx's metadata", () => {
    const p = plan();
    const [d] = p.documents;
    const morphemes = rowsOf(d, tokenLayerOf(p, 'morpheme').id);
    expect(d.vocabLinks).toEqual([
      {
        id: expect.any(String),
        vocabItem: itemOf(p, 's1').id,
        tokens: [morphemes[0].id],
        metadata: { prov: 'inferred', provSource: 'flex-import', provConfirmed: true },
      },
      {
        id: expect.any(String),
        vocabItem: itemOf(p, 's2').id,
        tokens: [morphemes[1].id],
        metadata: { prov: 'inferred', provSource: 'flex-import:M3Parser' },
      },
    ]);
    expect(d.metadata).not.toHaveProperty('importSource');
    expect(d.metadata).toMatchObject({
      Source: 'Rosa',
      Genre: 'Folktale',
      'Title (en)': 'The Tale',
      'Abbreviation (lez)': 'МХ',
      'Abbreviation (en)': 'Tale',
      Researchers: 'Ana Ruiz',
      Participants: 'Bo Vega; Narrator: Cy Nam',
      Locations: 'Qusar',
    });
    expect(d.metadata.Sources).toBeUndefined();
    expect(d.freeName).toBe(true);
  });

  it('adds to a lexicon it borrows: new senses made, the others linked as they are', () => {
    const existing = {
      id: 'v-old',
      name: 'Old',
      config: { igt: { fields: { gloss: { inline: true, lang: 'en' } } } },
      items: [{ id: 'old-s1', form: 'за', metadata: { flexSense: 's1' } }],
    };
    const p = plan({ lexicon: { existing } });
    const [vocab] = p.project.vocabs;
    expect(vocab).toMatchObject({ id: 'v-old', link: true });
    expect(vocab).not.toHaveProperty('name');
    expect(vocab.items).toHaveLength(4);
    expect(vocab.setConfig).toEqual([
      {
        namespace: 'igt',
        key: 'fields',
        value: expect.objectContaining({ gloss: { inline: true, lang: 'en' } }),
        expected: existing.config.igt.fields,
      },
    ]);
    expect(p.results.entriesAdded).toEqual({ 'v-old': 4 });
    expect(p.documents[0].vocabLinks[0].vocabItem).toBe('old-s1');
  });

  it('writes no field list on a lexicon whose fields it leaves as they are', () => {
    const first = plan();
    const fields = first.project.vocabs[0].config.igt.fields;
    const items = first.project.vocabs[0].items;
    const p = plan({ lexicon: { existing: { id: 'v', config: { igt: { fields } }, items } } });
    expect(p.project.vocabs[0]).not.toHaveProperty('setConfig');
    expect(p.project.vocabs[0].items).toEqual([]);
    expect(p.results.entriesAdded).toEqual({});
  });
});

describe('a plan as a function', () => {
  const read = async (format, files) => {
    const asFiles = files.map((f) => new File([f.bytes], f.name));
    const got = await readFlexFiles(format, asFiles);
    return { format, ir: got.ir, build: buildFlexDocuments(format, got.ir) };
  };

  it.each([
    ['fwbackup', () => [fwbackup('Lake.fwbackup', { realShapes: true })]],
    ['flextext', () => [ALL().flextext].flat()],
  ])(
    'gives the same %s plan byte for byte from the same files and id source',
    async (format, files) => {
      const choices = {
        projectName: 'Lake',
        lexicon: format === 'flextext' ? null : { name: 'Lake Lexicon' },
      };
      const a = planFlexProject(await read(format, files()), choices, { mint: counter() });
      const b = planFlexProject(await read(format, files()), choices, { mint: counter() });
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      expect(a.documents.length).toBeGreaterThan(0);
    },
  );

  it('is in the plan shape POST /imports takes, a lexicon made or borrowed', async () => {
    const backup = await read('fwbackup', [fwbackup('Lake.fwbackup', { realShapes: true })]);
    const made = planFlexProject(backup, {
      projectName: 'Lake',
      variants: true,
      lexicon: { name: 'Lake Lexicon' },
    });
    expect(checkPlan(made)).toEqual([]);
    const [vocab] = made.project.vocabs;
    const borrowed = planFlexProject(await read('fwbackup', [fwbackup()]), {
      projectName: 'Lake again',
      lexicon: {
        existing: {
          id: vocab.id,
          timeModified: '2026-12-08T00:00:00Z',
          config: vocab.config,
          items: vocab.items.slice(0, 2),
        },
      },
    });
    expect(checkPlan(borrowed)).toEqual([]);
    expect(borrowed.project.vocabs[0]).toMatchObject({
      link: true,
      expected: { timeModified: '2026-12-08T00:00:00Z' },
    });
    // The two entries it reuses are named for a reader with no server.
    expect(borrowed.knownItems.map((i) => i.id).sort()).toEqual(
      vocab.items
        .slice(0, 2)
        .filter((i) =>
          borrowed.documents.some((d) => d.vocabLinks?.some((l) => l.vocabItem === i.id)),
        )
        .map((i) => i.id)
        .sort(),
    );
    const texts = planFlexProject(await read('flextext', [ALL().flextext].flat()), {
      projectName: 'Lake',
    });
    expect(checkPlan(texts)).toEqual([]);
  });

  describe('reads no clock, no random source and no network', () => {
    afterEach(() => vi.restoreAllMocks());
    it('with an id source given', async () => {
      const src = await read('fwbackup', [fwbackup()]);
      const refuse = (what) => () => {
        throw new Error(`the planner read ${what}`);
      };
      vi.spyOn(Date, 'now').mockImplementation(refuse('the clock'));
      vi.spyOn(Math, 'random').mockImplementation(refuse('Math.random'));
      vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(refuse('random bytes'));
      vi.spyOn(globalThis, 'fetch').mockImplementation(refuse('the network'));
      const p = planFlexProject(
        src,
        { projectName: 'Lake', lexicon: { name: 'Lake Lexicon' } },
        { mint: counter() },
      );
      expect(p.project.vocabs[0].items.length).toBeGreaterThan(0);
    });
  });

  it('mints a UUIDv7 for every row by default', async () => {
    const p = planFlexProject(await read('fwbackup', [fwbackup()]), {
      projectName: 'Lake',
      lexicon: { name: 'Lake Lexicon' },
    });
    const ids = [];
    const collect = (value) =>
      JSON.stringify(value, (k, v) => {
        if (k === 'id') ids.push(v);
        return v;
      });
    collect(p.project);
    // A document names the project's layers by id: only its own rows count.
    const layers = new Set(ids);
    for (const d of p.documents) collect(d);
    const rows = ids.filter((id, i) => i < layers.size || !layers.has(id));
    expect(rows.length).toBeGreaterThan(20);
    for (const id of rows) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(new Set(rows).size).toBe(rows.length);
  });
});
