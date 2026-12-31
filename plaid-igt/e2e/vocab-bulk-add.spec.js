import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { getFixture } from './fixtureProject.js';

// Bulk Add through its dialog: a table pasted into a vocabulary that holds
// two headwords spelled alike, a headword with a sense, and a closed list of
// parts of speech. The review counts what the import will do, Add writes
// exactly that (new entries, blanks filled, a value off the list left out),
// and an entry changed by someone else between the review and Add makes the
// dialog show the review again rather than write.

const FIELDS = {
  gloss: { inline: true, role: 'gloss' },
  pos: { inline: true, role: 'pos', tagset: 'POS' },
  morphType: { inline: false },
};
const TAGSETS = { POS: { mode: 'closed', values: [{ value: 'n' }, { value: 'v' }] } };
const TABLE = [
  'Form\tGloss\tPOS',
  'pele\tsing\tv',
  'kai\teat\tv',
  'nima\thand\t',
  'tami\tfish\tX',
  'loa\twater\tn',
].join('\n');

let client;
let projectId;
const made = [];

const lexicon = async (stamp) => {
  const vocab = await client.vocabLayers.create(projectId, `bulk-add ${stamp}`);
  made.push(vocab.id);
  await client.vocabLayers.setConfig(vocab.id, 'igt', 'fields', FIELDS);
  await client.vocabLayers.setConfig(vocab.id, 'igt', 'tagsets', TAGSETS);
  const ids = {};
  ids.p1 = (await client.vocabItems.create(vocab.id, 'pele', { gloss: 'sing' })).id;
  ids.p2 = (await client.vocabItems.create(vocab.id, 'pele', { gloss: 'dance' })).id;
  ids.n1 = (await client.vocabItems.create(vocab.id, 'nima', { pos: 'n' })).id;
  ids.n2 = (
    await client.vocabItems.create(vocab.id, 'nima', {
      gloss: 'arm',
      parent: ids.n1,
      senseOrder: 1,
    })
  ).id;
  return { vocab, ids };
};

const openReview = async (page, vocab, table = TABLE) => {
  await seedAuth(page);
  await page.goto(`/#/vocabularies/${vocab.id}`);
  await page.getByRole('button', { name: 'Bulk Add' }).click();
  await page.locator('textarea').fill(table);
  await page.getByRole('button', { name: 'Next: columns' }).click();
  await page.getByRole('button', { name: 'Next: review' }).click();
};

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await getFixture());
});

test.afterAll(async () => {
  for (const id of made) await client.vocabLayers.delete(id).catch(() => {});
});

test('writes what the review counts: new entries, blanks filled, an off-list value left out', async ({
  page,
}) => {
  const { vocab, ids } = await lexicon(Date.now());
  await openReview(page, vocab);
  // kai, tami and loa are new. pele's first headword takes the part of
  // speech, nima's headword the gloss its sense does not contradict.
  const add = page.getByRole('button', { name: 'Add 3 · update 2' });
  await expect(add).toBeVisible();
  await add.click();
  await expect(page.getByText('Bulk Add complete')).toBeVisible({ timeout: 30_000 });

  const after = await client.vocabLayers.get(vocab.id, true);
  const byId = new Map(after.items.map((it) => [it.id, it]));
  expect(byId.get(ids.p1).metadata).toMatchObject({ gloss: 'sing', pos: 'v' });
  expect(byId.get(ids.p2).metadata).toEqual({ gloss: 'dance' });
  expect(byId.get(ids.n1).metadata).toMatchObject({ gloss: 'hand', pos: 'n' });
  const added = after.items.filter((it) => !Object.values(ids).includes(it.id));
  expect(added.map((it) => [it.form, it.metadata]).sort()).toEqual([
    ['kai', { gloss: 'eat', pos: 'v' }],
    ['loa', { gloss: 'water', pos: 'n' }],
    // X is not on the closed list, so it is left out of the row.
    ['tami', { gloss: 'fish' }],
  ]);
});

test('stores example sentences as text on the entries, once', async ({ page }) => {
  const { vocab, ids } = await lexicon(Date.now() + 2);
  const mine = { text: 'nima ta', translation: 'your hand' };
  await client.vocabItems.patchMetadata(ids.n2, [{ op: 'set', path: ['examples'], value: [mine] }]);
  const table = [
    'Form\tGloss\tExample\tExample translation',
    'kai\teat\tkai ni\tI eat',
    'nima\tarm\tnima ni\tmy arm',
    'loa\twater\t\tthe water',
  ].join('\n');
  await openReview(page, vocab, table);
  await expect(page.getByText('(adds an example)')).toBeVisible();
  await page.getByRole('button', { name: 'Add 2 · update 1' }).click();
  await expect(page.getByText('Bulk Add complete')).toBeVisible({ timeout: 30_000 });

  const after = await client.vocabLayers.get(vocab.id, true);
  const of = (form) => after.items.find((it) => it.form === form).metadata;
  expect(of('kai')).toEqual({ gloss: 'eat', examples: [{ text: 'kai ni', translation: 'I eat' }] });
  expect(of('loa')).toEqual({ gloss: 'water' });
  // The sense that agrees with the row takes it after its own, and keeps its place.
  expect(after.items.find((it) => it.id === ids.n2).metadata).toEqual({
    gloss: 'arm',
    parent: ids.n1,
    senseOrder: 1,
    examples: [mine, { text: 'nima ni', translation: 'my arm' }],
  });

  // The same table again has nothing to add.
  await page.getByRole('button', { name: 'Bulk Add' }).click();
  await page.locator('textarea').fill(table);
  await page.getByRole('button', { name: 'Next: columns' }).click();
  await page.getByRole('button', { name: 'Next: review' }).click();
  await expect(page.getByRole('button', { name: 'Nothing to import' })).toBeDisabled();
});

test('shows the review again when an entry changed after it, and writes nothing', async ({
  page,
}) => {
  const { vocab, ids } = await lexicon(Date.now() + 1);
  await openReview(page, vocab);
  await expect(page.getByRole('button', { name: 'Add 3 · update 2' })).toBeVisible();
  // Someone else fills the blank this import would fill.
  await client.vocabItems.patchMetadata(ids.n1, [{ op: 'set', path: ['gloss'], value: 'palm' }]);
  await page.getByRole('button', { name: 'Add 3 · update 2' }).click();
  await expect(
    page.getByText('The vocabulary changed since this review. Check the changes again.'),
  ).toBeVisible({ timeout: 30_000 });
  const after = await client.vocabLayers.get(vocab.id, true);
  expect(after.items).toHaveLength(4);
  expect(after.items.find((it) => it.id === ids.p1).metadata).toEqual({ gloss: 'sing' });
});
