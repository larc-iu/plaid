// The CLDF import as a plan: what a dataset makes in a new project, with
// nothing written. The identity proof (plaid-convert/e2e/identityCldf.mjs)
// shows a plan written leaves what the engine left. These pin the decisions
// the engine made from a server's answers, made here from the plan.
import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { readCldfDataset } from './readDataset.js';
import { buildCldfDocuments, deriveImportOptions } from './buildDocuments.js';
import {
  CLDF_OPERATION,
  planCldfAddition as planCldfAdditionSaid,
  planCldfProject,
  planLexiconItems,
} from './plan.js';
import { buildCldfDataset } from '../../export/cldf.js';
import { makeFixtureDoc, makeMultilingualVocab } from '../../export/testFixtures.js';
import { resolveIgtTargets } from '../projectSetup.js';
import { checkPlan } from '../planShape.js';
import { uuidv7 } from '../../../client/ids.js';
import { english } from '../../../../test/english.js';

// What these give is read in English (test/english.js).
const planCldfAddition = (...args) => english(planCldfAdditionSaid(...args));

const OPTIONS = {
  glossField: 'Gloss',
  glossScope: 'morpheme',
  translationField: 'Translation',
  commentField: 'Note',
  extras: { sentence: [], word: ['POS'], morpheme: [], orthographies: ['Translit'] },
  speakers: false,
  dictionary: true,
};

// Our own export of the shared fixture, read back.
const datasetOf = ({ vocabularies = [], documents = [makeFixtureDoc()], languages } = {}) => {
  const { files } = buildCldfDataset({
    project: { name: 'Fieldwork' },
    languages: languages ?? {
      object: { name: 'Spanish', glottocode: 'stan1288', iso639P3: 'spa' },
      meta: { name: 'English', iso639P3: 'eng', tag: 'en' },
    },
    documents: documents.map((igtDoc) => ({ igtDoc })),
    vocabularies,
    options: { ...OPTIONS, dictionary: vocabularies.length > 0 },
  });
  return readCldfDataset(zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.data)]))));
};
const buildOf = (args) => {
  const dataset = datasetOf(args);
  return buildCldfDocuments(dataset, deriveImportOptions(dataset));
};

// Ids in the order they are minted.
const counter = () => {
  let n = 0;
  return () => `00000000-0000-7000-8000-${String((n += 1)).padStart(12, '0')}`;
};

// A foreign dataset's lexicon, as the build reads one: a headword with two
// senses, one with one, and two entries naming two vocabularies.
const FOREIGN = [
  {
    id: 'e1',
    form: 'perro',
    metadata: { gloss: 'dog', definition: 'hound', pos: 'N' },
    senses: [
      { id: 's1', description: 'dog', metadata: { pos: 'N' } },
      { id: 's2', description: 'hound', metadata: {} },
    ],
    vocabulary: null,
  },
  {
    id: 'e2',
    form: 'gato',
    metadata: { gloss: 'cat' },
    senses: [{ id: 's3', description: 'cat', metadata: { definition: 'a feline' } }],
    vocabulary: null,
  },
];

describe('planLexiconItems', () => {
  it('makes a headword over the senses of a multi-sense entry, each placed under it in order', () => {
    const { items } = planLexiconItems(FOREIGN, { mint: counter() });
    expect(items.map((it) => [it.form, it.metadata])).toEqual([
      ['perro', { pos: 'N', cldfEntry: 'e1' }],
      ['perro', { pos: 'N', gloss: 'dog', cldfEntry: 'e1/s1', parent: items[0].id, senseOrder: 1 }],
      ['perro', { gloss: 'hound', cldfEntry: 'e1/s2', parent: items[0].id, senseOrder: 2 }],
      // One sense is the entry's own meaning, its values the entry's.
      ['gato', { definition: 'a feline', gloss: 'cat', cldfEntry: 'e2' }],
    ]);
  });

  it('gives an entry of our own export each sense, however few, and keeps its own values', () => {
    const { items } = planLexiconItems(
      [
        {
          id: 'e1',
          form: 'perro',
          metadata: { gloss: 'dog', definition: 'a canine' },
          senses: [{ id: 's1', description: '', metadata: { pos: 'N' } }],
          ownSenses: true,
        },
      ],
      { mint: counter() },
    );
    expect(items.map((it) => it.metadata)).toEqual([
      { gloss: 'dog', definition: 'a canine', cldfEntry: 'e1' },
      { pos: 'N', cldfEntry: 'e1/s1', parent: items[0].id, senseOrder: 1 },
    ]);
  });

  it('puts the senses of an entry id given twice under the later of the two', () => {
    const twice = [FOREIGN[0], { ...FOREIGN[0], form: 'perra' }];
    const { items } = planLexiconItems(twice, { mint: counter() });
    const heads = items.filter((it) => it.metadata.cldfEntry === 'e1');
    expect(heads.map((h) => h.form)).toEqual(['perro', 'perra']);
    const senses = items.filter((it) => it.metadata.parent);
    expect(senses.map((s) => [s.form, s.metadata.parent])).toEqual([
      ['perra', heads[1].id],
      ['perra', heads[1].id],
    ]);
  });

  it('declares the core fields and every key an entry or a sense carries, structure aside', () => {
    const { fieldKeys } = planLexiconItems(
      [{ ...FOREIGN[1], metadata: { ...FOREIGN[1].metadata, homograph: 2, Note: 'x' } }],
      { mint: counter() },
    );
    expect([...fieldKeys]).toEqual(['gloss', 'pos', 'definition', 'morphType', 'Note']);
  });
});

describe('planCldfProject', () => {
  it('plans the project setup would make, with no vocabulary when the dataset has no lexicon', () => {
    const build = buildOf();
    const plan = planCldfProject(build, 'Fieldwork', { mint: counter() });
    expect(plan.project.name).toBe('Fieldwork');
    expect(plan.project.vocabs).toBeUndefined();
    // Every field the build fills has a layer in the planned project.
    expect(() => resolveIgtTargets(plan.project, build.schema.fields)).not.toThrow();
    expect(plan.documents.map((d) => d.name)).toEqual(build.documents.map((d) => d.name));
    expect(plan.results).toEqual({ imported: build.documents.length });
    expect(CLDF_OPERATION).toEqual({
      label: 'Import CLDF dataset',
      kind: 'import',
      ref: 'format:cldf',
    });
  });

  it('records the languages the LanguageTable names', () => {
    const plan = planCldfProject(buildOf(), 'Fieldwork', { mint: counter() });
    const { object, meta } = plan.project.config.igt.languages;
    expect([object.name, object.glottocode, object.iso639P3]).toEqual([
      'Spanish',
      'stan1288',
      'spa',
    ]);
    expect([meta.name, meta.iso639P3]).toEqual(['English', 'eng']);
  });

  it('writes the words, morphemes and annotations of each document under the planned layers', () => {
    const build = buildOf();
    const plan = planCldfProject(build, 'Fieldwork', { mint: counter() });
    const targets = resolveIgtTargets(plan.project, build.schema.fields);
    const [doc] = plan.documents;
    const layers = new Map(doc.textLayers[0].tokenLayers.map((l) => [l.id, l]));
    expect(doc.textLayers[0].id).toBe(targets.textLayerId);
    expect(doc.textLayers[0].text.body).toBe(build.documents[0].body);
    expect(layers.get(targets.wordLayerId).tokens).toHaveLength(build.documents[0].words.length);
    expect(layers.get(targets.sentenceLayerId).tokens).toHaveLength(
      build.documents[0].sentences.length,
    );
    const morphemes = build.documents[0].words.reduce((n, w) => n + w.morphemes.length, 0);
    expect(layers.get(targets.morphemeLayerId).tokens).toHaveLength(morphemes);
  });

  it('makes a vocabulary as setup does and fills it with the lexicon', () => {
    const vocab = makeMultilingualVocab();
    const build = buildOf({ vocabularies: [vocab] });
    const plan = planCldfProject(build, 'Fieldwork', { mint: counter() });
    expect(plan.project.vocabs).toHaveLength(1);
    const [made] = plan.project.vocabs;
    expect(made.name).toBe(vocab.name);
    // Status and its list, as statusFieldSeed seeds a new vocabulary.
    expect(made.config.igt.fields.status).toMatchObject({ role: 'status' });
    expect(Object.keys(made.config.igt.tagsets)).toHaveLength(1);
    // Every headword and sense, each sense under its headword.
    expect(made.items.map((it) => it.form)).toEqual(vocab.items.map((it) => it.form).sort());
    const ids = new Set(made.items.map((it) => it.id));
    const senses = made.items.filter((it) => it.metadata.parent);
    expect(senses).toHaveLength(8);
    expect(senses.every((s) => ids.has(s.metadata.parent))).toBe(true);
    // The fields the items carry are declared, after the seeded ones.
    for (const it of made.items) {
      for (const k of Object.keys(it.metadata)) {
        if (!['parent', 'senseOrder', 'cldfEntry'].includes(k)) {
          expect(made.config.igt.fields).toHaveProperty([k]);
        }
      }
    }
  });

  it('makes one vocabulary per name the entries give, each holding its own', () => {
    const build = {
      ...buildOf(),
      lexicon: [
        { ...FOREIGN[0], vocabulary: 'Nouns' },
        { ...FOREIGN[1], vocabulary: 'Verbs' },
      ],
    };
    const plan = planCldfProject(build, 'Fieldwork', { mint: counter() });
    expect(plan.project.vocabs.map((v) => [v.name, v.items.map((it) => it.form)])).toEqual([
      ['Nouns', ['perro', 'perro', 'perro']],
      ['Verbs', ['gato']],
    ]);
  });

  it('puts two spellings of one name into the one vocabulary setup makes for it', () => {
    // One name, composed and decomposed: setup made one vocabulary, and the
    // engine found it for each.
    const composed = 'Nom\u00e9s';
    const decomposed = 'Nome\u0301s';
    const build = {
      ...buildOf(),
      lexicon: [
        { ...FOREIGN[0], vocabulary: composed },
        { ...FOREIGN[1], vocabulary: decomposed },
      ],
    };
    const plan = planCldfProject(build, 'Fieldwork', { mint: counter() });
    expect(plan.project.vocabs.map((v) => [v.name, v.items.length])).toEqual([[composed, 4]]);
  });

  it("lists a document's recording to be made playable after it is written", () => {
    const build = buildOf();
    build.documents[0] = {
      ...build.documents[0],
      mediaBytes: new Uint8Array([1, 2, 3]),
      mediaName: 'a.wav',
    };
    const plan = planCldfProject(build, 'Fieldwork', { mint: counter() });
    expect(plan.media).toHaveLength(1);
    expect(plan.media[0]).toMatchObject({
      documentId: plan.documents[0].id,
      name: build.documents[0].name,
      prepare: true,
    });
    expect(plan.media[0].file.name).toBe('a.wav');
  });

  it("gives the build's warnings, then each document's, as data", () => {
    const build = buildOf();
    build.warnings = ['the dataset says one thing'];
    build.documents[0] = { ...build.documents[0], warnings: ['the text says another'] };
    const plan = planCldfProject(build, 'Fieldwork', { mint: counter() });
    expect(plan.warnings).toEqual([
      { text: 'the dataset says one thing', document: null },
      { text: 'the text says another', document: build.documents[0].name },
    ]);
  });

  it('is a well formed plan, with a lexicon and without', () => {
    expect(checkPlan(planCldfProject(buildOf(), 'Fieldwork', { mint: uuidv7 }))).toEqual([]);
    const build = buildOf({ vocabularies: [makeMultilingualVocab()] });
    const plan = planCldfProject(build, 'Fieldwork', { mint: uuidv7 });
    expect(checkPlan(plan)).toEqual([]);
    const { project } = plan;
    const read = {
      ...project,
      vocabs: project.vocabs.map(({ id, name, config }) => ({ id, name, config })),
    };
    expect(checkPlan(planCldfAddition(build, { project: read }, { mint: uuidv7 }))).toEqual([]);
  });

  it('gives the same plan byte for byte from the same build and ids, and leaves the build as it was', () => {
    const build = buildOf({ vocabularies: [makeMultilingualVocab()] });
    const before = JSON.stringify(build);
    const run = () => JSON.stringify(planCldfProject(build, 'Fieldwork', { mint: counter() }));
    const first = run();
    expect(run()).toBe(first);
    expect(JSON.stringify(build)).toBe(before);
  });

  it('plans a lexicon of 200,000 entries', () => {
    const build = buildOf({ vocabularies: [makeMultilingualVocab()] });
    build.lexicon = Array.from({ length: 200000 }, (_, i) => ({
      id: `e${i}`,
      form: `w${i}`,
      metadata: {},
      senses: [],
      vocabulary: build.lexicon[0].vocabulary,
    }));
    const plan = planCldfProject(build, 'Fieldwork', { mint: counter() });
    expect(plan.project.vocabs[0].items).toHaveLength(200000);
  });
});

describe('planCldfAddition', () => {
  // A project as core reads one back: the planned project, its vocabularies
  // with their config, which is what projects.get answers.
  const existing = () => {
    const build = buildOf({ vocabularies: [makeMultilingualVocab()] });
    const { project } = planCldfProject(build, 'Fieldwork', { mint: counter() });
    // As projects.get lists them: the vocabularies without their entries.
    return {
      ...project,
      vocabs: project.vocabs.map((v) => ({ id: v.id, name: v.name, config: v.config })),
    };
  };

  it('adds the sentence field the project lacks, under the sentence layer, and writes into it', () => {
    const read = existing();
    const build = buildOf();
    build.schema.fields = [...build.schema.fields, { name: 'Speaker', scope: 'Sentence' }];
    build.documents[0].sentences[0].fields = {
      ...build.documents[0].sentences[0].fields,
      Speaker: 'Ana',
    };
    const mint = counter();
    const plan = planCldfAddition(build, { project: read }, { mint });
    expect(plan.project.id).toBe(read.id);
    expect(plan.project.name).toBeUndefined();
    expect(plan.added.fields).toEqual(['Speaker']);
    const [tl] = plan.project.textLayers;
    const sentence = read.textLayers[0].tokenLayers.find((l) => l.config.plaid.role === 'sentence');
    expect(tl.tokenLayers.map((l) => [l.id, l.spanLayers.map((sl) => sl.name)])).toEqual([
      [sentence.id, ['Speaker']],
    ]);
    const speakerLayer = tl.tokenLayers[0].spanLayers[0].id;
    const spans = plan.documents[0].textLayers[0].tokenLayers
      .flatMap((l) => l.spanLayers)
      .find((sl) => sl.id === speakerLayer).spans;
    expect(spans.map((sp) => sp.value)).toEqual(['Ana']);
  });

  it('leaves languages the project names alone, and records them over a record that names none', () => {
    const read = existing();
    expect(
      planCldfAddition(buildOf(), { project: read }, { mint: uuidv7 }).project.setConfig,
    ).toEqual([]);
    const blank = {
      ...read,
      config: { ...read.config, igt: { ...read.config.igt, languages: null } },
    };
    const [cell] = planCldfAddition(buildOf(), { project: blank }, { mint: uuidv7 }).project
      .setConfig;
    expect(cell).toMatchObject({ namespace: 'igt', key: 'languages', expected: null });
    expect(cell.value.object.glottocode).toBe('stan1288');
  });

  it("adds the lexicon's entries to the vocabulary of its name, and the fields it lacks compared and set", () => {
    const read = existing();
    const build = buildOf({ vocabularies: [makeMultilingualVocab()] });
    build.lexicon = [
      ...build.lexicon,
      {
        ...FOREIGN[1],
        vocabulary: build.lexicon[0].vocabulary,
        metadata: { gloss: 'cat', Note: 'new' },
      },
    ];
    const plan = planCldfAddition(build, { project: read }, { mint: counter() });
    const [vocab] = plan.project.vocabs;
    expect(vocab.id).toBe(read.vocabs[0].id);
    expect(vocab.name).toBeUndefined();
    expect(vocab.items.at(-1)).toMatchObject({ form: 'gato' });
    // Entries are added: the ones the project holds are not matched.
    expect(vocab.items.length).toBe(build.lexicon.length + 8);
    const [cell] = vocab.setConfig;
    expect(cell).toMatchObject({ namespace: 'igt', key: 'fields' });
    expect(cell.expected).toEqual(read.vocabs[0].config.igt.fields);
    expect(Object.keys(cell.value)).toEqual([...Object.keys(cell.expected), 'Note']);
  });

  it('writes no field list when the vocabulary already declares every field', () => {
    const read = existing();
    const plan = planCldfAddition(
      buildOf({ vocabularies: [makeMultilingualVocab()] }),
      { project: read },
      { mint: uuidv7 },
    );
    expect(plan.project.vocabs[0].setConfig).toBeUndefined();
  });

  it('says so and leaves the entries out when no vocabulary takes them', () => {
    const read = { ...existing(), vocabs: [] };
    const plan = planCldfAddition(
      buildOf({ vocabularies: [makeMultilingualVocab()] }),
      { project: read },
      { mint: uuidv7 },
    );
    expect(plan.project.vocabs).toBeUndefined();
    expect(plan.warnings.map((w) => w.text)).toContain(
      'This project has no vocabulary named "Lexicon", so its entries were left out.',
    );
  });

  it('names a borrowed vocabulary as borrowed, and carries the time each was read at', () => {
    const read = existing();
    const home = '00000000-0000-7000-8000-00000000abcd';
    const borrowed = { ...read, vocabs: read.vocabs.map((v) => ({ ...v, project: home })) };
    const build = buildOf({ vocabularies: [makeMultilingualVocab()] });
    const vocabularies = [{ id: read.vocabs[0].id, timeModified: '2026-12-08T10:00:00Z' }];
    const plan = planCldfAddition(build, { project: borrowed, vocabularies }, { mint: uuidv7 });
    const [vocab] = plan.project.vocabs;
    expect(vocab).toMatchObject({ link: true, expected: { timeModified: '2026-12-08T10:00:00Z' } });
    expect(vocab.items.length).toBeGreaterThan(0);
    expect(checkPlan(plan)).toEqual([]);
    // Its own vocabulary is named by id alone.
    const own = { ...read, vocabs: read.vocabs.map((v) => ({ ...v, project: read.id })) };
    const [mine] = planCldfAddition(build, { project: own, vocabularies }, { mint: uuidv7 }).project
      .vocabs;
    expect(mine.link).toBeUndefined();
    expect(mine.expected).toEqual({ timeModified: '2026-12-08T10:00:00Z' });
  });

  it('gives the same plan byte for byte from the same snapshot and ids', () => {
    const read = existing();
    const build = buildOf({ vocabularies: [makeMultilingualVocab()] });
    const run = () =>
      JSON.stringify(planCldfAddition(build, { project: read }, { mint: counter() }));
    expect(run()).toBe(run());
  });
});
