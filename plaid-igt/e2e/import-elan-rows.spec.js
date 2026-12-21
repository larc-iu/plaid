import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { becomes, chooseFiles, importAll, menus, newPraatProject } from './elanWizard.js';

// Each tier name's setting says, at the end of its line in the drawing, what
// it imports and does not, as a sum over the outcomes Import writes. A word
// in a pause is in no sentence: its line counts it, Show one draws and marks it, Changes on import says it,
// and Import leaves it out while the other words go in. A tier two
// speakers' sentences could hold needs nothing more. The project is deleted
// afterwards.

const grid = (tiers, end = 6) =>
  Buffer.from(
    [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      String(end),
      '<exists>',
      String(tiers.length),
      ...tiers.flatMap(([name, ivs]) => {
        const all = [];
        let at = 0;
        for (const [b, e, x] of ivs) {
          if (b > at) all.push([at, b, '']);
          all.push([b, e, x]);
          at = e;
        }
        if (at < end) all.push([at, end, '']);
        return [
          '"IntervalTier"',
          `"${name}"`,
          '0',
          String(end),
          String(all.length),
          ...all.flatMap(([b, e, x]) => [String(b), String(e), `"${x}"`]),
        ];
      }),
    ].join('\n'),
  );

const ids = [];
test.afterAll(async () => {
  for (const id of ids) {
    await makeClient()
      .projects.delete(id)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

const tokensOf = async (projectId) => {
  const client = makeClient();
  const docs = await client.projects.listDocuments(projectId);
  const raw = await client.documents.get(docs[0].id, true);
  const [tl] = raw.textLayers;
  const chars = [...tl.text.body];
  const of = (role) =>
    (tl.tokenLayers.find((l) => roleOf(l) === role)?.tokens ?? [])
      .slice()
      .sort((a, b) => a.begin - b.begin)
      .map((x) => chars.slice(x.begin, x.end).join('').trim());
  return { raw, of };
};

test('a value in no sentence is counted on its row, shown, said in Changes on import, and left out of the import', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const id = await newPraatProject(page, `rows ${Date.now()}`);
  ids.push(id);
  await chooseFiles(page, [
    {
      name: 'gapword.TextGrid',
      mimeType: 'text/plain',
      buffer: grid([
        [
          'utterance@Ana',
          [
            [0.5, 2.0, 'uno dos tres'],
            [3.0, 4.5, 'cuatro cinco'],
          ],
        ],
        [
          'words@Ana',
          [
            [0.5, 1.0, 'uno'],
            [1.0, 1.5, 'dos'],
            [1.5, 2.0, 'tres'],
            [2.4, 2.8, 'eh'],
            [3.0, 3.8, 'cuatro'],
            [3.8, 4.5, 'cinco'],
          ],
        ],
        ['laugh', [[1.2, 1.4, 'risa']]],
        ['utterance@Ben', [[1.0, 2.0, 'ya']]],
      ]),
    },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  // One menu for the name both speakers' tiers have.
  await expect(menus(page, 'utterance@')).toHaveCount(1);
  await becomes(page, 'utterance@').selectOption('sentences');
  await becomes(page, 'words@').selectOption('words');
  const row = page.locator('[data-row-name="words@"]');
  // One quiet button says the loss, and opens the reasons in place.
  const marker = row.getByRole('button', { name: '1 not imported', exact: true });
  await expect(marker).toHaveAttribute('aria-expanded', 'false');
  await expect(row.getByText('5 imported')).toHaveCount(0);
  await marker.click();
  await expect(marker).toHaveAttribute('aria-expanded', 'true');
  await expect(row.getByText('5 imported, 1 not imported', { exact: true })).toBeVisible();
  await expect(row.getByText('1 value is not inside any sentence.')).toBeVisible();
  await row.getByRole('button', { name: 'Show one' }).click();
  const shown = page.locator('[data-annotation][data-marked]');
  await expect(shown).toHaveText('eh');
  await expect(shown).toHaveAttribute('data-why', 'noUnit');
  await becomes(page, 'laugh').selectOption('onSentence');
  await page.getByRole('button', { name: /^Changes on import/ }).click();
  await expect(
    page.getByText('1 value is not inside any sentence, word or morpheme', { exact: true }),
  ).toBeVisible();
  await importAll(page, 1);
  const { of } = await tokensOf(id);
  expect(of('word')).toEqual(expect.arrayContaining(['uno', 'dos', 'tres', 'cuatro', 'cinco']));
  expect(of('word')).not.toContain('eh');
});
