import { describe, it, expect } from 'vitest';
import { buildProjectFile } from '../../export/nativeJson.js';
import { planNativeProject } from './plan.js';
import { uuidv7 } from '../../../client/ids.js';

// A project's trained-models settings in the native archive. The switches
// travel on each field and a maintainer's split overrides on each document's
// manifest row, so an import keys both by the ids it makes. The trainer's
// status describes models held on a model server, which stay there, so it
// never travels and an imported project starts with no models.

const role = (r) => ({ plaid: { role: r } });
const field = (id, name, scope) => ({ id, name, config: { igt: { scope } } });
const layers = () => [
  {
    id: 'tx',
    name: 'Baseline',
    config: role('baseline'),
    tokenLayers: [
      {
        id: 'sent',
        name: 'Sentences',
        config: role('sentence'),
        spanLayers: [field('sl-tr', 'Translation', 'Sentence')],
      },
      {
        id: 'word',
        name: 'Words',
        config: role('word'),
        spanLayers: [field('sl-gl', 'Gloss', 'Word'), field('sl-pos', 'POS', 'Word')],
      },
      { id: 'morph', name: 'Morphemes', config: role('morpheme'), spanLayers: [] },
      { id: 'align', name: 'Segments', config: role('time-alignment'), spanLayers: [] },
    ],
  },
];
const STATUS = { version: 2, checkedAt: 'x', serviceId: 's', units: {} };
const source = (igt = {}) => ({
  id: 'p1',
  name: 'Trained',
  config: { igt: { initialized: true, ...igt } },
  textLayers: layers(),
});
const SETTINGS = {
  trainedModels: { fields: { 'sl-tr': true, 'sl-gl': true, 'sl-pos': false } },
  trainedModelsSplit: { d1: 'held-out', d2: 'train', gone: 'held-out' },
  trainedModelsStatus: STATUS,
};

const docRow = (id) => ({ id, name: id, file: `documents/${id}.json`, mediaFile: null });
const docData = (id) => ({
  id,
  name: id,
  metadata: {},
  baseline: { body: '' },
  sentences: [],
  alignment: [],
  extraVocabLinks: [],
  extraSpans: [],
  orphanTokens: [],
});

const exported = (project, ids = ['d1', 'd2', 'd3']) =>
  buildProjectFile({ project, documents: ids.map(docRow), vocabularies: [], exportedAt: 'x' });

const plan = (manifest) =>
  planNativeProject(
    {
      manifest,
      vocabularies: [],
      documents: manifest.documents.map((row) => ({ ...row, data: docData(row.id) })),
    },
    { projectName: 'p2', mint: uuidv7 },
  );

const fieldsOf = (file) => [
  ...file.schema.fields.sentence,
  ...file.schema.fields.word,
  ...file.schema.fields.morpheme,
];
const spanLayersOf = (project) =>
  project.textLayers[0].tokenLayers.flatMap((tl) => tl.spanLayers || []);

describe('trained-models settings in the native archive', () => {
  it('marks a switched-on field and the side of each archived document', () => {
    const file = exported(source(SETTINGS));
    expect(fieldsOf(file).map((f) => [f.name, f.trainModel])).toEqual([
      ['Translation', true],
      ['Gloss', true],
      ['POS', undefined],
    ]);
    expect(file.documents.map((d) => [d.id, d.trainModelSide])).toEqual([
      ['d1', 'held-out'],
      ['d2', 'train'],
      ['d3', undefined],
    ]);
  });

  it('never writes the status, nor the settings by their old ids', () => {
    const text = JSON.stringify(exported(source(SETTINGS)));
    expect(text).not.toContain('trainedModels');
    expect(text).not.toContain('sl-tr":');
    expect(text).not.toContain('"gone"');
  });

  it('adds nothing for a project with no switches or overrides', () => {
    const file = exported(source());
    expect(JSON.stringify(file)).not.toMatch(/trainModel/);
    expect(plan(file).project.config.igt).not.toHaveProperty('trainedModels');
    expect(plan(file).project.config.igt).not.toHaveProperty('trainedModelsSplit');
  });

  it('rebuilds both by the new ids on import, and no status', () => {
    const planned = plan(exported(source(SETTINGS)));
    const idOf = Object.fromEntries(spanLayersOf(planned.project).map((sl) => [sl.name, sl.id]));
    const docOf = Object.fromEntries(planned.documents.map((d) => [d.name, d.id]));
    const igt = planned.project.config.igt;
    expect(igt.trainedModels).toEqual({
      fields: { [idOf.Translation]: true, [idOf.Gloss]: true },
    });
    expect(igt.trainedModelsSplit).toEqual({ [docOf.d1]: 'held-out', [docOf.d2]: 'train' });
    expect(igt).not.toHaveProperty('trainedModelsStatus');
  });

  it('drops the override of a document the archive leaves out', () => {
    const file = exported(source(SETTINGS), ['d2', 'd3']);
    expect(file.documents.map((d) => d.trainModelSide)).toEqual(['train', undefined]);
    const planned = plan(file);
    const d2 = planned.documents.find((d) => d.name === 'd2').id;
    expect(planned.project.config.igt.trainedModelsSplit).toEqual({ [d2]: 'train' });
  });

  it('writes no status an archive edited by hand holds', () => {
    const file = exported(source(SETTINGS));
    file.otherConfig = { igt: { trainedModelsStatus: STATUS, trainedModels: { fields: {} } } };
    file.schema.trainedModelsStatus = STATUS;
    const igt = plan(file).project.config.igt;
    expect(igt).not.toHaveProperty('trainedModelsStatus');
    expect(Object.keys(igt.trainedModels.fields)).toHaveLength(2);
  });

  it('round-trips: the imported project exports the same marks', () => {
    const first = exported(source(SETTINGS));
    const planned = plan(first);
    const project = { ...planned.project, id: 'p2' };
    const again = buildProjectFile({
      project,
      documents: planned.documents.map((d) => docRow(d.id)),
      vocabularies: [],
      exportedAt: 'x',
    });
    expect(again.schema.fields).toEqual(first.schema.fields);
    expect(again.documents.map((d) => d.trainModelSide)).toEqual(
      first.documents.map((d) => d.trainModelSide),
    );
  });

  it('carries the speech-to-text switch by the time-alignment role, to the new layer id', () => {
    const on = {
      ...SETTINGS,
      trainedModels: { fields: { ...SETTINGS.trainedModels.fields, align: true } },
    };
    const file = exported(source(on));
    expect(file.schema.trainSpeechModel).toBe(true);
    expect(JSON.stringify(file)).not.toContain('"align":');
    const planned = plan(file);
    const alignment = planned.project.textLayers[0].tokenLayers.find(
      (tl) => tl.config?.plaid?.role === 'time-alignment',
    );
    expect(alignment.id).not.toBe('align');
    expect(planned.project.config.igt.trainedModels.fields[alignment.id]).toBe(true);
    expect(Object.keys(planned.project.config.igt.trainedModels.fields)).toHaveLength(3);
    const again = buildProjectFile({
      project: { ...planned.project, id: 'p2' },
      documents: planned.documents.map((d) => docRow(d.id)),
      vocabularies: [],
      exportedAt: 'x',
    });
    expect(again.schema.trainSpeechModel).toBe(true);
  });

  it('writes no speech-to-text switch while it is off', () => {
    const file = exported(source(SETTINGS));
    expect(file.schema).not.toHaveProperty('trainSpeechModel');
  });
});

// A field's language is kept as typed: an ISO 639-3 code, the usual case,
// is never rewritten to its two-letter twin on the way through an archive.
describe("a field's language in the native archive", () => {
  it('carries a three-letter code, and the translation language, as typed', () => {
    const project = source();
    const [sent, word] = project.textLayers[0].tokenLayers;
    sent.spanLayers[0].config.igt = { scope: 'Sentence', lang: 'eng', language: 'eng' };
    word.spanLayers[0].config.igt = { scope: 'Word', lang: 'lezg1247' };
    const file = exported(project);
    const planned = plan(file);
    const igtOf = Object.fromEntries(
      spanLayersOf(planned.project).map((sl) => [sl.name, sl.config.igt]),
    );
    expect([igtOf.Translation.lang, igtOf.Translation.language]).toEqual(['eng', 'eng']);
    expect(igtOf.Gloss.lang).toBe('lezg1247');
  });
});
