import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { becomes, chooseFiles, importAll, newPraatProject } from './elanWizard.js';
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

test('a .vtt file is imported as a time-aligned transcript with its speakers', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  const projectId = await newPraatProject(page, `subtitles ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [{ name: 'talk.vtt', mimeType: 'text/vtt', buffer: VTT }]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  // A cue is a sentence: nothing to choose.
  await expect(becomes(page, 'Subtitles')).toHaveValue('sentences');
  await expect(page.getByText(/^1 document · 3 sentences ·/)).toBeVisible();
  await importAll(page, 1);
  await page.getByRole('button', { name: 'Changes on import (2)', exact: true }).click();
  await expect(page.getByText('1 NOTE, STYLE or REGION block was not imported.')).toBeVisible();
  await page.getByRole('button', { name: '1 invalid time not imported', exact: true }).click();
  await expect(page.getByRole('listitem').filter({ hasText: /^talk\.vtt$/ })).toBeVisible();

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
