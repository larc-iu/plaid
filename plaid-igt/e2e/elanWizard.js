import { expect } from './fixtures.js';

// Steps through the ELAN import wizard as a person does. A new project is
// created by name first, and the wizard then opens inside it.

const STEP_LIMIT = 20;

/** Create a project from the New project from ELAN screen and return its id. */
export const newElanProject = async (page, name) => {
  await page.goto('/#/projects/import-elan');
  await expect(page.getByRole('heading', { name: 'New project from ELAN' })).toBeVisible();
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Add documents from ELAN' })).toBeVisible({
    timeout: 60_000,
  });
  return page.url().match(/projects\/([^/]+)\/import-elan/)[1];
};

/** Open the wizard of a project, freshly read. */
export const openWizard = async (page, projectId) => {
  await page.goto(`/#/projects/${projectId}/import-elan`);
  // A fresh read of the project: the screen plans from what it read, and a
  // change made since refuses the import (409) by design.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Add documents from ELAN' })).toBeVisible();
};

/** Read files in the Files step and wait until they are read. */
export const chooseFiles = async (page, files) => {
  await page.locator('input[type="file"]').setInputFiles(files);
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
};

/** The title of the step on screen. */
export const stepTitle = (page) => page.locator('form h2').first();

// The title with the line under it: two steps may share a title, as the
// Sentences of two layouts do, but never both.
const stepHeader = (page) => stepTitle(page).locator('..');

/**
 * Press Next until the Review step, calling `onStep(title)` on each step
 * before it is left, so a spec can answer a question on the way.
 */
export const toReview = async (page, onStep = async () => {}) => {
  for (let i = 0; i < STEP_LIMIT; i += 1) {
    const title = await stepTitle(page).textContent();
    if (title === 'Review') return;
    await onStep(title);
    const header = await stepHeader(page).textContent();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(stepHeader(page)).not.toHaveText(header);
  }
  throw new Error('the wizard never reached Review');
};

/** Press Import on the Review step and wait for the run to finish. */
export const importAll = async (page, count) => {
  const label = count === 1 ? 'Import 1 document' : `Import ${count} documents`;
  await page.getByRole('button', { name: label, exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
};

/** The review's menu of what a tier becomes. */
export const becomes = (page, tier) => page.getByLabel(`What ${tier} becomes`, { exact: true });
