import { describe, it, expect } from 'vitest';
import { PLAID_NAMESPACE, ROLE_KEY, ROLES } from '@larc-iu/plaid-client';
import { executeProjectSetup } from './executeSetup.js';
import { IGT_NAMESPACE } from '../../../domain/igtConfig.js';
import { DEFAULT_LINK_LABELS, LINK_ENDS_LAYER_NAME } from '../../../domain/sentenceLinks.js';

// Setup makes a vocabulary inside the project, in one request: core links it
// to its home as it makes it, so a resume finds it among the project's
// vocabularies and never makes it twice. A text or token layer is made in one
// batch with its role and is looked for once, by its role.

// Every answer here has the shape core gives it, and no more: a create
// answers with the new id alone, a project read names a token layer's id,
// name, config and span layers, and only a read of the token layer itself
// says its overlap mode and parent. A stub that said more let a resume match
// on fields the real project read never carries.
const stub = (project, tokenLayerShapes = {}) => {
  // What is written to the sentence-link layers goes to `links`, apart from
  // the fields' calls the other tests look at.
  const calls = { created: [], config: [], linked: [], shifted: [], links: [] };
  const linkLayerIds = new Set();
  let n = 0;
  const id = (kind) => `${kind}-${++n}`;
  const make =
    (kind) =>
    async (...args) => {
      const name = args[kind === 'project' ? 0 : 1];
      if (kind === 'relation' || (kind === 'span' && name === LINK_ENDS_LAYER_NAME)) {
        linkLayerIds.add(args[3]?.id);
        calls.links.push({ op: 'create', kind, name, under: args[0] });
        return { id: args[3]?.id };
      }
      // `under` is what it was created on: the project for a text layer, the
      // text layer for a token layer, the token layer for a span layer.
      calls.created.push({ kind, name, under: kind === 'project' ? null : args[0] });
      return { id: id(kind) };
    };
  const setConfig = (kind) => async (layerId, ns, key, value) => {
    if (linkLayerIds.has(layerId)) {
      calls.links.push({ op: 'config', kind, ns, key, value });
      return;
    }
    calls.config.push({ kind, id: layerId, ns, key, value });
  };
  const setConstraints = (kind) => async (layerId, ns, constraints, _audit, options) => {
    if (linkLayerIds.has(layerId)) {
      calls.links.push({ op: 'rules', kind, ns, constraints, options });
      return { constraints: { [ns]: constraints } };
    }
    (calls.constraints ??= []).push({ kind, id: layerId, ns, constraints, options });
    return { constraints: { [ns]: constraints } };
  };
  // The stored data a check finds breaking each layer's rules, by layer id
  // (none unless a test says).
  const broken = (calls.broken ??= {});
  const checkConstraints = async (layerId) => ({
    violations: [],
    violationCount: broken[layerId] ?? 0,
  });
  const repairConstraints = async (layerId, constraints) => {
    (calls.repaired ??= []).push({ id: layerId, constraints });
    return { repaired: broken[layerId] ? [layerId] : [] };
  };
  const client = {
    withOperation: (_label, fn) => fn(),
    batched: async (fn) => {
      await fn(client);
      return [];
    },
    projects: {
      get: async () => project,
      create: make('project'),
      setConfig: setConfig('project'),
      update: async (projectId, name) => (calls.renamed ??= []).push([projectId, name]),
      linkVocab: async (projectId, vocabId) => calls.linked.push(vocabId),
    },
    textLayers: { create: make('text'), setConfig: setConfig('text') },
    tokenLayers: {
      create: make('token'),
      setConfig: setConfig('token'),
      setConstraints: setConstraints('token'),
      checkConstraints,
      repairConstraints,
      get: async (layerId) => tokenLayerShapes[layerId],
    },
    spanLayers: {
      create: make('span'),
      setConfig: setConfig('span'),
      setConstraints: setConstraints('span'),
      checkConstraints,
      repairConstraints,
      shift: async (layerId, direction) => calls.shifted.push({ id: layerId, direction }),
    },
    relationLayers: {
      create: make('relation'),
      setConfig: setConfig('relation'),
      setConstraints: setConstraints('relation'),
    },
    vocabLayers: {
      // `create(projectId, name, auditMessage, { id })`: the project first and
      // the minted id in the options. A call in the old order (`create(name,
      // undefined, { id })`) is refused here as core refuses it.
      create: async (projectId, name, _audit, opts) => {
        if (typeof name !== 'string' || !opts?.id) {
          throw new Error(`vocabLayers.create(${projectId}, ${name}): project id, name, { id }`);
        }
        calls.created.push({ kind: 'vocab', name, under: projectId });
        return { id: id('vocab') };
      },
      setConfig: setConfig('vocab'),
      list: async () => calls.vocabList ?? [],
    },
  };
  return { client, calls };
};

const SETUP_DATA = {
  basicInfo: { projectName: 'Lezgi' },
  orthographies: { orthographies: [{ name: 'Baseline', isBaseline: true }] },
  fields: { fields: [] },
  vocabulary: {
    vocabularies: [{ id: 'new-lexicon', name: 'Lezgi Lexicon', enabled: true, isCustom: true }],
  },
  documentMetadata: { enabledFields: [] },
};

const run = (client, resumeProjectId) =>
  executeProjectSetup({
    client,
    isNewProject: true,
    resumeProjectId,
    setupData: SETUP_DATA,
    onProgress: () => {},
  });

const madeOf = (calls, kind) => calls.created.filter((c) => c.kind === kind);

describe('executeProjectSetup makes the sentence-link layers', () => {
  it('makes both under the sentence layer in one batch, with their marks, the default labels and their rules', async () => {
    const { client, calls } = stub({ id: 'p1', config: {}, textLayers: [], vocabs: [] });
    let batches = 0;
    const batched = client.batched;
    client.batched = async (fn) => {
      const before = calls.links.length;
      await batched(fn);
      if (calls.links.length > before) batches += 1;
      return [];
    };
    const result = await run(client, 'p1');
    expect(result.failures).toEqual([]);
    expect(batches).toBe(1);
    const sentenceLayer = calls.created.find((c) => c.kind === 'token' && c.name === 'Sentences');
    expect(sentenceLayer).toBeTruthy();
    const [ends, endsMark, endsRules, links, linksMark, labels, linksRules] = calls.links;
    expect(ends).toMatchObject({ op: 'create', kind: 'span', name: 'Sentence link ends' });
    expect(endsMark).toEqual({
      op: 'config',
      kind: 'span',
      ns: 'igt',
      key: 'sentenceLinks',
      value: 'ends',
    });
    expect(endsRules.constraints).toEqual([{ type: 'single-span' }]);
    expect(links).toMatchObject({ op: 'create', kind: 'relation', name: 'Sentence links' });
    expect(linksMark).toMatchObject({ key: 'sentenceLinks', value: 'links' });
    expect(labels).toMatchObject({ key: 'labels', value: [...DEFAULT_LINK_LABELS] });
    expect(linksRules.constraints).toEqual([
      { type: 'value-set', values: [...DEFAULT_LINK_LABELS] },
    ]);
  });

  it('makes none for an archive of a project that had none', async () => {
    const { client, calls } = stub({ id: 'p1', config: {}, textLayers: [], vocabs: [] });
    const result = await executeProjectSetup({
      client,
      isNewProject: true,
      resumeProjectId: 'p1',
      setupData: { ...SETUP_DATA, sentenceLinks: false },
      onProgress: () => {},
    });
    expect(result.failures).toEqual([]);
    expect(calls.links).toEqual([]);
  });

  it('makes none when a run before it made them', async () => {
    const project = {
      id: 'p1',
      config: {},
      vocabs: [],
      textLayers: [
        {
          id: 'tl',
          name: 'Main Text',
          config: { [PLAID_NAMESPACE]: { [ROLE_KEY]: ROLES.BASELINE } },
          tokenLayers: [
            {
              id: 'tk-sent',
              name: 'Sentences',
              config: { [PLAID_NAMESPACE]: { [ROLE_KEY]: ROLES.SENTENCE } },
              spanLayers: [
                {
                  id: 'sl-ends',
                  name: 'Whatever',
                  config: { igt: { sentenceLinks: 'ends' } },
                  relationLayers: [
                    { id: 'rl', name: 'Anything', config: { igt: { sentenceLinks: 'links' } } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const { client, calls } = stub(project);
    await run(client, 'p1');
    expect(calls.links).toEqual([]);
  });
});

describe('executeProjectSetup finishes what an interrupted run started', () => {
  it('makes its text layer in one batch with its role, and leaves an untagged "Main Text" alone', async () => {
    // A layer without a role is not setup's, whatever it is called.
    const project = {
      id: 'p1',
      config: {},
      textLayers: [{ id: 'tl-other', name: 'Main Text', config: {}, tokenLayers: [] }],
      vocabs: [],
    };
    const { client, calls } = stub(project);
    let batches = 0;
    const batched = client.batched;
    client.batched = async (fn) => {
      batches += 1;
      return batched(fn);
    };
    const result = await run(client, 'p1');
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'text')).toEqual([{ kind: 'text', name: 'Main Text', under: 'p1' }]);
    expect(calls.config.some((c) => c.id === 'tl-other')).toBe(false);
    const tag = calls.config.find((c) => c.kind === 'text' && c.key === ROLE_KEY);
    expect(tag).toMatchObject({ ns: PLAID_NAMESPACE, value: ROLES.BASELINE });
    expect(tag.id).not.toBe('tl-other');
    expect(batches).toBeGreaterThan(0);
  });

  it('builds on the text layer the wizard was answered with, stray "Main Text" or not', async () => {
    // Setting up over a project that already has its text: the wizard asks
    // which text layer to build on. An untagged "Main Text" an earlier
    // attempt left behind must not take that answer's place — everything is
    // built under it, and the documents have no text on it.
    const project = {
      id: 'p1',
      config: {},
      textLayers: [
        { id: 'tl-chosen', name: 'Transcription', config: {}, tokenLayers: [] },
        { id: 'tl-stray', name: 'Main Text', config: {}, tokenLayers: [] },
      ],
      vocabs: [],
    };
    const { client, calls } = stub(project);
    const result = await executeProjectSetup({
      client,
      isNewProject: false,
      resumeProjectId: 'p1',
      setupData: {
        ...SETUP_DATA,
        layerSelection: { textLayerType: 'existing', selectedTextLayerId: 'tl-chosen' },
        vocabulary: { vocabularies: [] },
      },
      onProgress: () => {},
    });
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'text')).toEqual([]);
    expect(calls.config.filter((c) => c.kind === 'text')).toEqual([
      {
        kind: 'text',
        id: 'tl-chosen',
        ns: PLAID_NAMESPACE,
        key: ROLE_KEY,
        value: ROLES.BASELINE,
      },
    ]);
    // And the token layers hang off the chosen layer.
    expect(madeOf(calls, 'token')).toHaveLength(4);
    expect([...new Set(madeOf(calls, 'token').map((c) => c.under))]).toEqual(['tl-chosen']);
  });

  it('leaves another project\u2019s vocabulary of the same name alone', async () => {
    // `GET /vocab-layers` answers with every vocabulary the user can read, in
    // any project, and says nothing about which project owns one. Two runs of
    // the same import name their lexicon the same, so a name match linked a
    // colleague's dictionary into this project and wrote this import's
    // entries into it.
    const project = {
      id: 'p1',
      config: {},
      textLayers: [
        {
          id: 'tl',
          name: 'Main Text',
          config: { [PLAID_NAMESPACE]: { [ROLE_KEY]: ROLES.BASELINE } },
          tokenLayers: [],
        },
      ],
      vocabs: [],
    };
    const { client, calls } = stub(project);
    calls.vocabList = [
      {
        id: 'v-other-project',
        name: 'Lezgi Lexicon',
        config: { [IGT_NAMESPACE]: { fields: [{ name: 'Sense' }], tagsets: {} } },
      },
    ];
    const result = await run(client, 'p1');
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'vocab')).toEqual([{ kind: 'vocab', name: 'Lezgi Lexicon', under: 'p1' }]);
    // Made in the project, which is linked to it by core: nothing is linked.
    expect(calls.linked).toEqual([]);
  });

  it('makes both from scratch when there is nothing to finish, the vocabulary in the project', async () => {
    const { client, calls } = stub(null);
    const result = await run(client, null);
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'text')).toHaveLength(1);
    const [project] = madeOf(calls, 'project');
    expect(project).toBeTruthy();
    expect(madeOf(calls, 'vocab')).toEqual([
      { kind: 'vocab', name: 'Lezgi Lexicon', under: result.projectId },
    ]);
    expect(calls.linked).toEqual([]);
  });

  it('finds the vocabulary an earlier press made among the project\u2019s own, and makes no second', async () => {
    const project = {
      id: 'p1',
      config: {},
      textLayers: [],
      vocabs: [{ id: 'v-made', name: 'Lezgi Lexicon', project: 'p1' }],
    };
    const { client, calls } = stub(project);
    const result = await run(client, 'p1');
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'vocab')).toEqual([]);
    expect(calls.linked).toEqual([]);
    expect(result.resources.vocabularies.map((v) => v.id)).toEqual(['v-made']);
  });

  it('borrows a vocabulary of another project that was ticked, by linking it', async () => {
    const { client, calls } = stub(null);
    const result = await executeProjectSetup({
      client,
      isNewProject: true,
      resumeProjectId: null,
      setupData: {
        ...SETUP_DATA,
        vocabulary: {
          vocabularies: [{ id: 'v-theirs', name: 'Their Lexicon', enabled: true, isCustom: false }],
        },
      },
      onProgress: () => {},
    });
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'vocab')).toEqual([]);
    expect(calls.linked).toEqual(['v-theirs']);
  });
});

// A project an interrupted run left with its text layer tagged. `tokenLayers`
// is what the project read carries for them.
const withText = (tokenLayers, config = {}) => ({
  id: 'p1',
  config,
  textLayers: [
    {
      id: 'tl',
      name: 'Main Text',
      config: { [PLAID_NAMESPACE]: { [ROLE_KEY]: ROLES.BASELINE } },
      tokenLayers,
    },
  ],
  vocabs: [],
});
const tagged = (role) => ({ [PLAID_NAMESPACE]: { [ROLE_KEY]: role } });

describe('a resumed setup, token layers', () => {
  // A token layer is made in one batch with its role, so an untagged one of
  // the same name is not setup's and is left alone.
  it('leaves an untagged layer of that name alone and makes its own', async () => {
    const project = withText([
      { id: 'tk-sent', name: 'Sentences', config: tagged(ROLES.SENTENCE), spanLayers: [] },
      { id: 'tk-other', name: 'Main Tokens', config: {}, spanLayers: [] },
    ]);
    const { client, calls } = stub(project);
    const result = await run(client, 'p1');
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'token').map((c) => c.name)).toContain('Main Tokens');
    expect(calls.config.some((c) => c.id === 'tk-other')).toBe(false);
  });
});

// R8 (Luke 2026-10-24): every app's setup has a space typed inside a word of
// the shared word layer split it, on the layer it makes and on one it finds.
describe('setup and the word layer’s splitOnSpace', () => {
  const splits = (calls) =>
    calls.config
      .filter((c) => c.kind === 'token' && c.ns === PLAID_NAMESPACE && c.key === 'splitOnSpace')
      .map((c) => [c.id, c.value]);

  it('writes it on the word layer it makes, and on no other layer', async () => {
    const { client, calls } = stub(withText([]));
    const result = await run(client, 'p1');
    expect(result.failures).toEqual([]);
    const word = calls.config.find((c) => c.key === ROLE_KEY && c.value === ROLES.WORD);
    expect(splits(calls)).toEqual([[word.id, true]]);
  });

  it('writes it on a word layer another app made without it, once', async () => {
    const project = withText([
      { id: 'tk-sent', name: 'Sentences', config: tagged(ROLES.SENTENCE), spanLayers: [] },
      { id: 'tk-word', name: 'Tokens', config: tagged(ROLES.WORD), spanLayers: [] },
    ]);
    const { client, calls } = stub(project);
    await run(client, 'p1');
    expect(splits(calls)).toEqual([['tk-word', true]]);
  });

  it('leaves a word layer that has it alone', async () => {
    const word = tagged(ROLES.WORD);
    word[PLAID_NAMESPACE].splitOnSpace = true;
    const project = withText([
      { id: 'tk-sent', name: 'Sentences', config: tagged(ROLES.SENTENCE), spanLayers: [] },
      { id: 'tk-word', name: 'Tokens', config: word, spanLayers: [] },
    ]);
    const { client, calls } = stub(project);
    await run(client, 'p1');
    expect(splits(calls)).toEqual([]);
  });
});

describe('a resumed setup, field order', () => {
  // A word field an earlier run made: made in one batch with its scope.
  const word = (id, name) => ({ id, name, config: { [IGT_NAMESPACE]: { scope: 'Word' } } });
  const FIELDS = {
    ...SETUP_DATA,
    vocabulary: { vocabularies: [] },
    fields: {
      fields: [
        { name: 'Gloss', scope: 'Word' },
        { name: 'POS', scope: 'Word' },
        { name: 'Note', scope: 'Word' },
      ],
    },
  };
  const project = (spanLayers) =>
    withText([
      { id: 'tk-sent', name: 'Sentences', config: tagged(ROLES.SENTENCE), spanLayers: [] },
      { id: 'tk-word', name: 'Main Tokens', config: tagged(ROLES.WORD), spanLayers },
      { id: 'tk-morph', name: 'Main Morphemes', config: tagged(ROLES.MORPHEME), spanLayers: [] },
      {
        id: 'tk-align',
        name: 'Time Alignment',
        config: tagged(ROLES.TIME_ALIGNMENT),
        spanLayers: [],
      },
    ]);
  const setUp = (client) =>
    executeProjectSetup({
      client,
      isNewProject: true,
      resumeProjectId: 'p1',
      setupData: FIELDS,
      onProgress: () => {},
    });

  it('moves a field made late up to where an uninterrupted import puts it', async () => {
    const { client, calls } = stub(project([word('sl-pos', 'POS'), word('sl-note', 'Note')]));
    const result = await setUp(client);
    expect(result.failures).toEqual([]);
    const gloss = madeOf(calls, 'span');
    expect(gloss.map((c) => c.name)).toEqual(['Gloss']);
    const glossId = calls.config.find((c) => c.kind === 'span' && c.value === 'Word').id;
    expect(calls.shifted).toEqual([
      { id: glossId, direction: 'up' },
      { id: glossId, direction: 'up' },
    ]);
  });

  it('declares the annotation rules on the layers it set up, each over nothing declared', async () => {
    const { client, calls } = stub(
      project([{ id: 'sl-gloss', name: 'Gloss', config: { [IGT_NAMESPACE]: { scope: 'Word' } } }]),
    );
    const result = await setUp(client);
    expect(result.failures).toEqual([]);
    // POS and Note, made here, hold theirs from the batch that made them.
    const made = madeOf(calls, 'span').map((c) => c.name);
    expect(made).toEqual(['POS', 'Note']);
    expect(calls.constraints.slice(0, 2).map((c) => [c.constraints, c.options])).toEqual([
      [[{ type: 'single-span' }], { expected: null }],
      [[{ type: 'single-span' }], { expected: null }],
    ]);
    // Then the layers it found.
    expect(calls.constraints.slice(2)).toEqual([
      {
        kind: 'token',
        id: 'tk-morph',
        ns: 'igt',
        constraints: [{ type: 'coextensive' }, { type: 'single-link' }],
        options: { expected: null },
      },
      {
        kind: 'token',
        id: 'tk-word',
        ns: 'igt',
        constraints: [{ type: 'single-link' }],
        options: { expected: null },
      },
      {
        kind: 'span',
        id: 'sl-gloss',
        ns: 'igt',
        constraints: [{ type: 'single-span' }],
        options: { expected: null },
      },
    ]);
  });

  // Nothing declares IGT's rules on open any more (2026-10-06), so a setup
  // over layers that already hold annotations repairs what the rules forbid
  // and declares then, itself.
  it('repairs an adopted layer whose annotations a rule forbids, then declares its rules', async () => {
    const { client, calls } = stub(
      project([{ id: 'sl-gloss', name: 'Gloss', config: { [IGT_NAMESPACE]: { scope: 'Word' } } }]),
    );
    calls.broken['sl-gloss'] = 2;
    const result = await setUp(client);
    expect(result.failures).toEqual([]);
    expect(calls.repaired).toEqual([{ id: 'sl-gloss', constraints: [{ type: 'single-span' }] }]);
    expect(calls.constraints.map((c) => c.id)).toContain('sl-gloss');
  });

  it('moves nothing when the fields are already in order', async () => {
    const { client, calls } = stub(
      project([word('sl-gloss', 'Gloss'), word('sl-pos', 'POS'), word('sl-note', 'Note')]),
    );
    await setUp(client);
    expect(calls.shifted).toEqual([]);
  });

  // A1-1: a layer of a field's name that setup did not make (another app's,
  // or one made through the API) is not the field. It was taken as it by its
  // name and stamped igt's.
  it('leaves an unscoped layer of a field\u2019s name alone and makes the field its own', async () => {
    const { client, calls } = stub(
      project([{ id: 'sl-theirs', name: 'Gloss', config: {} }, word('sl-pos', 'POS')]),
    );
    const result = await setUp(client);
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'span').map((c) => c.name)).toEqual(['Gloss', 'Note']);
    expect(calls.config.some((c) => c.id === 'sl-theirs')).toBe(false);
    expect((calls.constraints ?? []).some((c) => c.id === 'sl-theirs')).toBe(false);
  });
});

// Nothing declares IGT's rules on open any more (2026-10-06). A setup whose
// rules step failed after the layers were made left them bare for good.
describe('a setup whose rules step fails', () => {
  const FIELDS = {
    ...SETUP_DATA,
    vocabulary: { vocabularies: [] },
    fields: { fields: [{ name: 'Gloss', scope: 'Word', lang: 'en', lexiconField: 'gloss' }] },
  };

  it('leaves every layer it made holding its rules, from the batch that made it', async () => {
    const { client, calls } = stub(null);
    // Which batch each create and each declaration went in.
    let batchNo = 0;
    let open = null;
    const inBatch = [];
    client.batched = async (fn) => {
      open = ++batchNo;
      try {
        await fn(client);
      } finally {
        open = null;
      }
      return [];
    };
    for (const kind of ['tokenLayers', 'spanLayers']) {
      const create = client[kind].create;
      client[kind].create = async (...args) => {
        const opts = args[kind === 'tokenLayers' ? 5 : 3];
        inBatch.push({ what: 'create', id: opts?.id, batch: open });
        return create(...args);
      };
      const declare = client[kind].setConstraints;
      client[kind].setConstraints = async (...args) => {
        inBatch.push({ what: 'declare', id: args[0], batch: open });
        return declare(...args);
      };
    }
    // The project read the rules step makes is lost.
    client.projects.get = async () => {
      throw Object.assign(new Error('Network error'), { status: 0 });
    };
    const result = await executeProjectSetup({
      client,
      isNewProject: true,
      resumeProjectId: null,
      setupData: FIELDS,
      onProgress: () => {},
    });
    expect(result.failures).toEqual(['The annotation rules could not be set up: Network error']);
    const declared = new Map((calls.constraints || []).map((c) => [c.id, c]));
    const roleOf = (role) =>
      calls.config.find((c) => c.kind === 'token' && c.key === ROLE_KEY && c.value === role)?.id;
    const word = roleOf(ROLES.WORD);
    const morph = roleOf(ROLES.MORPHEME);
    const gloss = calls.config.find((c) => c.kind === 'span' && c.key === 'scope')?.id;
    expect(declared.get(word)?.constraints).toEqual([{ type: 'single-link' }]);
    expect(declared.get(morph)?.constraints).toEqual([
      { type: 'coextensive' },
      { type: 'single-link' },
    ]);
    expect(declared.get(gloss)?.constraints).toEqual([{ type: 'single-span' }]);
    for (const id of [word, morph, gloss]) {
      expect(declared.get(id).options).toEqual({ expected: null });
      const create = inBatch.find((c) => c.what === 'create' && c.id === id);
      const declare = inBatch.find((c) => c.what === 'declare' && c.id === id);
      expect(create?.batch).toBeTruthy();
      expect(declare?.batch).toBe(create.batch);
    }
    // The field's scope, language and Lexicon field went in that batch too.
    expect(calls.config.filter((c) => c.id === gloss).map((c) => [c.key, c.value])).toEqual([
      ['scope', 'Word'],
      ['lang', 'en'],
      ['lexiconField', 'gloss'],
    ]);
  });
});

describe('setup writes the default fields for igt services', () => {
  const FIELDS = {
    ...SETUP_DATA,
    fields: {
      fields: [
        { name: 'Glosa', scope: 'Morpheme', isCustom: true, lexiconField: 'gloss' },
        // No role stated: its name proposes one, as setup makes it.
        { name: 'Translation', scope: 'Sentence', isCustom: true },
      ],
    },
    vocabulary: { vocabularies: [] },
  };
  const defaultsWritten = (calls) =>
    calls.config.filter((c) => c.kind === 'project' && c.key === 'serviceDefaults');

  it('proposes them from the roles of the fields it makes, once', async () => {
    const { client, calls } = stub({ id: 'p1', config: {}, textLayers: [], vocabs: [] });
    const result = await executeProjectSetup({
      client,
      isNewProject: true,
      setupData: FIELDS,
      onProgress: () => {},
    });
    expect(result.failures).toEqual([]);
    // Each field by the id of the span layer setup made for it.
    const idOf = (scope) =>
      calls.config.find((c) => c.kind === 'span' && c.key === 'scope' && c.value === scope).id;
    const [gloss, translation] = [idOf('Morpheme'), idOf('Sentence')];
    expect(gloss).toBeTruthy();
    expect(defaultsWritten(calls).map((c) => c.value)).toEqual([
      {
        analyze: { fieldParams: { gloss_field: gloss, translation_field: translation } },
        translate: { fieldParams: { translation_field: translation, gloss_field: gloss } },
      },
    ]);
  });

  it('leaves stored defaults alone, and writes none when told not to', async () => {
    const stored = {
      id: 'p1',
      config: { igt: { serviceDefaults: {} } },
      textLayers: [],
      vocabs: [],
    };
    let { client, calls } = stub(stored);
    await executeProjectSetup({
      client,
      isNewProject: true,
      resumeProjectId: 'p1',
      setupData: FIELDS,
      onProgress: () => {},
    });
    expect(defaultsWritten(calls)).toEqual([]);
    ({ client, calls } = stub({ id: 'p1', config: {}, textLayers: [], vocabs: [] }));
    await executeProjectSetup({
      client,
      isNewProject: true,
      setupData: { ...FIELDS, serviceFieldDefaults: false },
      onProgress: () => {},
    });
    expect(defaultsWritten(calls)).toEqual([]);
  });
});

describe("setup writes a sentence field's role", () => {
  it('writes the stated role, else the one the name proposes, and none on a word field', async () => {
    const { client, calls } = stub({ id: 'p1', config: {}, textLayers: [], vocabs: [] });
    const result = await executeProjectSetup({
      client,
      isNewProject: true,
      setupData: {
        ...SETUP_DATA,
        fields: {
          fields: [
            { name: 'Translation', scope: 'Sentence', isCustom: true },
            { name: 'Libre', scope: 'Sentence', isCustom: true, sentenceRole: 'translation' },
            { name: 'Note', scope: 'Sentence', isCustom: true, sentenceRole: null },
            { name: 'Remarks', scope: 'Sentence', isCustom: true },
            { name: 'Translation', scope: 'Word', isCustom: true },
          ],
        },
        vocabulary: { vocabularies: [] },
      },
      onProgress: () => {},
    });
    expect(result.failures).toEqual([]);
    const scopeOf = new Map(
      calls.config.filter((c) => c.kind === 'span' && c.key === 'scope').map((c) => [c.id, c]),
    );
    const roles = calls.config
      .filter((c) => c.kind === 'span' && c.key === 'sentenceRole')
      .map((c) => [scopeOf.get(c.id)?.value, c.value]);
    expect(roles).toEqual([
      ['Sentence', 'translation'],
      ['Sentence', 'translation'],
    ]);
  });
});

// The project and each vocabulary setup makes are made under an id setup
// mints and keeps across presses, so an answer lost past the client's resends
// leaves neither an orphan nor, on the next press, a second one.
describe('setup makes the project and its vocabularies under minted ids', () => {
  const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const idTaken = () =>
    Object.assign(new Error('HTTP 409'), { status: 409, responseData: { error: 'id-taken' } });

  it('names a UUIDv7 on both creates, and makes the vocabulary in the project', async () => {
    const { client } = stub(null);
    const sent = [];
    const projectCreate = client.projects.create;
    client.projects.create = async (name, audit, opts) => {
      sent.push(['project', opts?.id]);
      return projectCreate(name, audit, opts);
    };
    const vocabCreate = client.vocabLayers.create;
    const homes = [];
    client.vocabLayers.create = async (projectId, name, audit, opts) => {
      sent.push(['vocab', opts?.id]);
      homes.push(projectId);
      return vocabCreate(projectId, name, audit, opts);
    };
    const result = await run(client, null);
    expect(result.failures).toEqual([]);
    expect(sent.map(([k]) => k)).toEqual(['project', 'vocab']);
    for (const [, id] of sent) expect(id).toMatch(UUIDV7);
    expect(homes).toEqual([result.projectId]);
  });

  it('sends the same ids on the next press, and takes id-taken as made', async () => {
    const mints = {};
    const sent = { project: [], vocab: [] };
    const created = [];
    const first = stub(null);
    first.client.projects.create = async (name, audit, opts) => {
      sent.project.push(opts?.id);
      throw Object.assign(new Error('Failed to fetch'), { status: 0 });
    };
    await expect(
      executeProjectSetup({
        client: first.client,
        isNewProject: true,
        resumeProjectId: null,
        setupData: SETUP_DATA,
        onProgress: () => {},
        mints,
      }),
    ).rejects.toThrow();

    const second = stub(null);
    second.client.projects.create = async (name, audit, opts) => {
      sent.project.push(opts?.id);
      throw idTaken();
    };
    let vocabTries = 0;
    const homes = [];
    second.client.vocabLayers.create = async (projectId, name, audit, opts) => {
      sent.vocab.push(opts?.id);
      homes.push(projectId);
      vocabTries += 1;
      if (vocabTries === 1) throw Object.assign(new Error('Failed to fetch'), { status: 0 });
      throw idTaken();
    };
    const again = () =>
      executeProjectSetup({
        client: second.client,
        isNewProject: true,
        resumeProjectId: created[0] ?? null,
        setupData: SETUP_DATA,
        onProgress: () => {},
        onProjectCreated: (id) => created.push(id),
        mints,
      });
    const failed = await again();
    expect(failed.failures).toHaveLength(1);
    expect(created).toEqual([sent.project[0]]);
    expect(failed.projectId).toBe(sent.project[0]);
    const done = await again();
    expect(done.failures).toEqual([]);
    expect(sent.project).toHaveLength(2);
    expect(sent.project[1]).toBe(sent.project[0]);
    expect(sent.vocab).toHaveLength(2);
    expect(sent.vocab[1]).toBe(sent.vocab[0]);
    expect(homes).toEqual([sent.project[0], sent.project[0]]);
    expect(second.calls.linked).toEqual([]);
  });

  // A create that landed and whose answer was lost, then a new name: the same
  // project under the new name, never a second one.
  it('goes on with the project whose answer was lost when the name changed since', async () => {
    const mints = {};
    const { client } = stub(null);
    const projects = new Map();
    client.projects.create = async (name, audit, { id }) => {
      if (projects.has(id)) throw idTaken();
      projects.set(id, name);
      throw Object.assign(new Error('Failed to fetch'), { status: 0 });
    };
    client.projects.update = async (id, name) => projects.set(id, name);
    const press = (projectName) =>
      executeProjectSetup({
        client,
        isNewProject: true,
        resumeProjectId: null,
        setupData: { ...SETUP_DATA, basicInfo: { projectName } },
        onProgress: () => {},
        mints,
      });
    await expect(press('A')).rejects.toThrow();
    const done = await press('B');
    expect(done.failures).toEqual([]);
    expect([...projects]).toEqual([[done.projectId, 'B']]);
  });

  // H-PROJECT-5
  it('stores the project name without the spaces around it', async () => {
    const { client, calls } = stub(null);
    const result = await executeProjectSetup({
      client,
      isNewProject: true,
      resumeProjectId: null,
      setupData: { ...SETUP_DATA, basicInfo: { projectName: '  Wiz 1 ' } },
      onProgress: () => {},
    });
    expect(madeOf(calls, 'project').map((c) => c.name)).toEqual(['Wiz 1']);
    expect(result.resources.project.name).toBe('Wiz 1');
    expect(calls.renamed).toBeUndefined();
  });

  it('names the project in what it made when an earlier press made it', async () => {
    const { client } = stub(null);
    client.projects.create = async () => {
      throw idTaken();
    };
    const result = await run(client, null);
    expect(result.resources.project.name).toBe(SETUP_DATA.basicInfo.projectName);
  });
});

// A native archive of a project igt never set up (Luke's ruling R37).
describe('executeProjectSetup with substrateOnly', () => {
  it('makes the project, its text layer and the named token layers with their roles, and nothing of igt', async () => {
    const { client, calls } = stub({ id: 'p1', config: {}, textLayers: [], vocabs: [] });
    const result = await executeProjectSetup({
      client,
      isNewProject: true,
      resumeProjectId: null,
      setupData: {
        basicInfo: { projectName: 'Treebank' },
        substrateOnly: { roles: [ROLES.SENTENCE, ROLES.WORD] },
        vocabulary: {
          vocabularies: [{ id: 'new-v', name: 'Lemmas', enabled: true, isCustom: true }],
        },
      },
      onProgress: () => {},
    });
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'token').map((c) => c.name)).toEqual(['Sentences', 'Main Tokens']);
    expect(madeOf(calls, 'span')).toEqual([]);
    expect(madeOf(calls, 'vocab').map((c) => c.name)).toEqual(['Lemmas']);
    expect(calls.config.filter((c) => c.ns === IGT_NAMESPACE)).toEqual([]);
    expect(
      calls.config.filter((c) => c.kind === 'token').map((c) => [c.ns, c.key, c.value]),
    ).toEqual([
      [PLAID_NAMESPACE, ROLE_KEY, ROLES.SENTENCE],
      [PLAID_NAMESPACE, ROLE_KEY, ROLES.WORD],
    ]);
    expect(calls.constraints ?? []).toEqual([]);
  });
});

// A field's record (scope, language, Lexicon field, a sentence field's role)
// is written cell by cell: whole on a layer setup makes, and all but the scope
// on one an earlier run made, which is found by its scope.
describe("setup writes each field's record", () => {
  const FIELDS = [
    { name: 'Gloss', scope: 'Word', lang: 'en', lexiconField: 'gloss' },
    { name: 'Free', scope: 'Sentence', lang: 'fr', sentenceRole: 'translation' },
    { name: 'Morph gloss', scope: 'Morpheme', lexiconField: 'gloss', sentenceRole: 'note' },
  ];
  const tokenLayers = (word, sentence, morpheme) =>
    withText([
      { id: 'tk-sent', name: 'Sentences', config: tagged(ROLES.SENTENCE), spanLayers: sentence },
      { id: 'tk-word', name: 'Main Tokens', config: tagged(ROLES.WORD), spanLayers: word },
      {
        id: 'tk-morph',
        name: 'Main Morphemes',
        config: tagged(ROLES.MORPHEME),
        spanLayers: morpheme,
      },
      {
        id: 'tk-align',
        name: 'Time Alignment',
        config: tagged(ROLES.TIME_ALIGNMENT),
        spanLayers: [],
      },
    ]);
  const setUp = (client) =>
    executeProjectSetup({
      client,
      isNewProject: true,
      resumeProjectId: 'p1',
      setupData: { ...SETUP_DATA, vocabulary: { vocabularies: [] }, fields: { fields: FIELDS } },
      onProgress: () => {},
    });
  const spanCells = (calls) =>
    calls.config.filter((c) => c.kind === 'span').map((c) => [c.ns, c.key, c.value]);

  it('writes the whole record on each layer it makes, under the scope’s token layer', async () => {
    const { client, calls } = stub(tokenLayers([], [], []));
    const result = await setUp(client);
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'span').map((c) => [c.name, c.under])).toEqual([
      ['Gloss', 'tk-word'],
      ['Free', 'tk-sent'],
      ['Morph gloss', 'tk-morph'],
    ]);
    expect(spanCells(calls)).toEqual([
      [IGT_NAMESPACE, 'scope', 'Word'],
      [IGT_NAMESPACE, 'lang', 'en'],
      [IGT_NAMESPACE, 'lexiconField', 'gloss'],
      [IGT_NAMESPACE, 'scope', 'Sentence'],
      [IGT_NAMESPACE, 'lang', 'fr'],
      [IGT_NAMESPACE, 'sentenceRole', 'translation'],
      [IGT_NAMESPACE, 'scope', 'Morpheme'],
      [IGT_NAMESPACE, 'lexiconField', 'gloss'],
    ]);
  });

  it('writes all but the scope on a layer an earlier run made', async () => {
    const layer = (id, name, scope) => ({ id, name, config: { [IGT_NAMESPACE]: { scope } } });
    const { client, calls } = stub(
      tokenLayers(
        [layer('sl-gloss', 'Gloss', 'Word')],
        [layer('sl-free', 'Free', 'Sentence')],
        [layer('sl-mg', 'Morph gloss', 'Morpheme')],
      ),
    );
    const result = await setUp(client);
    expect(result.failures).toEqual([]);
    expect(madeOf(calls, 'span')).toEqual([]);
    expect(
      calls.config.filter((c) => c.kind === 'span').map((c) => [c.id, c.key, c.value]),
    ).toEqual([
      ['sl-gloss', 'lang', 'en'],
      ['sl-gloss', 'lexiconField', 'gloss'],
      ['sl-free', 'lang', 'fr'],
      ['sl-free', 'sentenceRole', 'translation'],
      ['sl-mg', 'lexiconField', 'gloss'],
    ]);
  });
});

describe('a press after one that failed', () => {
  const project = (name, vocabs = []) => ({ id: 'p1', name, config: {}, textLayers: [], vocabs });

  it('gives the project the name changed since, and nothing when it is the same', async () => {
    const name = SETUP_DATA.basicInfo.projectName;
    const changed = stub(project('Before'));
    await run(changed.client, 'p1');
    expect(changed.calls.renamed).toEqual([['p1', name]]);
    expect(madeOf(changed.calls, 'project')).toEqual([]);
    const same = stub(project(name));
    await run(same.client, 'p1');
    expect(same.calls.renamed).toBeUndefined();
  });

  it('makes a new vocabulary though a borrowed one of its name is linked', async () => {
    const name = 'Lezgi Lexicon';
    const borrowed = stub(project('P', [{ id: 'v9', name, project: 'other' }]));
    await run(borrowed.client, 'p1');
    expect(madeOf(borrowed.calls, 'vocab').map((c) => c.name)).toEqual([name]);
  });
});
