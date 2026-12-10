// validate answers every plan, never throws: each value of a few plans of
// every kind (a lexicon with links and comments, relations under rules, a
// borrowed vocabulary, an addition with its snapshot) replaced in turn by a
// value of each JSON type, and the answer is always {problems, unchecked}.
// The same for the snapshot of three additions, each value replaced or
// left out, and for `limits`, `now` and the options themselves.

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

const GONE = Symbol('left out');

/** A copy of `plan` with the value at `path` replaced by `value`, or left out. */
const replaced = (plan, path, value) => {
  const copy = structuredClone(plan);
  let node = copy;
  for (const k of path.slice(0, -1)) node = node[k];
  if (value === GONE) delete node[path.at(-1)];
  else node[path.at(-1)] = structuredClone(value);
  return copy;
};

const ADDITIONS = [
  'an addition of a layer and a document writing to it',
  'an addition declaring rules on a layer that exists',
  'an addition deleting one document twice',
];

/** What `validate` threw or answered amiss, for each call `calls` makes. */
async function failures(calls) {
  const out = [];
  for (const [said, call] of calls) {
    try {
      const answer = await call();
      if (!Array.isArray(answer?.problems) || !Array.isArray(answer?.unchecked)) {
        out.push(`${said}: answered ${JSON.stringify(answer)}`);
      }
    } catch (e) {
      out.push(`${said}: ${e.message}`);
    }
  }
  return out;
}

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

  for (const name of ADDITIONS) {
    it(`the snapshot of ${name}`, async () => {
      const { plan, before } = VALIDATE_SCENARIOS.find((c) => c.name === name).make();
      const snapshot = await readsOfPlan(before);
      const calls = [...paths(snapshot)].flatMap((path) =>
        [...WRONG, GONE].map((value) => [
          `${path.join('.')} = ${value === GONE ? 'left out' : JSON.stringify(value)}`,
          () => validate(plan, { snapshot: replaced(snapshot, path, value) }),
        ]),
      );
      expect(calls.length).toBeGreaterThan(100);
      expect(await failures(calls)).toEqual([]);
    }, 240000);
  }

  it('limits, now and the options of every type, or none', async () => {
    const { plan } = VALIDATE_SCENARIOS[0].make();
    const values = [...WRONG, undefined, 'not a time', -1, 1e100];
    const calls = [
      ['no options', () => validate(plan)],
      ...values.map((v) => [`options ${JSON.stringify(v)}`, () => validate(plan, v)]),
      ...values.map((v) => [`limits ${JSON.stringify(v)}`, () => validate(plan, { limits: v })]),
      ...values.map((v) => [
        `importBodyBytes ${JSON.stringify(v)}`,
        () => validate(plan, { limits: { importBodyBytes: v } }),
      ]),
      ...values.map((v) => [`now ${JSON.stringify(v)}`, () => validate(plan, { now: v })]),
      ...values.map((v) => [
        `snapshot ${JSON.stringify(v)}`,
        () => validate(plan, { snapshot: v }),
      ]),
    ];
    expect(await failures(calls)).toEqual([]);
  });
});
