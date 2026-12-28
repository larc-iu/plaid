import { readFile } from 'node:fs/promises';
import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient } from './fixtureProject.js';
import { openMedia } from './mediaFixture.js';
import { wavBytes } from './bugbash/harness.mjs';

// A Plaid IGT archive of a project with a recording renamed to a name with no
// ending and two files of its own, exported on the project's Export tab and
// imported on its screen: the count before, the recording played on its Media
// tab, the files as they were. And Stop while a file goes up, which keeps what
// is in and says how many files are not.

const made = [];

test.afterAll(async () => {
  const client = makeClient();
  for (const id of made) await client.projects.delete(id).catch(() => {});
});

async function buildArchive(page, client, bigBytes) {
  const { projectId, documentId } = await createScratchProject({
    name: `archive files ${Date.now()}`,
    docName: 'Talk',
    body: 'mi casa',
  });
  made.push(projectId);
  await client.documents.uploadMedia(documentId, new File([wavBytes(1)], 'talk.wav'));
  const [recording] = await client.files.list(projectId);
  await client.files.rename(recording.id, 'Interview');
  await client.files.create(projectId, new Blob(['Notes.']), { name: 'a notes "é".txt' });
  await client.files.create(projectId, new Blob([new Uint8Array(bigBytes)]), { name: 'b big.bin' });
  const preset = {
    id: 'archive',
    name: 'Archive',
    format: 'plaid-igt-json',
    options: { includeMedia: true },
  };
  await client.projects.setConfig(projectId, 'igt', 'export', { presets: [preset] });
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/export`);
  await page.getByText('Archive', { exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  return { projectId, buffer: await readFile(await download.path()) };
}

async function chooseArchive(page, buffer) {
  await page.goto('/#/projects/import-archive');
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'archive.zip', mimeType: 'application/zip', buffer });
  await expect(page.getByText('1 media file', { exact: true })).toBeVisible();
  await expect(page.getByText('2 project files', { exact: true })).toBeVisible();
}

const openedProject = async (page) => {
  await page.getByRole('link', { name: 'Open project' }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}/);
  const id = page.url().match(/\/projects\/([0-9a-f-]{36})/)[1];
  made.push(id);
  return id;
};

const content = async (client, id) =>
  (await client.files.list(id)).map((f) => [f.name, f.type, f.size, f.sha256, !!f.document]);

test('an archive brings back a renamed recording, which plays, and the project’s files', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const client = makeClient();
  const source = await buildArchive(page, client, 1000);
  await chooseArchive(page, source.buffer);
  await page.getByRole('button', { name: 'Create project and import' }).click();
  await expect(page.getByText('Imported 1 document', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  const id = await openedProject(page);
  expect(await content(client, id)).toEqual(await content(client, source.projectId));

  const [doc] = await client.projects.listDocuments(id);
  await openMedia(page, id, doc.id);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => document.querySelector('video')?.currentTime ?? 0))
    .toBeGreaterThan(0.3);
});

test('Stop while a file goes up keeps what is in and says how many files are not', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const client = makeClient();
  const source = await buildArchive(page, client, 6 * 1024 * 1024);
  await chooseArchive(page, source.buffer);
  const network = await page.context().newCDPSession(page);
  await network.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: 400 * 1024,
  });
  await page.getByRole('button', { name: 'Create project and import' }).click();
  await expect(page.getByText(/^\d+(\.\d+)? [kM]B of 6(\.\d+)? MB$/)).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('1 file not added.').first()).toBeVisible({ timeout: 10_000 });
  const id = await openedProject(page);
  expect((await client.files.list(id)).map((f) => f.name)).toEqual([
    'Interview',
    'a notes "é".txt',
  ]);
  // The project is whole but for the file: it opens and is not marked unfinished.
  expect((await client.projects.get(id)).config?.igt?.import).toBeUndefined();
});
