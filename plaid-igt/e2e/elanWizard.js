import { expect } from './fixtures.js';

// Goes through the ELAN import as a person does. A new project is created by
// name first, and the import then opens inside it.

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

/** Open the ELAN import of a project, freshly read. */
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

/** Go on from the files to the one screen of tiers. */
export const toTable = async (page) => {
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'In ELAN', exact: true })).toBeVisible();
};

/** Press Import and wait for the run to finish. */
export const importAll = async (page, count) => {
  const label = count === 1 ? 'Import 1 document' : `Import ${count} documents`;
  await page.getByRole('button', { name: label, exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
};

/** The menu of what a tier becomes. */
export const becomes = (page, tier) => page.getByLabel(`${tier} becomes`, { exact: true });

/** The field-name box of a tier kept as a field. */
export const fieldName = (page, tier) => page.getByLabel(`Field name for ${tier}`, { exact: true });
