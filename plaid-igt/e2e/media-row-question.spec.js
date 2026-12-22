import { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import { mediaProject, openMedia, storedSegments } from './mediaFixture.js';

// Cancel on the question a row's save asks (T2 M2). The row shows what is
// stored again and the typing is listed under Not saved. It used to stay in
// the row with no mark, and the question came back over the next tab, whose
// Cancel dropped the typing without a word.

let made;

test.beforeAll(async () => {
  made = await mediaProject({
    name: 'row question',
    body: 'uno dos',
    segments: [
      { text: 'uno', b: 1, e: 2 },
      { text: 'dos', b: 3, e: 4 },
    ],
    seconds: 20,
  });
  const { client, documentId } = made;
  const tl = (await client.documents.get(documentId, true)).textLayers.find(
    (l) => roleOf(l) === ROLES.BASELINE,
  );
  const layerOf = (role) => tl.tokenLayers.find((l) => roleOf(l) === role);
  const morphemes = layerOf(ROLES.MORPHEME);
  const word = layerOf(ROLES.WORD).tokens.find((w) => w.begin === 4);
  const { ids } = await client.tokens.bulkCreate([
    {
      tokenLayerId: morphemes.id,
      text: tl.text.id,
      begin: word.begin,
      end: word.end,
      precedence: 1,
    },
  ]);
  await client.spans.create(morphemes.spanLayers.find((s) => s.name === 'Gloss').id, ids, 'two');
});

test.afterAll(async () => {
  if (made) await made.client.projects.delete(made.projectId).catch(() => {});
});

test('Cancel puts the row back and keeps the typing under Not saved', async ({ page }) => {
  await seedAuth(page);
  await openMedia(page, made.projectId, made.documentId);
  const row = page.getByLabel('Segment 2 text');
  const ask = page.getByRole('alertdialog');
  const notSaved = page.getByRole('list', { name: 'Not saved' }).getByRole('listitem');
  await row.fill('pelano');
  await row.press('Enter');
  await expect(ask).toContainText('Save text of segment at 0:03.000?');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await expect(row).toHaveValue('dos');
  await expect(notSaved).toHaveText(['Not saved, 0:03.000 to 0:04.000: pelano']);

  // The row asks nothing again: leaving the tab asks as for any text typed
  // and not saved, and the list is there on return.
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await expect(ask).toContainText('Leave without saving?');
  await ask.getByRole('button', { name: 'Leave' }).click();
  await expect(page.locator('[data-sentence-id]').first()).toBeVisible({ timeout: 20000 });
  await expect(ask).toHaveCount(0);
  await page.getByRole('tab', { name: 'Media' }).click();
  await expect(notSaved).toHaveCount(1);
  await notSaved.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notSaved).toHaveCount(0);

  // Left with the text typed: asked over the other tab, by the segment's
  // time, and Cancel there says what is not saved.
  await row.fill('pelano');
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await expect(ask).toContainText('Save text of segment at 0:03.000?');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Not saved, 0:03.000 to 0:04.000: pelano')).toBeVisible();
  expect((await storedSegments(made.client, made.documentId)).map(([text]) => text)).toEqual([
    'uno',
    'dos',
  ]);
});
