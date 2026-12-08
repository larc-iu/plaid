// The setup a CLDF build asks for, and the layers it writes to.
import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { readCldfDataset } from './readDataset.js';
import { buildCldfDocuments } from './buildDocuments.js';
import { deriveSetupData, resolveTargets } from './plan.js';
import { defaultIgnoredTokensSetup } from '../../domain/igtConfig.js';
import { buildCldfDataset } from '../../export/cldf.js';
import { makeFixtureDoc } from '../../export/testFixtures.js';

// A build produced by exporting the shared fixture and reading it back, so the
// engine is exercised against the same data the exporter really writes.
function fixtureBuild() {
  const { files } = buildCldfDataset({
    project: { name: 'Fieldwork' },
    languages: {
      object: { name: 'Spanish', glottocode: 'stan1288', iso639P3: 'spa' },
      meta: { name: 'English', iso639P3: 'eng' },
    },
    documents: [{ igtDoc: makeFixtureDoc() }],
    vocabularies: [
      {
        id: 'v1',
        name: 'Lexicon',
        config: { igt: { fields: { gloss: {}, pos: {} } } },
        items: [{ id: 'i1', form: 'perro', metadata: { gloss: 'dog', pos: 'N' } }],
      },
    ],
    options: {
      glossField: 'Gloss',
      glossScope: 'morpheme',
      translationField: 'Translation',
      commentField: 'Note',
      extras: { sentence: [], word: ['POS'], morpheme: [], orthographies: ['Translit'] },
      speakers: false,
      dictionary: true,
    },
  });
  const zipped = zipSync(Object.fromEntries(files.map((f) => [f.path, strToU8(f.data)])));
  return buildCldfDocuments(readCldfDataset(zipped));
}

const role = (r) => ({ plaid: { role: r } });
const scoped = (name, scope) => ({ id: `sl-${scope}-${name}`, name, config: { igt: { scope } } });

const PROJECT = {
  id: 'p1',
  vocabs: [{ id: 'v1', name: 'Lexicon' }],
  textLayers: [
    {
      id: 'tl1',
      config: role('baseline'),
      tokenLayers: [
        {
          id: 'word',
          config: role('word'),
          spanLayers: [scoped('POS', 'Word')],
        },
        { id: 'sent', config: role('sentence'), spanLayers: [scoped('Translation', 'Sentence')] },
        { id: 'morph', config: role('morpheme'), spanLayers: [scoped('Gloss', 'Morpheme')] },
      ],
    },
  ],
};

describe('deriveSetupData', () => {
  // The gloss and translation fields are in the dataset's meta language by
  // definition. Recorded, the FLEx export tags them without anyone typing.
  it('records the meta language on the gloss, translation and comment fields', () => {
    const build = { ...fixtureBuild(), languages: { object: {}, meta: { iso639P3: 'eng' } } };
    const fields = deriveSetupData(build, 'x').fields.fields;
    for (const f of fields) {
      const expected = ['Gloss', 'Translation', 'Note'].includes(f.name) ? 'eng' : null;
      expect([f.name, f.lang]).toEqual([f.name, expected]);
    }
    expect(fields.some((f) => f.lang === 'eng')).toBe(true);
    // A dataset that names no meta language records none.
    const unnamed = deriveSetupData({ ...fixtureBuild(), languages: {} }, 'x').fields.fields;
    expect(unnamed.every((f) => f.lang === null)).toBe(true);
  });

  // A dataset translated into several: each translation is named after its
  // language, and what the build recorded for it wins over the meta language.
  it('keeps the language the build recorded for a translation', () => {
    const base = fixtureBuild();
    const build = {
      ...base,
      schema: {
        ...base.schema,
        fields: [
          { name: 'Translation (eng)', scope: 'Sentence', lang: 'eng' },
          { name: 'Translation (rus)', scope: 'Sentence', lang: 'rus' },
        ],
      },
      languages: { object: {}, meta: { iso639P3: 'eng' } },
    };
    expect(deriveSetupData(build, 'x').fields.fields.map((f) => [f.name, f.lang])).toEqual([
      ['Translation (eng)', 'eng'],
      ['Translation (rus)', 'rus'],
    ]);
  });

  it('turns the derived schema into setup-wizard input', () => {
    const setup = deriveSetupData(fixtureBuild(), 'My Corpus');
    expect(setup.basicInfo.projectName).toBe('My Corpus');
    expect(setup.fields.ignoredTokens).toEqual(defaultIgnoredTokensSetup());
    expect(setup.orthographies.orthographies).toEqual([
      { name: 'Baseline', isBaseline: true },
      { name: 'Translit' },
    ]);
    expect(setup.fields.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Translation', scope: 'Sentence', isCustom: true }),
        expect.objectContaining({ name: 'Gloss', scope: 'Morpheme', isCustom: true }),
        expect.objectContaining({ name: 'POS', scope: 'Word', isCustom: true }),
      ]),
    );
    expect(setup.vocabulary.vocabularies).toHaveLength(1);
    expect(setup.documentMetadata.enabledFields.map((f) => f.name).sort()).toEqual([
      'Genre',
      'Source',
    ]);
  });

  it('asks for one vocabulary per name the dataset gives its entries', () => {
    const build = fixtureBuild();
    build.lexicon = [
      { id: 'e1', form: 'a', metadata: {}, senses: [], vocabulary: 'Nouns' },
      { id: 'e2', form: 'b', metadata: {}, senses: [], vocabulary: null },
      { id: 'e3', form: 'c', metadata: {}, senses: [], vocabulary: 'Nouns' },
      { id: 'e4', form: 'd', metadata: {}, senses: [], vocabulary: 'Verbs' },
    ];
    const vocabs = deriveSetupData(build, 'X').vocabulary.vocabularies;
    expect(vocabs.map((v) => v.name)).toEqual(['Nouns', 'Lexicon', 'Verbs']);
    expect(vocabs.map((v) => v.id)).toEqual([
      'new-cldf-lexicon',
      'new-cldf-lexicon-2',
      'new-cldf-lexicon-3',
    ]);
  });

  it('asks for no vocabulary when the dataset has no lexicon', () => {
    const build = fixtureBuild();
    build.lexicon = [];
    expect(deriveSetupData(build, 'X').vocabulary.vocabularies).toEqual([]);
  });
});

describe('resolveTargets', () => {
  it('resolves the substrate layers and every field the build needs', () => {
    const targets = resolveTargets(PROJECT, fixtureBuild());
    expect(targets).toMatchObject({
      textLayerId: 'tl1',
      sentenceLayerId: 'sent',
      wordLayerId: 'word',
      morphemeLayerId: 'morph',
    });
    expect(targets.spanLayerByScopeName.get('Morpheme:Gloss')).toBe('sl-Morpheme-Gloss');
  });

  it('refuses when setup did not create a field the build needs', () => {
    const build = fixtureBuild();
    build.schema.fields.push({ name: 'Missing', scope: 'Word' });
    expect(() => resolveTargets(PROJECT, build)).toThrow(/Missing.*Word.*setup incomplete/);
  });

  it('refuses when the substrate is not set up', () => {
    expect(() => resolveTargets({ textLayers: [] }, fixtureBuild())).toThrow(/baseline text layer/);
  });
});
