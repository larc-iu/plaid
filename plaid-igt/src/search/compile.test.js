// How the compiler writes a query, where that matters beyond the meaning.
// The queries themselves are conformance.json's.
import { describe, expect, it } from 'vitest';
import conformance from './conformance.json';
import { compileSearch } from './index.js';

const { project } = conformance.projects.at(-1);
const compile = (pattern) => compileSearch(pattern, project);
/** The clauses of a kind that a query joins, those under `not` left out. */
const joined = (query, kind) => query.where.filter((c) => c[0] === kind);

describe('a name on a repeated unit', () => {
  it('is of the first copy, and each copy is a unit of its own', () => {
    const withMorphemes = conformance.projects[0].project;
    const { queries } = compileSearch('w{ m[]{2}@a } count by a.gloss', withMorphemes).values();
    const [order] = joined(queries[0], 'precedes');
    expect(order[1]).toBe('?n1');
    expect(order[2]).not.toBe('?n1');
  });
});

// A common value, joined, is read again for every token it is held against:
// "n" on 13,000 morphemes took the count of sentences 6 s, and as a condition
// 0.1 s. On a token alone its index is the fastest way in.
describe('an exact value', () => {
  it('is joined for a token alone, and a condition of the units in a sequence', () => {
    expect(joined(compile('w[pos="n"]').byDoc(), 'span')).toHaveLength(1);
    for (const pattern of ['w[pos="n"] w[pos="n"]', 'w[pos="n"] .. w[pos="v"]', 'w[pos="n"]{4}'])
      expect(joined(compile(pattern).byDoc(), 'span'), pattern).toEqual([]);
  });

  it('is a condition of the sentences counted', () => {
    for (const pattern of ['w[pos="n"]', 'w[pos="n"] w[pos="n"]', '( w[pos="n"] | w[pos="v"] )']) {
      const query = compile(pattern).sentences();
      expect(query.where.map((c) => c[0]).filter((kind) => kind !== 'not')).toEqual(['token']);
      expect(query.where[0]).toEqual(['token', '?S', { layer: project.layers.s }]);
    }
  });
});
