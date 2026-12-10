import { describe, it, expect } from 'vitest';
import { importStamp, priorImports, rereadPriorImports } from './stamps.js';

// A client holding the given documents, enough for priorImports.
const clientWith = (docs) => ({
  projects: { listDocuments: async () => docs.map(({ id, name }) => ({ id, name })) },
  documents: { get: async (id) => docs.find((d) => d.id === id) },
});

describe('priorImports', () => {
  it('reads every listed document and finds each by its mark', async () => {
    const prior = await priorImports(
      clientWith([
        { id: 'd1', name: 'S', metadata: importStamp({}, 'story.eaf', 'd1') },
        { id: 'd2', name: 'T', metadata: {} },
      ]),
      'p',
    );
    expect(prior.find('story.eaf')?.id).toBe('d1');
    expect(prior.find('T')).toBeNull();
  });
});

describe('rereadPriorImports', () => {
  it('clears the listing before it reads it, so a run started meanwhile reads it itself', async () => {
    let answer;
    const client = {
      projects: { listDocuments: () => new Promise((r) => (answer = r)) },
      documents: { get: async () => ({}) },
    };
    const set = [];
    const read = rereadPriorImports(client, 'p1', (p) => set.push(p));
    expect(set).toEqual([null]);
    answer([]);
    await read;
    expect(set).toHaveLength(2);
    expect(set[1].find('anything')).toBeNull();
  });
});
