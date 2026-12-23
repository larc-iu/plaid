// Every app's header spec: the band across the top, which is meant to be one
// band in every app (plaid-ui's AppShell draws it).
//
// It had drifted once already, plaid-ud carrying the account as three bare text
// buttons at a smaller size than plaid-igt's with Sign out a stray click away
// from Profile, and the two specs that caught that were written apart: each
// asserted half of the arrangement, so neither app was covered by what the
// other knew. The shared look is `headerItem` and `UserButton` in this package,
// so the assertions belong together.
//
// It imports nothing. This file sits outside both apps and can resolve neither
// Playwright nor `@larc-iu/plaid-client` from here, so `test`, `expect` and
// `seedAuth` come in as arguments.

const headerBand = (page) => page.locator('header');
// By its place, the last menu of the band, and not by the name on it: a load
// reads the account again, so the name is the server's, not the one seeded.
export const headerAccount = (page) =>
  headerBand(page).locator('button[aria-haspopup="menu"]').last();

export const headerBandTests = ({
  test,
  expect,
  seedAuth,
  // A screen every signed-in reader can reach, where the band is drawn.
  landing = '/#/projects',
  // What the reader is left with after picking Sign out. plaid-igt cannot say:
  // its logout reloads the page, and `seedAuth` primes the session again on
  // every load, so the app comes straight back signed in.
  signOut,
  // The nav on the left of the band: `{ rightOf }` names a destination the
  // bell must sit to the right of. Every app has one, since every app links
  // its guide there.
  nav = { rightOf: 'Guide' },
  // The file name of this app's user guide on the docs site.
  guide,
}) => {
  const band = headerBand;
  const account = headerAccount;

  test.describe('the header band', () => {
    test('links this app’s own user guide, in a new tab', async ({ page }) => {
      await seedAuth(page);
      await page.goto(landing);
      const link = band(page).locator('nav').getByRole('link', { name: 'Guide' });
      await expect(link).toBeVisible({ timeout: 15000 });
      await expect(link).toHaveAttribute('href', new RegExp(`/${guide}$`));
      await expect(link).toHaveAttribute('target', '_blank');
    });

    test('stays at the top of the window down a long page', async ({ page }) => {
      await seedAuth(page);
      await page.goto(landing);
      await expect(account(page)).toBeVisible({ timeout: 15000 });
      await expect(band(page)).toHaveCSS('position', 'sticky');
    });

    test('signing out is inside the account, not beside it', async ({ page }) => {
      await seedAuth(page);
      await page.goto(landing);
      await expect(account(page)).toBeVisible({ timeout: 15000 });
      await expect(band(page).getByRole('button', { name: 'Sign out' })).toHaveCount(0);

      await account(page).click();
      const menu = page.getByRole('menu');
      await expect(menu.getByRole('menuitem', { name: /Profile/ })).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: /Sign out/ })).toBeVisible();
      await signOut(page, menu);
    });

    test('Admin is in the account menu, a link, and not in the band', async ({ page }) => {
      // Administration is the server's, not this project's and not this
      // screen's, so it sits with the account rather than among the app's own
      // destinations.
      await seedAuth(page);
      await page.goto(landing);
      await expect(account(page)).toBeVisible({ timeout: 15000 });
      await expect(band(page).getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0);

      await account(page).click();
      const admin = page.getByRole('menu').getByRole('menuitem', { name: 'Admin' });
      await expect(admin).toBeVisible();
      expect(await admin.evaluate((el) => el.tagName)).toBe('A');
      await expect(admin).toHaveAttribute('href', /#\/admin$/);
    });

    test('the bell sits on the right of the band, left of the account', async ({ page }) => {
      await seedAuth(page);
      await page.goto(landing);
      const bell = band(page).getByRole('button', { name: /^Notifications/ });
      await expect(bell).toBeVisible({ timeout: 15000 });

      const [b, acct, bar] = await Promise.all([
        bell.boundingBox(),
        account(page).boundingBox(),
        band(page).boundingBox(),
      ]);
      expect(b.x).toBeGreaterThan(bar.x + bar.width / 2);
      expect(b.x + b.width).toBeLessThanOrEqual(acct.x + 1);
      if (nav) {
        const last = await band(page).getByRole('link', { name: nav.rightOf }).boundingBox();
        expect(b.x).toBeGreaterThan(last.x + last.width);
      }
    });
  });
};
