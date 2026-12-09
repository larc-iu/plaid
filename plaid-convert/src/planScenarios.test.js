// The reader of a plan gives core's outcome for each scenario of
// test/planScenarios.js. The parity run checks a private core still gives
// each, so the reader is held to core through these.

import { describe, expect, it } from 'vitest';
import { stableStringify } from '../../plaid-igt/src/fidelity/snapshotReads.js';
import { readsOfPlan } from './planReads.js';
import { PLAN_SCENARIOS } from '../test/planScenarios.js';

describe('a plan read as core would serve it', () => {
  for (const scenario of PLAN_SCENARIOS) {
    it(scenario.name, async () => {
      expect(stableStringify(await scenario.run(readsOfPlan))).toBe(
        stableStringify(scenario.expect),
      );
    });
  }
});
