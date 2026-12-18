import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { newElanProject, openWizard, chooseFiles, toTable, importAll } from './elanWizard.js';

// Add documents from ELAN records the project's languages from tier names that
// declare one (FieldWorks' `Text-txt-abc`) when the project names none, over
// the record as it read it. Through the screen, on a project whose record is
// there and empty (as Settings saves one with nothing typed), then on one
// whose record names a language and no code, which stays as it is. The
// project is deleted afterwards.

const eaf = (tierId, utterance) =>
  Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="${tierId}" LINGUISTIC_TYPE_REF="u"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>${utterance}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="u" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);

const EMPTY = { name: '', glottocode: '', iso639P3: '', tag: '', latitude: null, longitude: null };

let projectId = null;

test.afterAll(async () => {
  if (projectId) {
    await makeClient()
      .projects.delete(projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

const addFile = async (page, name, tierId) => {
  await openWizard(page, projectId);
  await chooseFiles(page, [{ name, mimeType: 'text/xml', buffer: eaf(tierId, 'ama sipa') }]);
  await toTable(page, [tierId]);
  await importAll(page, 1);
};

test('Add documents from ELAN records the languages its tiers declare, keys as the app reads them', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  projectId = await newElanProject(page, `elan languages ${Date.now()}`);
  await chooseFiles(page, [
    { name: 'first.eaf', mimeType: 'text/xml', buffer: eaf('Transcription', 'ama') },
  ]);
  await toTable(page, ['Transcription']);
  await importAll(page, 1);

  // A record there and empty: the tiers' language is recorded over it.
  await client.projects.setConfig(projectId, 'igt', 'languages', { object: EMPTY, meta: EMPTY });
  await addFile(page, 'second.eaf', 'Text-txt-abc');
  const recorded = (await client.projects.get(projectId)).config.igt.languages;
  expect(recorded.object).toMatchObject({ tag: 'abc', iso639P3: 'abc' });
  expect(Object.keys(recorded.object)).not.toContain('iso639-p3');

  // A record that names a language and no code stays as it is.
  const named = { object: { ...EMPTY, name: 'Lake' }, meta: EMPTY };
  await client.projects.setConfig(projectId, 'igt', 'languages', named);
  await addFile(page, 'third.eaf', 'Text-txt-abc');
  expect((await client.projects.get(projectId)).config.igt.languages).toEqual(named);
});
