import { describe, expect, it } from 'vitest';
import conformance from './conformance.json';
import { compileSearch, countByKeys, countResults, findResults } from './index.js';

const [{ project }] = conformance.projects;
// A client that gives each query the next of `answers`.
const answering = (...answers) => {
  const asked = [];
  return {
    asked,
    query: async (q) => {
      asked.push(q);
      return answers.shift();
    },
  };
};

describe('the answers added up', () => {
  it('counts results, by document, and their sentences', async () => {
    const client = answering(
      {
        results: [
          ['d1', 2],
          ['d2', 5],
        ],
      },
      { results: [[4]] },
    );
    expect(await countResults(client, compileSearch('m[]', project))).toEqual({
      total: 7,
      byDoc: [
        ['d2', 5],
        ['d1', 2],
      ],
      sentences: 4,
    });
  });

  it('has no count of sentences for a search of sentences', async () => {
    const client = answering({ results: [['d1', 2]] });
    const counted = await countResults(client, compileSearch('s[]', project));
    expect(counted.sentences).toBeNull();
    expect(client.asked).toHaveLength(1);
  });

  it('finds the results of the documents asked for', async () => {
    const client = answering({ results: [['d1', 'a', 'b']], truncated: true });
    const found = await findResults(client, compileSearch('m[] m[]', project), ['d1', 'd2']);
    expect(found.truncated).toBe(true);
    expect([...found.byDoc]).toEqual([
      ['d1', [['a', 'b']]],
      ['d2', []],
    ]);
  });

  it('adds a morpheme\u2019s own forms and the surfaces that stand for one', async () => {
    const client = answering(
      { results: [['ka', 3]] },
      {
        results: [
          ['ka', 1],
          ['ba', 2],
        ],
      },
    );
    const { rows } = await countByKeys(client, compileSearch('m[]@a count by a.form', project));
    expect(rows).toEqual([
      { values: ['ka'], count: 4 },
      { values: ['ba'], count: 2 },
    ]);
  });

  it('counts a result once under a value two morphemes in it have', async () => {
    const client = answering(
      {
        results: [
          ['ka', 'w1', 1],
          ['ka', 'w2', 1],
        ],
      },
      { results: [['ka', 'w1', 1]] },
    );
    const plan = compileSearch('w{ m[]@a } count by a.form', project);
    expect((await countByKeys(client, plan)).rows).toEqual([{ values: ['ka'], count: 2 }]);
  });

  it('gives a document its name', async () => {
    const client = answering({ results: [['d1', 'Kula', 3]] });
    const { rows } = await countByKeys(client, compileSearch('m[] count by doc', project));
    expect(rows).toEqual([{ values: [{ id: 'd1', name: 'Kula' }], count: 3 }]);
  });
});
