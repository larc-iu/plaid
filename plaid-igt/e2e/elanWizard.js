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

/**
 * Create a project from the Import from Praat or subtitles screen, which
 * opens the same import, and return its id.
 */
export const newPraatProject = async (page, name) => {
  await page.goto('/#/projects/import-praat-subtitles');
  await expect(page.getByRole('heading', { name: 'Import from Praat or subtitles' })).toBeVisible();
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Add documents from Praat or subtitles' }),
  ).toBeVisible({ timeout: 60_000 });
  return page.url().match(/projects\/([^/]+)\/import-praat-subtitles/)[1];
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

/**
 * Go on from the files to the structures of tiers, and set the tiers of
 * `sentences` to Sentences, then those of `spine` as it says (the words and
 * the morphemes), where they are not chosen, as a person does: the import
 * sets only what ELAN states, never which tier holds the sentences, the
 * words or the morphemes.
 */
export const toTable = async (
  page,
  sentences = ['tx'],
  spine = { wd: 'words', mb: 'morphemes' },
) => {
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('region', { name: 'In ELAN', exact: true })).toBeVisible();
  await choose(page, [...sentences.map((tier) => [tier, 'sentences']), ...Object.entries(spine)]);
};

/**
 * Each tier of `settings`, `[tier, becomes]`, not chosen yet set so, in
 * every structure's tab in turn, then back to the first.
 */
const choose = async (page, settings) => {
  const tabs = await page.getByRole('tab').count();
  for (let i = 1; i <= Math.max(1, tabs); i += 1) {
    if (tabs) await toStructure(page, i);
    for (const [tier, value] of settings) {
      for (const menu of await menus(page, tier).all()) {
        if ((await menu.inputValue()) !== '') continue;
        if (!(await menu.locator(`option[value="${value}"]`).count())) continue;
        await menu.selectOption(value);
      }
    }
  }
  if (tabs) await toStructure(page, 1);
};

/** The tab of structure `i`, by its label, which starts "Structure i". */
export const structureTab = (page, i) =>
  page.getByRole('tab', { name: new RegExp(`^Structure ${i}(?!\\d)`) });

/** Show structure `i`, its tab pressed, and wait for its drawing. */
export const toStructure = async (page, i) => {
  await structureTab(page, i).click();
  await expect(structureTab(page, i)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator(`[data-structure="${i}"]`)).toBeVisible();
};

/** Press Import and wait for the run to finish. */
export const importAll = async (page, count) => {
  const label = count === 1 ? 'Import 1 document' : `Import ${count} documents`;
  await page.getByRole('button', { name: label, exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
};

// A tier's line, by its key (settings.js tierKeys) or by its row name,
// which in these specs' files is one tier.
const lines = (page, tier) => page.locator(`[data-row-key="${tier}"], [data-row-name="${tier}"]`);

/**
 * Every menu of what a tier becomes in the structure shown: one at the end
 * of its first line, more where a file has several tiers that are one tier.
 */
export const menus = (page, tier) => lines(page, tier).locator('select[data-becomes]');

/** The menu of what a tier becomes, in the structure shown. */
export const becomes = (page, tier) => menus(page, tier).first();

/** The field-name box of a tier kept as a field, in the structure shown. */
export const fieldName = (page, tier) =>
  lines(page, tier).locator('input[aria-label^="Field name for"]').first();

/** The drawing of structure `i` of `n`, there while its tab is shown. */
export const structure = (page, i, n) =>
  page.getByRole('region', { name: `Structure ${i} of ${n}`, exact: true });

/**
 * An .eaf of one sentence with several top tiers, each with the tiers under
 * it: `trees` is `[{top, under: [names]}]`. Each top tier holds the sentence
 * "one two three", each tier under it one value of its own.
 */
export const treesEaf = (trees) => {
  const ref = (id, of, v) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const tiers = trees
    .map(({ top, under }, i) =>
      [
        `<TIER TIER_ID="${top}" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="top${i}" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>one two three</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>`,
        ...under.map(
          (name, j) =>
            `<TIER TIER_ID="${name}" LINGUISTIC_TYPE_REF="free" PARENT_REF="${top}">${ref(`u${i}_${j}`, `top${i}`, `${name} of ${top}`)}</TIER>`,
        ),
      ].join('\n'),
    )
    .join('\n');
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
${tiers}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
};
