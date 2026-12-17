import { afterEach, describe, it, expect } from 'vitest';
import { __test as i18nTest } from '@ui/lib/i18n.js';
import {
  deriveSetupData,
  doneForRetry,
  planElanAddition,
  planElanProject,
  planEmptyElanProject,
} from './plan.js';
import { defaultIgnoredTokensSetup, storedIgnoredTokens } from '../../domain/igtConfig.js';
import { DEFAULT_LINK_LABELS, linkLayerIds } from '../../domain/sentenceLinks.js';
import { tm } from '@ui/lib/i18n.js';

const role = (r) => ({ plaid: { role: r } });
const scoped = (name, scope, extra = {}) => ({
  id: `sl-${name}`,
  name,
  config: { igt: { scope, ...extra } },
});

// A project read as `projects.get` answers, set up by IGT.
const PROJECT = {
  id: 'p1',
  config: {},
  textLayers: [
    {
      id: 'tl',
      config: role('baseline'),
      tokenLayers: [
        { id: 'sl', config: role('sentence'), spanLayers: [scoped('Translation', 'Sentence')] },
        {
          id: 'wl',
          config: { ...role('word'), igt: { orthographies: [{ name: 'Old' }] } },
          spanLayers: [scoped('POS', 'Word')],
        },
        { id: 'ml', config: role('morpheme'), spanLayers: [scoped('Gloss', 'Morpheme')] },
        { id: 'al', config: role('time-alignment'), spanLayers: [] },
      ],
    },
  ],
};

const doc = (id, name, extra = {}) => ({
  id,
  name,
  metadata: { Source: 'notes' },
  body: 'los perros',
  sentences: [{ begin: 0, end: 10, fields: { Translation: 'the dogs' } }],
  alignments: [{ begin: 0, end: 10, timeBegin: 0.5, timeEnd: 2.25, speaker: 'Ana' }],
  words: [
    { begin: 0, end: 3, fields: { POS: 'DET' }, morphemes: [] },
    {
      begin: 4,
      end: 10,
      fields: { POS: 'NOUN', 'orthog:IPA': 'ˈpe.ros' },
      morphemes: [
        { form: 'perro', morphType: null, fields: { Gloss: 'dog' } },
        { form: 's', morphType: 'enclitic', fields: { Gloss: 'PL' } },
      ],
    },
  ],
  warnings: [],
  ...extra,
});

const BUILD = {
  schema: {
    fields: [
      { name: 'Translation', scope: 'Sentence', lang: 'en' },
      { name: 'POS', scope: 'Word' },
      { name: 'Gloss', scope: 'Morpheme' },
    ],
    orthographies: ['IPA'],
    documentMetadata: [{ name: 'Source' }],
    baselineLang: 'es',
  },
  warnings: ['a batch warning'],
  documents: [doc('a.eaf', 'Story')],
};

// Ids in the order they are minted, so a test can say which came first.
const counter = () => {
  let n = 0;
  return () => `id${String((n += 1)).padStart(3, '0')}`;
};

const layersOf = (document) => document.textLayers[0].tokenLayers;
const layer = (document, id) => layersOf(document).find((l) => l.id === id);

describe('deriveSetupData', () => {
  it('turns the build schema into setup-wizard input', () => {
    const data = deriveSetupData(BUILD, 'Corpus');
    expect(data.basicInfo.projectName).toBe('Corpus');
    expect(data.orthographies.orthographies.map((o) => o.name)).toEqual(['Baseline', 'IPA']);
    expect(data.fields.fields.map((f) => [f.name, f.scope])).toEqual([
      ['Translation', 'Sentence'],
      ['POS', 'Word'],
      ['Gloss', 'Morpheme'],
    ]);
    expect(data.fields.ignoredTokens).toEqual(defaultIgnoredTokensSetup());
    expect(data.documentMetadata.enabledFields.map((f) => f.name)).toEqual(['Source']);
  });
});

describe('planElanProject', () => {
  const plan = planElanProject(BUILD, 'Corpus', { mint: counter() });
  const tokenLayers = plan.project.textLayers[0].tokenLayers;

  it('plans the project setup makes, shaped as a project read', () => {
    expect(plan.project.name).toBe('Corpus');
    expect(plan.project.textLayers[0]).toMatchObject({
      name: 'Main Text',
      config: role('baseline'),
    });
    expect(tokenLayers.map((l) => [l.name, l.overlapMode, l.config.plaid.role])).toEqual([
      ['Sentences', 'partitioning', 'sentence'],
      ['Main Tokens', 'non-overlapping', 'word'],
      ['Main Morphemes', 'any', 'morpheme'],
      ['Time Alignment', 'non-overlapping', 'time-alignment'],
    ]);
    const [s, w, m, a] = tokenLayers;
    expect([
      s.parentTokenLayer,
      w.parentTokenLayer,
      m.parentTokenLayer,
      a.parentTokenLayer,
    ]).toEqual([null, s.id, w.id, null]);
    expect(w.constraints).toEqual({ igt: [{ type: 'single-link' }] });
    expect(m.constraints).toEqual({ igt: [{ type: 'coextensive' }, { type: 'single-link' }] });
    expect(w.config.igt.orthographies).toEqual([{ name: 'IPA' }]);
    expect(w.config.plaid.ignoredTokens).toEqual(storedIgnoredTokens(defaultIgnoredTokensSetup()));
    expect(w.config.plaid.splitOnSpace).toBe(true);
    // The field, then the layers that hold links between sentences, under
    // the ids derived from the sentence layer's.
    expect(s.spanLayers.map((l) => l.name)).toEqual(['Translation', 'Sentence link ends']);
    expect(s.spanLayers[0].config.igt).toMatchObject({ scope: 'Sentence', lang: 'en' });
    expect(s.spanLayers[0].constraints).toEqual({ igt: [{ type: 'single-span' }] });
    const { endsId, linksId } = linkLayerIds(s.id);
    expect(s.spanLayers[1]).toMatchObject({
      id: endsId,
      config: { igt: { sentenceLinks: 'ends' } },
      constraints: { igt: [{ type: 'single-span' }] },
      relationLayers: [{ id: linksId, config: { igt: { sentenceLinks: 'links' } } }],
    });
    expect(plan.project.config.igt).toMatchObject({
      initialized: true,
      documentMetadata: [{ name: 'Source' }],
    });
  });

  it("records the project's languages from what the tier names declare", () => {
    expect(plan.project.config.igt.languages.object).toMatchObject({ tag: 'es' });
    expect(plan.project.config.igt.languages.meta).toMatchObject({ tag: 'en' });
    const none = planElanProject(
      { ...BUILD, schema: { ...BUILD.schema, baselineLang: null, fields: [] } },
      'C',
    );
    expect(none.project.config.igt.languages).toBeUndefined();
  });

  it('plans each document: text, sentences, alignment, words, morphemes, spans', () => {
    const [d] = plan.documents;
    const [s, w, m, a] = tokenLayers;
    expect(d).toMatchObject({ name: 'Story', freeName: true });
    expect(d.metadata).toEqual({ Source: 'notes', importSource: `${d.id}:a.eaf` });
    expect(d.textLayers[0].text.body).toBe('los perros');
    expect(layersOf(d).map((l) => l.id)).toEqual([s.id, w.id, m.id, a.id]);
    expect(layer(d, a.id).tokens[0].metadata).toEqual({
      timeBegin: 0.5,
      timeEnd: 2.25,
      speaker: 'Ana',
    });
    expect(layer(d, w.id).tokens.map((t) => [t.begin, t.end, t.metadata])).toEqual([
      [0, 3, undefined],
      [4, 10, { 'orthog:IPA': 'ˈpe.ros' }],
    ]);
    // A word the source never segmented has no morpheme rows.
    expect(layer(d, m.id).tokens.map((t) => [t.begin, t.end, t.precedence, t.metadata])).toEqual([
      [4, 10, 1, { form: 'perro' }],
      [4, 10, 2, { form: 's', morphType: 'enclitic' }],
    ]);
    const pos = layer(d, w.id).spanLayers[0];
    expect(pos.spans.map((x) => [x.tokens[0], x.value])).toEqual([
      [layer(d, w.id).tokens[0].id, 'DET'],
      [layer(d, w.id).tokens[1].id, 'NOUN'],
    ]);
    expect(layer(d, s.id).spanLayers[0].spans[0].value).toBe('the dogs');
  });

  it('mints ids within each layer in document order', () => {
    const [d] = plan.documents;
    for (const l of layersOf(d)) {
      const ids = l.tokens.map((t) => t.id);
      expect(ids).toEqual([...ids].sort());
    }
  });

  it('carries the warnings, the recordings and the tally', () => {
    expect(plan.warnings.map((x) => x.text)).toEqual(['a batch warning']);
    expect(plan.results).toMatchObject({ imported: 1, skipped: 0 });
    const withWav = planElanProject(
      { ...BUILD, documents: [doc('a.eaf', 'Story', { mediaFile: { name: 'a.wav' } })] },
      'C',
    );
    expect(withWav.media).toEqual([
      expect.objectContaining({ documentId: withWav.documents[0].id, name: 'Story' }),
    ]);
  });

  it('gives a document with an empty body no text', () => {
    const p = planElanProject({ ...BUILD, documents: [doc('e.eaf', 'Empty', { body: '' })] }, 'C');
    expect(p.documents[0].textLayers).toEqual([]);
  });
});

describe('planElanProject, the labels of links between sentences', () => {
  afterEach(() => i18nTest.switchLanguage('en'));
  const labelsOf = (plan) =>
    plan.project.textLayers[0].tokenLayers[0].spanLayers[1].relationLayers[0].config.igt.labels;

  it("gives the same plan whatever the app's language", async () => {
    const english = planElanProject(BUILD, 'Corpus', { mint: counter() });
    await i18nTest.switchLanguage('fr');
    const french = planElanProject(BUILD, 'Corpus', { mint: counter() });
    expect(french).toEqual(english);
    expect(labelsOf(french)).toEqual([...DEFAULT_LINK_LABELS]);
  });

  it('takes the labels the screen gives', () => {
    const plan = planElanProject(BUILD, 'Corpus', {
      mint: counter(),
      sentenceLinks: { labels: ['variante de'] },
    });
    expect(labelsOf(plan)).toEqual(['variante de']);
  });
});

describe('planElanAddition', () => {
  const prior = (docs) => ({ find: (source) => docs[source] ?? null });

  it('adds the missing fields under their parents and the missing orthography, compared and set', () => {
    const build = {
      ...BUILD,
      schema: {
        ...BUILD.schema,
        fields: [...BUILD.schema.fields, { name: 'Note', scope: 'Word' }],
      },
    };
    const plan = planElanAddition(
      build,
      { project: PROJECT, prior: prior({}) },
      { mint: counter() },
    );
    expect(plan.project.id).toBe('p1');
    expect(plan.project.name).toBeUndefined();
    const [wl] = plan.project.textLayers[0].tokenLayers;
    expect(wl.id).toBe('wl');
    expect(wl.spanLayers.map((l) => l.name)).toEqual(['Note']);
    expect(wl.setConfig).toEqual([
      {
        namespace: 'igt',
        key: 'orthographies',
        value: [{ name: 'Old' }, { name: 'IPA' }],
        expected: [{ name: 'Old' }],
      },
    ]);
    expect(plan.project.setConfig.find((c) => c.key === 'languages')).toMatchObject({
      expected: null,
    });
    // The documents write to the new field too.
    const words = layer(plan.documents[0], 'wl');
    expect(words.spanLayers.map((l) => l.id)).toEqual(['sl-POS']);
  });

  it('keeps a document an earlier import made, and gives it the recording when it has none', () => {
    const build = {
      ...BUILD,
      documents: [doc('a.eaf', 'Story', { mediaFile: { name: 'a.wav' } })],
    };
    const kept = planElanAddition(build, {
      project: PROJECT,
      prior: prior({ 'a.eaf': { id: 'd-old', name: 'Story' } }),
    });
    expect(kept.documents).toEqual([]);
    expect(kept.results).toMatchObject({ skipped: 1, imported: 0 });
    expect(kept.media).toEqual([expect.objectContaining({ documentId: 'd-old', existing: true })]);
    const has = planElanAddition(build, {
      project: PROJECT,
      prior: prior({ 'a.eaf': { id: 'd-old', mediaUrl: '/m' } }),
    });
    expect(has.media).toEqual([]);
    expect(has.results.recordingsUnused).toBe(1);
  });

  it('replaces it when asked, in the same request', () => {
    const plan = planElanAddition(
      BUILD,
      { project: PROJECT, prior: prior({ 'a.eaf': { id: 'd-old' } }) },
      { priorMode: 'replace' },
    );
    expect(plan.deletedDocuments).toEqual(['d-old']);
    expect(plan.results).toMatchObject({ redone: 1, imported: 1 });
  });

  it('adds a copy beside it with no mark, a header property named like one dropped', () => {
    const build = {
      ...BUILD,
      documents: [doc('a.eaf', 'Story', { metadata: { Source: 'n', importSource: 'x:a.eaf' } })],
    };
    const plan = planElanAddition(
      build,
      { project: PROJECT, prior: prior({ 'a.eaf': { id: 'd-old' } }) },
      { priorMode: 'copy' },
    );
    expect(plan.documents[0]).toMatchObject({
      name: 'Story',
      freeName: true,
      metadata: { Source: 'n' },
    });
    expect(plan.results).toMatchObject({ copied: 1, imported: 0 });
    expect(plan.deletedDocuments).toEqual([]);
  });

  it('leaves out the files a failed run finished', () => {
    const plan = planElanAddition(
      BUILD,
      { project: PROJECT, prior: prior({}) },
      { done: ['a.eaf'], priorMode: 'copy' },
    );
    expect(plan.documents).toEqual([]);
    expect(plan.results.done).toBe(1);
  });

  it('says so when the project has no alignment layer', () => {
    const noAlign = {
      ...PROJECT,
      textLayers: [
        {
          ...PROJECT.textLayers[0],
          tokenLayers: PROJECT.textLayers[0].tokenLayers.filter((l) => l.id !== 'al'),
        },
      ],
    };
    const plan = planElanAddition(BUILD, { project: noAlign, prior: prior({}) });
    expect(plan.warnings.map((w) => tm(w.text))).toContain(
      '"Story": 1 aligned segments were skipped. This project is not set up for time alignment.',
    );
    expect(layersOf(plan.documents[0]).map((l) => l.id)).toEqual(['sl', 'wl', 'ml']);
  });

  it('records no languages over a project that names one', () => {
    const named = {
      ...PROJECT,
      config: { igt: { languages: { object: { tag: 'xx', name: 'X' }, meta: {} } } },
    };
    const { setConfig } = planElanAddition(BUILD, { project: named, prior: prior({}) }).project;
    expect(setConfig.map((c) => c.key)).toEqual(['documentMetadata']);
  });

  it('lists the metadata the documents carry after what the project lists, compared and set', () => {
    const listed = { ...PROJECT, config: { igt: { documentMetadata: [{ name: 'Date' }] } } };
    const build = {
      ...BUILD,
      schema: { ...BUILD.schema, documentMetadata: [{ name: 'Date' }, { name: 'Source' }] },
    };
    const plan = planElanAddition(build, { project: listed, prior: prior({}) });
    expect(plan.project.setConfig.find((c) => c.key === 'documentMetadata')).toEqual({
      namespace: 'igt',
      key: 'documentMetadata',
      value: [{ name: 'Date' }, { name: 'Source' }],
      expected: [{ name: 'Date' }],
    });
    const all = {
      ...listed,
      config: { igt: { documentMetadata: [{ name: 'Source' }, { name: 'Date' }] } },
    };
    expect(
      planElanAddition(build, { project: all, prior: prior({}) }).project.setConfig.map(
        (c) => c.key,
      ),
    ).not.toContain('documentMetadata');
  });
});

describe('service defaults on a new ELAN project', () => {
  const prior = () => ({ find: () => null });
  it('are proposed from the fields the first addition makes, over none', () => {
    const empty = planEmptyElanProject('Corpus', { mint: counter() }).project;
    expect(empty.config.igt.serviceDefaults).toBeUndefined();
    const plan = planElanAddition(
      BUILD,
      { project: empty, prior: prior({}) },
      { proposeServiceDefaults: true },
    );
    const set = plan.project.setConfig.find((c) => c.key === 'serviceDefaults');
    expect(set).toMatchObject({ namespace: 'igt', expected: null });
    const translation = plan.project.textLayers
      .flatMap((tl) => tl.tokenLayers)
      .flatMap((kl) => kl.spanLayers ?? [])
      .find((l) => l.name === 'Translation');
    expect(set.value.translate.fieldParams.translation_field).toBe(translation.id);
  });

  it('are left alone on a project that has some', () => {
    const empty = planEmptyElanProject('Corpus', { mint: counter() }).project;
    const set = { ...empty, config: { igt: { ...empty.config.igt, serviceDefaults: {} } } };
    const plan = planElanAddition(
      BUILD,
      { project: set, prior: prior({}) },
      { proposeServiceDefaults: true },
    );
    expect(plan.project.setConfig.map((c) => c.key)).not.toContain('serviceDefaults');
  });

  it('are never written when documents are added to a project', () => {
    const empty = planEmptyElanProject('Corpus', { mint: counter() }).project;
    const plan = planElanAddition(BUILD, { project: empty, prior: prior({}) });
    expect(plan.project.setConfig.map((c) => c.key)).not.toContain('serviceDefaults');
  });
});

describe('planEmptyElanProject', () => {
  it('plans the project setup makes, with no fields, metadata or documents', () => {
    const plan = planEmptyElanProject('Corpus', { mint: counter() });
    expect(plan.project.name).toBe('Corpus');
    expect(plan.documents).toEqual([]);
    expect(plan.project.config.igt).toMatchObject({ initialized: true, documentMetadata: [] });
    const [s, w, m] = plan.project.textLayers[0].tokenLayers;
    expect(s.spanLayers.map((l) => l.name)).toEqual(['Sentence link ends']);
    expect([w.spanLayers, m.spanLayers]).toEqual([[], []]);
    expect(w.config.plaid.ignoredTokens).toEqual(storedIgnoredTokens(defaultIgnoredTokensSetup()));
  });
});

describe('doneForRetry', () => {
  const mapping = {
    roles: { a: 'utterance' },
    fieldNames: {},
    files: ['a.eaf'],
    priorMode: 'copy',
  };
  it('keeps the finished files only while the mapping and the choice stay', () => {
    const finished = { mapping, sources: ['a.eaf'] };
    expect(doneForRetry(finished, mapping)).toEqual(['a.eaf']);
    expect(doneForRetry(finished, { ...mapping, priorMode: 'replace' })).toEqual([]);
    expect(doneForRetry(null, mapping)).toEqual([]);
  });
});
