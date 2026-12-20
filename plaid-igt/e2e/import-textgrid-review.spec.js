import { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { becomes, chooseFiles, importAll, newPraatProject } from './elanWizard.js';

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
let alignedId = null;

test.afterAll(async () => {
  for (const id of [projectId, alignedId]) {
    if (!id) continue;
    await makeClient()
      .projects.delete(id)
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
  // The Import card's link opens the pattern within the import, never
  // asking to leave it.
  const link = page.getByRole('link', { name: 'Pattern 1: 2 tiers to choose' });
  await expect(link).toHaveAttribute('href', /^#\//);
  await link.click();
  await expect(page.getByRole('tab', { name: /Pattern 1/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByText('Leave import?')).toHaveCount(0);
  await becomes(page, 'transcription').selectOption('sentences');
  // Nothing is read off the times: the translation still waits.
  await expect(becomes(page, 'translation')).toHaveValue('');
  await expect(page.getByText('1 tier to choose.')).toBeVisible();
  await becomes(page, 'translation').selectOption('onSentence');
  await expect(page.getByText(/tiers? to choose\./)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import 1 document', exact: true })).toBeEnabled();
});

// A forced aligner's TextGrid: a sentence, the pause groups inside it, the
// words inside it, the phones inside the words. Once the sentence tier is
// set, the others are offered by their times alone, and they import so: the
// words inside their sentence, the phones their morphemes. The pause groups
// have no setting for their times alone (the owner's ruling of 2026-12-20):
// left out, and the sentence keeps its own time.
test('tiers inside the sentences import as the words and their morphemes once the sentences are set, the sentence its own time', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  alignedId = await newPraatProject(page, `textgrid aligned ${Date.now()}`);
  await chooseFiles(page, [
    {
      name: 'aligned.TextGrid',
      mimeType: 'text/plain',
      buffer: grid([
        ['utterance', [[0, 3, 'los perros corren']]],
        [
          'groups',
          [
            [0, 1.5, 'los perros'],
            [2, 3, 'corren'],
          ],
        ],
        [
          'words',
          [
            [0, 0.5, 'los'],
            [0.6, 1.5, 'perros'],
            [2, 3, 'corren'],
          ],
        ],
        [
          'phones',
          [
            [0, 0.2, 'l'],
            [0.2, 0.5, 'os'],
            [0.6, 1, 'perr'],
            [1, 1.5, 'os'],
            [2, 3, 'corren'],
          ],
        ],
      ]),
    },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  const options = async (tier) =>
    becomes(page, tier)
      .locator('option')
      .evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  // Nothing offered by times before the sentences are set, and nothing set.
  await expect.poll(() => options('words')).toEqual(['sentences', 'out']);
  await becomes(page, 'utterance').selectOption('sentences');
  await expect.poll(() => options('words')).toContain('words');
  await expect(becomes(page, 'words')).toHaveValue('');
  expect(await options('phones')).not.toContain('morphemes');
  await becomes(page, 'words').selectOption('words');
  await expect.poll(() => options('phones')).toContain('morphemes');
  await becomes(page, 'phones').selectOption('morphemes');
  expect(await options('groups')).not.toContain('times');
  await becomes(page, 'groups').selectOption('out');
  await importAll(page, 1);

  const client = makeClient();
  const [doc] = await client.projects.listDocuments(alignedId);
  const raw = await client.documents.get(doc.id, true);
  const [tl] = raw.textLayers;
  const chars = [...tl.text.body];
  const slice = (x) => chars.slice(x.begin, x.end).join('');
  const sorted = (role) =>
    tl.tokenLayers
      .find((l) => roleOf(l) === role)
      .tokens.slice()
      .sort((a, b) => a.begin - b.begin);
  const [sentence] = sorted('sentence');
  expect(slice(sentence).trim()).toBe('los perros corren');
  const words = sorted('word');
  expect(words.map(slice)).toEqual(['los', 'perros', 'corren']);
  for (const w of words) expect(sentence.begin <= w.begin && w.end <= sentence.end).toBe(true);
  // Two morphemes in each of the first two words (a one-morpheme word has
  // none of its own), each a token over its word.
  expect(sorted('morpheme').map(slice)).toEqual(['los', 'los', 'perros', 'perros']);
  expect(
    sorted(ROLES.TIME_ALIGNMENT).map((x) => [x.metadata.timeBegin, x.metadata.timeEnd]),
  ).toEqual([[0, 3]]);
});
