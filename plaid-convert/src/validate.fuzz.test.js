// validate answers every plan, never throws: each value of a few plans of
// every kind (a lexicon with links and comments, relations under rules, a
// borrowed vocabulary, an addition with its snapshot) replaced in turn by a
// value of each JSON type, and the answer is always {problems, unchecked}.

import { describe, expect, it } from 'vitest';
import { validate } from './validate.js';
import { readsOfPlan } from './planReads.js';
import { VALIDATE_SCENARIOS } from '../test/validateScenarios.js';

const WRONG = ['text', 7, true, null, [], {}];
const CASES = [
  'a whole lexicon, links and comments',
  'a cycle written by an import, which core exempts',
  'a new project linking words to a borrowed vocabulary’s entries',
  'an addition of a layer and a document writing to it',
];

/** The path of every value in `v`, as lists of keys. */
function* paths(v, at = []) {
  if (Array.isArray(v)) {
    for (const [i, x] of v.entries()) {
      yield [...at, i];
      yield* paths(x, [...at, i]);
    }
  } else if (v !== null && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      yield [...at, k];
      yield* paths(x, [...at, k]);
    }
  }
}

/** A copy of `plan` with the value at `path` replaced by `value`. */
const replaced = (plan, path, value) => {
  const copy = structuredClone(plan);
  let node = copy;
  for (const k of path.slice(0, -1)) node = node[k];
  node[path.at(-1)] = structuredClone(value);
  return copy;
};

describe('validate on a value of every type in every place', () => {
  for (const name of CASES) {
    it(
      name,
      async () => {
        const scenario = VALIDATE_SCENARIOS.find((s) => s.name === name);
        const { plan, before } = scenario.make();
        const snapshot = before ? await readsOfPlan(before) : undefined;
        const options = {
          snapshot,
          now: new Date().toISOString(),
          limits: { importBodyBytes: 1e7 },
        };
        const threw = [];
        let tried = 0;
        for (const path of [...paths(plan)]) {
          for (const value of WRONG) {
            tried += 1;
            try {
              const out = await validate(replaced(plan, path, value), options);
              if (!Array.isArray(out.problems) || !Array.isArray(out.unchecked)) {
                threw.push(`${path.join('.')} = ${JSON.stringify(value)}: answered ${out}`);
              }
            } catch (e) {
              threw.push(`${path.join('.')} = ${JSON.stringify(value)}: ${e.message}`);
            }
          }
        }
        expect(tried).toBeGreaterThan(100);
        expect(threw).toEqual([]);
      },
      120000,
    );
  }

  it('a plan that is not an object, or has no project', async () => {
    for (const plan of [...WRONG, undefined, { project: undefined }]) {
      const out = await validate(plan);
      expect(out.problems.length).toBeGreaterThan(0);
    }
  });
});
