import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import {
  newElanProject,
  openWizard,
  chooseFiles,
  toTable,
  importAll,
  becomes,
  fieldName,
  treesEaf,
} from './elanWizard.js';

// A small .eaf through the ELAN import, both ways in: a new project, created
// by name and then filled by the import, and the same project again,
// where the translation tier goes into the field the first import made. The
// project is deleted afterwards.

const eaf = (sentence, words, translation) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const wd = words.map((w, i) => ref(`w${i}`, 'a1', w, i ? `w${i - 1}` : null)).join('');
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>${sentence}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="words" PARENT_REF="tx">${wd}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="free" PARENT_REF="tx">${ref('f1', 'a1', translation)}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="words" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
};

const file = (name, buffer) => ({ name, mimeType: 'text/xml', buffer });

let projectId = null;

test.afterAll(async () => {
  if (projectId) {
    await makeClient()
      .projects.delete(projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

const sentenceFields = async (client) => {
  const project = await client.projects.get(projectId);
  return project.textLayers
    .flatMap((t) => t.tokenLayers)
    .find((l) => roleOf(l) === 'sentence')
    .spanLayers.map((l) => l.name);
};

test('an .eaf goes through the one screen into a new project, then into the same project', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  projectId = await newElanProject(page, `elan import ${Date.now()}`);
  expect(await client.projects.listDocuments(projectId)).toEqual([]);

  await chooseFiles(page, [
    file('first.eaf', eaf('hola amigos', ['hola', 'amigos'], 'hi friends')),
  ]);
  await toTable(page);
  await expect(becomes(page, 'tx')).toHaveValue('sentences');
  await expect(becomes(page, 'wd')).toHaveValue('words');
  await expect(becomes(page, 'ft')).toHaveValue('onSentence');
  await expect(fieldName(page, 'ft')).toHaveValue('ft');
  await expect(page.getByRole('region', { name: 'In Plaid' }).getByText('amigos')).toBeVisible();
  await importAll(page, 1);
  // Done, the focus is on Open project, never the breadcrumb or the page
  // (RP6 M12).
  await expect(page.getByRole('link', { name: 'Open project' })).toBeFocused();
  const [first] = await client.projects.listDocuments(projectId);
  expect(first.name).toBe('first');
  expect(await sentenceFields(client)).toContain('ft');

  // The same project again: its ft field is the name, and taken.
  await openWizard(page, projectId);
  await chooseFiles(page, [file('second.eaf', eaf('adios', ['adios'], 'bye'))]);
  await toTable(page);
  await expect(fieldName(page, 'ft')).toHaveValue('ft');
  await importAll(page, 1);
  const docs = await client.projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['first', 'second']);
  expect((await sentenceFields(client)).filter((n) => n === 'ft')).toHaveLength(1);
});

test('at 1000 pixels each tier’s Becomes control is on screen, the preview wraps, and the keyboard reaches them', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto('about:blank');
  await seedAuth(page);
  await openWizard(page, projectId);
  const words = 'uno dos tres cuatro cinco seis siete ocho nueve diez once doce'.split(' ');
  await chooseFiles(page, [file('third.eaf', eaf(words.join(' '), words, 'many numbers'))]);
  await toTable(page);
  const box = await becomes(page, 'ft').boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(1000);
  // A sentence that fits is drawn whole: the time line does not scroll.
  const line = page.locator('[style*="--track"]');
  expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const preview = page.getByRole('region', { name: 'In Plaid' });
  await expect(preview.getByText('doce', { exact: true })).toBeVisible();
  expect(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // The keyboard reaches each row's Becomes control, past the speaker of
  // the row above.
  await becomes(page, 'wd').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('button[data-speaker-open][title="Speaker of wd"]')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(becomes(page, 'ft')).toBeFocused();
});

test('browser Back from the table goes to the Files step with the files kept, and Forward comes back', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('about:blank');
  await seedAuth(page);
  await openWizard(page, projectId);
  await chooseFiles(page, [file('fourth.eaf', eaf('uno dos', ['uno', 'dos'], 'one two'))]);
  await toTable(page);
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
  await expect(page.getByText('fourth.eaf')).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('region', { name: 'Tiers', exact: true })).toBeVisible();
  await expect(becomes(page, 'ft')).toBeVisible();
  // The name box shows a whole name: it is as wide as what it holds.
  const box = fieldName(page, 'ft');
  if (await box.count()) {
    expect(await box.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test('a link that leaves the import asks first, and No keeps the files and settings', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('about:blank');
  await seedAuth(page);
  await openWizard(page, projectId);
  await chooseFiles(page, [file('fifth.eaf', eaf('uno dos', ['uno', 'dos'], 'one two'))]);
  await toTable(page);
  await becomes(page, 'ft').selectOption('out');
  const crumb = page.getByRole('navigation').getByRole('link').last();
  await crumb.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByText('Leave import?')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(becomes(page, 'ft')).toHaveValue('out');
  await crumb.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave' }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));
});

test('the browser’s Back out of the Files step asks first, and Cancel keeps the files', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('about:blank');
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}`);
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByRole('dialog').getByText('Import from ELAN', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Add documents from ELAN' })).toBeVisible();
  await chooseFiles(page, [file('sixth.eaf', eaf('uno dos', ['uno', 'dos'], 'one two'))]);
  // A held Back never finishes, so the test does not wait for it.
  page.goBack().catch(() => {});
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByText('Leave import?')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('sixth.eaf')).toBeVisible();
  await expect(page).toHaveURL(/import-elan/);
  page.goBack().catch(() => {});
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave' }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));
});

test('scrolled, the Import card stays below the app’s header', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('about:blank');
  await seedAuth(page);
  await openWizard(page, projectId);
  const under = Array.from({ length: 12 }, (_, i) => `n${i}`);
  await chooseFiles(page, [
    file(
      'many.eaf',
      treesEaf([
        { top: 'tx', under },
        { top: 'tx2', under: under.map((n) => `${n}b`) },
      ]),
    ),
  ]);
  await toTable(page);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const heading = page.getByRole('heading', { name: 'Import', exact: true });
  const box = await heading.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(56);
});
