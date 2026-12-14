import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, signInAdmin, CORE } from './fixtures.js';

// An admin posts an important announcement in Admin > Announcements, and
// another user sees it in a dialog once: OK, a reload, no dialog, and the
// announcement is in the bell's panel.

const READER = { email: 'announce-reader@x.com', password: 'announce-pass-1' };
const TITLE = `Server maintenance ${Date.now()}`;

let admin;

test.beforeAll(async () => {
  admin = new PlaidClient(CORE, readToken().token);
  const exists = await admin.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
});

// An important announcement left behind would open over every later spec.
test.afterAll(async () => {
  const all = await admin.announcements.list({ includeExpired: true });
  for (const a of all.filter((x) => x.title === TITLE)) await admin.announcements.delete(a.id);
});

test('an important announcement is shown to another user once, then stays in the bell', async ({
  page,
  browser,
}, testInfo) => {
  await seedAuth(page);
  await page.goto('/#/admin?tab=announcements');
  await page.getByRole('button', { name: 'New announcement' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Title').fill(TITLE);
  await form.locator('.guideline-editor__doc').click();
  await page.keyboard.type('The server is down on Friday from 9 to 10.');
  await form.getByRole('checkbox', { name: 'Show this to every user in a dialog' }).check();
  const posted = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/announcements'),
  );
  await form.getByRole('button', { name: 'Post' }).click();
  // In the list at once, and taken by the server.
  await expect(page.getByRole('row', { name: new RegExp(TITLE) })).toBeVisible();
  expect((await posted).status()).toBe(201);

  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    const reader = await context.newPage();
    const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
    await seedAuth(reader, { token, userId: READER.email, isAdmin: false });
    await reader.goto('/#/projects');

    const shown = reader.getByRole('dialog');
    await expect(shown).toBeVisible({ timeout: 15000 });
    await expect(shown.getByRole('heading', { name: TITLE })).toBeVisible();
    await expect(shown).toContainText('The server is down on Friday from 9 to 10.');
    const read = reader.waitForResponse(
      (r) =>
        r.request().method() === 'POST' && /\/api\/v1\/announcements\/[^/]+\/read$/.test(r.url()),
    );
    // Esc leaves it open. OK is not focused as it opens, Tab reaches it and
    // Enter presses it.
    const ok = shown.getByRole('button', { name: 'OK' });
    await expect(ok).not.toBeFocused();
    await reader.keyboard.press('Escape');
    await expect(shown).toBeVisible();
    await reader.keyboard.press('Tab');
    await expect(ok).toBeFocused();
    await reader.keyboard.press('Enter');
    await expect(shown).toHaveCount(0);
    expect((await read).status()).toBe(200);

    // Not again after a reload: the list is read, and no dialog opens.
    const listed = reader.waitForResponse(
      (r) => r.request().method() === 'GET' && /\/api\/v1\/announcements(\?|$)/.test(r.url()),
    );
    await reader.reload();
    await listed;
    const bell = reader.getByRole('banner').getByRole('button', { name: 'Notifications' });
    await expect(bell).toBeVisible();
    await expect(reader.getByRole('dialog')).toHaveCount(0);
    // Read, so the bell has no dot.
    await expect(bell.getByTestId('bell-unread')).toHaveCount(0);

    // The feed lists it, read, and opening it brings no dialog back.
    await bell.click();
    const row = reader
      .getByRole('list', { name: 'Notifications' })
      .getByRole('listitem')
      .filter({ hasText: TITLE });
    await expect(row).toBeVisible();
    await expect(row).not.toHaveAttribute('data-unread');
    await expect(reader.getByRole('button', { name: 'OK' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
