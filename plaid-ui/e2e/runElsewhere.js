// A service run whose document is left, driven in whichever app is running it
// (the hooks are plaid-ui's: useServiceRun, useAwayRuns, useResumedRun). The
// result is said once, on the page the person is on as the run ends, with a
// link to the document, and not again on the document (Luke, 2026-12-23). One
// that ends with the app closed is said once, as the document is next opened.
//
// The service is a stub this spec serves itself, which holds each request
// until the test answers it. No model runs.

export const runElsewhereTests = ({
  test,
  expect,
  seedAuth,
  // () => a PlaidClient authenticated as the test user.
  client,
  // (client) => { projectId, documentId }, a document the run can start on.
  target,
  // The extras the stub declares: its task, and what it writes.
  extras,
  // The run's opener, and the button in its dialog that starts it.
  opener,
  startName = opener,
  // Anything the page needs before the run can start.
  prepare = async () => {},
  // The page of the document the run starts on, and another page of the app.
  documentPath,
  elsewherePath,
  // The counts the stub answers with, and what the app says of them.
  result,
  said,
  // The run, or the step of it, as a failure names it.
  failedName = opener,
}) => {
  const held = [];
  const service = {
    serviceId: `e2e-elsewhere-${Date.now().toString(36)}`,
    serviceName: 'Elsewhere probe',
    description: 'Holds a request until the spec answers it.',
  };
  let ids;
  let name;
  let registration;

  test.beforeAll(async () => {
    ids = await target(client());
    ({ name } = await client().documents.get(ids.documentId));
    registration = client().messages.serve(
      ids.projectId,
      service,
      (_data, helper) =>
        new Promise((resolve) => {
          helper.progress(40, 'Working');
          held.push((settle) => {
            settle(helper);
            resolve();
          });
        }),
      extras,
    );
    await expect
      .poll(
        async () =>
          (await client().messages.discoverServices(ids.projectId)).some(
            (s) => s.online && s.serviceId === service.serviceId,
          ),
        { timeout: 15000 },
      )
      .toBe(true);
  });

  test.afterAll(async () => {
    for (const settle of held.splice(0)) settle((helper) => helper.complete(result));
    registration?.stop();
    if (ids)
      await client()
        .messages.discardService(ids.projectId, service.serviceId)
        .catch(() => {});
  });

  const toasts = (page) => page.locator('[data-sonner-toast]');
  const openerOn = (page) => page.getByRole('button', { name: opener, exact: true });
  const banner = (page) => page.locator('[data-run-banner]');
  const go = (page, path) => page.goto(`/#${path(ids.projectId, ids.documentId)}`);

  // Start the run, and go to another page of the app while it is out.
  const startAndLeave = async (page) => {
    await seedAuth(page);
    await prepare(page);
    await go(page, documentPath);
    await openerOn(page).click({ timeout: 20000 });
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(service.serviceName);
    await dialog.getByRole('button', { name: startName, exact: true }).click();
    await expect(banner(page)).toBeVisible();
    await expect.poll(() => held.length).toBe(1);
    await go(page, elsewherePath);
    await expect(banner(page)).toHaveCount(0);
    await expect(toasts(page)).toHaveCount(0);
  };
  const answer = (settle) => held.shift()(settle);

  // The message, once, with a link that opens the document.
  const followed = async (page, words) => {
    await expect(toasts(page)).toHaveCount(1, { timeout: 15000 });
    await expect(toasts(page)).toContainText(words);
    const link = toasts(page).getByRole('link', { name, exact: true });
    await expect(link).toHaveAttribute('href', new RegExp(`^#/.*${ids.documentId}`));
    await link.click();
    await expect(page).toHaveURL(new RegExp(ids.documentId));
    await expect(openerOn(page)).toBeVisible({ timeout: 20000 });
    await expect(toasts(page)).toHaveCount(0);
    // Nor is it said again once the document has loaded.
    await page.waitForTimeout(1500);
    await expect(toasts(page)).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
  };

  test('a run that ends on another page says so there once, with a link', async ({ page }) => {
    await startAndLeave(page);
    answer((helper) => helper.complete(result));
    await expect(toasts(page)).toHaveAttribute('data-type', 'success');
    await followed(page, said);
  });

  test('a run that fails on another page says so there once, as a failure', async ({ page }) => {
    await startAndLeave(page);
    answer((helper) => helper.error('The model is not loaded'));
    await expect(toasts(page)).toHaveAttribute('data-type', 'error');
    await followed(page, `${failedName} failed: The model is not loaded.`);
  });

  test('a run the document was opened again for is said on it alone', async ({ page }) => {
    await startAndLeave(page);
    await go(page, documentPath);
    await expect(banner(page)).toBeVisible({ timeout: 15000 });
    answer((helper) => helper.complete(result));
    await expect(toasts(page)).toHaveCount(1, { timeout: 15000 });
    await expect(toasts(page)).toContainText(said);
    await expect(toasts(page).getByRole('link')).toHaveCount(0);
    await go(page, elsewherePath);
    await page.waitForTimeout(1500);
    expect(await toasts(page).count()).toBeLessThanOrEqual(1);
    await expect(toasts(page).getByRole('link')).toHaveCount(0);
  });

  test('after a reload on another page, a run is said if it was still going', async ({ page }) => {
    await startAndLeave(page);
    await page.reload();
    await expect.poll(() => page.evaluate(() => document.readyState)).toBe('complete');
    await page.waitForTimeout(1500);
    await expect(toasts(page)).toHaveCount(0);
    answer((helper) => helper.complete(result));
    await followed(page, said);
  });

  // Unobserved: the page that ran it is closed, and nothing else is open.
  for (const [ends, settle, type, words] of [
    ['ended', (helper) => helper.complete(result), 'success', said],
    [
      'failed',
      (helper) => helper.error('The model is not loaded'),
      'error',
      `${failedName} failed: The model is not loaded.`,
    ],
  ]) {
    test(`a run that ${ends} with the app closed is said once, as the document is opened`, async ({
      page,
      context,
    }) => {
      await startAndLeave(page);
      await page.close();
      answer(settle);
      const next = await context.newPage();
      await seedAuth(next);
      await next.waitForTimeout(1000);
      await go(next, elsewherePath);
      await next.waitForTimeout(1500);
      await expect(toasts(next)).toHaveCount(0);
      await go(next, documentPath);
      await expect(toasts(next)).toHaveCount(1, { timeout: 20000 });
      await expect(toasts(next)).toHaveAttribute('data-type', type);
      await expect(toasts(next)).toContainText(words);
      await expect(toasts(next).getByRole('link')).toHaveCount(0);
      await expect(banner(next)).toHaveCount(0);
      await next.reload();
      await expect(openerOn(next)).toBeEnabled({ timeout: 20000 });
      await next.waitForTimeout(2000);
      await expect(toasts(next)).toHaveCount(0);
      await expect(banner(next)).toHaveCount(0);
    });
  }
};
