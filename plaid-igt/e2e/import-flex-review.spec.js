import { test, expect, seedAuth } from './fixtures.js';
import { getFixture } from './fixtureProject.js';
import { LEZGI, haveLezgi, madeUpBackup } from './flexBackups.js';

// The FLEx import review screen: upload a backup, check the Lexicon card (new
// lexicon with an editable name, or an existing one the user maintains) and
// the opt-in Lexicon fields card. Nothing is imported. The made-up backup, and
// then the Lezgi one, a large local file, where it is there (flexBackups.js).

test.describe.configure({ timeout: 180_000 });

/** `project`: the name the backup gives. `counts`: what its note is on. */
const review = async (page, { backup, project: named, counts }) => {
  // The fixture project's own "IGT Lexicon": its home is a project this user
  // maintains, so it is offered.
  const { project } = await getFixture();
  const lexicon = project.vocabs.find((v) => v.name === 'IGT Lexicon' && v.project === project.id);
  await page.goto('about:blank');
  await seedAuth(page);
  await page.goto('/#/projects/import');
  await page.locator('input[type="file"]').setInputFiles(backup);
  await page.getByLabel('Project name').waitFor({ state: 'visible', timeout: 120_000 });
  await expect(page.getByLabel('Project name')).toHaveValue(named);

  // New lexicon by default, named after the project, and renamable.
  const newRadio = page.getByRole('radio', { name: 'Create a new lexicon' });
  await expect(newRadio).toBeChecked();
  const name = page.getByLabel('Lexicon name');
  await expect(name).toHaveValue(`${named} Lexicon`);
  await page.getByLabel('Project name').fill('Qusar');
  await expect(name).toHaveValue('Qusar Lexicon'); // follows the project until edited
  await name.fill('Qusar dictionary');
  await page.getByLabel('Project name').fill('Qusar 2');
  await expect(name).toHaveValue('Qusar dictionary');
  const importBtn = page.getByRole('button', { name: /^Import/ });
  await expect(importBtn).toBeEnabled();
  await name.fill('   ');
  await expect(importBtn).toBeDisabled();
  await name.fill('Qusar dictionary');

  // Existing lexicon: only ones whose project this user maintains (admin sees
  // all), and the button waits for a choice.
  const existingRadio = page.getByRole('radio', { name: /Add to a lexicon you maintain/ });
  await expect(existingRadio).toBeEnabled();
  await existingRadio.check();
  await expect(name).toHaveCount(0);
  await expect(importBtn).toBeDisabled();
  const select = page.getByLabel('Existing lexicon');
  await select.selectOption(lexicon.id);
  await expect(importBtn).toBeEnabled();
  await newRadio.check();
  await expect(name).toHaveValue('Qusar dictionary');

  // The other FLEx lexicon fields, with counts, every one ticked to start:
  // the file has values for each, and dropping them is the opt-in.
  const card = page
    .locator('div', { has: page.getByText('Lexicon fields', { exact: true }) })
    .last();
  const note = card.getByRole('checkbox', { name: /Socio Linguistics Note/ });
  await expect(note).toBeChecked();
  await expect(card.getByText(/Socio Linguistics Note/)).toBeVisible();
  for (const count of counts) await expect(card.getByText(count)).toBeVisible();
  await note.uncheck();
  await expect(note).not.toBeChecked();
};

test('review screen: lexicon destination + opt-in lexicon fields', async ({ page }) => {
  await review(page, { backup: madeUpBackup(), project: 'Lake', counts: [/1 sense\b/] });
});

test('the same with the Lezgi backup', async ({ page }) => {
  test.skip(!haveLezgi(), 'Lezgi backup not on this machine');
  await review(page, {
    backup: LEZGI,
    project: 'Lezgi-Qusar dialect',
    counts: [/54 senses/, /16 entries/],
  });
});
