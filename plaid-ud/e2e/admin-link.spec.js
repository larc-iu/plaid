// Item 13.1: this app has no admin area of its own, and links to the one the
// server does have.
//
// The release jar always ships plaid-ud, plaid-igt and plaid-dict together on
// one server, so there is exactly one admin area and it is plaid-igt's. A
// second here would be a second answer to the same questions, which is why
// /admin/users is gone rather than kept in parallel.
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, readToken, CORE } from './fixtures.js';
import { headerAccount } from '../../plaid-ui/e2e/headerBand.js';

const READER = { email: 'admin-link-reader@x.com', password: 'admin-link-pass-1' };

test("an admin is offered the server's admin area, in the app that hosts it", async ({ page }) => {
  await seedAuth(page);
  await page.goto('/#/projects');

  // In the account menu.
  await headerAccount(page).click();
  const link = page.getByRole('menu').getByRole('menuitem', { name: 'Admin' });
  await expect(link).toBeVisible({ timeout: 15000 });

  // A full page load into the other app, not a router Link: VITE_IGT_URL names
  // it in development, and the jar's default is /igt.
  const href = await link.getAttribute('href');
  expect(href).toMatch(/\/#\/admin$/);
  expect(href).not.toMatch(/^#/);
});

test('this app no longer has a user administration page of its own', async ({ page }) => {
  await seedAuth(page);
  await page.goto('/#/admin/users');

  // The app rendered SOMETHING, so the absences below are the route being gone
  // and not a blank page or a crashed render, which used to satisfy them both.
  // What this route actually shows is the login screen, which is also why the
  // two absences alone proved nothing about user administration.
  await expect(page.getByText('Plaid UD').first()).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('heading', { name: 'Create user' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Create user/i })).toHaveCount(0);
});

test('a non-admin is not offered it', async ({ page }) => {
  // A real account that is not an admin, so the page is signed in and its
  // account menu opens.
  const admin = new PlaidClient(CORE, readToken().token);
  const exists = await admin.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  await seedAuth(page, { token, userId: READER.email, isAdmin: false });
  await page.goto('/#/projects');

  // The account button says the email until the profile has loaded, and the
  // name the server made from it ("admin-link-reader") after.
  await page
    .locator('header')
    .getByRole('button', { name: READER.email.split('@')[0] })
    .click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Profile' })).toBeVisible({ timeout: 15000 });
  await expect(menu.getByRole('menuitem', { name: 'Admin' })).toHaveCount(0);
});
