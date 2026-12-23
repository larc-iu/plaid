import {
  test,
  expect,
  seedAuth,
  cleanDiagnostics,
  collectClientErrors,
  reportDiagnostics,
} from './fixtures.js';
import { getFixture } from './fixtureProject.js';

// Diagnostic smoke tests: drive the main surfaces against live plaid-core and
// fail on any API failure or console error. Assertions are soft so every
// surface's diagnostics print even when one fails.
//
// The `waitForTimeout` in each test is not a gate on an assertion, which would
// retry anyway: it is settling time for `diag.failures`, which is a plain array
// read once. A late 500 that arrives after the read is a failure this suite
// exists to see.
//
// `bb e2e-built` runs this over the built app too, served at /igt/ under the
// apps' Content Security Policy, so its addresses are relative (`./#/...`).

const report = reportDiagnostics;

// `ignore`: a failure the page handles, and the browser's line about it.
const expectClean = (diag, ignore = () => false) => {
  const kept = { ...diag, failures: diag.failures.filter((f) => !ignore(f)) };
  const { failures, errors } = cleanDiagnostics(kept);
  expect.soft(failures, 'no API failures').toEqual([]);
  expect.soft(errors, 'no console errors').toEqual([]);
};

test('project list loads', async ({ page }) => {
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await page.goto('./#/projects');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  report('project list', diag);
  const body = await page.locator('body').innerText();
  console.log('--- visible (300) ---\n', body.slice(0, 300));
  await expect.soft(page.getByText(/Failed to load|Error loading/i)).toHaveCount(0);
  expectClean(diag);
});

test('project detail loads', async ({ page }) => {
  const { projectId } = await getFixture();
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await page.goto(`./#/projects/${projectId}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  report('project detail', diag);
  await expect.soft(page.getByText(/Failed to load|Error loading/i)).toHaveCount(0);
  expectClean(diag);
});

test('document editor loads', async ({ page }) => {
  const { projectId, documentId } = await getFixture();
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await page.goto(`./#/projects/${projectId}/documents/${documentId}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
  report('document editor', diag);
  const body = await page.locator('body').innerText();
  console.log('--- visible (500) ---\n', body.slice(0, 500));
  await expect.soft(page.getByText(/Failed to load|Error loading/i)).toHaveCount(0);
  expectClean(diag);
});

test('vocabularies list loads', async ({ page }) => {
  const diag = collectClientErrors(page);
  await seedAuth(page);
  await page.goto('./#/vocabularies');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  report('vocabularies', diag);
  await expect.soft(page.getByText(/Failed to load|Error loading/i)).toHaveCount(0);
  // The list reads each vocabulary it lists again for its count, and leaves
  // out one that is gone by then (vocabEntryCounts.js): a 404 there is
  // handled, and any spec running meanwhile may delete a vocabulary (FLK4-5).
  const goneMeanwhile = (f) =>
    f.method === 'GET' && f.status === 404 && /\/api\/v1\/vocab-layers\/[^/?]+\?/.test(f.url);
  expectClean(diag, goneMeanwhile);
});
