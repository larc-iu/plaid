import fs from 'node:fs';
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { fileRow, filesTests, openFileMenu } from '../../plaid-ui/e2e/files.js';
import { mediaProject } from './mediaFixture.js';
import { createScratchProject, makeClient } from './fixtureProject.js';

// The Files tab in plaid-igt: the screen every app has, then what is this
// app's own (a recording is deleted on its document's Media tab), what a
// reader can do, and uploads that are slow, stopped or left behind.

const READER = { email: 'files-reader@x.com', password: 'files-pass-1' };
const filesOf = (projectId) => `/#/projects/${projectId}?tab=files`;

let plain;
let media;
let client;

test.beforeAll(async () => {
  client = makeClient();
  ({ projectId: plain } = await createScratchProject({
    name: `Files ${Date.now()}`,
    docName: 'text',
    body: 'nasu',
  }));
  media = await mediaProject({ name: 'nasu story', body: 'nasu', seconds: 2 });
});
test.afterAll(async () => {
  for (const id of [plain, media?.projectId]) if (id) await client.projects.delete(id);
});

test.describe('Files (IGT)', () => {
  filesTests({
    test,
    expect,
    seedAuth,
    client: () => client,
    projectId: () => plain,
    projectPath: (id) => `/#/projects/${id}`,
  });

  test('a recording leads to its Media tab and is not deleted here', async ({ page }) => {
    await seedAuth(page);
    await page.goto(filesOf(media.projectId));
    const row = fileRow(page, 'nasu story.wav');
    const menu = await openFileMenu(page, 'nasu story.wav');
    const refused = menu.getByRole('menuitem', { name: 'Delete' });
    await expect(refused).toContainText("Delete it on the document's Media tab.");
    // Playwright itself will not click what is marked disabled.
    await refused.click({ force: true });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await row.getByRole('link', { name: 'nasu story' }).click();
    await expect(page).toHaveURL(new RegExp(`/documents/${media.documentId}\\?tab=media`));
    expect(await client.files.list(media.projectId)).toHaveLength(1);
  });

  test('a reader downloads, and can change nothing', async ({ page }) => {
    const known = await client.users.get(READER.email).then(
      () => true,
      () => false,
    );
    if (!known) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
    await client.projects.addReader(media.projectId, READER.email);
    const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
    await seedAuth(page, { token, userId: READER.email, isAdmin: false });

    await page.goto(filesOf(media.projectId));
    await expect(fileRow(page, 'nasu story.wav')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upload' })).toHaveCount(0);
    await expect(page.getByText(/of 5 GB used/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change limit' })).toHaveCount(0);
    const menu = await openFileMenu(page, 'nasu story.wav');
    await expect(menu.getByRole('menuitem')).toHaveText(['Download']);
    const downloading = page.waitForEvent('download');
    await menu.getByRole('menuitem').click();
    expect((await downloading).suggestedFilename()).toBe('nasu story.wav');
  });

  test('a file dropped on the list is uploaded, and one dropped beside it is refused', async ({
    page,
  }, testInfo) => {
    const path = testInfo.outputPath('dropped.txt');
    fs.writeFileSync(path, 'dropped');
    await seedAuth(page);
    await page.goto(filesOf(media.projectId));
    await expect(fileRow(page, 'nasu story.wav')).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    const drop = async ({ x, y }) => {
      const data = { items: [], files: [path], dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await cdp.send('Input.dispatchDragEvent', { type, x, y, data });
      }
    };
    // A drop sent this way never opens the file, as a person's would, so the
    // page's answer to it is read.
    await page.evaluate(() =>
      window.addEventListener('dragover', (e) => {
        window.lastDrag = [e.defaultPrevented, e.dataTransfer.dropEffect];
      }),
    );
    const { height } = page.viewportSize();
    await drop({ x: 20, y: height - 20 });
    expect(await page.evaluate(() => window.lastDrag)).toEqual([true, 'none']);
    const box = await page.getByText('1 file', { exact: true }).boundingBox();
    await drop({ x: box.x + 2, y: box.y + 2 });
    await expect(fileRow(page, 'dropped.txt')).toBeVisible();
    const files = await client.files.list(media.projectId);
    expect(files.map((f) => f.name)).toEqual(['dropped.txt', 'nasu story.wav']);
    await client.files.delete(files[0].id);
  });

  test('a slow upload shows its progress, goes on while the page is left, and stops on Cancel', async ({
    page,
  }) => {
    await seedAuth(page);
    await page.goto(filesOf(plain));
    await expect(page.getByRole('button', { name: 'Upload' })).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    // 8 MB at 1 MB a second, both of them one after the other.
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: 1_000_000,
    });
    const big = (name) => ({ name, mimeType: 'audio/wav', buffer: Buffer.alloc(8_000_000, 1) });
    await page.locator('input[type="file"]').setInputFiles([big('kept.wav'), big('stopped.wav')]);
    const bar = page.getByRole('progressbar', { name: 'Upload progress' });
    await expect
      .poll(async () => Number(await bar.getAttribute('aria-valuenow')))
      .toBeGreaterThan(5);
    const line = (name) => page.locator('[data-upload]', { hasText: name });
    await expect(line('stopped.wav')).toContainText('Waiting');

    await page.getByRole('tab', { name: 'Documents' }).click();
    await expect(page.locator('[data-upload]')).toHaveCount(0);
    await page.goBack();
    await expect(line('stopped.wav')).toBeVisible();
    await expect(fileRow(page, 'kept.wav')).toBeVisible({ timeout: 20_000 });

    await expect(line('stopped.wav')).toContainText(/[KM]B of 8\.0 MB/, { timeout: 5000 });
    await line('stopped.wav').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('[data-upload]')).toHaveCount(0);
    // Longer than the whole upload would have taken.
    await page.waitForTimeout(10_000);
    const names = (await client.files.list(plain)).map((f) => f.name);
    expect(names).toContain('kept.wav');
    expect(names).not.toContain('stopped.wav');
    await page.reload();
    await expect(fileRow(page, 'kept.wav')).toBeVisible();
    await expect(fileRow(page, 'stopped.wav')).toHaveCount(0);
  });
});
