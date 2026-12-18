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

// A top tier of ids, the text one to one below it and the words below it in
// time, as a DoReCo file has them, with made-up words. With the words
// mapped, the review's sentence row says where its text comes from: from the
// words on a new project, with the ids kept in a field named on that row,
// then, when the same file is added under another name with "Text from this
// tier" chosen, still from the words: the words are not in the ids, and a
// word is never placed on text it does not match. The project is deleted
// afterwards.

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

// The wizard's questions: ref the sentences, wd the words, tx a sentence
// field.
const mapWords = async (page, name) => {
  await chooseFiles(page, [{ name, mimeType: 'text/xml', buffer: eaf }]);
  await toReview(page, async (title) => {
    if (title === 'Sentences') await page.getByRole('radio', { name: /^ref/ }).check();
    if (title === 'Words') await page.getByRole('radio', { name: /^wd/ }).check();
  });
  await expect(becomes(page, 'ref')).toHaveValue('utterance');
  await expect(becomes(page, 'wd')).toHaveValue('word');
  await expect(becomes(page, 'tx')).toHaveValue('sentenceField');
};

const bodyOf = async (client, docId) => {
  const raw = await client.documents.get(docId, true);
  return raw.textLayers[0].text.body;
};

test('the text of a tier of ids is written from its words, even with the tier chosen', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  projectId = await newElanProject(page, `elan text from ${Date.now()}`);
  await mapWords(page, 'k.eaf');
  await expect(page.getByLabel('Text of ref')).toHaveValue('words');
  await page.getByLabel('Field for ref').fill('id');
  await importAll(page, 1);
  const [first] = await client.projects.listDocuments(projectId);
  expect(await bodyOf(client, first.id)).toBe('ko lotupa seri');
  // The ids are kept, as the sentence field named on their row.
  const project = await client.projects.get(projectId);
  const sentenceLayer = project.textLayers
    .flatMap((t) => t.tokenLayers)
    .find((l) => roleOf(l) === 'sentence');
  expect(sentenceLayer.spanLayers.map((l) => l.name)).toEqual(expect.arrayContaining(['id', 'tx']));

  // Added to the project with the tier's text chosen: still the words'.
  await openWizard(page, projectId);
  await mapWords(page, 'k2.eaf');
  await page.getByLabel('Field for ref').selectOption('id');
  await page.getByLabel('Text of ref').selectOption('tier');
  await expect(page.getByLabel('Text of ref')).toHaveValue('tier');
  await importAll(page, 1);
  const second = (await client.projects.listDocuments(projectId)).find((d) => d.id !== first.id);
  expect(await bodyOf(client, second.id)).toBe('ko lotupa seri');
});
