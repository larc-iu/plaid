// Bulk Edit's "Replace in a field" against a real core: with patterns and
// changes written at random, the preview is what the pattern matches read by
// hand, and the documents after are the documents before with exactly the
// ticked rows applied (e2e/live/bulk-pattern.mjs, which also covers a document
// changed in between, a list closed in between, and a reader). It runs in
// plain node with the app's aliases, so it is run here as a child process, on
// the suite's core. The screen is bulk-replace-field.spec.js.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, CORE } from './fixtures.js';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('a change by pattern writes exactly what its preview shows', () => {
  test.setTimeout(300_000);
  const run = spawnSync(
    process.execPath,
    ['--import', './e2e/live/aliases.mjs', 'e2e/live/bulk-pattern.mjs'],
    {
      cwd: APP,
      env: { ...process.env, PLAID_CORE_URL: CORE },
      encoding: 'utf8',
      timeout: 280_000,
    },
  );
  expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  expect(run.stdout).toContain('all ok');
});
