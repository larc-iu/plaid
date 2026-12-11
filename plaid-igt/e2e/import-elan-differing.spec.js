import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';

// A batch of .eaf files that differ: the sentence tier is "Phrase" in two
// files and "utterance" in a third, and `w` divides the sentences into words
// in one file and translates them in another. Through both routes, a new
// project and Add ELAN documents into it, the review shows a row for each,
// says on each what the tier is in the other files, and imports every file.
// A file that will import with no sentences is named before the import, which
// goes ahead. The projects are deleted afterwards.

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

// Two top tiers, ID and Pause, Pause left blank in one file: one tree shape,
// in which Pause, the tier of more annotations, is the sentences.
const pauses = (values) => {
  const slots = values
    .map(
      (_, i) =>
        `<TIME_SLOT TIME_SLOT_ID="t${i}a" TIME_VALUE="${i * 1000}"/><TIME_SLOT TIME_SLOT_ID="t${i}b" TIME_VALUE="${i * 1000 + 900}"/>`,
    )
    .join('');
  const tier = (id, vs) =>
    `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="utt">${vs
      .map(
        (v, i) =>
          `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}${i}" TIME_SLOT_REF1="t${i}a" TIME_SLOT_REF2="t${i}b"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
      )
      .join('')}</TIER>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots}</TIME_ORDER>
${tier('ID', ['1', '2'])}
${tier('Pause', values)}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);
};

const projectIds = [];

test.afterAll(async () => {
  for (const id of projectIds) {
    await makeClient()
      .projects.delete(id)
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
  const projectId = href.split('/').pop();
  projectIds.push(projectId);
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

test('a file that will import with no sentences is named before the import, which goes ahead', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  await page.goto('/#/projects/import-elan');
  await page
    .locator('input[type="file"]')
    .setInputFiles([
      file('x.eaf', pauses(['uh', 'um', 'hm'])),
      file('y.eaf', pauses(['ah', 'oh', 'eh'])),
      file('z.eaf', pauses(['', '', ''])),
    ]);
  await expect(page.getByText('Preview')).toBeVisible();
  await expect(page.getByText('1 of 3 files has no sentences: z.eaf.')).toBeVisible();
  await page.getByLabel('Project name').fill(`elan no sentences ${Date.now()}`);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  const href = await page.getByRole('link', { name: 'Open project' }).getAttribute('href');
  const projectId = href.split('/').pop();
  projectIds.push(projectId);
  const docs = await makeClient().projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['x', 'y', 'z']);
});

// REV2-TIERGATE S1: three files with Pause filled, where Pause is the
// sentences, and two with ID filled and a third tier, where ID is. Removing
// two Pause files leaves each row with its own suggestion.
const topTiers = (tiers) => {
  let slots = '';
  let n = 0;
  const body = tiers
    .map(([id, values]) => {
      const anns = values
        .map((v, i) => {
          const a = `t${n++}`;
          const b = `t${n++}`;
          slots += `<TIME_SLOT TIME_SLOT_ID="${a}" TIME_VALUE="${i * 1000}"/><TIME_SLOT TIME_SLOT_ID="${b}" TIME_VALUE="${i * 1000 + 900}"/>`;
          return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}${i}" TIME_SLOT_REF1="${a}" TIME_SLOT_REF2="${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
        })
        .join('');
      return `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="utt">${anns}</TIER>`;
    })
    .join('');
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots}</TIME_ORDER>
${body}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);
};

test('removing files gives every row its own suggestion, never another row’s role', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const paused = (name) =>
    file(
      name,
      topTiers([
        ['ID', ['1', '2']],
        ['Pause', ['uh', 'um', 'hm']],
      ]),
    );
  const noted = (name) =>
    file(
      name,
      topTiers([
        ['ID', ['uno dos', 'tres cuatro']],
        ['Pause', ['uh']],
        ['Extra', ['x']],
      ]),
    );
  await page.goto('/#/projects/import-elan');
  await page
    .locator('input[type="file"]')
    .setInputFiles([
      paused('p1.eaf'),
      paused('p2.eaf'),
      paused('p3.eaf'),
      noted('n1.eaf'),
      noted('n2.eaf'),
    ]);
  await expect(page.getByText('Preview')).toBeVisible();
  await expect(page.getByText(/^5 documents · 13 sentences/)).toBeVisible();
  await page.getByRole('button', { name: 'Remove p1.eaf' }).click();
  await page.getByRole('button', { name: 'Remove p2.eaf' }).click();
  // The noted files' ID stays their sentences, two each, and p3's Pause three.
  await expect(page.getByText(/^3 documents · 7 sentences/)).toBeVisible();
  await page.getByLabel('Project name').fill(`elan two shapes ${Date.now()}`);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  const href = await page.getByRole('link', { name: 'Open project' }).getAttribute('href');
  const projectId = href.split('/').pop();
  projectIds.push(projectId);
  const docs = await makeClient().projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['n1', 'n2', 'p3']);
});
