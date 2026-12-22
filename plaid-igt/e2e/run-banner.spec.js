import PlaidClient, { PRODUCTS, ROLES, TASKS, cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';

// A run's progress shows in one banner over the document (Luke, 2026-11-12),
// its dialog closes when it starts, and its opener turns. Leaving the
// document stops Auto-analyze after the step in flight, and coming back names
// the steps that did not run.
//
// The translation step is a service this spec serves itself, which reports
// progress and then holds its answer until the spec lets it go, so the run is
// as long as the spec needs. The step after it is a linking service of the
// spec's own, which answers at once (with none, linking is no step, and
// Auto-analyze has no built-in step). Throwaway document in the "E2E IGT
// Fixture" project, deleted afterwards.

const BODY = 'alpha beta gamma';
const SERVICE = {
  serviceId: `e2e-run-banner-${Date.now().toString(36)}`,
  serviceName: 'Banner probe',
  description: 'Holds a translation request until the spec lets it go.',
};

let client;
let projectId;
let documentId;
let registration;
let linking;
const LINKER = {
  serviceId: `e2e-run-banner-link-${Date.now().toString(36)}`,
  serviceName: 'Banner linker',
  description: 'Links nothing.',
};
// The requests the service has been sent and not answered, and their helpers.
const held = [];
// Whether the linking service holds its answer too.
let linkHeld = false;

const waitFor = async (check, what, ms = 15000) => {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
  const full = await client.projects.get(projectId);
  const textLayer = full.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const created = await client.documents.create(projectId, `run-banner ${Date.now()}`);
  documentId = created.id;
  await client.texts.create(textLayer.id, documentId, BODY);
  const raw = await client.documents.get(documentId, true);
  const TEXT = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE).text.id;
  const words = [...BODY.matchAll(/\S+/g)].map((m) => ({
    begin: m.index,
    end: m.index + m[0].length,
  }));
  await client.tokens.bulkCreate([
    { tokenLayerId: layer(ROLES.SENTENCE).id, text: TEXT, begin: 0, end: cpLength(BODY) },
  ]);
  await client.tokens.bulkCreate(
    words.map((w) => ({ tokenLayerId: layer(ROLES.WORD).id, text: TEXT, ...w })),
  );

  registration = client.messages.serve(
    projectId,
    SERVICE,
    (_data, helper) =>
      new Promise((resolve) => {
        helper.progress(40, 'Translating sentence 1 of 1');
        held.push({ helper, resolve });
      }),
    { tasks: [TASKS.TRANSLATE], writes: [PRODUCTS.TRANSLATION] },
  );
  linking = client.messages.serve(
    projectId,
    LINKER,
    (_data, helper) => {
      if (!linkHeld) return helper.complete({ linked: 0 });
      helper.progress(10, 'Linking');
      return new Promise((resolve) => held.push({ helper, resolve }));
    },
    { tasks: [TASKS.LINK_VOCAB] },
  );
  await expect
    .poll(
      async () => {
        const online = (await client.messages.discoverServices(projectId)).filter((s) => s.online);
        return [SERVICE, LINKER].every((x) => online.some((s) => s.serviceId === x.serviceId));
      },
      { timeout: 15000 },
    )
    .toBe(true);
});

test.afterAll(async () => {
  for (const h of held.splice(0)) h.resolve(h.helper.complete({ sentencesWritten: 0 }));
  registration?.stop();
  linking?.stop();
  if (documentId) await client.documents.delete(documentId).catch(() => {});
  for (const { serviceId } of [SERVICE, LINKER]) {
    await client.messages.discardService(projectId, serviceId).catch(() => {});
    // The id is new every run, so its claim is let go as well, or one more
    // offline service is listed on the fixture project after every run
    // (FLK3-8). Refused (409) until the channel has closed.
    await expect
      .poll(
        () =>
          client.messages.releaseService(projectId, serviceId).then(
            () => 'released',
            (e) => (e.status === 409 ? 'connected' : 'none held'),
          ),
        { timeout: 15000 },
      )
      .not.toBe('connected');
  }
});

// Let the oldest held request answer.
const answer = (data = { sentencesWritten: 0 }) => {
  const h = held.shift();
  h.helper.complete(data);
  h.resolve();
};

// Let the oldest held request fail, as a service reports its own error.
const failHeld = (message) => {
  const h = held.shift();
  h.helper.error(message);
  h.resolve();
};

const toasts = (page) => page.locator('[data-sonner-toast]');

// Every toast text seen over `ms`, sampled: a toast may come and go.
const toastsOver = async (page, ms) => {
  const seen = new Set();
  const until = Date.now() + ms;
  while (Date.now() < until) {
    for (const t of await toasts(page).allInnerTexts()) seen.add(t);
    await page.waitForTimeout(100);
  }
  return [...seen];
};

// Translate, then link. The analysis step is off: no analysis service of
// this spec's is online, and another spec's on the shared fixture project
// (popover-scroll's probe) would otherwise add a step (FLK3-5).
const open = async (page, steps = { translate: true, analyze: false, link: true }) => {
  if (page.url() !== 'about:blank') await page.goto('about:blank');
  await seedAuth(page);
  await page.addInitScript(
    (chosen) => localStorage.setItem('plaid_igt_auto_analyze_steps', JSON.stringify(chosen)),
    steps,
  );
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
};

const opener = (page) => page.locator('.igt-toolbar__btn', { hasText: 'Auto-analyze' });
const banner = (page) => page.locator('[data-run-banner]');

const start = async (page) => {
  await opener(page).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(SERVICE.serviceName);
  await dialog.getByRole('button', { name: 'Run 2 steps', exact: true }).click();
  await waitFor(() => held.length === 1, 'the translation request');
};

test('the banner shows the run, its dialog closes on Run and its opener turns', async ({
  page,
}) => {
  await open(page);
  await start(page);

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(banner(page)).toBeVisible();
  await expect(banner(page)).toHaveAttribute('data-tone', 'info');
  await expect(banner(page)).toContainText('Auto-analyze');
  await expect(banner(page)).toContainText('Editing paused.');
  await expect(banner(page).locator('ol li')).toHaveText(['Translate', 'Link to lexicon entries']);
  await expect(banner(page).getByRole('status')).toHaveText(
    'Step 1 of 2. Translating sentence 1 of 1',
  );
  await expect(banner(page).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '20');
  await expect(banner(page).getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(opener(page)).toBeDisabled();

  answer();
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 });
  await expect(opener(page)).toBeEnabled();
});

test('leaving the document stops Auto-analyze after the step in flight, and coming back names the rest', async ({
  page,
}) => {
  await open(page);
  await start(page);
  await expect(banner(page)).toBeVisible();

  // Inside the app: the project's documents.
  await page.goto(`/#/projects/${projectId}`);
  await expect(banner(page)).toHaveCount(0);
  // The step in flight was not cancelled.
  expect(held).toHaveLength(1);

  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await expect(banner(page)).toBeVisible({ timeout: 15000 });
  await expect(banner(page)).toContainText('Auto-analyze');
  await expect(opener(page)).toBeDisabled();

  answer();
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 });
  await expect(
    page.locator('[data-sonner-toast]', { hasText: 'Link to lexicon entries did not run.' }),
  ).toBeVisible();
  // Said once: the page that was left says nothing of the step (REV-RUN-1).
  await page.waitForTimeout(1000);
  await expect(toasts(page)).toHaveCount(1);
});

// REV-RUN-1: the page that was left announced the step wherever the person
// had gone. What the step came to is said once, on the document.
test('a step that answers while the document is away is said once, on coming back', async ({
  page,
}) => {
  await open(page);
  await start(page);
  await expect(banner(page)).toBeVisible();

  await page.goto(`/#/projects/${projectId}`);
  await expect(banner(page)).toHaveCount(0);
  answer();
  // The answer reaches the page that was left in well under this.
  expect(await toastsOver(page, 3000)).toEqual([]);

  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await expect(
    toasts(page).filter({ hasText: 'Link to lexicon entries did not run.' }),
  ).toBeVisible({
    timeout: 15000,
  });
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 });
  await page.waitForTimeout(1000);
  await expect(toasts(page)).toHaveCount(1);
});

test('a step that fails while the document is away is said once, as a failure, on coming back', async ({
  page,
}) => {
  await open(page);
  await start(page);
  await expect(banner(page)).toBeVisible();

  await page.goto(`/#/projects/${projectId}`);
  await expect(banner(page)).toHaveCount(0);
  failHeld('The model is not loaded');
  expect(await toastsOver(page, 3000)).toEqual([]);

  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await expect(toasts(page)).toHaveText(
    [/Translate failed: The model is not loaded\. Link to lexicon entries did not run\./],
    { timeout: 15000 },
  );
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 });
});

test('reloading mid-run asks first, and the reloaded page rejoins the run', async ({ page }) => {
  await open(page);
  await start(page);
  await expect(banner(page)).toBeVisible();

  const asked = [];
  page.on('dialog', async (d) => {
    asked.push(d.type());
    await d.accept();
  });
  await page.reload();
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  expect(asked).toEqual(['beforeunload']);
  await expect(banner(page)).toBeVisible({ timeout: 15000 });
  expect(held).toHaveLength(1);

  answer();
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 });
});

// H-SERVICES-4: the second tab said the later steps did not run while the
// first was running them, and let the document be edited.
test('a second tab on the document follows the run to its end', async ({ page, context }) => {
  await open(page);
  await start(page);
  const second = await context.newPage();
  await open(second);
  await expect(banner(second)).toContainText('Translating sentence 1 of 1', { timeout: 15000 });

  linkHeld = true;
  answer();
  await waitFor(() => held.length === 1, 'the linking request');
  await expect(banner(second)).toContainText('Linking', { timeout: 15000 });
  await expect(opener(second)).toBeDisabled();
  expect(await toastsOver(second, 1500)).toEqual([]);

  linkHeld = false;
  answer({ linked: 0 });
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 });
  await expect(banner(second)).toHaveCount(0, { timeout: 15000 });
  expect(await toastsOver(second, 1500)).toEqual([]);
  await second.close();
});

// H-SERVICES-7: only the step's failure was said.
test('a step that fails names the steps after it that did not run', async ({ page }) => {
  await open(page);
  await start(page);
  failHeld('The model is not loaded');
  await expect(toasts(page).filter({ hasText: 'The model is not loaded' })).toBeVisible();
  await expect(
    toasts(page).filter({ hasText: 'Link to lexicon entries did not run.' }),
  ).toBeVisible();
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 });
});
