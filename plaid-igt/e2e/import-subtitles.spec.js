import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { ROLES } from '@larc-iu/plaid-client';

// A WebVTT file becomes a new project's document through the ELAN import: its
// cues are the sentences and the time-aligned segments, a voice is the
// segment's speaker, two speakers may overlap, a NOTE block is left out and
// said so, and a cue that ends before it starts keeps its text but not its
// time. The project is deleted afterwards.

const VTT = Buffer.from(
  [
    'WEBVTT',
    'NOTE made up for this test',
    '1\n00:01.000 --> 00:02.500 align:start\n<v Ana>los perros <i>corren</i>',
    '2\n00:02.000 --> 00:03.000\n<v Ben>sí &amp; no',
    '3\n00:05.000 --> 00:04.000\nal revés',
    '',
  ].join('\n\n'),
);

// Every run's project, since --repeat-each makes one per run.
const projectIds = [];

test.afterAll(async () => {
  for (const id of projectIds) {
    await makeClient()
      .projects.delete(id)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

const roleMenu = (page, tier) =>
  page
    .locator('div.flex.flex-col.gap-1', {
      has: page.locator('span.font-medium', { hasText: new RegExp(`^${tier}$`) }),
    })
    .getByRole('combobox');

test('a .vtt file is imported as a time-aligned transcript with its speakers', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  await page.goto('/#/projects/import-elan');
  await expect(
    page.getByRole('heading', { name: 'Import from ELAN, Praat or subtitles' }),
  ).toBeVisible();
  await page
    .locator('input[type="file"]')
    .setInputFiles([{ name: 'talk.vtt', mimeType: 'text/vtt', buffer: VTT }]);
  await expect(page.getByText('Preview')).toBeVisible();
  await expect(roleMenu(page, 'Subtitles')).toHaveText('Sentences');
  await expect(page.getByText(/^1 document · 3 sentences ·/)).toBeVisible();

  await page.getByLabel('Project name').fill(`subtitles ${Date.now()}`);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  const href = await page.getByRole('link', { name: 'Open project' }).getAttribute('href');
  const projectId = href.split('/').pop();
  projectIds.push(projectId);
  await expect(page.getByText('1 NOTE, STYLE or REGION block was not imported.')).toBeVisible();
  await expect(page.getByText(/has a time that ends before it starts/)).toBeVisible();

  const [talk] = await client.projects.listDocuments(projectId);
  expect(talk.name).toBe('talk');
  const raw = await client.documents.get(talk.id, true);
  const [textLayer] = raw.textLayers;
  const chars = [...textLayer.text.body];
  expect(textLayer.text.body).toBe('los perros corren\nsí & no\nal revés');
  const segments = textLayer.tokenLayers
    .find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT)
    .tokens.slice()
    .sort((a, b) => a.begin - b.begin)
    .map((t) => [
      chars.slice(t.begin, t.end).join(''),
      t.metadata.timeBegin,
      t.metadata.timeEnd,
      t.metadata.speaker,
    ]);
  expect(segments).toEqual([
    ['los perros corren', 1, 2.5, 'Ana'],
    ['sí & no', 2, 3, 'Ben'],
  ]);
});
