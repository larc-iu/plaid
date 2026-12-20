import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { newElanProject, openWizard, chooseFiles, toTable, importAll } from './elanWizard.js';

// An .eaf whose only tier is the transcription, so the import takes it as
// the sentences and nothing divides it into words. Its words are made as the
// Tokenize tab makes them, under the rule of the project they go into: the
// preview shows them and core stores them, punctuation left out. Through both
// ways a person takes: a new project, then the same import into it after its
// rule is changed. The project is deleted afterwards.

const eaf = (utterances) => {
  const slots = utterances
    .flatMap((_, i) => [
      `<TIME_SLOT TIME_SLOT_ID="ts${2 * i + 1}" TIME_VALUE="${i * 1000}"/>`,
      `<TIME_SLOT TIME_SLOT_ID="ts${2 * i + 2}" TIME_VALUE="${i * 1000 + 900}"/>`,
    ])
    .join('');
  const anns = utterances
    .map(
      (u, i) =>
        `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${i + 1}" TIME_SLOT_REF1="ts${2 * i + 1}" TIME_SLOT_REF2="ts${2 * i + 2}"><ANNOTATION_VALUE>${u}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
    )
    .join('');
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots}</TIME_ORDER>
<TIER TIER_ID="Transcription" LINGUISTIC_TYPE_REF="u" PARTICIPANT="Ana">${anns}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="u" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);
};

let projectId = null;
let replaceProjectId = null;
let failProjectId = null;

test.afterAll(async () => {
  for (const id of [projectId, replaceProjectId, failProjectId]) {
    if (!id) continue;
    await makeClient()
      .projects.delete(id)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

// The words core holds for a document, in text order, sliced by code point.
const storedWords = async (client, docId) => {
  const raw = await client.documents.get(docId, true);
  const [textLayer] = raw.textLayers;
  const chars = [...textLayer.text.body];
  const words = textLayer.tokenLayers.find((l) => roleOf(l) === 'word').tokens;
  return words
    .slice()
    .sort((a, b) => a.begin - b.begin)
    .map((t) => chars.slice(t.begin, t.end).join(''));
};

// The preview's words, each the first line of its column.
const previewWords = (page) =>
  page.locator('section[aria-label="In Plaid"] ol > li > :first-child').allTextContents();

test('an .eaf with no word tier gets words without punctuation', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  // A new project: the rule every new project starts with.
  projectId = await newElanProject(page, `elan words ${Date.now()}`);
  await chooseFiles(page, [
    {
      name: 'story.eaf',
      mimeType: 'text/xml',
      buffer: eaf(["ama, k'a sipa. ¿tuni wari?", '(???) "puri", nina.']),
    },
  ]);
  await toTable(page, ['Transcription']);
  await expect.poll(() => previewWords(page)).toEqual(['ama', 'k', 'a', 'sipa', 'tuni', 'wari']);
  await expect(page.getByText(/^1 document · 2 sentences · 8 words ·/)).toBeVisible();
  await importAll(page, 1);
  const [story] = await client.projects.listDocuments(projectId);
  expect(await storedWords(client, story.id)).toEqual([
    'ama',
    'k',
    'a',
    'sipa',
    'tuni',
    'wari',
    'puri',
    'nina',
  ]);

  // The project now keeps the apostrophe as a letter, and documents added to
  // it are split by that.
  const project = await client.projects.get(projectId);
  const wordLayer = project.textLayers
    .flatMap((t) => t.tokenLayers)
    .find((l) => roleOf(l) === 'word');
  await client.tokenLayers.setConfig(wordLayer.id, 'plaid', 'ignoredTokens', {
    type: 'unicodePunctuation',
    whitelist: ["'"],
    blacklist: [],
  });
  await openWizard(page, projectId);
  await chooseFiles(page, [
    { name: 'second.eaf', mimeType: 'text/xml', buffer: eaf(["¿k'a ama, kilu?"]) },
  ]);
  await toTable(page, ['Transcription']);
  await expect.poll(() => previewWords(page)).toEqual(["k'a", 'ama', 'kilu']);
  await expect(page.getByText(/^1 document · 1 sentence · 3 words ·/)).toBeVisible();
  await importAll(page, 1);
  const second = (await client.projects.listDocuments(projectId)).find((d) => d.id !== story.id);
  expect(await storedWords(client, second.id)).toEqual(["k'a", 'ama', 'kilu']);
});

test('Replace names the documents it deletes and those edited since their import, and says so on its button', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();
  const id = await newElanProject(page, `elan replace ${Date.now()}`);
  replaceProjectId = id;
  const files = [
    { name: 'one.eaf', mimeType: 'text/xml', buffer: eaf(['ama sipa']) },
    { name: 'two.eaf', mimeType: 'text/xml', buffer: eaf(['tuni wari']) },
  ];
  await chooseFiles(page, files);
  await toTable(page, ['Transcription']);
  await importAll(page, 2);
  // One of the two edited in Plaid since.
  const docs = await client.projects.listDocuments(id);
  const one = docs.find((d) => d.name === 'one');
  await client.documents.update(one.id, 'one, edited');

  await openWizard(page, id);
  // Every file kept, Next stays off until Replace is chosen.
  await page.locator('input[type="file"]').setInputFiles(files);
  await expect(page.getByText('2 of these files were imported before')).toBeVisible();
  await page.getByRole('radio', { name: /^Replace them/ }).check();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(
    page.getByText(
      'Replaces 2 documents, deleted with everything added to them since their import: one, edited and two.',
    ),
  ).toBeVisible();
  await expect(
    page.getByText('1 of them was edited in Plaid since its import: one, edited.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Replace 2 documents', exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  const after = await client.projects.listDocuments(id);
  expect(after.map((d) => d.name).sort()).toEqual(['one', 'two']);
});

test('Replace that fails on one file keeps that file’s document and names what was replaced (RP36 H2)', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();
  const id = await newElanProject(page, `elan replace fails ${Date.now()}`);
  failProjectId = id;
  const files = ['one', 'two', 'three'].map((n, i) => ({
    name: `${n}.eaf`,
    mimeType: 'text/xml',
    buffer: eaf([['ama sipa', 'tuni wari', 'kilu nina'][i]]),
  }));
  await chooseFiles(page, files);
  await toTable(page, ['Transcription']);
  await importAll(page, 3);
  const before = await client.projects.listDocuments(id);
  const three = before.find((d) => d.name === 'three');

  await openWizard(page, id);
  await page.locator('input[type="file"]').setInputFiles(files);
  await page.getByRole('radio', { name: /^Replace them/ }).check();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  // The request that brings three's new document fails, as a lost
  // connection would.
  await page.route('**/imports**', (route) => {
    const req = route.request();
    if (req.method() === 'POST' && (req.postData() ?? '').includes('kilu nina'))
      return route.abort('failed');
    return route.continue();
  });
  await page.getByRole('button', { name: 'Replace 3 documents', exact: true }).click();
  await expect(page.getByText(/^Replaced: one and two\.$/)).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('Not replaced, kept as it was: three.')).toBeVisible();
  const after = await client.projects.listDocuments(id);
  expect(after.map((d) => d.name).sort()).toEqual(['one', 'three', 'two']);
  // three is the document it was, untouched.
  expect(after.find((d) => d.name === 'three').id).toBe(three.id);
  expect(
    after.filter((d) => d.name !== 'three').every((d) => !before.some((b) => b.id === d.id)),
  ).toBe(true);
});
