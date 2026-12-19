import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { newElanProject, chooseFiles, toTable, importAll, becomes } from './elanWizard.js';

// A top tier of ids, the text one to one below it and the words below it in
// time, as a DoReCo file has them, with made-up words. The sentences take
// their text from the words, the ids are kept in a field of their own, and
// the screen says so only in its line under Changes on import, never that
// the text comes from a tier. The project is deleted afterwards.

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

// ref set to the sentences and wd, in time under it, to the words, by
// hand. tx, on each sentence, follows from ELAN's own structure, and the
// sentences' text is chosen to come from the words.
const toTiers = async (page, name) => {
  await chooseFiles(page, [{ name, mimeType: 'text/xml', buffer: eaf }]);
  await toTable(page, ['ref']);
  await becomes(page, 'wd').selectOption('words');
  await expect(becomes(page, 'tx')).toHaveValue('onSentence');
  await page.getByLabel('Text of the sentences of ref', { exact: true }).selectOption('words');
};

const bodyOf = async (client, docId) => {
  const raw = await client.documents.get(docId, true);
  return raw.textLayers[0].text.body;
};

test('the text of a tier of ids is written from its words when chosen, and the screen says so in a counted line', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  projectId = await newElanProject(page, `elan text from ${Date.now()}`);
  await toTiers(page, 'k.eaf');
  // Folded to one line, which opens to one line for each kind.
  const fold = page.getByRole('button', { name: /^Changes on import \(\d+\)$/ });
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('1 sentence: text made by joining its words')).toHaveCount(0);
  await fold.click();
  const line = page.getByRole('button', { name: '1 sentence: text made by joining its words' });
  await line.click();
  await expect(line.locator('xpath=following-sibling::ul[1]')).toHaveText('ref · 1 · k.eaf');
  await importAll(page, 1);
  // The finished view says the same, the file named as before.
  await page.getByRole('button', { name: /^Changes on import \(\d+\)$/ }).click();
  const after = page.getByRole('button', { name: '1 sentence: text made by joining its words' });
  await after.click();
  await expect(after.locator('xpath=following-sibling::ul[1]')).toHaveText('ref · 1 · k.eaf');
  const [first] = await client.projects.listDocuments(projectId);
  expect(await bodyOf(client, first.id)).toBe('ko lotupa seri');
  // The ids are kept, as a sentence field of their own.
  const project = await client.projects.get(projectId);
  const sentenceLayer = project.textLayers
    .flatMap((t) => t.tokenLayers)
    .find((l) => roleOf(l) === 'sentence');
  expect(sentenceLayer.spanLayers.map((l) => l.name)).toEqual(
    expect.arrayContaining(['ref', 'tx']),
  );
});
