// The Files tab, driven in whichever app is running it: upload, download,
// rename and delete. One screen serves every app, so the test of the screen is
// here, and each app's spec supplies its project and its path.

import { openTab } from './tabs.js';

/** The row of a file, by its name. */
export const fileRow = (page, name) =>
  page.locator('tbody tr', { has: page.getByRole('button', { name, exact: true }) });

/** The menu of a file, opened. */
export const openFileMenu = async (page, name) => {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
  return page.getByRole('menu');
};

export const filesTests = ({
  test,
  expect,
  seedAuth,
  // () => a PlaidClient authenticated as the test user.
  client,
  // () => the project the tab is opened on.
  projectId,
  // The path of the project itself, given its id.
  projectPath,
}) => {
  const names = async () => (await client().files.list(projectId())).map((f) => f.name).sort();

  test.beforeEach(async ({ page }) => {
    for (const f of await client().files.list(projectId())) await client().files.delete(f.id);
    await seedAuth(page);
  });

  test('a file is uploaded, downloaded, renamed and deleted', async ({ page }) => {
    await page.goto(projectPath(projectId()));
    await openTab(page, 'Files');
    await expect(page.getByText('No files.')).toBeVisible();

    await page.locator('input[type="file"]').setInputFiles([
      {
        name: 'style “guide” é.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Leipzig rules.'),
      },
      { name: 'data.bin', mimeType: '', buffer: Buffer.alloc(300_000, 7) },
    ]);
    await expect(page.getByText('2 files uploaded.')).toBeVisible();
    await expect(page.locator('[data-upload]')).toHaveCount(0);
    await expect(fileRow(page, 'data.bin')).toContainText('300 KB');

    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'style “guide” é.txt', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('style “guide” é.txt');
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toBe('Leipzig rules.');

    // Typed straight after the menu, with no wait for the box: no key is lost.
    await (await openFileMenu(page, 'data.bin')).getByText('Rename').click();
    await page.keyboard.type('scans');
    await page.keyboard.press('Enter');
    await expect(fileRow(page, 'scans.bin')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Actions for scans.bin' })).toBeFocused();
    await expect.poll(names).toEqual(['scans.bin', 'style “guide” é.txt']);

    // By the keyboard alone: the menu, Delete, and the question. Focus goes to
    // the file after it.
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Delete' }).waitFor();
    await page.keyboard.press('End');
    // The menu moves its focus a moment after the key.
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toContainText('scans.bin');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).press('Enter');
    await expect(fileRow(page, 'scans.bin')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Actions for style “guide” é.txt' }),
    ).toBeFocused();
    await expect.poll(names).toEqual(['style “guide” é.txt']);
  });
  test('an admin sets the limit, and a file over it is refused before it is sent', async ({
    page,
  }) => {
    const id = projectId();
    await client().files.create(id, new Blob([Buffer.alloc(400_000)]), { name: 'scans.bin' });
    await page.goto(projectPath(id));
    await openTab(page, 'Files');
    await expect(page.getByText('400 KB of 5 GB used')).toBeVisible();

    await page.getByRole('button', { name: 'Change limit' }).click();
    const dialog = page.getByRole('dialog');
    // Tabbed through to Save, the choice stays as it was.
    await dialog.getByLabel('Server setting (5 GB)').focus();
    for (let i = 0; i < 4; i += 1) await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeFocused();
    await expect(dialog.getByLabel('Server setting (5 GB)')).toBeChecked();
    await dialog.getByLabel('Limit unit').selectOption('MB');
    await dialog.getByLabel('Limit size').fill('0.5');
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('400 KB of 500 KB used')).toBeVisible();

    const sent = [];
    page.on('request', (r) => r.method() === 'POST' && sent.push(r.url()));
    const file = (name, size) => ({ name, mimeType: '', buffer: Buffer.alloc(size) });
    await page
      .locator('input[type="file"]')
      .setInputFiles([file('big.bin', 100_001), file('small.bin', 50_000)]);
    await expect(page.locator('[data-upload]', { hasText: 'big.bin' })).toContainText(
      "big.bin: Over the project's file limit (400 KB of 500 KB used).",
    );
    await expect(page.getByText('450 KB of 500 KB used')).toBeVisible();
    expect(sent.filter((url) => /\/files(\?|$)/.test(url))).toHaveLength(1);
    expect(await names()).toEqual(['scans.bin', 'small.bin']);

    await page.getByRole('button', { name: 'Change limit' }).click();
    await dialog.getByLabel('No limit').check();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('450 KB used')).toBeVisible();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(fileRow(page, 'big.bin')).toBeVisible();

    await page.getByRole('button', { name: 'Change limit' }).click();
    await dialog.getByLabel('Server setting (5 GB)').check();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('550 KB of 5 GB used')).toBeVisible();
    expect((await client().projects.get(id)).fileUsage).toEqual({
      usedBytes: 550_001,
      maxBytes: 5_000_000_000,
      ownLimit: false,
    });
  });
};
