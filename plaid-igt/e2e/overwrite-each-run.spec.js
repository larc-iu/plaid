import { test, expect, seedAuth } from './fixtures.js';
import { createScratchProject, makeClient } from './fixtureProject.js';

// A service's `overwrite` covers one run. The Auto-analyze dialog stays
// mounted on the Analyze tab and only opens and closes, and a tick there was
// still on at the next opening (REV-RERUN M3). The dialog labels it by what
// the step replaces, under Options, and says it on the step's line while
// Options is closed. A probe
// analysis service declaring `overwrite` is registered for the spec, in a
// throwaway project.

const PROBE = {
  serviceId: `e2e:overwrite-probe-${Date.now().toString(36)}`,
  serviceName: 'Overwrite probe',
  description: 'Proposes segmentation and glosses',
};

let client;
let projectId;
let documentId;
let registration;

test.beforeAll(async () => {
  client = makeClient();
  ({ projectId, documentId } = await createScratchProject({
    name: `overwrite each run ${Date.now()}`,
    docName: 'overwrite',
    body: 'uno dos tres',
  }));
  registration = client.messages.serve(
    projectId,
    PROBE,
    (_data, helper) => helper.error('not served'),
    {
      schemaVersion: 1,
      tasks: ['analyze'],
      writes: ['morphemes', 'glosses'],
      parameters: [
        {
          key: 'overwrite',
          label: 'Overwrite human-edited annotations',
          type: 'boolean',
          default: false,
        },
      ],
    },
  );
  await expect
    .poll(
      async () =>
        (await client.messages.discoverServices(projectId)).some(
          (s) => s.serviceId === PROBE.serviceId && s.online,
        ),
      { timeout: 15000 },
    )
    .toBe(true);
});

test.afterAll(async () => {
  registration?.stop();
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

async function openAutoAnalyze(page) {
  await page.getByRole('button', { name: /Auto-analyze/ }).click();
  const dialog = page.getByRole('dialog', { name: /Auto-analyze/ });
  await expect(dialog).toBeVisible();
  const step = dialog.getByRole('checkbox', { name: 'Segment and gloss' });
  await expect(step).toBeEnabled({ timeout: 15000 });
  await step.setChecked(true);
  await dialog
    .getByRole('group', { name: 'Segment and gloss' })
    .getByRole('button', { name: 'Options', exact: true })
    .click();
  return dialog;
}

test('Overwrite in Auto-analyze is off again each time the dialog opens', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });

  let dialog = await openAutoAnalyze(page);
  const overwrite = () =>
    dialog.getByRole('switch', { name: 'Replace analyses a person made, verified or copied' });
  await expect(overwrite()).not.toBeChecked();
  await overwrite().click();
  await expect(overwrite()).toBeChecked();
  // Options closed, the step's line says it.
  const fact = 'Replaces analyses a person made, verified or copied.';
  await expect(dialog).not.toContainText(fact);
  await dialog
    .getByRole('group', { name: 'Segment and gloss' })
    .getByRole('button', { name: 'Options', exact: true })
    .click();
  await expect(dialog.getByRole('group', { name: 'Segment and gloss' })).toContainText(fact);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  dialog = await openAutoAnalyze(page);
  await expect(overwrite()).not.toBeChecked();
});
