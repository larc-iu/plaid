import { test, expect, seedAuth } from './fixtures.js';

// A TextGrid whose translation, of the first sentence only, is listed before
// the transcription. The review suggests the transcription for Sentences and
// leaves the translation out, since it comes first in the file. Choosing
// Sentences for the transcription again in its menu puts the translation
// under it, as a sentence field. Nothing is imported.

const grid = (tiers) =>
  Buffer.from(
    [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      '4',
      '<exists>',
      String(tiers.length),
      ...tiers.flatMap(([name, ivs]) => [
        '"IntervalTier"',
        `"${name}"`,
        '0',
        '4',
        String(ivs.length),
        ...ivs.flatMap(([b, e, text]) => [String(b), String(e), `"${text}"`]),
      ]),
    ].join('\n'),
  );

const upload = async (page) => {
  await page.locator('input[type="file"]').setInputFiles([
    {
      name: 'story.TextGrid',
      mimeType: 'text/plain',
      buffer: grid([
        ['translation', [[0, 1, 'the dogs run']]],
        [
          'transcription',
          [
            [0, 1, 'los perros corren'],
            [2, 3, 'el gato duerme'],
          ],
        ],
      ]),
    },
  ]);
};

const roleMenu = (page, tier) =>
  page
    .locator('div.flex.flex-col.gap-1', {
      has: page.locator('span.font-medium', { hasText: new RegExp(`^${tier}$`) }),
    })
    .getByRole('combobox');

test('choosing Sentences again for the suggested tier puts a tier listed before it under it', async ({
  page,
}) => {
  await page.goto('about:blank');
  await seedAuth(page);
  await page.goto('/#/projects/import-praat-subtitles');
  await upload(page);
  await expect(page.getByText('Preview')).toBeVisible();
  await expect(roleMenu(page, 'transcription')).toHaveText('Sentences');
  await expect(roleMenu(page, 'translation')).toHaveText('Don’t import');
  await roleMenu(page, 'transcription').click();
  await page.getByRole('option', { name: 'Sentences', exact: true }).click();
  await expect(roleMenu(page, 'translation')).toHaveText('Sentence field');
  await expect(roleMenu(page, 'transcription')).toHaveText('Sentences');

  // The same from the keyboard: the menu opens on the chosen item.
  await page.reload();
  await upload(page);
  await expect(roleMenu(page, 'translation')).toHaveText('Don’t import');
  await roleMenu(page, 'transcription').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: 'Sentences', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(roleMenu(page, 'translation')).toHaveText('Sentence field');
});
