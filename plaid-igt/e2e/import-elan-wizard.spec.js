import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import {
  newElanProject,
  openWizard,
  chooseFiles,
  toReview,
  importAll,
  becomes,
} from './elanWizard.js';

// A small .eaf through the ELAN import wizard, both ways in: a new project,
// created by name and then filled by the wizard, and the same project again,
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

test('an .eaf goes through the wizard into a new project, then into the same project', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  projectId = await newElanProject(page, `elan wizard ${Date.now()}`);
  expect(await client.projects.listDocuments(projectId)).toEqual([]);

  await chooseFiles(page, [
    file('first.eaf', eaf('hola amigos', ['hola', 'amigos'], 'hi friends')),
  ]);
  const seen = [];
  await toReview(page, async (title) => {
    seen.push(title);
    if (title === 'Sentences') {
      await expect(page.getByRole('radio', { checked: true })).toHaveAccessibleName(/^tx/);
    }
    if (title === 'Words') {
      await expect(page.getByRole('radio', { checked: true })).toHaveAccessibleName(/^wd/);
    }
    if (title === 'Other tiers') {
      await expect(
        page.getByText('Imported as shown. Change a row only if it looks wrong.'),
      ).toBeVisible();
      await expect(becomes(page, 'ft')).toHaveValue('sentenceField');
      await expect(page.getByLabel('Field for ft', { exact: true })).toHaveValue('ft');
    }
  });
  expect(seen).toEqual(['Files', 'Sentences', 'Words', 'Other tiers']);
  await expect(page.getByRole('cell', { name: 'tx', exact: true })).toBeVisible();
  await importAll(page, 1);
  const [first] = await client.projects.listDocuments(projectId);
  expect(first.name).toBe('first');
  expect(await sentenceFields(client)).toContain('ft');

  // The same project again: its ft field is offered, and taken.
  await openWizard(page, projectId);
  await chooseFiles(page, [file('second.eaf', eaf('adios', ['adios'], 'bye'))]);
  await toReview(page, async (title) => {
    if (title === 'Other tiers') {
      await page.getByLabel('Field for ft', { exact: true }).selectOption('ft');
    }
  });
  await importAll(page, 1);
  const docs = await client.projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['first', 'second']);
  expect((await sentenceFields(client)).filter((n) => n === 'ft')).toHaveLength(1);
});

test('at 1100 pixels the review shows what each tier becomes, the preview wraps, and Enter goes on after a click', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto('about:blank');
  await seedAuth(page);
  await openWizard(page, projectId);
  const words = 'uno dos tres cuatro cinco seis siete ocho nueve diez once doce'.split(' ');
  await chooseFiles(page, [file('third.eaf', eaf(words.join(' '), words, 'many numbers'))]);
  // Next clicked, then Enter: the step's chosen answer has the focus.
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.locator('form h2')).toHaveText('Sentences');
  await page.keyboard.press('Enter');
  await expect(page.locator('form h2')).toHaveText('Words');
  await toReview(page);
  const box = await becomes(page, 'ft').boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(1100);
  const preview = page.getByRole('region', { name: 'Preview' });
  await expect(preview.getByText('doce', { exact: true })).toBeVisible();
  expect(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
