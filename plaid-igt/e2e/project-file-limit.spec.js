import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { openWizard, chooseFiles, toTable } from './elanWizard.js';
import { openTab } from '../../plaid-ui/e2e/tabs.js';

// The limit on a project's files where a file goes up outside the Files tab:
// the Media tab, the copy of a document, an import with recordings, and Copy
// project. Each says the one reason, and nothing over the limit is sent.

const WAV = Buffer.from(wavBytes(2));
const REASON = "Over the project's file limit";
const client = makeClient();
const made = [];

test.afterAll(async () => {
  for (const id of made) await client.projects.delete(id).catch(() => {});
});

async function project(limit) {
  const p = await createScratchProject({
    name: `file limit ${Date.now()}`,
    docName: 'Talk',
    body: 'mi casa',
  });
  made.push(p.projectId);
  await client.projects.setFilesLimit(p.projectId, limit);
  return p;
}

const recording = (name) => new File([WAV], name, { type: 'audio/wav' });

test('a recording the project has no room for is refused on the Media tab', async ({ page }) => {
  const { projectId, documentId } = await project(WAV.length - 1);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.getByText('Upload media file')).toBeVisible();
  const sent = [];
  page.on('request', (r) => r.method() === 'PUT' && sent.push(r.url()));
  const choose = () =>
    page
      .locator('input[type="file"]')
      .setInputFiles({ name: 'talk.wav', mimeType: 'audio/wav', buffer: WAV });
  await choose();
  await expect(page.getByText(REASON).first()).toBeVisible({ timeout: 15_000 });
  expect(sent.filter((url) => url.includes('/media'))).toEqual([]);
  await expect(page.getByText('Upload media file')).toBeVisible();

  await client.projects.setFilesLimit(projectId, WAV.length);
  await choose();
  await expect(page.getByText('Timeline', { exact: true })).toBeVisible({ timeout: 15_000 });
});

test('a document whose recording does not fit is not copied, and the page says why', async ({
  page,
}) => {
  const { projectId, documentId } = await project(0);
  await client.documents.uploadMedia(documentId, recording('talk.wav'));
  await client.projects.setFilesLimit(projectId, WAV.length + 10);
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}`);
  await openTab(page, 'Details');
  await page.getByRole('button', { name: 'Copy document' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByText(REASON).first()).toBeVisible({ timeout: 15_000 });
  expect(await client.projects.listDocuments(projectId)).toHaveLength(1);
});

const eaf = (name) =>
  Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///x/${name}.wav" MIME_TYPE="audio/x-wav"/></HEADER>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>hola amigos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);

test('an import names the recording that does not fit, and goes on', async ({ page }) => {
  test.setTimeout(120_000);
  const { projectId } = await project(WAV.length * 1.5);
  await seedAuth(page);
  await openWizard(page, projectId);
  await chooseFiles(page, [
    { name: 'one.eaf', mimeType: 'text/xml', buffer: eaf('one') },
    { name: 'two.eaf', mimeType: 'text/xml', buffer: eaf('two') },
    { name: 'one.wav', mimeType: 'audio/wav', buffer: WAV },
    { name: 'two.wav', mimeType: 'audio/wav', buffer: WAV },
  ]);
  await toTable(page, ['tx'], {});
  await page.getByRole('button', { name: 'Import 2 documents', exact: true }).click();
  await expect(page.getByRole('main').getByText(REASON)).toHaveCount(1, { timeout: 60_000 });
  const docs = (await client.projects.listDocuments(projectId)).filter((d) => d.name !== 'Talk');
  expect(docs).toHaveLength(2);
  expect(await client.files.list(projectId)).toHaveLength(1);
});

test('Copy project names each file that does not fit, and goes on', async ({ page }) => {
  test.setTimeout(120_000);
  const { projectId, documentId } = await project(0);
  await client.documents.uploadMedia(documentId, recording('talk.wav'));
  await client.files.create(projectId, new Blob(['Notes.']), { name: 'notes.txt' });
  // The copy has the server's limit, which no other project can lower: the
  // read of it before each file is answered as if it were a small one.
  await page.route(
    (url) =>
      /\/api\/v1\/projects\/[0-9a-f-]{36}$/.test(url.pathname) && !url.href.includes(projectId),
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const body = await response.json();
      return route.fulfill({
        response,
        json: {
          ...body,
          'project/file-usage': undefined,
          'file-usage': { 'used-bytes': 0, 'max-bytes': 100, 'own-limit': true },
        },
      });
    },
  );
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/general`);
  await page.getByRole('button', { name: 'Copy project' }).click();
  const name = `file limit copy ${Date.now()}`;
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name for the copy').fill(name);
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByText(REASON)).toHaveCount(1, { timeout: 60_000 });
  const copy = (await client.projects.list()).find((p) => p.name === name);
  made.push(copy.id);
  expect((await client.files.list(copy.id)).map((f) => f.name)).toEqual(['notes.txt']);
});

test('the limit and the reason in French', async ({ page }) => {
  const { projectId } = await project(100);
  await seedAuth(page);
  await page.addInitScript(() => localStorage.setItem('plaid.language', 'fr'));
  await page.goto(`/#/projects/${projectId}?tab=files`);
  await expect(page.getByText('0 Mo sur 100 octets utilisés')).toBeVisible();
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'guide.txt', mimeType: '', buffer: Buffer.alloc(101) });
  await expect(page.locator('[data-upload]')).toContainText(
    'guide.txt : Dépasse la limite de fichiers du projet (0 Mo sur 100 octets utilisés).',
  );
  await page.getByRole('button', { name: 'Modifier la limite' }).click();
  await expect(page.getByLabel('Réglage du serveur (5 Go)')).toBeVisible();
});
