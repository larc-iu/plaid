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

// Core refuses a statement of more than 64 tables, or of a condition a thousand
// deep. A pattern that would write one is refused here first, at its place in
// the pattern and in the reader's language.
describe('a pattern too large for the server', () => {
  const run = (n) => Array.from({ length: n }, () => 'w[]').join(' ');
  const many = (n, op) => Array.from({ length: n }, (_, i) => `pos!="x${i}"`).join(op);
  const names = 'w[]@a w[]@b w[]@c w[]@d';
  const compared = (n) => Array(n).fill('a.pos = b.pos').join(' and ');
  it.each([
    ['a long sequence', run(41)],
    ['one repeated', 'w[]{16} w[]{16} w[]{16} w[]{16}'],
    ['one inside braces', `s{ ${run(41)} }`],
    ['one named inside braces', `s{ ${run(20)} w[]@a, ${run(20)} w[]@b } count by a.pos, b.pos`],
    ['many comparisons', `${names} where ${compared(20)}`],
    ['many conditions', `w[${many(300, ' & ')}]`],
    ['many alternatives in brackets', `w[${many(300, ' | ')}]`],
  ])('%s', (_about, pattern) => {
    expect(() => compile(pattern)).toThrow(/too large to run/);
  });
  it('and no smaller one is', () => {
    for (const pattern of [run(32), 'w[]{16} w[]{16}', `w[${many(100, ' & ')}]`])
      expect(compile(pattern).where.length).toBeGreaterThan(0);
  });
});

// What a hit's words are marked by. The results themselves are never asked for
// again, so a pattern that is nothing else asks nothing.
describe('the marks', () => {
  const withMorphemes = conformance.projects[0].project;
  const marks = (pattern) => compileSearch(pattern, withMorphemes).marks();
  it.each([
    ['m[gloss="a"]', []],
    ['w[] .. w[pos]', []],
    ['s[translation]', []],
    ['s{ !m[gloss="a"] }', []],
    ['s{ !( w[pos] w[pos] ) }', []],
    ['s{ m[gloss="a"], w[pos], !w[form] }', ['m', 'w']],
    ['s{ w[pos]{ m[gloss] } }', ['w', 'm']],
    ['w[pos] w[form]? w[pos]', ['w']],
    // One copy of `w[pos]` is a result, and the rest are its run.
    ['w[form] w[pos]+', ['w']],
    ['w[pos]+', []],
    ['s{ m[]@a, m[]@b } where a.form = b.form', ['m', 'm']],
    ['( s{ w[pos] } | s{ m[gloss] } )', ['w', 'm']],
  ])('%s', (pattern, units) => {
    const { shows, queries } = marks(pattern);
    expect(shows.map((byUnit) => Object.keys(byUnit)[0])).toEqual(units);
    for (const q of queries(['d1'])) {
      expect(q.find).toHaveLength(2);
      expect(q.where.at(-1)).toEqual(['token', '?r1', { doc: ['d1'] }]);
    }
  });
});
