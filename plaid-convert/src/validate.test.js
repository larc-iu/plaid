// validate gives, for each case of test/validateScenarios.js, the problem a
// real core gives (the parity run holds core to the same cases), and the
// checks only given options make.

import { describe, expect, it } from 'vitest';
import { validate } from './validate.js';
import { readsOfPlan } from './planReads.js';
import { formatMessage } from './messages.js';
import { uuidv7 } from './client/ids.js';
import { VALIDATE_SCENARIOS } from '../test/validateScenarios.js';

/** What a client would have read of the project `before` makes, as asStored answers it. */
const snapshotOf = (before) => readsOfPlan(before);

const shown = (p) => `${p.at}: ${formatMessage({ message: p.message, values: p.values })}`;

describe('validate, case by case as core decides', () => {
  for (const scenario of VALIDATE_SCENARIOS) {
    it(scenario.name, async () => {
      const { plan, before } = scenario.make();
      const snapshot = before ? await snapshotOf(before) : undefined;
      if (snapshot && scenario.snapshotEdit) scenario.snapshotEdit(snapshot);
      const { problems, unchecked } = await validate(plan, {
        snapshot,
        now: new Date().toISOString(),
      });
      if (scenario.at === undefined) {
        expect(problems.map(shown)).toEqual([]);
        // Taken, and said to be checked in full unless the case says not.
        expect(unchecked.length > 0, 'unchecked').toBe(!!scenario.unchecked);
      } else {
        expect(problems.length, 'refused').toBeGreaterThan(0);
        expect(problems[0].at).toBe(scenario.at);
      }
    });
  }
});

describe('validate', () => {
  const taken = () => VALIDATE_SCENARIOS[0].make().plan;

  it('gives each problem as a message with its place, and changes nothing it is given', async () => {
    const plan = taken();
    plan.documents[0].name = '   ';
    const before = JSON.stringify(plan);
    const { problems } = await validate(plan);
    expect(JSON.stringify(plan)).toBe(before);
    expect(problems).toHaveLength(1);
    expect(Object.keys(problems[0]).sort()).toEqual(['at', 'message', 'values']);
    expect(typeof formatMessage({ message: problems[0].message, values: problems[0].values })).toBe(
      'string',
    );
  });

  it('dates the ids only when given now', async () => {
    const plan = taken();
    // 2019-12-31T23:59:59.999Z, a millisecond before the ids core takes.
    plan.project.id = `016f5e66-e7ff-7${uuidv7().slice(15)}`;
    expect((await validate(plan)).problems).toEqual([]);
    const { problems } = await validate(plan, { now: new Date().toISOString() });
    expect(problems.map((p) => p.at)).toEqual(['project']);
    const ahead = taken();
    expect(
      (await validate(ahead, { now: '2020-06-01T00:00:00Z' })).problems.length,
    ).toBeGreaterThan(0);
  });

  it('measures the body only when given the cap', async () => {
    const plan = taken();
    expect((await validate(plan)).problems).toEqual([]);
    const { problems } = await validate(plan, { limits: { importBodyBytes: 1000 } });
    expect(problems.map((p) => p.at)).toEqual(['']);
    expect(formatMessage({ message: problems[0].message, values: problems[0].values })).toMatch(
      /past the 1,?000 one import may hold/,
    );
  });

  it('leaves out what the client keeps (recordings, warnings, the rules after)', async () => {
    const plan = { ...taken(), warnings: [], rulesAfter: { igt: { repair: true } }, media: [] };
    expect((await validate(plan)).problems).toEqual([]);
  });
});
