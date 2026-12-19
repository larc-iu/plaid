import { test, expect, seedAuth } from './fixtures.js';

// A TextGrid whose translation, of the first sentence only, is listed before
// the transcription. Nothing is guessed: both tiers are top tiers and wait as
// Choose, and Import waits with them. The translation, on the very times of a
// sentence, can then be a sentence field. Nothing is imported.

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

test('no tier is chosen until a person chooses, and a tier on the sentences\' times can be their field', async ({
  page,
}) => {
  await page.goto('about:blank');
  await seedAuth(page);
  await page.goto('/#/projects/import-praat-subtitles');
  await upload(page);
  await expect(roleMenu(page, 'transcription')).toHaveText('Choose');
  await expect(roleMenu(page, 'translation')).toHaveText('Choose');
  await expect(page.getByText('2 tiers to choose.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
  await roleMenu(page, 'transcription').click();
  await page.getByRole('option', { name: 'Sentences', exact: true }).click();
  await expect(roleMenu(page, 'transcription')).toHaveText('Sentences');
  // Nothing is read off the times: the translation still waits.
  await expect(roleMenu(page, 'translation')).toHaveText('Choose');
  await expect(page.getByText('1 tier to choose.')).toBeVisible();
  await roleMenu(page, 'translation').click();
  await page.getByRole('option', { name: 'Sentence field', exact: true }).click();
  await expect(page.getByText(/tiers? to choose\./)).toHaveCount(0);
  await expect(page.getByText('Preview')).toBeVisible();

  // The same from the keyboard.
  await page.reload();
  await upload(page);
  await expect(roleMenu(page, 'translation')).toHaveText('Choose');
  await roleMenu(page, 'transcription').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('option', { name: 'Sentences', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(roleMenu(page, 'transcription')).toHaveText('Sentences');
  await expect(roleMenu(page, 'translation')).toHaveText('Choose');
});
