import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { createScratchProject, makeClient } from './fixtureProject.js';

// Trained models, as a program outside the app reports them: a status object
// in the project's config, which this spec writes itself (no trainer runs).
// A member sees the Models tab and the held-out mark, a maintainer flips the
// switch, and an analysis service that asks to be preferred is the one
// Auto-analyze starts on. A throwaway project, deleted afterwards.

const READER = { email: 'alpha-reader@x.com', password: 'alpha-pass-1' };
const STAMP = Date.now().toString(36);
const PLAIN = {
  serviceId: `e2e:aaa-plain-${STAMP}`,
  serviceName: 'Plain analyzer',
  description: 'Proposes segmentation and glosses',
};
const PREFERRED = {
  serviceId: `e2e:zzz-trained-${STAMP}`,
  serviceName: 'Trained here',
  description: 'Proposes segmentation and glosses',
};

let client;
let projectId;
let heldOutId;
const registrations = [];

const glossFieldId = (project) =>
  project.textLayers
    .flatMap((tl) => tl.tokenLayers || [])
    .flatMap((tl) => tl.spanLayers || [])
    .find((sl) => sl.name === 'Gloss' && sl.config?.igt?.scope === 'Morpheme').id;

test.beforeAll(async () => {
  client = makeClient();
  ({ projectId, documentId: heldOutId } = await createScratchProject({
    name: `trained models ${STAMP}`,
    docName: 'Frog story',
    body: 'uno dos tres',
  }));
  await client.documents.create(projectId, 'Pear story');
  const project = await client.projects.get(projectId);
  // Training starts off: a maintainer of this project turned it on.
  await client.projects.setConfig(projectId, 'igt', 'trainedModels', { enabled: true });
  await client.projects.setConfig(projectId, 'igt', 'trainedModelsStatus', {
    version: 1,
    checkedAt: '2026-12-12T03:30:00Z',
    fields: {
      [glossFieldId(project)]: {
        state: 'ready',
        eligibleSentences: 132,
        minimumSentences: 10,
        model: {
          serviceId: PREFERRED.serviceId,
          plugin: 'cwomp',
          trainedAt: '2026-12-12T03:12:09Z',
          trainSentences: 118,
          heldOutSentences: 14,
          wordAccuracy: 0.8125,
          heldOutWords: 96,
          heldOutCorrectWords: 78,
          split: 'document',
          heldOutDocuments: [heldOutId],
        },
      },
    },
  });
  const exists = await client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  await client.projects.addReader(projectId, READER.email);
});

test.afterAll(async () => {
  for (const r of registrations) r.stop();
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

const asReader = async (page) => {
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  await seedAuth(page, { token, userId: READER.email, displayName: READER.email, isAdmin: false });
};

const gloss = (page) => page.locator('li[data-field-id]').filter({ hasText: 'Gloss' });

test('a member reads the Models tab, with no switch', async ({ page }) => {
  await asReader(page);
  await page.goto(`/#/projects/${projectId}`);
  await page.getByTestId('tab-row-more').click();
  await page.getByRole('menuitem', { name: 'Models' }).click();
  await expect(page).toHaveURL(/\?tab=models/);

  const block = gloss(page);
  await expect(block.locator('[data-state]')).toHaveText('Ready');
  await expect(block).toContainText('on 118 sentences.');
  await expect(block).toContainText(
    'On 14 held-out sentences it analyzes 78 of 96 words correctly (81%).',
  );
  const link = block.getByRole('link', { name: 'Frog story' });
  await expect(link).toHaveAttribute('href', `#/projects/${projectId}/documents/${heldOutId}`);
  await expect(block.getByRole('link', { name: 'Pear story' })).toHaveCount(0);

  await expect(page.getByRole('switch')).toHaveCount(0);
  await expect(page.getByTestId('training-state')).toHaveText(
    'Models are trained on this project.',
  );
  // Nothing of the plumbing.
  await expect(page.locator('body')).not.toContainText(/cwomp|e2e:zzz/i);

  await link.click();
  await expect(page).toHaveURL(new RegExp(`/documents/${heldOutId}`));
});

test('a member sees the held-out mark in the Documents list', async ({ page }) => {
  await asReader(page);
  await page.goto(`/#/projects/${projectId}`);
  const row = (name) => page.getByRole('row').filter({ hasText: name });
  await expect(row('Frog story').locator('[data-held-out]')).toHaveText(/^Held out/);
  await expect(row('Pear story')).toBeVisible();
  await expect(row('Pear story').locator('[data-held-out]')).toHaveCount(0);
  await row('Frog story').locator('[data-held-out]').hover();
  await expect(page.getByRole('tooltip')).toHaveText(
    'Models are scored on this document and do not learn from it.',
  );
});

test('a maintainer turns training off and on again', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}?tab=models`);
  const sw = page.getByRole('switch');
  await expect(page.getByText('Train models on this project')).toBeVisible();
  await expect(page.getByText('Takes effect at the next training.')).toBeVisible();
  await expect(sw).toBeChecked();

  const stored = async () => (await client.projects.get(projectId)).config?.igt?.trainedModels;
  await sw.click();
  await expect(sw).not.toBeChecked();
  await expect.poll(stored).toEqual({ enabled: false });

  // A reader now reads it as off.
  const readerPage = await page.context().newPage();
  await asReader(readerPage);
  await readerPage.goto(`/#/projects/${projectId}?tab=models`);
  await expect(readerPage.getByTestId('training-state')).toHaveText('Model training is off.');
  await readerPage.close();

  await sw.click();
  await expect(sw).toBeChecked();
  await expect.poll(stored).toEqual({ enabled: true });
});

test('Auto-analyze starts on the service that asks to be preferred', async ({ page }) => {
  const serve = (info, extras) =>
    registrations.push(
      client.messages.serve(projectId, info, (_data, helper) => helper.error('not served'), {
        schemaVersion: 1,
        tasks: ['analyze'],
        ...extras,
      }),
    );
  serve(PLAIN, {});
  serve(PREFERRED, { preferWhenNoDefault: true });
  await expect
    .poll(
      async () =>
        (await client.messages.discoverServices(projectId)).filter(
          (s) => [PLAIN.serviceId, PREFERRED.serviceId].includes(s.serviceId) && s.online !== false,
        ).length,
      { timeout: 15000 },
    )
    .toBe(2);

  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${heldOutId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.getByRole('button', { name: /Auto-analyze/ }).click();
  const dialog = page.getByRole('dialog', { name: /Auto-analyze/ });
  const step = dialog.getByRole('checkbox', { name: /Propose segmentation and glosses/ });
  await expect(step).toBeEnabled({ timeout: 15000 });
  await step.setChecked(true);
  const section = dialog.locator('section').filter({ hasText: 'Propose segmentation and glosses' });
  await expect(section.getByRole('combobox')).toHaveText('Trained here');
});
