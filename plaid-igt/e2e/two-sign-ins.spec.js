import { test, expect, signInAdmin, CORE } from './fixtures.js';
import { createScratchProject } from './fixtureProject.js';

// One browser, two people: Ada signs out in one tab and Bob signs in there,
// while another tab of Ada's stands open. No request of that tab may carry
// Ada's token again, and it must not end Bob's sign-in. Accounts of its own,
// since the seeded sign-in is written again at every load.

const PASSWORD = 'two-sign-ins-pass-1';
const run = Date.now();
const ADA = `ada-${run}@example.com`;
const BOB = `bob-${run}@example.com`;
const CY = `cy-${run}@example.com`;
let admin;
let projectId;

test.beforeAll(async () => {
  admin = await signInAdmin(CORE);
  for (const id of [ADA, BOB]) await admin.users.create(id, PASSWORD, id === ADA);
  ({ projectId } = await createScratchProject({ name: 'Ada’s own', docName: 'One', body: 'a b.' }));
  await admin.projects.addMaintainer(projectId, ADA);
});
test.afterAll(async () => {
  await admin.projects.delete(projectId).catch(() => {});
  for (const id of [ADA, BOB, CY]) await admin.users.delete(id).catch(() => {});
});

const signIn = async (page, email) => {
  await page.goto('/#/login');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/#\/projects/);
};
const account = (page) => page.locator('header button[aria-haspopup="menu"]').last();
const signOut = async (page) => {
  await account(page).click();
  // The page reloads as it leaves, after what it keeps for the login is gone.
  const reloaded = page.waitForEvent('load');
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await reloaded;
  await expect(page.getByLabel('Email address')).toBeVisible();
};
const userOf = (authorization) => {
  const payload = (authorization || '').replace('Bearer ', '').split('.')[1];
  return payload ? JSON.parse(Buffer.from(payload, 'base64url').toString())['user/id'] : null;
};
// Who each API request of `page` is sent as, once its own first reads are done.
const senders = async (page) => {
  await page.waitForLoadState('networkidle');
  const seen = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/')) seen.push(userOf(r.headers().authorization));
  });
  return seen;
};
const storedUser = (page) => page.evaluate(() => localStorage.getItem('userId'));

test('a tab left open is signed out with the others, and the next person’s sign-in stays', async ({
  context,
  page,
}) => {
  await signIn(page, ADA);
  const left = await context.newPage();
  await left.goto(`/#/projects/${projectId}/general`);
  await expect(left.locator('#project-name')).toHaveValue('Ada’s own');

  const sent = await senders(left);
  await signOut(page);
  await expect(left.getByLabel('Email address')).toBeVisible();
  await signIn(page, BOB);
  await left.goto('/#/projects');
  await left.reload();
  await expect(account(left)).toContainText(`bob-${run}`);
  await expect(left.getByText('Ada’s own')).toHaveCount(0);
  expect(sent).not.toContain(ADA);
  expect(await storedUser(page)).toBe(BOB);
});

test('typed text keeps the tab, which sends nothing until its own person signs in again', async ({
  context,
  page,
}) => {
  await signIn(page, ADA);
  const left = await context.newPage();
  await left.goto(`/#/projects/${projectId}/general`);
  const name = left.locator('#project-name');
  await expect(name).toHaveValue('Ada’s own');
  await name.fill('Ada’s renamed');

  const sent = await senders(left);
  await signOut(page);
  await expect(left.getByText('Your sign-in is no longer valid.')).toBeVisible();
  await signIn(page, BOB);
  const save = left.locator('form', { has: name }).getByRole('button', { name: 'Save' });
  await save.click();
  await expect(save).toBeEnabled();
  await expect(name).toHaveValue('Ada’s renamed');
  expect((await admin.projects.get(projectId)).name).toBe('Ada’s own');
  expect(sent).not.toContain(ADA);
  expect(sent).not.toContain(BOB);
  expect(await storedUser(page)).toBe(BOB);

  await signOut(page);
  await signIn(page, ADA);
  await expect(left.getByText('Your sign-in is no longer valid.')).toHaveCount(0);
  await save.click();
  await expect.poll(async () => (await admin.projects.get(projectId)).name).toBe('Ada’s renamed');
});

test('an invite redeemed in one tab takes the others to the new account', async ({
  context,
  page,
}) => {
  await signIn(page, ADA);
  const left = await context.newPage();
  await left.goto('/#/projects');
  await expect(account(left)).toContainText(`ada-${run}`);
  const { code } = await admin.invites.create({ grantAdmin: true });
  const sent = await senders(left);
  await page.goto(`/#/invite/${code}`);
  await page.locator('#invite-email').fill(CY);
  await page.locator('#invite-password').fill(PASSWORD);
  await page.locator('#invite-confirm').fill(PASSWORD);
  await page.locator('#invite-confirm').press('Enter');
  await expect(account(left)).toContainText(`cy-${run}`, { timeout: 15_000 });
  expect(sent).not.toContain(ADA);
  expect(await storedUser(page)).toBe(CY);
});

test('Admin taken away shows at the next load, and a deactivated account is signed out', async ({
  page,
}) => {
  await signIn(page, ADA);
  await account(page).click();
  await expect(page.getByRole('menuitem', { name: 'Admin' })).toBeVisible();
  await page.keyboard.press('Escape');
  await admin.users.update(ADA, undefined, undefined, false);
  await page.reload();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('isAdmin'))).toBe('false');
  await account(page).click();
  await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Admin' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await admin.users.delete(ADA);
  await page.reload();
  await expect(page.getByLabel('Email address')).toBeVisible();
});
