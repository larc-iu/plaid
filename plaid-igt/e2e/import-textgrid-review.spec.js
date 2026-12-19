import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { becomes, chooseFiles, newPraatProject } from './elanWizard.js';

// A TextGrid whose translation, of the first sentence only, is listed before
// the transcription. Nothing is guessed: both tiers are top tiers and wait as
// not chosen, and Import waits with them. The translation, on the very times
// of a sentence, can then be On every sentence. Nothing is imported, and the
// project is deleted afterwards.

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
  await chooseFiles(page, [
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

let projectId = null;

test.afterAll(async () => {
  if (projectId) {
    await makeClient()
      .projects.delete(projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

test("no tier is chosen until a person chooses, and a tier on the sentences' times can be their field", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  projectId = await newPraatProject(page, `textgrid review ${Date.now()}`);
  await upload(page);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(becomes(page, 'transcription')).toHaveValue('');
  await expect(becomes(page, 'translation')).toHaveValue('');
  await expect(page.getByText('2 tiers to choose.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import 1 document', exact: true })).toBeDisabled();
  await becomes(page, 'transcription').selectOption('sentences');
  // Nothing is read off the times: the translation still waits.
  await expect(becomes(page, 'translation')).toHaveValue('');
  await expect(page.getByText('1 tier to choose.')).toBeVisible();
  await becomes(page, 'translation').selectOption('onSentence');
  await expect(page.getByText(/tiers? to choose\./)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import 1 document', exact: true })).toBeEnabled();
});
