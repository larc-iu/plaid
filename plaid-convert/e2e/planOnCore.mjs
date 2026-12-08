// Running an import plan through a real core, for a planner's tests and
// identity proofs: the plan checked (plaid-igt/src/import/planShape.js),
// then sent as the screens send it (runPlannedImport: one document a
// request, the import record when there are several, the rules after the
// last, the recordings), into a private core this script boots or one that
// is already up.
//
// As a module:
//
//   import { withPrivateCore, ingestPlan } from 'plaid-convert/e2e/planOnCore.mjs'
//   await withPrivateCore(async (client) => {
//     const { projectId, result } = await ingestPlan(client, plan, { kind: 'FLEx' })
//   })
//
// From the shell, a plan written as JSON (no recordings, since a File does
// not survive JSON):
//
//   node --import plaid-igt/e2e/live/aliases.mjs plaid-convert/e2e/planOnCore.mjs plan.json
//
// PLAID_FIDELITY_CORE_URL and PLAID_FIDELITY_TOKEN name a core that is up;
// without them a private core is booted from this tree (the fidelity suite's
// core.mjs) and stopped after.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PlaidClient from '../../plaid-client-js/src/index.js';
import { assertPlan } from '../../plaid-igt/src/import/planShape.js';
import { ingestLimitsFor } from '../../plaid-igt/src/import/ingest.js';
import { runPlannedImport } from '../../plaid-igt/src/import/runProjectImport.js';

/**
 * Call `fn(client)` with a client of a core: the one PLAID_FIDELITY_CORE_URL
 * names, or a private one booted for the call and stopped after it.
 * Answers what `fn` answers.
 */
export async function withPrivateCore(fn) {
  if (process.env.PLAID_FIDELITY_CORE_URL) {
    return fn(
      new PlaidClient(process.env.PLAID_FIDELITY_CORE_URL, process.env.PLAID_FIDELITY_TOKEN),
    );
  }
  const { coreForRun } = await import('../../plaid-igt/e2e/fidelity/core.mjs');
  const core = await coreForRun({});
  try {
    return await fn(core.client);
  } finally {
    await core.stop();
  }
}

/**
 * Send `plan` to the core `client` reaches, as the screens send it. Throws
 * when the plan is not well formed (assertPlan), before anything is sent,
 * and what the import throws. `kind` and `source` are the import record's,
 * `operation` the History entry (`{label, kind, ref}`). Answers
 * runPlannedImport's `{projectId, result, cleared}`.
 */
export async function ingestPlan(
  client,
  plan,
  {
    kind = 'Plan',
    source = null,
    operation = { label: 'Import', kind: 'import', ref: null },
    limits = undefined,
    onWarning,
  } = {},
) {
  assertPlan(plan);
  return runPlannedImport({
    client,
    kind,
    source,
    structure: plan,
    operation,
    limits: limits ?? ingestLimitsFor(await client.server.limits()),
    onWarning,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: planOnCore.mjs <plan.json>');
    process.exit(2);
  }
  const plan = JSON.parse(readFileSync(file, 'utf8'));
  await withPrivateCore(async (client) => {
    const { projectId, result } = await ingestPlan(client, plan);
    console.log(JSON.stringify({ projectId, warnings: result.warnings }, null, 1));
  });
}
