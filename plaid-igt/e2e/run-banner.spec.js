import PlaidClient, { ROLES, TASKS, cpLength } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture, roleOf } from './fixtureProject.js';

// A run's progress shows in one banner over the document (Luke, 2026-11-12),
// its dialog closes when it starts, and its opener turns. Leaving the
// document stops Auto-analyze after the step in flight, and coming back names
// the steps that did not run.
//
// The translation step is a service this spec serves itself, which reports
// progress and then holds its answer until the spec lets it go, so the run is
// as long as the spec needs. Throwaway document in the "E2E IGT Fixture"
// project, deleted afterwards.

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
// The requests the service has been sent and not answered, and their helpers.
const held = [];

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
    { tasks: [TASKS.TRANSLATE] },
  );
  await expect
    .poll(
      async () =>
        (await client.messages.discoverServices(projectId)).some(
          (s) => s.serviceId === SERVICE.serviceId && s.online,
        ),
      { timeout: 15000 },
    )
    .toBe(true);
});

test.afterAll(async () => {
  for (const h of held.splice(0)) h.resolve(h.helper.complete({ sentencesWritten: 0 }));
  registration?.stop();
  if (documentId) await client.documents.delete(documentId).catch(() => {});
  await client.messages.discardService(projectId, SERVICE.serviceId).catch(() => {});
  // The id is new every run, so its claim is let go as well, or one more
  // offline service is listed on the fixture project after every run
  // (FLK3-8). Refused (409) until the channel has closed.
  await expect
    .poll(
      () =>
        client.messages.releaseService(projectId, SERVICE.serviceId).then(
          () => 'released',
          (e) => (e.status === 409 ? 'connected' : 'none held'),
        ),
      { timeout: 15000 },
    )
    .not.toBe('connected');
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

// Translate, then copy, by default. The analysis step is off: no analysis
// service of this spec's is online, and another spec's on the shared fixture
// project (popover-scroll's probe) would otherwise add a step (FLK3-5).
const open = async (page, steps = { translate: true, copy: true, analyze: false, link: false }) => {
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
  await expect(banner(page).locator('ol li')).toHaveText([
    'Translate',
    'Copy unambiguous analyses',
  ]);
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
    page.locator('[data-sonner-toast]', { hasText: 'Copy unambiguous analyses did not run.' }),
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
    toasts(page).filter({ hasText: 'Copy unambiguous analyses did not run.' }),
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
    [/Translate failed: The model is not loaded\. Copy unambiguous analyses did not run\./],
    { timeout: 15000 },
  );
  await expect(banner(page)).toHaveCount(0, { timeout: 15000 });
});

// REV-RUN-3: leaving during a built-in step said "Stopped partway" on the
// page the person went to, and nothing on the document. The copy step's read
// of the project's analyses is held here, so the step is in flight. A linking
// service of this test's own is the step after it, online for this test only:
// with none, linking is no step.
test('a built-in step left in flight says nothing away, and coming back names the steps that did not run', async ({
  page,
}) => {
  const linker = {
    serviceId: `e2e-run-banner-link-${Date.now().toString(36)}`,
    serviceName: 'Banner linker',
    description: 'Links nothing.',
  };
  const linking = client.messages.serve(
    projectId,
    linker,
    (_data, helper) => helper.complete({ linked: 0 }),
    { tasks: [TASKS.LINK_VOCAB] },
  );
  await expect
    .poll(
      async () =>
        (await client.messages.discoverServices(projectId)).some(
          (s) => s.serviceId === linker.serviceId && s.online,
        ),
      { timeout: 15000 },
    )
    .toBe(true);
  try {
    await builtinLeftInFlight(page);
  } finally {
    linking.stop();
    await client.messages.discardService(projectId, linker.serviceId).catch(() => {});
    await expect
      .poll(
        () =>
          client.messages.releaseService(projectId, linker.serviceId).then(
            () => 'released',
            (e) => (e.status === 409 ? 'connected' : 'none held'),
          ),
        { timeout: 15000 },
      )
      .not.toBe('connected');
  }
});

async function builtinLeftInFlight(page) {
  await open(page, { translate: false, copy: true, analyze: false, link: true });
  let release;
  const released = new Promise((r) => (release = r));
  let reads = 0;
  await page.route('**/api/v1/query**', async (route) => {
    reads += 1;
    await released;
    await route.continue();
  });
  await opener(page).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Run 2 steps', exact: true }).click();
  await expect(banner(page)).toContainText('Copy unambiguous analyses');
  await waitFor(() => reads > 0, "the copy step's read");

  await page.goto(`/#/projects/${projectId}`);
  await expect(banner(page)).toHaveCount(0);
  release();
  expect(await toastsOver(page, 3000)).toEqual([]);

  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await expect(toasts(page)).toHaveText(
    [/^Auto-analyze\s*Link to lexicon entries did not run\.$/],
    {
      timeout: 15000,
    },
  );
  await expect(banner(page)).toHaveCount(0);
}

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
