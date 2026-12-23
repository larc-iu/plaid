import { describe, it, expect, vi } from 'vitest';
import { createDocumentShell, uploadRecording, writeDocumentLayers } from './project.js';
import { resolveIgtTargets, setupDataFor } from './projectSetup.js';
import { defaultIgnoredTokensSetup } from '../domain/igtConfig.js';

const role = (r) => ({ plaid: { role: r } });
const scoped = (name, scope) => ({ id: `sl-${name}`, name, config: { igt: { scope } } });

const PROJECT = {
  id: 'p1',
  textLayers: [
    {
      id: 'tl',
      config: role('baseline'),
      tokenLayers: [
        { id: 'wl', config: role('word'), spanLayers: [scoped('POS', 'Word')] },
        { id: 'sl', config: role('sentence'), spanLayers: [scoped('Translation', 'Sentence')] },
        { id: 'ml', config: role('morpheme'), spanLayers: [scoped('Gloss', 'Morpheme')] },
        { id: 'al', config: role('time-alignment'), spanLayers: [] },
      ],
    },
  ],
};

const stubClient = () => {
  const calls = [];
  let n = 0;
  const next = (p) => `${p}${++n}`;
  return {
    calls,
    documents: {
      create: (...args) => {
        calls.push(['documents.create', ...args]);
        return { id: 'doc1' };
      },
    },
    texts: {
      create: (...args) => {
        calls.push(['texts.create', ...args]);
        return { id: 'text1' };
      },
    },
    tokens: {
      bulkCreate: (specs) => {
        calls.push(['tokens.bulkCreate', specs]);
        return { ids: specs.map(() => next('t')) };
      },
    },
  };
};

describe('setupDataFor', () => {
  it('builds the wizard input, Baseline first and the default ignore rule', () => {
    const setup = setupDataFor({
      projectName: 'My Corpus',
      orthographies: ['IPA'],
      fields: [{ name: 'Gloss', scope: 'Morpheme', lang: 'en' }],
      vocabularies: [{ id: 'new-lexicon', name: 'Lexicon' }],
      documentMetadata: ['Source'],
    });
    expect(setup.basicInfo).toEqual({ projectName: 'My Corpus' });
    expect(setup.orthographies.orthographies).toEqual([
      { name: 'Baseline', isBaseline: true },
      { name: 'IPA' },
    ]);
    expect(setup.fields.fields).toEqual([
      { name: 'Gloss', scope: 'Morpheme', lang: 'en', lexiconField: 'gloss', isCustom: true },
    ]);
    expect(setup.fields.ignoredTokens).toEqual(defaultIgnoredTokensSetup());
    expect(setup.vocabulary.vocabularies).toEqual([
      { id: 'new-lexicon', name: 'Lexicon', enabled: true, isCustom: true },
    ]);
    expect(setup.documentMetadata.enabledFields).toEqual([
      { name: 'Source', enabled: true, isCustom: true },
    ]);
  });

  it('writes no ignore rule at all when the caller passes null', () => {
    const setup = setupDataFor({ projectName: 'x', ignoredTokens: null });
    expect(setup.fields.ignoredTokens).toBeUndefined();
  });

  it('keeps a vocabulary the caller says is not new', () => {
    const setup = setupDataFor({
      projectName: 'x',
      vocabularies: [{ id: 'v1', name: 'Shared', isCustom: false }],
    });
    expect(setup.vocabulary.vocabularies).toEqual([
      { id: 'v1', name: 'Shared', enabled: true, isCustom: false },
    ]);
  });
});

describe('resolveIgtTargets', () => {
  it('finds the substrate and maps every field layer by scope and name', () => {
    const targets = resolveIgtTargets(PROJECT, [{ name: 'Gloss', scope: 'Morpheme' }]);
    expect(targets).toMatchObject({
      textLayerId: 'tl',
      sentenceLayerId: 'sl',
      wordLayerId: 'wl',
      morphemeLayerId: 'ml',
      alignmentLayerId: 'al',
    });
    expect(targets.spanLayerByScopeName.get('Word:POS')).toBe('sl-POS');
  });

  it('carries no alignment layer rather than refusing when there is none', () => {
    const noAlign = {
      textLayers: [
        {
          ...PROJECT.textLayers[0],
          tokenLayers: PROJECT.textLayers[0].tokenLayers.filter((t) => t.id !== 'al'),
        },
      ],
    };
    expect(resolveIgtTargets(noAlign, []).alignmentLayerId).toBeNull();
  });

  // One sentence for all four importers: they said "Project setup incomplete"
  // three times and "Run project setup first" once.
  it('says the same thing about every missing piece', () => {
    expect(() => resolveIgtTargets({ textLayers: [] }, [])).toThrow(
      /No baseline text layer\. Project setup incomplete/,
    );
    const noSubstrate = {
      textLayers: [{ id: 'tl', config: role('baseline'), tokenLayers: [] }],
    };
    expect(() => resolveIgtTargets(noSubstrate, [])).toThrow(
      /Substrate token layers missing\. Project setup incomplete/,
    );
    expect(() => resolveIgtTargets(PROJECT, [{ name: 'Nope', scope: 'Word' }])).toThrow(
      /Annotation field "Nope" \(Word\) missing\. Project setup incomplete/,
    );
  });
});

describe('createDocumentShell', () => {
  const targets = resolveIgtTargets(PROJECT, []);

  it('writes the document, its text and the sentence partition in one bulk call', async () => {
    const client = stubClient();
    const shell = await createDocumentShell({
      client,
      projectId: 'p1',
      targets,
      name: 'Story',
      metadata: { source: 'a.eaf' },
      body: 'los perros',
      sentences: [{ begin: 0, end: 10 }],
    });
    expect(client.calls.map(([m]) => m)).toEqual([
      'documents.create',
      'texts.create',
      'tokens.bulkCreate',
    ]);
    expect(client.calls[0].slice(1, 4)).toEqual(['p1', 'Story', { source: 'a.eaf' }]);
    // A name another document of the project holds becomes the first free one.
    expect(client.calls[0][5]).toEqual(expect.objectContaining({ freeName: true }));
    expect(client.calls[1].slice(1, 5)).toEqual(['tl', 'doc1', 'los perros', undefined]);
    expect(client.calls[2][1]).toEqual([
      { id: expect.any(String), tokenLayerId: 'sl', text: 'text1', begin: 0, end: 10 },
    ]);
    expect(shell).toEqual({ documentId: 'doc1', textId: 'text1', sentenceIds: ['t1'] });
  });

  // An import stamps a document with the id it is made under (stamps.js),
  // so the id is minted before the create and the metadata is given it.
  it('creates the document under a minted id its metadata can name', async () => {
    const client = stubClient();
    await createDocumentShell({
      client,
      projectId: 'p1',
      targets,
      name: 'Story',
      metadata: (id) => ({ importSource: `${id}:a.eaf` }),
      body: '',
      sentences: [],
    });
    const [, , , metadata, , { id }] = client.calls[0];
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(metadata).toEqual({ importSource: `${id}:a.eaf` });
  });

  it('gives an empty document no text and no sentences', async () => {
    const client = stubClient();
    const shell = await createDocumentShell({
      client,
      projectId: 'p1',
      targets,
      name: 'Empty',
      metadata: {},
      body: '',
      sentences: [],
    });
    expect(client.calls.map(([m]) => m)).toEqual(['documents.create']);
    expect(shell).toEqual({ documentId: 'doc1', textId: null, sentenceIds: [] });
  });

  it('carries a sentence metadata map only when it holds something', async () => {
    const client = stubClient();
    await createDocumentShell({
      client,
      projectId: 'p1',
      targets,
      name: 'Story',
      metadata: {},
      body: 'ab',
      sentences: [
        { begin: 0, end: 1, metadata: {} },
        { begin: 1, end: 2, metadata: { speaker: 'Ana' } },
      ],
    });
    expect(client.calls[2][1]).toEqual([
      { id: expect.any(String), tokenLayerId: 'sl', text: 'text1', begin: 0, end: 1 },
      {
        id: expect.any(String),
        tokenLayerId: 'sl',
        text: 'text1',
        begin: 1,
        end: 2,
        metadata: { speaker: 'Ana' },
      },
    ]);
  });

  it('tells the caller the new id before anything is written under it', async () => {
    const client = stubClient();
    const seen = [];
    await createDocumentShell({
      client,
      projectId: 'p1',
      targets,
      name: 'Story',
      metadata: {},
      body: 'ab',
      sentences: [{ begin: 0, end: 2 }],
      onDocument: (id) => seen.push(['onDocument', id, client.calls.length]),
      textMetadata: () => {
        seen.push(['textMetadata', client.calls.length]);
        return { note: 'x' };
      },
    });
    expect(seen).toEqual([
      ['onDocument', 'doc1', 1],
      ['textMetadata', 1],
    ]);
    expect(client.calls[1][4]).toEqual({ note: 'x' });
  });

  it('routes the partition through the engine own writer when it has one', async () => {
    const client = stubClient();
    const shell = await createDocumentShell({
      client,
      projectId: 'p1',
      targets,
      name: 'Story',
      metadata: {},
      body: 'ab',
      sentences: [{ begin: 0, end: 2 }],
      createTokens: async (specs) => specs.map((_, i) => `own${i}`),
    });
    expect(client.calls.map(([m]) => m)).toEqual(['documents.create', 'texts.create']);
    expect(shell.sentenceIds).toEqual(['own0']);
  });
});

// Every row an import makes is made under an id minted here, so a request
// whose answer was lost past the client's resends left rows that can be
// named (R2-RULES-5).
describe('the shared import writers mint every id they create', () => {
  const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const targets = resolveIgtTargets(PROJECT, [
    { name: 'Translation', scope: 'Sentence' },
    { name: 'POS', scope: 'Word' },
    { name: 'Gloss', scope: 'Morpheme' },
  ]);

  it('names an id on the text and on every token and span', async () => {
    const client = stubClient();
    client.spans = {
      bulkCreate: (specs) => {
        client.calls.push(['spans.bulkCreate', specs]);
        return { ids: specs.map((s) => s.id) };
      },
    };
    const shell = await createDocumentShell({
      client,
      projectId: 'p1',
      targets,
      name: 'Story',
      metadata: {},
      body: 'ab',
      sentences: [{ begin: 0, end: 2 }],
    });
    await writeDocumentLayers({
      client,
      targets,
      textId: shell.textId,
      sentenceIds: shell.sentenceIds,
      sentenceSpans: [[{ layerId: 'sl-Translation', value: 'x' }]],
      words: [
        {
          begin: 0,
          end: 2,
          spans: [{ layerId: 'sl-POS', value: 'N' }],
          morphemes: [{ spans: [{ layerId: 'sl-Gloss', value: 'g' }] }],
        },
      ],
    });
    const text = client.calls.find(([m]) => m === 'texts.create');
    expect(text[6]?.id).toMatch(UUIDV7);
    const rows = client.calls.filter(([m]) => m.endsWith('.bulkCreate')).flatMap(([, s]) => s);
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row.id).toMatch(UUIDV7);
  });
});

describe('uploadRecording', () => {
  it('names both its writes for the audit log, the recording and its speakers', async () => {
    const documents = { uploadMedia: vi.fn(async () => {}), patchMetadata: vi.fn(async () => {}) };
    await uploadRecording({ documents }, 'd1', 'Story', { file: {}, speakers: ['Ana', 'Ben'] });
    expect(documents.uploadMedia.mock.calls[0][2]).toBe('Import media for Story');
    expect(documents.patchMetadata.mock.calls[0]).toEqual([
      'd1',
      [{ op: 'set', path: ['channelSpeakers'], value: ['Ana', 'Ben'] }],
      'Import speakers per channel for Story',
    ]);
  });
});
