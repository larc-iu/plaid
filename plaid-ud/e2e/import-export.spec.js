import fs from 'node:fs';
import { test, expect, seedAuth, CORE } from './fixtures.js';
import { PlaidClient } from '@larc-iu/plaid-client';
import { getUdLayerInfo } from '../src/utils/udLayerUtils.js';
import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { createUdProject } from '../src/domain/udProjectSetup.js';

// Smoke for the four-tab project page + bulk CoNLL-U import (with `# newdoc id`
// splitting and per-document reject reporting) + project-wide ZIP export.
// Drives the real React UI against the live core.
//
// It SEEDS ITS OWN project and deletes it. It used to import into the first
// UD-configured project on the server, which on a dev box is whatever someone
// is working in: here that is the 1172-document EWT treebank. `e2e/README.md`
// asks a spec to seed and delete its own or leave the shared fixture alone,
// and this did neither, with a name-prefix cleanup inside a swallowed catch.

const BASE = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173';
const NAME_PREFIX = 'e2e_imp_';
let PID;
let client;

test.beforeAll(async () => {
  client = await PlaidClient.login(CORE, 'a@b.com', 'password');
  // The same function the New Project modal calls, so the layers are the ones
  // a real project has.
  const project = await createUdProject(client, `${NAME_PREFIX}${Date.now()}`);
  PID = project.id;
  if (!getUdLayerInfo(await client.projects.get(PID)).isConfigured) {
    throw new Error('the seeded project did not come back configured for UD');
  }
});

test.afterAll(async () => {
  // The whole project goes, so there is nothing to leave behind. A swallowed
  // failure here is still worth seeing: litter is what made `search.spec.js`
  // fail a day ago.
  try {
    if (PID) await client.projects.delete(PID);
  } catch (e) {
    console.error('cleanup failed:', e.message);
  }
});

test('four tabs, bulk import (newdoc split + reject), and zip export', async ({ page }) => {
  expect(PID, 'a UD-configured project must exist').toBeTruthy();
  await seedAuth(page);

  // --- The four project tabs render on the Documents page ---
  await page.goto(`${BASE}/#/projects/${PID}/documents`);
  for (const name of ['Documents', 'Search', 'Settings', 'Import and export']) {
    await expect(page.getByRole('tab', { name })).toBeVisible();
  }

  // --- Settings opens on General, with a link-list nav down the left in the
  // order every app lists it ---
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/general$/);
  await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link')).toHaveText([
    'General',
    'UD settings',
    'Access',
    'Services',
  ]);
  // Access holds the API tokens.
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('link', { name: 'Access' })
    .click();
  await expect(page).toHaveURL(/\/management$/);
  await expect(page.getByText('API tokens', { exact: true })).toBeVisible();

  // --- Import / Export tab ---
  await page.getByRole('tab', { name: 'Import and export' }).click();
  await expect(page).toHaveURL(/import-export/);
  await expect(page.getByText(/Drop .* files here/i)).toBeVisible();

  // One valid file with TWO `# newdoc id` blocks (=> 2 documents), plus one
  // malformed file (=> 1 rejected).
  const ts = Date.now();
  const id1 = `${NAME_PREFIX}${ts}_a`;
  const id2 = `${NAME_PREFIX}${ts}_b`;
  const good =
    `# newdoc id = ${id1}\n# text = Hi there\n` +
    `1\tHi\t_\t_\t_\t_\t0\troot\t_\t_\n2\tthere\t_\t_\t_\t_\t1\tdep\t_\t_\n\n` +
    `# newdoc id = ${id2}\n# text = Bye now\n` +
    `1\tBye\t_\t_\t_\t_\t0\troot\t_\t_\n2\tnow\t_\t_\t_\t_\t1\tdep\t_\t_\n`;
  const bad = `this is not conllu\n1 2 3\n`;

  await page.locator('input[type=file]').setInputFiles([
    { name: `${NAME_PREFIX}good.conllu`, mimeType: 'text/plain', buffer: Buffer.from(good) },
    { name: `${NAME_PREFIX}bad.conllu`, mimeType: 'text/plain', buffer: Buffer.from(bad) },
  ]);
  await expect(page.getByText(/2 files queued/)).toBeVisible();

  await page.getByRole('button', { name: /^Import/ }).click();

  // 2 of the 3 resulting documents import (both newdoc blocks); the malformed
  // file is rejected.
  await expect(page.getByText(/Imported 2 of 3/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(id1, { exact: true })).toBeVisible();
  await expect(page.getByText(id2, { exact: true })).toBeVisible();

  // A name a file system would spell otherwise: the zip records it exactly.
  const odd = `${id1} with Mr.`;
  const docs = await client.projects.listDocuments(PID);
  await client.documents.update(docs.find((d) => d.name === id1).id, odd);

  // --- Project-wide export downloads a .zip ---
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.zip$/);

  // --- The zip imports again, every document under its exact name, which
  // the project already holds, so with " (2)" after it ---
  await page.locator('input[type=file]').setInputFiles({
    name: download.suggestedFilename(),
    mimeType: 'application/zip',
    buffer: fs.readFileSync(await download.path()),
  });
  await page.getByRole('button', { name: /^Import/ }).click();
  await expect(page.getByText(/Imported 2 of 2/)).toBeVisible({ timeout: 30_000 });
  const names = (await client.projects.listDocuments(PID)).map((d) => d.name);
  for (const name of [odd, `${odd} (2)`, id2, `${id2} (2)`]) {
    expect(names.filter((n) => n === name)).toHaveLength(1);
  }
});

// What only the server settles: it refuses a comment it cannot hold as a
// metadata name, and with it the document, so an import must leave it out.
test('a file with comments the server cannot hold imports, and exports as it was', async () => {
  const row = (id, form, misc = '_') => `${id}\t${form}${'\t_'.repeat(7)}\t${misc}`;
  const kept = [
    '# newdoc id = comments',
    '# sent_id = c-1',
    '# gloss = we.go\tto.the\tsea',
    '# see http://x.org/?id=5',
    '# text = Vamos al mar',
    row('1-2', 'Vámonos'),
    row(1, 'Vamos'),
    row(2, 'nos'),
    row('3-4', 'al'),
    row(3, 'a'),
    row(4, 'el'),
    row(5, 'mar'),
    '',
    '',
  ];
  const file = [...kept];
  file.splice(3, 0, `# ${'x'.repeat(300)}`);
  const imported = await ConlluDocument.importFromConllu(client, PID, 'comments', file.join('\n'));
  expect(imported.importWarnings).toContain(
    '1 comment line dropped: a comment with no value, or a comment’s name, holds at most 200 characters.',
  );
  const doc = await ConlluDocument.load(client, {
    projectId: PID,
    documentId: imported.documentId,
  });
  expect(doc.toConllu()).toBe(kept.join('\n'));
});
