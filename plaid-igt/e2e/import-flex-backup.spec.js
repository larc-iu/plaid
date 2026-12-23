import { test, expect, seedAuth, collectClientErrors } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { LEZGI, haveLezgi, madeUpBackup } from './flexBackups.js';

// A project made from a FieldWorks backup through the page a person uses,
// then a second one adding the same backup's lexicon to the first one's
// ("Add to a lexicon you maintain"). The import is planned in the page and
// sent by POST /imports (import/flex/plan.js), so this is the part only a
// live core can check: that the plan is taken, and that the second import
// borrows the lexicon and reuses the senses already in it. The made-up
// backup's one text, and then one text of the Lezgi backup, a large local
// file, where it is there (flexBackups.js). The projects are deleted
// afterwards.

test.describe.configure({ timeout: 300_000 });

const made = [];

test.afterAll(async () => {
  const client = makeClient();
  // The borrower first: the lexicon's home goes last.
  for (const id of made.reverse()) await client.projects.delete(id).catch(() => {});
});

const importOneText = async (page, backup, { name, existing = null }) => {
  // By way of another page, so a screen left showing a finished run is made afresh.
  await page.goto('/#/projects/new');
  await page.goto('/#/projects/import');
  await page.locator('input[type="file"]').setInputFiles(backup);
  const projectName = page.getByLabel('Project name');
  await projectName.waitFor({ state: 'visible', timeout: 120_000 });
  await projectName.fill(name);
  // The first text alone.
  await page.getByRole('button', { name: 'none', exact: true }).click();
  await page
    .locator('label')
    .filter({ hasText: /sentences? · / })
    .first()
    .getByRole('checkbox')
    .check();
  if (existing) {
    await page.getByRole('radio', { name: /Add to a lexicon you maintain/ }).check();
    await page.getByLabel('Existing lexicon').selectOption(existing);
  }
  await page.getByRole('button', { name: 'Import 1 text' }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 180_000,
  });
  const href = await page.getByRole('link', { name: 'Open project' }).getAttribute('href');
  const id = href.split('/').pop();
  made.push(id);
  return id;
};

/** The item every link of the project's one document names. */
const linkedItems = async (client, projectId) => {
  const [doc] = await client.projects.listDocuments(projectId);
  const read = await client.documents.get(doc.id, true);
  return read.textLayers
    .flatMap((tl) => tl.tokenLayers)
    .flatMap((kl) => kl.vocabs ?? [])
    .flatMap((v) => v.vocabLinks ?? [])
    .map((l) => l.vocabItem?.id ?? l.vocabItem);
};

const twoImports = async (page, { backup, items }) => {
  const diag = collectClientErrors(page);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  // A new lexicon: every entry of the backup, its senses under their
  // entries, and the text's morphemes linked to them.
  const first = await importOneText(page, backup, { name: `flex backup ${Date.now()}` });
  const home = await client.projects.get(first);
  expect(home.vocabs).toHaveLength(1);
  // The project opens: no import record is left on it.
  expect(home.config?.igt?.import).toBeUndefined();
  const lexicon = await client.vocabLayers.get(home.vocabs[0].id, true);
  items(lexicon.items);
  expect(lexicon.items.some((i) => i.metadata?.parent)).toBe(true);
  expect(lexicon.config.igt.fields.gloss).toMatchObject({ role: 'gloss' });
  expect(lexicon.config.igt.import).toBeUndefined();
  const links = await linkedItems(client, first);
  expect(links.length).toBeGreaterThan(0);

  // The same text again, into that lexicon: every sense is there already, so
  // nothing is added, and the links name the entries the first import made.
  const second = await importOneText(page, backup, {
    name: `flex backup again ${Date.now()}`,
    existing: lexicon.id,
  });
  const borrower = await client.projects.get(second);
  expect(borrower.vocabs.map((v) => v.id)).toEqual([lexicon.id]);
  const after = await client.vocabLayers.get(lexicon.id, true);
  expect(after.items.length).toBe(lexicon.items.length);
  const again = await linkedItems(client, second);
  expect(again.length).toBe(links.length);
  expect(new Set(again)).toEqual(new Set(links));

  // A user who has never rebound a key has no keymap entry, and reading it 404s.
  const failures = diag.failures.filter((f) => !f.url.includes('/data/igt%3Akeymap'));
  expect.soft(failures, 'no API failures').toEqual([]);
};

test('a project from a backup, and a second adding to its lexicon', async ({ page }) => {
  await twoImports(page, {
    backup: madeUpBackup(),
    items: (found) =>
      // Six entries, and "nela" with its two senses under it.
      expect(found.map((i) => i.form).sort()).toEqual([
        'ilo',
        'ka',
        'kolu',
        'nela',
        'nela',
        'nela',
        'sawé',
        'tami',
      ]),
  });
});

test('the same with the Lezgi backup', async ({ page }) => {
  test.skip(!haveLezgi(), 'Lezgi backup not on this machine');
  await twoImports(page, {
    backup: LEZGI,
    items: (found) => expect(found.length).toBeGreaterThan(1000),
  });
});
