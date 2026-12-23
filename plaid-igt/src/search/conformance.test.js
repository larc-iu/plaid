// Every case of conformance.json, the file a port of the language is held to
// as well. searchOracle.js (e2e) says that the queries mean what they should.
import { describe, expect, it } from 'vitest';
import conformance from './conformance.json';
import { compileSearch, letterCases } from './index.js';

const read = (pattern, project) => {
  try {
    const plan = compileSearch(pattern, project);
    const out = { results: plan.results, where: plan.where };
    if (plan.kind !== 'hits') out.output = plan.kind === 'count' ? 'count' : plan.values();
    return out;
  } catch (err) {
    if (err.name !== 'SearchPatternError') throw err;
    return { error: { line: err.line, col: err.col, message: err.message } };
  }
};

for (const { project, cases } of conformance.projects) {
  describe(`patterns for a project with ${Object.values(project.fields).flat().length} fields`, () => {
    it.each(cases)('$about: $pattern', ({ about: _about, pattern, ...expected }) => {
      expect(JSON.parse(JSON.stringify(read(pattern, project)))).toEqual(expected);
    });
  });
}

describe('the values looked up in other letter cases', () => {
  const [{ project, letterCases: cases }] = conformance.projects;
  it.each(cases)('$about: $pattern', ({ pattern, found }) => {
    expect(letterCases(pattern)).toEqual(found);
    for (const each of found) expect(compileSearch(each.pattern, project).kind).toBe('values');
  });
});

describe('counts', () => {
  const [{ project }] = conformance.projects;
  // Core's plain count also counts what an alternative or an absent part
  // binds, so every count names what it counts.
  it('always name what they count', () => {
    for (const { pattern, error } of conformance.projects[0].cases) {
      if (error) continue;
      const plan = compileSearch(pattern, project);
      const queries = [plan.byDoc(), plan.sentences(), ...(plan.values?.().queries ?? [])];
      for (const query of queries.filter(Boolean)) {
        expect(query.return.aggregates).toEqual([['count', expect.any(String), ...rest(query)]]);
        expect(query.scope).toEqual({ projectIds: ['project'] });
      }
    }
  });
  const rest = (query) => query.return.aggregates[0].slice(2);
});
