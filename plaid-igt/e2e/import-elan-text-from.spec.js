import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';

// A top tier of ids, the text one to one below it and the words below it in
// time, as a DoReCo file has them, with made-up words. Once the words are
// mapped, the sentence row says where its text comes from: from the words
// on a new project, with the ids kept in a field named on that row, then from
// the tier itself when the same file is added to it under another name. The
// project is deleted afterwards.

const eaf = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="300"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="600"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="ref"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="r1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t4"><ANNOTATION_VALUE>k01</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="tx" PARENT_REF="ref"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="x1" ANNOTATION_REF="r1"><ANNOTATION_VALUE>ko lotupa, seri.</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="wd" PARENT_REF="ref"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="w1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>ko</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="w2" TIME_SLOT_REF1="t2" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE>lotupa</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="w3" TIME_SLOT_REF1="t3" TIME_SLOT_REF2="t4"><ANNOTATION_VALUE>seri</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ref" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="tx" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="wd" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
</ANNOTATION_DOCUMENT>`);

let projectId = null;

test.afterAll(async () => {
  if (projectId) {
    await makeClient()
      .projects.delete(projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

// A tier's row, and its role menu: the last combobox of the row, after the
// text menu and field a sentence row has.
const rowOf = (page, tier) =>
  page.locator('div.flex.flex-col.gap-1', {
    has: page.locator('span.font-medium', { hasText: new RegExp(`^${tier}$`) }),
  });
const roleMenu = (page, tier) => rowOf(page, tier).getByRole('combobox').last();

const choose = async (page, menu, option) => {
  await menu.click();
  await page.getByRole('option', { name: option, exact: true }).click();
};

const mapWords = async (page, name) => {
  await page
    .locator('input[type="file"]')
    .setInputFiles([{ name, mimeType: 'text/xml', buffer: eaf }]);
  await expect(page.getByText('Preview')).toBeVisible();
  await choose(page, roleMenu(page, 'ref'), 'Sentences');
  await choose(page, roleMenu(page, 'tx'), 'Sentence field');
  await choose(page, roleMenu(page, 'wd'), 'Words');
};

const bodyOf = async (client, docId) => {
  const raw = await client.documents.get(docId, true);
  return raw.textLayers[0].text.body;
};

test('the text of a tier of ids is written from its words, or read from the tier when chosen', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  await page.goto('/#/projects/import-elan');
  await mapWords(page, 'k.eaf');
  await expect(page.getByLabel('Text of ref')).toHaveText('Text from the words');
  await page.getByLabel('Name for ref').fill('id');
  await page.getByLabel('Project name').fill(`elan text from ${Date.now()}`);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  const href = await page.getByRole('link', { name: 'Open project' }).getAttribute('href');
  projectId = href.split('/').pop();
  const [first] = await client.projects.listDocuments(projectId);
  expect(await bodyOf(client, first.id)).toBe('ko lotupa seri');
  // The ids are kept, as the sentence field named on their row.
  const project = await client.projects.get(projectId);
  const sentenceLayer = project.textLayers
    .flatMap((t) => t.tokenLayers)
    .find((l) => roleOf(l) === 'sentence');
  expect(sentenceLayer.spanLayers.map((l) => l.name)).toEqual(expect.arrayContaining(['id', 'tx']));

  // Added to the project, the same file read from the tier itself.
  await page.goto(`/#/projects/${projectId}/import-elan`);
  await expect(
    page.getByRole('heading', { name: 'Add documents from ELAN, Praat or subtitles' }),
  ).toBeVisible();
  await mapWords(page, 'k2.eaf');
  // Named after its tier, the kept field would be new, and the row says so
  // until the project's own field is picked.
  await expect(rowOf(page, 'ref').getByText('new field', { exact: true })).toBeVisible();
  await choose(page, rowOf(page, 'ref').getByRole('combobox').nth(1), 'id');
  await expect(rowOf(page, 'ref').getByText('new field', { exact: true })).toHaveCount(0);
  await choose(page, page.getByLabel('Text of ref'), 'Text from this tier');
  await expect(page.getByLabel('Text of ref')).toHaveText('Text from this tier');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  const second = (await client.projects.listDocuments(projectId)).find((d) => d.id !== first.id);
  expect(await bodyOf(client, second.id)).toBe('k01');
});
