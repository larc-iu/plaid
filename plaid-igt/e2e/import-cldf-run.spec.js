import { zipSync, strToU8 } from 'fflate';
import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';

// Import CLDF through its screen, to the end: a dataset of two texts and a
// lexicon with a headword over two senses becomes a project with both
// documents, one vocabulary holding the headword with its senses under it in
// order, the language the LanguageTable names, and one import in the
// History. The review is import-cldf-review.spec.js's.

const T = 'http://cldf.clld.org/v1.0/terms.rdf#';
const col = (name, term, extra = {}) => ({
  name,
  ...(term ? { propertyUrl: T + term } : {}),
  datatype: 'string',
  ...extra,
});
const listCol = (name, term) => col(name, term, { separator: '\t', null: [] });
const table = (url, component, columns) => ({
  url,
  'dc:conformsTo': T + component,
  tableSchema: { columns },
});

const dataset = () =>
  Buffer.from(
    zipSync({
      'cldf-metadata.json': strToU8(
        JSON.stringify({
          '@context': ['http://www.w3.org/ns/csvw'],
          'dc:conformsTo': `${T}TextCorpus`,
          'dc:title': 'Spanish with a lexicon',
          tables: [
            table('examples.csv', 'ExampleTable', [
              col('ID', 'id'),
              col('Language_ID', 'languageReference'),
              col('Primary_Text', 'primaryText'),
              listCol('Analyzed_Word', 'analyzedWord'),
              listCol('Gloss', 'gloss'),
              col('Translated_Text', 'translatedText'),
              col('Contribution_ID', 'contributionReference'),
            ]),
            table('contributions.csv', 'ContributionTable', [col('ID', 'id'), col('Name', 'name')]),
            table('languages.csv', 'LanguageTable', [
              col('ID', 'id'),
              col('Name', 'name'),
              col('Glottocode', 'glottocode'),
            ]),
            table('entries.csv', 'EntryTable', [col('ID', 'id'), col('Headword', 'headword')]),
            table('senses.csv', 'SenseTable', [
              col('ID', 'id'),
              col('Entry_ID', 'entryReference'),
              col('Description', 'description'),
            ]),
          ],
        }),
      ),
      'examples.csv': strToU8(
        'ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text,Contribution_ID\r\n' +
          '1,spa,perros corren,perro=s\tcorren,dog=PL\trun,The dogs run,t1\r\n' +
          '2,spa,hola banco,hola\tbanco,hello\tbench,Hello bench,t2\r\n',
      ),
      'contributions.csv': strToU8('ID,Name\r\nt1,Alpha\r\nt2,Beta\r\n'),
      'languages.csv': strToU8('ID,Name,Glottocode\r\nspa,Spanish,stan1288\r\n'),
      'entries.csv': strToU8('ID,Headword\r\ne1,banco\r\ne2,perro\r\n'),
      'senses.csv': strToU8(
        'ID,Entry_ID,Description\r\ns1,e1,bench\r\ns2,e1,bank\r\ns3,e2,dog\r\n',
      ),
    }),
  );

let client;
let projectId;

test.beforeAll(() => {
  client = new PlaidClient(CORE, readToken().token);
});

test.afterAll(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

test('a dataset with a lexicon becomes the project its review describes', async ({ page }) => {
  test.setTimeout(120_000);
  await seedAuth(page);
  await page.goto('/#/projects/import-cldf');
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'lexicon.zip', mimeType: 'application/zip', buffer: dataset() });
  await expect(page.getByText('2 texts', { exact: true })).toBeVisible();
  await expect(page.getByText('2 lexicon entries', { exact: true })).toBeVisible();
  const name = `CLDF run ${Date.now()}`;
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'Create project and import' }).click();
  const open = page.getByRole('link', { name: 'Open project' });
  await expect(open).toBeVisible({ timeout: 90_000 });
  projectId = (await open.getAttribute('href')).split('/').pop();

  const project = await client.projects.get(projectId);
  expect(project.name).toBe(name);
  expect(project.config.igt.languages.object).toMatchObject({
    name: 'Spanish',
    glottocode: 'stan1288',
  });
  // The project opens: the import record is gone.
  expect(project.config.igt.import).toBeUndefined();
  const documents = await client.projects.listDocuments(projectId);
  expect(documents.map((d) => d.name).sort()).toEqual(['Alpha', 'Beta']);

  expect(project.vocabs).toHaveLength(1);
  const vocab = await client.vocabLayers.get(project.vocabs[0].id, true);
  expect(vocab.config.igt.import).toBeUndefined();
  const banco = vocab.items.find((it) => it.form === 'banco' && !it.metadata.parent);
  const senses = vocab.items
    .filter((it) => it.metadata.parent === banco.id)
    .sort((a, b) => a.metadata.senseOrder - b.metadata.senseOrder);
  expect(senses.map((s) => s.metadata.gloss)).toEqual(['bench', 'bank']);
  // One sense is the entry's own meaning.
  expect(vocab.items.find((it) => it.form === 'perro').metadata).toMatchObject({ gloss: 'dog' });
  expect(vocab.items).toHaveLength(4);
});
