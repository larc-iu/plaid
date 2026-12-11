import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';

// A batch of .eaf files that differ: the sentence tier is "Phrase" in two
// files and "utterance" in a third, and `w` divides the sentences into words
// in one file and translates them in another. Through both routes, a new
// project and Add ELAN documents into it, the review shows a row for each,
// says on each what the tier is in the other files, and imports every file.
// The project is deleted afterwards.

const eaf = (sentences, w = null) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const wTier =
    w === 'words'
      ? `<TIER TIER_ID="w" LINGUISTIC_TYPE_REF="words" PARENT_REF="${sentences}">${ref('w1', 'a1', 'hola')}${ref('w2', 'a1', 'amigos', 'w1')}</TIER>`
      : w === 'field'
        ? `<TIER TIER_ID="w" LINGUISTIC_TYPE_REF="free" PARENT_REF="${sentences}">${ref('w1', 'a1', 'hello friends')}</TIER>`
        : '';
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="${sentences}" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>hola amigos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
${wTier}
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

test('files whose tiers differ are a row each, and every file is imported', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  await page.goto('/#/projects/import-elan');
  await page
    .locator('input[type="file"]')
    .setInputFiles([
      file('a.eaf', eaf('Phrase', 'words')),
      file('b.eaf', eaf('Phrase', 'field')),
      file('c.eaf', eaf('utterance')),
    ]);
  await expect(page.getByText('Preview')).toBeVisible();
  await expect(
    page.getByText('In 1 other file, “utterance” is mapped to Sentences.'),
  ).toBeVisible();
  await expect(page.getByText('In 2 other files, “Phrase” is mapped to Sentences.')).toBeVisible();
  await expect(page.getByText('In 1 other file, “w” is mapped to Sentence field.')).toBeVisible();
  await expect(page.getByText('In 1 other file, “w” is mapped to Words.')).toBeVisible();
  // The files of a row, on demand.
  await page.getByRole('button', { name: 'in 2 of 3 files' }).click();
  await expect(page.getByText('a.eaf, b.eaf', { exact: true })).toBeVisible();
  await expect(page.getByText(/^3 documents · 3 sentences/)).toBeVisible();

  await page.getByLabel('Project name').fill(`elan differing ${Date.now()}`);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  const href = await page.getByRole('link', { name: 'Open project' }).getAttribute('href');
  projectId = href.split('/').pop();
  const docs = await client.projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['a', 'b', 'c']);

  // Added to the project: the same differences, each row with its own field.
  await page.goto(`/#/projects/${projectId}/import-elan`);
  await expect(
    page.getByRole('heading', { name: 'Add documents from ELAN, Praat or subtitles' }),
  ).toBeVisible();
  await page
    .locator('input[type="file"]')
    .setInputFiles([file('d.eaf', eaf('Phrase', 'field')), file('e.eaf', eaf('utterance'))]);
  await expect(page.getByText('Preview')).toBeVisible();
  await expect(
    page.getByText('In 1 other file, “utterance” is mapped to Sentences.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  expect((await client.projects.listDocuments(projectId)).map((d) => d.name).sort()).toEqual([
    'a',
    'b',
    'c',
    'd',
    'e',
  ]);
});
