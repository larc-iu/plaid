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
