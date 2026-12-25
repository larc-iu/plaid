import { describe, it, expect, vi } from 'vitest';

// Setup as the run sees it: the project, then a new vocabulary, each
// reported as it is made.
vi.mock('../components/projects/setup/executeSetup.js', () => ({
  executeProjectSetup: async ({ onProjectCreated, onVocabCreated }) => {
    await onProjectCreated('p1');
    await onVocabCreated('v1');
    return { projectId: 'p1', failures: [], resources: {} };
  },
}));

const { runProjectImport } = await import('./runProjectImport.js');

// A server holding the project's igt config and the vocabularies' marks.
const serverClient = ({ failSet = false } = {}) => {
  const client = {
    config: {},
    vocabs: { v1: {} },
    projects: {
      setConfig: async (_id, _ns, key, value) => {
        if (failSet) throw new Error('offline');
        client.config = { ...client.config, [key]: value };
      },
      deleteConfig: async (_id, _ns, key) => {
        const { [key]: _, ...rest } = client.config;
        client.config = rest;
      },
      get: async (id) => ({ id, config: { igt: client.config } }),
    },
    vocabLayers: {
      get: async (id) => ({ id, config: { igt: client.vocabs[id] } }),
      setConfig: async (id, _ns, key, value) => {
        client.vocabs[id] = { ...client.vocabs[id], [key]: value };
      },
      deleteConfig: async (id, _ns, key) => {
        const { [key]: _, ...rest } = client.vocabs[id];
        client.vocabs[id] = rest;
      },
    },
  };
  return client;
};

const start = (client, run) =>
  runProjectImport({ client, kind: 'Lexicon table', setupData: {}, run });

describe('runProjectImport', () => {
  // S4: a record that cannot be written stops the import before anything else.
  it('stops with an error, before the engine runs, when the record cannot be written', async () => {
    const run = vi.fn(async () => ({ imported: 1, warnings: [] }));
    await expect(start(serverClient({ failSet: true }), run)).rejects.toThrow('offline');
    expect(run).not.toHaveBeenCalled();
  });

  // R59: entries added to a vocabulary the import did not make stay whatever
  // becomes of the run, so the record counts them as they are made.
  it('counts on the record the entries made in a vocabulary it did not make', async () => {
    const client = serverClient();
    const run = async ({ onEntriesMade }) => {
      await onEntriesMade('kept', 2);
      await onEntriesMade('kept', 1);
      await onEntriesMade('kept', 0);
      await onEntriesMade('v1', 5);
      throw new Error('stopped');
    };
    await expect(start(client, run)).rejects.toThrow('stopped');
    expect(client.config.import).toMatchObject({
      kind: 'Lexicon table',
      vocabsMade: ['v1'],
      entriesAdded: { kept: 3 },
    });
    expect(client.vocabs.v1.import).toEqual({ projectId: 'p1' });
  });

  it('answers what the engine did and clears the record and the vocabulary’s mark', async () => {
    const client = serverClient();
    const out = await start(client, async () => ({ imported: 1, warnings: ['said'] }));
    expect(out).toEqual({
      projectId: 'p1',
      result: { imported: 1, warnings: ['said'] },
      cleared: true,
    });
    expect(client.config.import).toBeUndefined();
    expect(client.vocabs.v1.import).toBeUndefined();
  });
});
