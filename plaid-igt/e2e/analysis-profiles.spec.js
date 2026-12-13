// The analysis suggestions' one read (core's token profiles) against a real
// core: e2e/live/analysis-profiles.mjs builds a project of every shape the
// rule reads and holds the tally from the profiles equal to the tally from
// every other document read whole. It runs in plain node with the app's
// aliases, so it is run here as a child process, on the suite's core.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, CORE } from './fixtures.js';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the token profiles tally equals the whole-document tally', () => {
  test.setTimeout(180_000);
  const run = spawnSync(
    process.execPath,
    ['--import', './e2e/live/aliases.mjs', 'e2e/live/analysis-profiles.mjs'],
    {
      cwd: APP,
      env: { ...process.env, PLAID_CORE_URL: CORE },
      encoding: 'utf8',
      timeout: 170_000,
    },
  );
  expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  expect(run.stdout).toContain('all ok');
});
