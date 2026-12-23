import { zipSync } from 'fflate';
import { test, expect, seedAuth, collectClientErrors } from './fixtures.js';
import { makeClient } from './fixtureProject.js';

// A FLEx backup with paragraphs in two writing systems, through the page a
// person uses: the review asks which is the main one and picks none, Import
// waits for it, and what the server then holds has both paragraphs, with the
// words' other spellings as an orthography. The same backup with every
// paragraph in one is not asked. The files are written here, and the project
// is deleted afterwards.

const uni = (texts) =>
  Object.entries(texts)
    .map(([ws, text]) => `<AUni ws="${ws}">${text}</AUni>`)
    .join('');
const ref = (guid, t = 'r') => `<objsur guid="${guid}" t="${t}" />`;
const rt = (cls, guid, inside, owner = null) =>
  `<rt class="${cls}" guid="${guid}"${owner ? ` ownerguid="${owner}"` : ''}>${inside}</rt>`;

/** One text of a paragraph a word, `paragraphs` as `{ws, forms}`. */
const backup = (paragraphs) => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
${rt(
  'LangProject',
  'lp',
  '<CurVernWss><Uni>qaa qaa-fonipa</Uni></CurVernWss><CurAnalysisWss><Uni>en</Uni></CurAnalysisWss>',
)}
${rt('Text', 't1', `<Contents>${ref('st1', 'o')}</Contents><Name>${uni({ en: 'Two hands' })}</Name>`)}
${rt('StText', 'st1', `<Paragraphs>${paragraphs.map((_, i) => ref(`p${i}`, 'o')).join('')}</Paragraphs>`, 't1')}
${paragraphs
  .map(({ ws, forms }, i) =>
    [
      rt(
        'StTxtPara',
        `p${i}`,
        `<Contents><Str><Run ws="${ws}">${forms[ws]}</Run></Str></Contents><Segments>${ref(`s${i}`, 'o')}</Segments>`,
        'st1',
      ),
      rt(
        'Segment',
        `s${i}`,
        `<Analyses>${ref(`w${i}`)}</Analyses><BeginOffset val="0" />`,
        `p${i}`,
      ),
      rt('WfiWordform', `w${i}`, `<Form>${uni(forms)}</Form>`),
    ].join('\n'),
  )
  .join('\n')}
${rt('LexEntry', 'e1', `<LexemeForm>${ref('e1-form', 'o')}</LexemeForm><Senses>${ref('e1-s', 'o')}</Senses>`)}
${rt('MoStemAllomorph', 'e1-form', `<Form>${uni({ qaa: 'chalu', 'qaa-fonipa': 'tʃalu' })}</Form>`, 'e1')}
${rt('LexSense', 'e1-s', `<Gloss>${uni({ en: 'fish' })}</Gloss>`, 'e1')}
</languageproject>`;
  return {
    name: 'Hands.fwbackup',
    mimeType: 'application/zip',
    buffer: Buffer.from(zipSync({ 'Hands.fwdata': new TextEncoder().encode(xml) })),
  };
};

const CHALU = { qaa: 'chalu', 'qaa-fonipa': 'tʃalu' };
const SHIPI = { qaa: 'shipi', 'qaa-fonipa': 'ʃipi' };

let projectId = null;

test.afterAll(async () => {
  if (projectId) {
    await makeClient()
      .projects.delete(projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

test('texts in two writing systems wait for the main one', async ({ page }) => {
  test.setTimeout(120_000);
  const diag = collectClientErrors(page);
  await page.goto('about:blank');
  await seedAuth(page);
  await page.goto('/#/projects/import');
  const input = page.locator('input[type="file"]').first();
  const card = page.getByRole('radiogroup', { name: 'Main writing system' });
  const run = page.getByRole('button', { name: 'Import 1 text' });

  // Every paragraph in one: nothing to ask.
  await input.setInputFiles(backup([{ ws: 'qaa', forms: CHALU }]));
  await expect(run).toBeEnabled();
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: 'Choose another file' }).click();

  await input.setInputFiles(
    backup([
      { ws: 'qaa', forms: CHALU },
      { ws: 'qaa-fonipa', forms: SHIPI },
    ]),
  );
  await expect(card).toBeVisible();
  const choice = (ws) => card.getByRole('radio', { name: ws, exact: true });
  await expect(choice('qaa')).not.toBeChecked();
  await expect(choice('qaa-fonipa')).not.toBeChecked();
  // Each with its paragraphs, a sentence and a headword.
  await expect(card.locator('label').nth(0)).toContainText('1 paragraph');
  await expect(card.locator('label').nth(0)).toContainText('Headword: chalu');
  await expect(card.locator('label').nth(1)).toContainText('Sentence: ʃipi');
  await expect(card.locator('label').nth(1)).toContainText('Headword: tʃalu');
  await expect(card.getByText('Choose one to import.')).toBeVisible();
  await page.getByLabel('Project name').fill(`flex main ws ${Date.now()}`);
  await expect(run).toBeDisabled();

  // The other spelling is an orthography, whichever is chosen.
  await choice('qaa').check();
  await expect(page.getByLabel('qaa-fonipa').and(page.getByRole('textbox'))).toBeVisible();
  await choice('qaa-fonipa').check();
  await expect(card.getByText('Choose one to import.')).toHaveCount(0);
  await expect(
    page.getByLabel('qaa', { exact: true }).and(page.getByRole('textbox')),
  ).toBeVisible();
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  const href = await page.getByRole('link', { name: 'Open project' }).getAttribute('href');
  projectId = href.split('/').pop();

  // Both paragraphs are stored as written, the words' spellings in the other
  // writing system beside them, and the headword in the main one.
  const client = makeClient();
  const project = await client.projects.get(projectId);
  const [doc] = await client.projects.listDocuments(projectId);
  const [layer] = (await client.documents.get(doc.id, true)).textLayers;
  expect(layer.text.body).toBe('chalu\nʃipi');
  const words = layer.tokenLayers.find((l) => l.config?.plaid?.role === 'word').tokens;
  expect(words.map((w) => w.metadata['orthog:qaa'])).toEqual(['chalu', 'shipi']);
  const lexicon = await client.vocabLayers.get(project.vocabs[0].id, true);
  expect(lexicon.items.map((i) => i.form)).toEqual(['tʃalu']);

  const failures = diag.failures.filter((f) => !f.url.includes('/data/igt%3Akeymap'));
  expect.soft(failures, 'no API failures').toEqual([]);
});
