import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { newElanProject, chooseFiles, importAll, becomes } from './elanWizard.js';
import {
  NUMBERED as N,
  NUMBERED_SENTENCES,
  numberedEaf,
} from '../../plaid-convert/test/numberedEaf.js';

// A file of the shape ELAN makes from a FLEx text: the top tier holds only
// each sentence's number and the words lie under it. With no assistant, the
// number tier left out leaves no tier on Sentences, and the Import card names
// the tier the words lie under. Assigned to Sentences, each sentence's text is
// made from its words, its number kept as a sentence field, and every word is
// stored, each sentence's last one too. The project is deleted afterwards.

let projectId = null;

test.afterAll(async () => {
  if (!projectId) return;
  await makeClient()
    .projects.delete(projectId)
    .catch((e) => console.error('cleanup failed:', e.message));
});

const shots = process.env.ELAN_NUMBERED_SHOTS || null;

test('a top tier of sentence numbers is assigned to Sentences from the card’s line, and every word is stored', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();
  projectId = await newElanProject(page, `elan numbered ${Date.now()}`);
  await chooseFiles(page, [
    { name: 'numbered.eaf', mimeType: 'text/xml', buffer: Buffer.from(numberedEaf()) },
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Tiers', exact: true })).toBeVisible();
  // The number tier last: left out first, the tiers under it would be left
  // out with it and folded away.
  for (const [tier, value] of [
    [N.translation, 'onSentence'],
    [N.words, 'words'],
    [N.pos, 'onWord'],
    [N.morphemes, 'morphemes'],
    [N.glosses, 'glosses'],
    [N.number, 'out'],
  ]) {
    await becomes(page, tier).selectOption(value);
  }
  const line = page.locator('[data-without-sentences]');
  await expect(line).toHaveText(
    `No tier is assigned to Sentences in numbered.eaf. The words are under ${N.number}. Assign it to Sentences.`,
  );
  const button = page.getByRole('button', { name: 'Import 1 document', exact: true });
  await expect(button).toBeDisabled();
  if (shots) {
    await page.screenshot({ path: `${shots}/card-words-under.png` });
    await page
      .locator('section[aria-labelledby="import-card"]')
      .screenshot({ path: `${shots}/card-words-under-card.png` });
  }

  await becomes(page, N.number).selectOption('sentences');
  await expect(line).toHaveCount(0);
  await importAll(page, 1);

  const [doc] = await client.projects.listDocuments(projectId);
  const raw = await client.documents.get(doc.id, true);
  const [textLayer] = raw.textLayers;
  const chars = [...textLayer.text.body];
  const slice = (t) => chars.slice(t.begin, t.end).join('').trim();
  const layer = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const byBegin = (list) => list.slice().sort((a, b) => a.begin - b.begin);
  const sentences = byBegin(layer('sentence').tokens);
  expect(sentences.map(slice)).toEqual(
    NUMBERED_SENTENCES.map((s) => s.words.map(([w]) => w).join(' ')),
  );
  expect(byBegin(layer('word').tokens).map(slice)).toEqual(
    NUMBERED_SENTENCES.flatMap((s) => s.words.map(([w]) => w)),
  );
  // The number is kept as a sentence field, one value on each sentence.
  const numbers = layer('sentence').spanLayers.find((l) => l.name === N.number);
  const valueOn = (sentence) =>
    numbers.spans.find((sp) => sp.tokens.includes(sentence.id))?.value ?? null;
  expect(sentences.map(valueOn)).toEqual(NUMBERED_SENTENCES.map((s) => s.number));
});
